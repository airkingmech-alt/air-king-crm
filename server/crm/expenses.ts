import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { caller, db, hash, result, type Row } from "./core";
import {
  allocate,
  baseCategories,
  cents,
  costJobs,
  receiptInput,
  type Saved,
  type Workspace,
  type Work,
} from "../../shared/expenses";
import {
  readReceipt,
  receiptHash,
  scanExpense,
  type ReceiptFile,
} from "./expense-scan";
import { canAccess } from "../../shared/access";

const bucket = "job-expense-originals";
type Access = {
  id: string;
  role: string;
  company: string;
  owner: boolean;
  schedule: boolean;
  inventory: boolean;
};
async function access(req: Request): Promise<Access> {
  const u = await caller(req);
  const p = await result(
    db()
      .from("profiles")
      .select("role,permissions")
      .eq("company_id", u.company)
      .eq("id", u.id)
      .single(),
  );
  if (!canAccess(p, "expenses"))
    throw Object.assign(new Error("Expense access is disabled."), {
      status: 403,
    });
  return {
    ...u,
    role: p.role,
    owner: p.role === "owner",
    schedule: canAccess(p, "schedule"),
    inventory: canAccess(p, "inventory"),
  };
}
function route(
  handler: (u: Access, req: Request, res: Response) => Promise<unknown>,
  ownerOnly = false,
) {
  return async (req: Request, res: Response) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const u = await access(req);
      if (ownerOnly && !u.owner)
        return res.status(403).json({ error: "Owner access required." });
      await handler(u, req, res);
    } catch (e: any) {
      const message =
        e instanceof z.ZodError
          ? "Check the required fields, dates, quantities and amounts."
          : e.message;
      const safe =
        /^(Check |Choose |Items plus |Only assignments|Move received|Duplicate receipt|Possible duplicate|Refresh this|SKU requires|Receipt scanning|AI |Scan incomplete|Scanner |Please sign|Staff access|Owner access|Expense access|Access to |Another scan|Could not |This receipt|Enter a |Stock |Insufficient available|Location not found|An administrator|Job required|Job not found|Tracked item|Use the serialized|Request key|Wait before|A receipt|The receipt|This location)/.test(
          message,
        );
      return res.status(e.status || 400).json({
        error:
          safe || e instanceof z.ZodError
            ? message
            : "Expense request failed. Refresh and check the ledger before retrying.",
      });
    }
  };
}
async function rows(
  u: Access,
  table: string,
  fields: string,
  filters: Record<string, string | boolean> = {},
  order = "id",
): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < 100000; i += 500) {
    let q = db()
      .from(table)
      .select(fields)
      .eq("company_id", u.company)
      .match(filters);
    for (const key of order.split(",")) q = q.order(key);
    const page = await result(q.range(i, i + 499));
    out.push(...page);
    if (page.length < 500) return out;
  }
  throw new Error("This ledger exceeds the current reporting limit.");
}
export const visibleReceipt = (u: Access): Record<string, string> =>
  u.owner ? {} : { actor: u.id };
