import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  allocate,
  costJobs,
  extended,
  partKey,
  priorPurchases,
  receiptInput,
  type Saved,
} from "../shared/expenses";
import {
  compareUnits,
  parseUnitCost,
  unitIncrease,
  unitMoney,
} from "../shared/unit-prices";
import { scanExpense } from "../server/crm/expense-scan";
import { stockForJobs } from "../server/crm/expense-stock";

const line = {
  description: "Fitting",
  part: "MX",
  qty: 100,
  category: "Parts",
  dest: "job:J",
  ...parseUnitCost("0.123450"),
};
const input = {
  id: randomUUID(),
  date: "2026-12-13",
  vendor: "Supply",
  note: "",
  reference: "001",
  total: 1235,
  tax: 0,
  discount: 0,
  lines: [line],
};
const receipt: Saved = {
  ...allocate(receiptInput.parse(input)),
  actor: "owner",
  created: input.date,
  file: false,
  revision: 1,
};

test("manufacturer prices survive serialization, history, direct job costs and old receipts", () => {
  const copy = receiptInput.parse(JSON.parse(JSON.stringify(input)));
  assert.equal(copy.lines[0].unitPrice, "0.123450");
  assert.equal(
    unitMoney(priorPurchases([receipt]).get(partKey(line))![0]),
    "$0.123450",
  );
  assert.equal(allocate(copy).lines[0].amount, 1235);
  const [cost] = costJobs(
    [
      {
        id: "J",
        customer: "1",
        name: "Sample",
        address: "",
        date: input.date,
        status: "Completed",
        type: "Install",
        tech: "",
      },
    ],
    [receipt],
    [],
    [],
    [],
    [],
    new Map(),
  );
  assert.equal(cost.direct, 1235);
  assert.deepEqual(parseUnitCost("12.34"), { unit: 1234 });
  assert.equal(extended({ unit: 1234, qty: 0.5 }), 617);
  assert.equal(unitMoney({ unit: 123456 }), "$1,234.56");
});

test("line math rounds half up only after multiplication and supports long exact prices", () => {
  for (const [text, qty, expected] of [
    [".004567", 1000, 457],
    ["1.005", 1, 101],
    [".12345", 100, 1235],
    ["0.00005", 100, 1],
    ["0.005", 2, 1],
    ["1.1111", 1.125, 125],
    ["0.004" + "9".repeat(500), 1, 0],
    ["9.99999999999999999999", 1.25, 1250],
    ["000010.00", 0.001, 1],
  ] as const)
    assert.equal(extended({ ...parseUnitCost(text), qty }), expected, text);
  const long = "0.123" + "0".repeat(500) + "1";
  assert.equal(unitMoney(parseUnitCost(long)), "$" + long);
  assert.equal(
    unitIncrease(parseUnitCost(long), parseUnitCost("0.123")),
    "$0." + "0".repeat(503) + "1",
  );
});

test("exact comparisons and markup work within one cent and across dollar boundaries", () => {
  assert.equal(compareUnits(parseUnitCost("0.12000"), { unit: 12 }), 0);
  assert.ok(compareUnits({ unit: 1000 }, parseUnitCost("9.999")) > 0);
  assert.equal(
    unitIncrease(parseUnitCost("0.1204"), parseUnitCost(".1199")),
    "$0.0005",
  );
  assert.equal(unitIncrease(parseUnitCost("1.003"), { unit: 101 }), "");
  assert.equal(extended({ ...parseUnitCost("0.1249"), qty: 1.25 }), 16);
});

test("invalid decimals, forged unit pairs, invalid quantities and unbalanced receipts are rejected", () => {
  for (const v of ["", ".", "-1", "NaN", "1.2.3", "3e3", "10000000.00001"])
    assert.ok(Number.isNaN(parseUnitCost(v).unit));
  assert.ok(Number.isNaN(extended({ unit: 2, qty: NaN })));
  assert.ok(Number.isNaN(extended({ unit: NaN, qty: 1 })));
  for (const edit of [
    { unit: 11 },
    { unitPrice: "12xyz" },
    { unitPrice: "-0.12" },
    { qty: 0.0001 },
  ])
    assert.equal(
      receiptInput.safeParse({ ...input, lines: [{ ...line, ...edit }] })
        .success,
      false,
    );
  assert.throws(() => allocate({ ...input, total: 1200 }), /must equal/);
});

