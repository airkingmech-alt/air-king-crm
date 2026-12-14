import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  allocate,
  receiptInput,
  costJobs,
  priorPurchases,
  partKey,
  type Saved,
  type Work,
  type Bill,
} from "../shared/expenses";
import { original, scanExpense } from "../server/crm/expense-scan";
import { registerExpenses } from "../server/crm/expenses";

const id = "aab94689-a421-4bf3-917a-d219afc90013";
const line = {
  description: "Filter",
  part: "A-01",
  qty: 1,
  unit: 100,
  category: "Parts",
  dest: "job:A",
};
const purchase = {
  id,
  vendor: "Supply",
  reference: "0012",
  date: "2026-12-12",
  tax: 10,
  discount: 3,
  note: "",
  total: 307,
  lines: [line, { ...line, dest: "stock:" + id }, { ...line, dest: "job:B" }],
};
const saved: Saved = {
  ...allocate(purchase),
  actor: id,
  created: "2026-12-12",
  file: true,
  revision: 1,
};
test("line allocations balance to the penny with mixed destinations, tax, discounts and partial quantities", () => {
  assert.deepEqual(
    saved.lines.map((l) => l.amount),
    [102, 103, 102],
  );
  assert.equal(
    allocate({ ...purchase, total: 57, lines: [{ ...line, qty: 0.5 }] })
      .lines[0].amount,
    57,
  );
  assert.throws(() => allocate({ ...purchase, total: 308 }));
  assert.throws(() =>
    receiptInput.parse({ ...purchase, lines: [{ ...line, qty: -1 }] }),
  );
  assert.throws(() =>
    receiptInput.parse({ ...purchase, lines: [{ ...line, unit: 1.9 }] }),
  );
});
const job: Work = {
  id: "A",
  customer: "customer",
  name: "Customer",
  type: "Service",
  status: "Completed",
  address: "",
  date: "2026-12-12",
  tech: "Tech",
  techId: id,
  started: "2026-12-12T15:00Z",
  finished: "2026-12-12T16:30Z",
  quote: "Q",
};
const bill: Bill = {
  job: "A",
  status: "Paid",
  amount: 100000,
  customer: "customer",
};
const rates = [
  { employee: id, date: "2026-12-01", rate: 2500 },
  { employee: id, date: "2026-12-15", rate: 3000 },
];
test("issued totals, effective labor rate, direct costs and issued stock are counted exactly once", () => {
  const [a, b] = costJobs(
    [job, { ...job, id: "B" }],
    [saved],
    [
      bill,
      { ...bill, job: "", quote: "Q" },
      { ...bill, status: "Draft" },
      { ...bill, status: "Void" },
      { ...bill, customer: "other" },
    ],
    [{ job: "A", name: "Filter", qty: 1, cost: 103 }],
    rates,
    [],
    new Map(),
  );
  assert.equal(a.revenue, 100000);
  assert.equal(a.auto, 3750);
  assert.equal(a.direct, 102);
  assert.equal(a.stock, 103);
  assert.equal(a.profit, 96045);
  assert.equal(b.profit, null);
});
test("missing timer blocks margin until manual labor is confirmed, revenue override replaces linked total", () => {
  const j = { ...job, started: undefined };
  assert.equal(
    costJobs([j], [], [bill], [], rates, [], new Map())[0].margin,
    null,
  );
  const c = costJobs(
    [j],
    [],
    [{ ...bill, job: undefined, quote: "Q" }],
    [],
    rates,
    [],
    new Map([
      ["A", { skip: true, manual: 50000, revenue: 200000, note: "crew" }],
    ]),
  )[0];
  assert.equal(c.billed, 100000);
  assert.equal(c.profit, 150000);
  assert.equal(c.margin, 75);
});
test("part history compares suppliers by normalized SKU, ordered by purchase date", () => {
  const h = priorPurchases([
    {
      ...saved,
      vendor: "Other",
      date: "2026-12-10",
      lines: [{ ...saved.lines[0], part: " a-01 " }],
    },
    saved,
  ]);
  assert.equal(h.size, 1);
  assert.equal(h.get(partKey(line))?.at(-1)?.vendor, "Other");
});
const image =
  "data:image/jpeg;base64," +
  Buffer.from([255, 216, 255, 0, 3]).toString("base64");
test("scan returns editable structured fields only, preserves identifiers and rejects incomplete AI output", async () => {
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "stub";
  try {
    assert.throws(() => original("data:image/png;base64,AAAA"));
    const doc = { ...purchase, lines: [line] };
    const scan = await scanExpense(image, async (_, opts) => {
      const body = JSON.parse(String(opts?.body));
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      return Response.json({
        status: "completed",
        output: [
          { content: [{ type: "output_text", text: JSON.stringify(doc) }] },
        ],
      });
    });
    assert.equal(scan.reference, "0012");
    assert.equal(scan.lines[0].part, "A-01");
    assert.ok(!("dest" in scan.lines[0]));
    await assert.rejects(
      scanExpense(image, async () => Response.json({ status: "incomplete" })),
      /Scan incomplete/,
    );
  } finally {
    if (prior) process.env.OPENAI_API_KEY = prior;
    else delete process.env.OPENAI_API_KEY;
  }
});
process.env.SUPABASE_URL = "https://expense-test.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture";
const native = globalThis.fetch;
let role = "technician",
  permissions: Record<string, boolean> = {},
  base = "",
  server: ReturnType<express.Express["listen"]>;
const app = express();
app.use(express.json());
registerExpenses(app);
before(async () => {
  globalThis.fetch = async (input: any) => {
    const url = new URL(input.url || String(input));
    assert.equal(url.hostname, "expense-test.invalid");
    if (url.pathname === "/auth/v1/user") return Response.json({ id });
    if (url.pathname.endsWith("/profiles"))
      return Response.json({ id, company_id: "team", role, permissions });
    assert.equal(url.searchParams.get("company_id"), "eq.team");
    if (url.pathname.endsWith("/job_expenses")) {
      assert.equal(url.searchParams.get("actor"), "eq." + id);
      return Response.json([]);
    }
    if (url.pathname.endsWith("/inventory_items"))
      return Response.json([
        { id, active: true, tracked: true, cost_cents: 50505 },
      ]);
    if (url.pathname.endsWith("/inventory_locations"))
      return Response.json([
        { id, assigned_to: id, active: true, type: "Service Truck" },
      ]);
    if (url.pathname.endsWith("/inventory_stock"))
      return Response.json([
        { item_id: id, location_id: id, on_hand: 3000, reserved: 1000 },
      ]);
    assert.ok(
      ["work_orders", "expense_categories"].includes(
        url.pathname.split("/").pop()!,
      ),
    );
    return Response.json([]);
  };
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  base =
    "http://127.0.0.1:" + (server.address() as any).port + "/api/crm/expenses";
});
after(() => {
  globalThis.fetch = native;
  server.close();
});
test("server limits staff to personal receipts and available quantities, owner settings require owner role", async () => {
  const headers = { Authorization: "Bearer stub" };
  assert.equal((await native(base)).status, 401);
  const response = await native(base, { headers });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.report, undefined);
  assert.equal(data.stock[0].available, 2);
  assert.equal(data.stock[0].unit, undefined);
  for (role of ["admin", "technician", "dispatcher"])
    for (const endpoint of ["rates", "costs", "categories"])
      assert.equal(
        (await native(base + "/" + endpoint, { method: "POST", headers }))
          .status,
        403,
      );
  permissions = { expenses: false };
  assert.equal((await native(base, { headers })).status, 403);
});
