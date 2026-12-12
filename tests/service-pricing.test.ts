import test from "node:test";
import assert from "node:assert/strict";
import {
  matches,
  starters,
  estimate,
  billLines,
} from "../shared/service-pricing";
import { prepareInvoiceLines } from "../shared/invoice-workflow";
import { repairIndices } from "../server/crm/repair-matches";
test("multi-repair notes, synonyms and burner work", () => {
  assert.deepEqual(
    matches("Changed capacitor and cleaned condenser coil.", starters).map(
      (r) => r.name,
    ),
    ["Capacitor replacement", "Condenser coil cleaning"],
  );
  assert.equal(
    matches("changed burners", starters)[0].description,
    "Replaced furnace burners.",
  );
  assert.equal(matches("cleaned burners", starters)[0].name, "Burner cleaning");
  assert.deepEqual(matches("did not replace capacitor", starters), []);
  assert.equal(new Set(starters.map((r) => r.key)).size, starters.length);
});
test("parts margin, regular and overtime, no price floor", () => {
  assert.equal(estimate(80, 1.5, 99, 20), 248.5);
  assert.equal(estimate(80, 1.5, 189, 20), 383.5);
  assert.equal(estimate(0, 0.25, 99, 20), 24.75);
});
test("only eligible repairs discounted once, totals and customer fields", () => {
  const lines = [
    { description: "Fix", unitPrice: "199.99", quantity: "1", repair: true },
    { description: "Service call", unitPrice: "99", quantity: "1" },
  ];
  for (const [rate, total] of [
    [0, 298.99],
    [5, 288.99],
    [10, 278.99],
    [15, 268.99],
  ]) {
    const result = prepareInvoiceLines(billLines(lines, rate));
    assert.equal(result.amount, total);
    assert.equal(result.items[1].amount, 99);
    assert.deepEqual(Object.keys(result.items[0]), ["description", "amount"]);
  }
  assert.equal(lines[0].unitPrice, "199.99");
});
test("AI can only suggest catalog indices and cannot set prices", async () => {
  const data = { note: "replaced capacitor", repairs: ["Capacitor"] };
  const mock = (indices: number[]) => async () =>
    Response.json({
      status: "completed",
      output: [
        {
          role: "assistant",
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify({ indices }) }],
        },
      ],
    });
  assert.deepEqual(await repairIndices(data, mock([0, 0])), [0]);
  await assert.rejects(repairIndices(data, mock([1])));
  await assert.rejects(
    repairIndices(data, async () => new Response(null, { status: 429 })),
  );
});

import {
  refrigerantCode,
  refrigerantTotal,
  refrigerants,
} from "../shared/service-pricing";
test("refrigerant codes normalize without duplicating defaults", () => {
  for (const code of refrigerants)
    assert.equal(refrigerantCode(code.slice(2).toLowerCase()), code);
  assert.equal(refrigerantCode(" r 407a "), "R-407A");
  assert.equal(refrigerantCode("  "), "");
});
test("fractional refrigerant and edited rate appear on the final line", () => {
  for (const [lb, price] of [
    ["2.5", "85"],
    ["0.125", "99.99"],
    [".5", "120.00"],
  ]) {
    const line = {
      description: "R-410A refrigerant",
      quantity: lb,
      unitPrice: price,
      perPound: true,
    };
    const invoice = prepareInvoiceLines(billLines([line], 15));
    assert.equal(invoice.amount, refrigerantTotal(lb, price));
    assert.equal(
      invoice.items[0].description,
      "R-410A refrigerant · " +
        lb +
        " lb @ $" +
        Number(price).toFixed(2) +
        "/lb",
    );
  }
  assert.equal(refrigerantTotal("2.5", "85"), 212.5);
  for (const [lb, price] of [
    ["", "100"],
    ["1", ""],
    ["-1", "20"],
    [".0001", "3"],
    ["1", "50.999"],
  ])
    assert.equal(refrigerantTotal(lb, price), null);
});