test("scanner requests decimal text and keeps all printed digits", async () => {
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "mock";
  try {
    const photo =
      "data:image/jpeg;base64," +
      Buffer.from([255, 216, 255, 0, 3]).toString("base64");
    const doc = {
      ...input,
      total: 12.35,
      lines: [{ ...line, unit: "0.12345000000000001" }],
    };
    const result = await scanExpense(photo, async (_, opts) => {
      const req = JSON.parse(String(opts?.body));
      assert.deepEqual(
        req.text.format.schema.properties.lines.items.properties.unit.type,
        ["string", "null"],
      );
      return Response.json({
        status: "completed",
        output: [
          { content: [{ type: "output_text", text: JSON.stringify(doc) }] },
        ],
      });
    });
    assert.equal(result.lines[0].unit, doc.lines[0].unit);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prior;
  }
});

const location = randomUUID();
const truck = {
  ...receipt,
  lines: [{ ...receipt.lines[0], dest: "stock:" + location }],
};
const items = new Map([["x", { sku: "MX", name: "Fitting" }]]);
const receive = {
  kind: "Receipt",
  item_id: "x",
  location_id: location,
  quantity_units: 100000,
  unit_cost_cents: 12,
  notes: "Expense " + truck.id,
};
const use = {
  kind: "Job Usage",
  item_id: "x",
  job_id: "J",
  quantity_units: -100000,
  unit_cost_cents: 12,
};

test("truck issues, transfers and returns preserve the receipt's landed value", () => {
  const moves = [
    receive,
    { ...use, kind: "Transfer Out" },
    { ...use, kind: "Transfer In", quantity_units: 100000 },
    { ...use, quantity_units: -50000 },
    { ...use, quantity_units: -50000 },
  ];
  const { usage, values } = stockForJobs([truck], moves, items);
  assert.deepEqual(
    usage.map((u) => u.cost),
    [618, 617],
  );
  assert.equal(values.size, 0);
  const returned = stockForJobs(
    [truck],
    [...moves, { ...use, kind: "Return", quantity_units: 100000 }],
    items,
  );
  assert.equal(returned.usage.at(-1)?.cost, -1235);
  assert.deepEqual(returned.values.get("x"), { units: 100000, cents: 1235 });
  assert.equal(stockForJobs([], [use], items).usage[0].cost, 1200);
});

test("weighted stock includes prior units, receipt tax and discounts and excludes unrelated purchases", () => {
  const existing = {
    ...receive,
    kind: "Opening",
    unit_cost_cents: 20,
    notes: "Initial",
  };
  const taxed = {
    ...truck,
    tax: 101,
    discount: 1,
    total: 1335,
    lines: [{ ...truck.lines[0], amount: 1335 }],
  };
  const moves = [
    existing,
    { ...receive, unit_cost_cents: 13 },
    { ...use, unit_cost_cents: 17 },
  ];
  const { usage, values } = stockForJobs([taxed], moves, items);
  assert.equal(usage[0].cost, 1668);
  assert.deepEqual(values.get("x"), { units: 100000, cents: 1667 });
  assert.equal(
    stockForJobs([taxed], moves, new Map([["x", { sku: "OTHER" }]])).usage[0]
      .cost,
    1700,
  );
});

test("splitting a printed line across a job and truck keeps its total and does not combine separate printed rows", () => {
  const unit = {
    ...line,
    ...parseUnitCost("1.005"),
    qty: 1,
    splitId: randomUUID(),
  };
  const mix = {
    ...input,
    lines: [unit, { ...unit, dest: "stock:" + location }],
    total: 201,
  };
  const saved = allocate(receiptInput.parse(mix));
  assert.deepEqual(
    saved.lines.map((l) => l.amount),
    [101, 100],
  );
  const separate = allocate({
    ...mix,
    total: 202,
    lines: [unit, { ...unit, splitId: randomUUID() }],
  });
  assert.deepEqual(
    separate.lines.map((l) => l.amount),
    [101, 101],
  );
});