export function allowedLocation(u: Access, l: Row) {
  return (
    u.inventory &&
    l.active &&
    ["Service Truck", "Install Truck", "Shop", "Warehouse"].includes(l.type) &&
    (u.owner || u.role === "admin" || !l.assigned_to || l.assigned_to === u.id)
  );
}
async function workspace(u: Access): Promise<Workspace> {
  const [receipts, jobs, locations, items, balances, categories] =
    await Promise.all([
      rows(
        u,
        "job_expenses",
        "receipt,actor,created_at,revision,object_path",
        visibleReceipt(u),
      ),
      u.schedule
        ? rows(u, "work_orders", "id,data,customer_id,created_at")
        : [],
      u.inventory
        ? rows(u, "inventory_locations", "id,name,type,assigned_to,active")
        : [],
      u.inventory
        ? rows(
            u,
            "inventory_items",
            "id,name,sku,active,tracked,serialized,cost_cents",
          )
        : [],
      u.inventory
        ? rows(
            u,
            "inventory_stock",
            "item_id,location_id,on_hand,reserved",
            {},
            "item_id,location_id",
          )
        : [],
      rows(u, "expense_categories", "name", {}, "name"),
    ]);
  const saved: Saved[] = receipts
    .map((r) => ({
      ...r.receipt,
      actor: r.actor,
      created: r.created_at,
      revision: r.revision,
      file: !!r.object_path,
      fileCount: originalPaths(r.object_path).length,
    }))
    .sort((a, b) => b.created.localeCompare(a.created));
  const work: Work[] = jobs
    .filter((j) => !j.data.deletedAt && j.data.status !== "Cancelled")
    .map(({ id, data: d, customer_id, created_at }) => ({
      id,
      customer: customer_id,
      name: d.customerName || "Unnamed job",
      type: d.projectName || d.type || "Service",
      address: d.property || "",
      date: d.scheduledDate || created_at.slice(0, 10),
      tech: d.technician || "",
      techId: d.technicianId,
      status: d.status,
      quote: d.quoteId,
      started: d.visitProgress?.start?.at || d.startedAt,
      finished: d.visitProgress?.finish?.at || d.completedAt,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const places = locations.filter((l) => allowedLocation(u, l));
  const usable = new Set(
    places
      .filter(
        (l) =>
          u.owner ||
          u.role === "admin" ||
          (u.role === "technician" && l.assigned_to === u.id),
      )
      .map((l) => l.id),
  );
  const parts = new Map(items.map((i) => [i.id, i]));
  const output: Workspace = {
    owner: u.owner,
    jobs: work.map(({ id, name, type, address, date, status, tech }) => ({
      id,
      name,
      type,
      address,
      date,
      status,
      tech,
    })),
    receipts: saved,
    locations: places.map((l) => ({ id: l.id, type: l.type, name: l.name })),
    canUse:
      u.inventory &&
      u.schedule &&
      (u.owner || u.role === "admin" || u.role === "technician"),
    stock: balances.flatMap((b) => {
      const i = parts.get(b.item_id),
        available = (Number(b.on_hand) - Number(b.reserved)) / 1000;
      return usable.has(b.location_id) &&
        i?.active &&
        i.tracked &&
        !i.serialized &&
        available > 0
        ? [
            {
              item: i.id,
              location: b.location_id,
              name: i.name,
              sku: i.sku,
              available,
              ...(u.owner ? { unit: Number(i.cost_cents) } : {}),
            },
          ]
        : [];
    }),
    categories: Array.from(
      new Set([...baseCategories, ...categories.map((c) => String(c.name))]),
    ),
  };
  if (!u.owner) return output;
  const [bills, staff, moves, rates, settings, catalog] = await Promise.all([
    rows(u, "invoices", "id,customer_id,data"),
    rows(u, "profiles", "id,full_name"),
    rows(
      u,
      "inventory_movements",
      "id,item_id,job_id,kind,quantity_units,unit_cost_cents",
    ),
    rows(u, "expense_rates", "employee,date,rate", {}, "employee,date"),
    rows(u, "expense_job_settings", "job,revenue,manual,skip,note", {}, "job"),
    rows(u, "price_book_items", "name,sku,model,cost_cents", { active: true }),
  ]);
  const people = staff.map((p) => ({ id: p.id, name: p.full_name || "Staff" }));
  const pay = rates.map((r) => ({
    employee: r.employee,
    date: r.date,
    rate: Number(r.rate),
  }));
  const costs = costJobs(
    work,
    saved,
    bills
      .filter((b) => !b.data.deletedAt)
      .map((b) => ({
        job: b.data.workOrderId,
        quote: b.data.quoteId,
        customer: b.customer_id,
        status: b.data.status,
        amount: Math.round(Number(b.data.amount) * 100),
      })),
    moves
      .filter((m) => m.job_id && ["Job Usage", "Return"].includes(m.kind))
      .map((m) => ({
        job: m.job_id,
        name: parts.get(m.item_id)?.name || "Stock",
        qty: -Number(m.quantity_units) / 1000,
        cost: Math.round(
          (-Number(m.quantity_units) * Number(m.unit_cost_cents)) / 1000,
        ),
      })),
    pay,
    people,
    new Map(
      settings.map((s) => [
        s.job,
        { revenue: s.revenue, manual: s.manual, skip: s.skip, note: s.note },
      ]),
    ),
  );
  output.report = {
    rates: pay,
    staff: people,
    costs,
    catalog: catalog
      .filter((c) => c.sku || c.model)
      .map((c) => ({
        name: c.name,
        sku: c.sku,
        model: c.model,
        cost_cents: c.cost_cents,
      })),
  };
  return output;
}

// Preserve legacy single-object paths. For multiple pages the same private column
// holds an ordered list of server-generated paths, never caller-provided paths.
export function originalPaths(value?: string | null): string[] {
  if (!value) return [];
  if (!value.startsWith("[")) return [value];
  const paths: unknown = JSON.parse(value);
  if (!Array.isArray(paths) || !paths.every((v) => typeof v === "string"))
    throw new Error("Could not retrieve the receipt.");
  return paths;
}
async function cleanup(paths: string[]) {
  if (paths.length)
    await db()
      .storage.from(bucket)
      .remove(paths)
      .catch(() => {});
}
async function storePages(company: string, files: ReceiptFile[]) {
  const paths: string[] = [];
  try {
    for (const f of files) {
      const object = hash(company) + "/" + randomUUID() + "." + f.ext;
      const saved = await db()
        .storage.from(bucket)
        .upload(object, f.bytes, {
          contentType: f.type,
          upsert: false,
          cacheControl: "0",
        });
      if (saved.error) throw new Error("Upload failed");
      paths.push(object);
    }
    return paths;
  } catch {
    await cleanup(paths);
    throw new Error("Could not attach every original. No expense saved.");
  }
}

const saveBody = z
  .object({
    receipt: receiptInput,
    confirm: z.boolean().default(false),
    revision: z.number().int().min(0).default(0),
  })
  .strict();
const scans = new Map<string, number>();
const exclude = () =>
  Object.assign(new Error("Check access to this job or location."), {
    status: 403,
  });
async function job(u: Access, id: string) {
  if (!u.schedule) throw exclude();
  const row = await result(
    db()
      .from("work_orders")
      .select("data")
      .eq("id", id)
      .eq("company_id", u.company)
      .maybeSingle(),
  );
  if (!row || row.data.deletedAt || row.data.status === "Cancelled")
    throw exclude();
}
export function registerExpenses(app: Express) {
  const path = "/api/crm/expenses";
  app.get(
    path,
    route(async (u, _req, res) => res.json(await workspace(u))),
  );
  app.post(
    path + "/scan",
    route(async (u, req, res) => {
      const { files } = await readReceipt(req, res);
      const last = scans.get(u.id) || 0;
      if (last === Infinity) throw new Error("Another scan is in progress.");
      if (Date.now() - last < 3000)
        throw new Error("Wait before scanning again.");
      scans.set(u.id, Infinity);
      try {
        res.json(await scanExpense(files));
      } finally {
        scans.set(u.id, Date.now());
      }
    }),
  );
  app.post(
    path,
    route(async (u, req, res) => {
      const { fields, files } = await readReceipt(req, res);
      const { receipt, confirm, revision } = saveBody.parse(fields);
      if (revision && (!u.owner || files.length)) throw exclude();
      const purchase = allocate(receipt);
      const digest = receiptHash(files);
      const fingerprint = hash(JSON.stringify([purchase, digest]));
      const paths = await storePages(u.company, files);
      const object =
        paths.length > 1 ? JSON.stringify(paths) : (paths[0] ?? null);
      const { data, error } = await db().rpc("record_job_expense", {
        p_company: u.company,
        p_actor: u.id,
        p_receipt: purchase,
        p_object: object,
        p_hash: digest,
        p_request: fingerprint,
        p_confirm: confirm,
        p_revision: revision,
      });
      // Only remove our random upload on a confirmed rollback or a replay. Never delete on an ambiguous network failure.
      if (
        object &&
        (data === "replayed" ||
          error?.code === "P0001" ||
          error?.code === "23505")
      )
        await cleanup(paths);
      if (error) {
        if (error.message === "Possible duplicate purchase")
          return res.status(409).json({
            error:
              "Possible duplicate purchase. Same vendor, date and total already exist. Save only if this is a separate purchase.",
          });
        if (error.code === "23505")
          throw new Error("Duplicate receipt or vendor invoice.");
        throw new Error(error.message);
      }
      if (!["saved", "replayed"].includes(data))
        throw new Error("Could not confirm the save. Check your receipts.");
      res.json({ id: purchase.id });
    }),
  );
  app.get(
    path + "/original/:id",
    route(async (u, req, res) => {
      const id = z.string().uuid().parse(req.params.id);
      const record = await result(
        db()
          .from("job_expenses")
          .select("object_path")
          .eq("company_id", u.company)
          .eq("id", id)
          .match(visibleReceipt(u))
          .maybeSingle(),
      );
      if (!record?.object_path)
        throw new Error("This receipt has no accessible original.");
      const pages = originalPaths(record.object_path);
      const page = z.coerce
        .number()
        .int()
        .min(1)
        .max(pages.length)
        .parse(req.query.page ?? 1);
      const object = pages[page - 1];
      if (!object.startsWith(hash(u.company) + "/")) throw exclude();
      const suffix = pages.length > 1 ? "-page-" + page : "";
      const link = await db()
        .storage.from(bucket)
        .createSignedUrl(object, 120, {
          download: "receipt-" + id + suffix + "." + object.split(".").pop(),
        });
      if (link.error) throw new Error("Could not retrieve the receipt.");
      res.json({ url: link.data.signedUrl });
    }),
  );
  app.post(
    path + "/use",
    route(async (u, req, res) => {
      const v = z
        .object({
          id: z.string().uuid(),
          location: z.string().uuid(),
          item: z.string().uuid(),
          job: z.string().min(1),
          units: z.number().int().positive().max(1_000_000_000),
        })
        .parse(req.body);
      if (!u.inventory) throw exclude();
      await job(u, v.job);
      const loc = await result(
        db()
          .from("inventory_locations")
          .select("active,assigned_to,type")
          .eq("company_id", u.company)
          .eq("id", v.location)
          .maybeSingle(),
      );
      if (!loc || !allowedLocation(u, loc)) throw exclude();
      const id = await result(
        db().rpc("inventory_post", {
          p_company: u.company,
          p_actor: u.id,
          p_key: v.id,
          p_payload: {
            lines: [
              {
                item_id: v.item,
                location_id: v.location,
                job_id: v.job,
                kind: "Job Usage",
                quantity_units: -v.units,
                notes: "Issued to job from Expenses",
              },
            ],
          },
        }),
      );
      res.json({ id });
    }),
  );
  app.post(
    path + "/categories",
    route(async (u, req, res) => {
      const name = z.string().trim().min(1).max(60).parse(req.body.name);
      await result(
        db().from("expense_categories").upsert({ company_id: u.company, name }),
      );
      res.json({ name });
    }, true),
  );
  app.post(
    path + "/rates",
    route(async (u, req, res) => {
      const v = z
        .object({
          employee: z.string().uuid(),
          rate: cents,
          date: z.iso.date(),
        })
        .parse(req.body);
      await result(
        db()
          .from("profiles")
          .select("id")
          .eq("id", v.employee)
          .eq("company_id", u.company)
          .single(),
      );
      await result(
        db()
          .from("expense_rates")
          .upsert({ ...v, company_id: u.company }),
      );
      res.json({ ok: true });
    }, true),
  );
  app.post(
    path + "/costs",
    route(async (u, req, res) => {
      const v = z
        .object({
          job: z.string().min(1),
          revenue: cents.nullable(),
          manual: cents,
          skip: z.boolean(),
          note: z.string().trim().max(500),
        })
        .parse(req.body);
      await job(u, v.job);
      await result(
        db()
          .from("expense_job_settings")
          .upsert({ ...v, company_id: u.company }),
      );
      res.json({ ok: true });
    }, true),
  );
}
