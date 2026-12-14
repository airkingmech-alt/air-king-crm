import { z } from "zod";
import { consistentUnit, extended, type UnitCost } from "./unit-prices";
export { extended };

const name = z.string().trim().min(1).max(180);
export const cents = z.number().int().min(0).max(1_000_000_000);
export const destination = z
  .string()
  .regex(/^(general|unassigned|job:.{1,200}|stock:[0-9a-f-]{36})$/);
export const lineInput = z
  .object({
    description: name,
    part: z.string().trim().max(100),
    qty: z
      .number()
      .positive()
      .max(1000000)
      .refine((q) => Math.abs(q * 1000 - Math.round(q * 1000)) < 0.000001),
    unit: cents,
    unitPrice: z.string().optional(),
    splitId: z.string().uuid().optional(),
    category: name,
    dest: destination,
  })
  .strict()
  .refine(consistentUnit, "Check unit cost.");
export const receiptInput = z
  .object({
    id: z.string().uuid(),
    vendor: name,
    reference: z.string().trim().max(100),
    date: z.iso.date(),
    note: z.string().trim().max(1000),
    tax: cents,
    discount: cents,
    total: cents.positive(),
    lines: z.array(lineInput).min(1).max(200),
  })
  .strict();
export type Line = z.infer<typeof lineInput>;
export type Purchase = z.infer<typeof receiptInput>;
export type Saved = Omit<Purchase, "lines"> & {
  lines: (Line & { amount: number })[];
  actor: string;
  created: string;
  file: boolean;
  fileCount?: number;
  revision: number;
};
export type Job = {
  id: string;
  name: string;
  address: string;
  type: string;
  date: string;
  status: string;
  tech: string;
};
export type Staff = { id: string; name: string };
export type Location = { id: string; name: string; type: string };
// Weighted landed value for inventory with fractional supplier prices.
// Quantities here use the inventory ledger's thousandths of a unit.
export type StockValue = { units: number; cents: number };
export function stockShare(value: StockValue, units: number) {
  if (
    !Number.isSafeInteger(units) ||
    !Number.isSafeInteger(value.units) ||
    !Number.isSafeInteger(value.cents) ||
    value.units <= 0
  )
    return NaN;
  const n = BigInt(value.units);
  const amount = BigInt(value.cents) * BigInt(Math.abs(units));
  return Math.sign(units) * Number((amount + n / BigInt(2)) / n);
}
export type Balance = {
  item: string;
  location: string;
  name: string;
  sku: string;
  available: number;
  unit?: number;
  value?: StockValue;
};
export type BookPart = {
  name: string;
  sku: string | null;
  model: string | null;
  cost_cents: number;
};
export type CostSetting = {
  revenue: number | null;
  manual: number;
  skip: boolean;
  note: string;
};
export const defaultCost: CostSetting = {
  revenue: null,
  manual: 0,
  skip: false,
  note: "",
};
export type JobCost = {
  job: Job;
  overridden: boolean;
  revenue: number | null;
  billed: number | null;
  manual: number;
  auto: number | null;
  skip: boolean;
  minutes: number | null;
  rate: number | null;
  techId: string | null;
  stock: number;
  direct: number;
  cost: number;
  profit: number | null;
  margin: number | null;
  note: string;
  missingLabor: boolean;
  usage: { name: string; qty: number; cost: number }[];
};
export type Rate = { employee: string; date: string; rate: number };
export type Report = {
  rates: Rate[];
  staff: Staff[];
  costs: JobCost[];
  catalog: BookPart[];
};
export type Workspace = {
  owner: boolean;
  jobs: Job[];
  receipts: Saved[];
  locations: Location[];
  stock: Balance[];
  categories: string[];
  canUse: boolean;
  report?: Report;
};
export const baseCategories = [
  "Materials",
  "Equipment",
  "Supplies",
  "Tools",
  "Fuel",
  "Freight",
  "Subcontractor",
  "Other",
];
export const localDay = (date = new Date()) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function money(value: number) {
  return (value / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}
export const normalize = (s: string) =>
  s.trim().toUpperCase().replace(/\s+/g, " ");
export const partKey = (l: Pick<Line, "part" | "description">) =>
  l.part.trim()
    ? "sku:" + normalize(l.part)
    : "name:" + normalize(l.description);

// A split changes where a printed line goes. Keep any fractional penny
// with that line, even when it is divided among several jobs or trucks.
export function lineAmounts(lines: Line[]) {
  const splitTotals = new Map<string, { units: number; cents: number }>();
  return lines.map((line) => {
    if (!line.splitId || !line.unitPrice) return extended(line);
    const key = JSON.stringify([line.splitId, partKey(line), line.unitPrice]);
    const prior = splitTotals.get(key) ?? { units: 0, cents: 0 };
    const units = prior.units + Math.round(line.qty * 1000);
    const cents = extended({ ...line, qty: units / 1000 });
    splitTotals.set(key, { units, cents });
    return cents - prior.cents;
  });
}

// Round cumulative shares, not each share independently. The last cent stays on the receipt.
export function allocate(p: Purchase) {
  const amounts = lineAmounts(p.lines);
  const subtotal = amounts.reduce((a, b) => a + b, 0);
  if (
    !Number.isSafeInteger(subtotal) ||
    subtotal <= 0 ||
    subtotal > 2_000_000_000 ||
    p.discount > subtotal ||
    subtotal + p.tax - p.discount !== p.total
  )
    throw new Error(
      "Items plus tax minus discount must equal the receipt total.",
    );
  let cumulative = 0,
    previous = 0;
  const lines = p.lines.map((line, i) => {
    cumulative += amounts[i];
    const through = Number(
      (BigInt(cumulative) * BigInt(p.total) * BigInt(2) + BigInt(subtotal)) /
        (BigInt(2) * BigInt(subtotal)),
    );
    const amount = through - previous;
    previous = through;
    return { ...line, amount };
  });
  return { ...p, lines };
}
export function priorPurchases(receipts: Saved[]) {
  const groups = new Map<
    string,
    ({
      vendor: string;
      date: string;
      created: string;
      description: string;
      part: string;
      qty: number;
      id: string;
    } & UnitCost)[]
  >();
  for (const r of receipts)
    for (const l of r.lines) {
      const k = partKey(l);
      const list = groups.get(k) ?? [];
      list.push({
        vendor: r.vendor,
        date: r.date,
        created: r.created,
        description: l.description,
        part: l.part,
        unit: l.unit,
        unitPrice: l.unitPrice,
        qty: l.qty,
        id: r.id,
      });
      groups.set(k, list);
    }
  for (const list of Array.from(groups.values()))
    list.sort(
      (a, b) =>
        b.date.localeCompare(a.date) || b.created.localeCompare(a.created),
    );
  return groups;
}
export type Work = Job & {
  techId?: string;
  started?: string;
  finished?: string;
  quote?: string;
  customer: string;
};
export type Bill = {
  job?: string;
  quote?: string;
  customer: string;
  amount: number;
  status: string;
};
export type Usage = { job: string; name: string; qty: number; cost: number };
export function costJobs(
  jobs: Work[],
  receipts: Saved[],
  bills: Bill[],
  usage: Usage[],
  rates: Rate[],
  staff: Staff[],
  settings: Map<string, CostSetting>,
) {
  const billed = new Map<string, number>(),
    direct = new Map<string, number>();
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const byQuote = new Map<string, Work | null>();
  for (const j of jobs)
    if (j.quote) byQuote.set(j.quote, byQuote.has(j.quote) ? null : j);
  for (const b of bills) {
    if (
      !["Sent", "Paid", "Partial", "Overdue"].includes(b.status) ||
      !Number.isSafeInteger(b.amount)
    )
      continue;
    const j = b.job ? byId.get(b.job) : b.quote ? byQuote.get(b.quote) : null;
    if (j && j.customer === b.customer)
      billed.set(j.id, (billed.get(j.id) ?? 0) + b.amount);
  }
  for (const r of receipts)
    for (const l of r.lines)
      if (l.dest.startsWith("job:")) {
        const id = l.dest.slice(4);
        direct.set(id, (direct.get(id) ?? 0) + l.amount);
      }
  const sorted = [...rates].sort((a, b) => b.date.localeCompare(a.date));
  const byJob = new Map<string, Usage[]>();
  for (const u of usage) {
    const arr = byJob.get(u.job) ?? [];
    arr.push(u);
    byJob.set(u.job, arr);
  }
  return jobs.map((j): JobCost => {
    const {
      revenue: override,
      manual,
      skip,
      note,
    } = settings.get(j.id) ?? defaultCost;
    const revenue = override ?? billed.get(j.id) ?? null;
    const matches = staff.filter(
      (s) => j.tech && normalize(s.name) === normalize(j.tech),
    );
    const techId = j.techId || (matches.length === 1 ? matches[0].id : null);
    const start = Date.parse(j.started || ""),
      end = Date.parse(j.finished || "");
    const minutes =
      Number.isFinite(start) && end > start ? (end - start) / 60000 : null;
    const day = Number.isFinite(start) ? localDay(new Date(start)) : j.date;
    const rate =
      sorted.find((r) => r.employee === techId && r.date <= day)?.rate ?? null;
    const auto =
      minutes !== null && rate !== null
        ? Math.round((rate * minutes) / 60)
        : null;
    const moves = byJob.get(j.id) ?? [],
      stock = moves.reduce((n, m) => n + m.cost, 0);
    const cost =
      (direct.get(j.id) ?? 0) + stock + manual + (skip ? 0 : (auto ?? 0));
    const missingLabor = !skip && auto === null;
    const profit = revenue === null || missingLabor ? null : revenue - cost;
    return {
      job: j,
      overridden: override !== null,
      billed: billed.get(j.id) ?? null,
      revenue,
      manual,
      skip,
      auto,
      minutes,
      rate,
      techId,
      stock,
      usage: moves,
      direct: direct.get(j.id) ?? 0,
      cost,
      profit,
      margin: revenue && profit !== null ? (profit / revenue) * 100 : null,
      note,
      missingLabor,
    };
  });
}

// Keep the originals intact and bound both the upload and the combined AI request.
export const maxReceiptPhotos = 8;
export const maxReceiptBytes = 24 * 1024 * 1024;
export function checkReceiptFiles(files: { type: string; size: number }[]) {
  if (!files.length || files.length > maxReceiptPhotos)
    throw new Error("Choose up to 8 photos of one ticket.");
  if (files.length > 1 && files.some((f) => f.type === "application/pdf"))
    throw new Error("Choose one PDF by itself or photos of a single ticket.");
  if (
    files.some(
      (f) =>
        !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(
          f.type,
        ) ||
        f.size < 1 ||
        f.size > 10485760,
    )
  )
    throw new Error(
      "Choose JPEG, PNG or WebP photos or one PDF, up to 10 MB each.",
    );
  if (files.reduce((n, f) => n + f.size, 0) > maxReceiptBytes)
    throw new Error(
      "Choose smaller photos. One ticket can contain up to 24 MB total.",
    );
}
