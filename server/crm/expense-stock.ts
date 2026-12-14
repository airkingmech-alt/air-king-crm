import { createHash } from "node:crypto";
import {
  stockShare,
  type Saved,
  type StockValue,
  type Usage,
} from "../../shared/expenses";
import type { Row } from "./core";

// record_job_expense preserves each landed line total on the receipt, while
// its inventory movement has only rounded cents per unit. Use the former for
// weighted job costs. Unrelated inventory retains its posted cost snapshots.
export function stockForJobs(
  receipts: Saved[],
  moves: Row[],
  items: Map<string, Row>,
) {
  const purchases = new Map<string, Saved["lines"]>();
  const key = (
    id: string,
    sku: string,
    location: string,
    units: number,
    price: number,
  ) => JSON.stringify([id, sku, location, units, price]);
  for (const r of receipts) {
    for (const line of r.lines) {
      if (!line.dest.startsWith("stock:")) continue;
      // Match the SKU generated in record_job_expense for a part without a number.
      const sku =
        line.part.trim().toUpperCase() ||
        "EXP-" +
          createHash("md5")
            .update(line.description.trim().toUpperCase())
            .digest("hex")
            .toUpperCase();
      const units = Math.round(line.qty * 1000);
      const k = key(
        r.id,
        sku,
        line.dest.slice(6),
        units,
        Math.round((line.amount * 1000) / units),
      );
      const group = purchases.get(k) ?? [];
      group.push(line);
      purchases.set(k, group);
    }
  }
  const values = new Map<string, StockValue>();
  const quantity = new Map<string, number>();
  const prices = new Map<string, number>();
  const usage: Usage[] = [];
  // A return against a job reverses the actual cents charged to that job,
  // including when the initial issue emptied the truck.
  const issued = new Map<string, StockValue>();
  // The query orders movements chronologically. Inventory uses a company-wide
  // average per SKU, so moving parts between trucks doesn't change that average.
  for (const m of moves) {
    if (/transfer/i.test(m.kind)) continue;
    const id = m.item_id;
    const item = items.get(id);
    const delta = Number(m.quantity_units);
    const price = Number(m.unit_cost_cents);
    const before = quantity.get(id) ?? 0;
    const after = before + delta;
    quantity.set(id, after);
    let pool = values.get(id);
    const receipt =
      m.kind === "Receipt" && m.notes?.startsWith("Expense ")
        ? purchases
            .get(
              key(
                m.notes.slice(8),
                item?.sku?.trim().toUpperCase(),
                m.location_id,
                delta,
                price,
              ),
            )
            ?.pop()
        : undefined;
    // Start at the existing weighted cost, without changing earlier jobs.
    if (!pool && receipt?.unitPrice && before >= 0) {
      pool = {
        units: before,
        cents: Math.round((before * (prices.get(id) ?? price)) / 1000),
      };
    }
    const jobKey = JSON.stringify([id, m.job_id]);
    const charged = issued.get(jobKey);
    const returning =
      m.kind === "Return" && delta > 0 && charged && delta <= charged.units;
    if (!pool && returning && before >= 0)
      pool = { units: before, cents: Math.round((before * price) / 1000) };
    let amount = Math.round((-delta * price) / 1000);
    if (pool && after >= 0) {
      if (returning && charged) amount = -stockShare(charged, delta);
      else if (delta > 0 && m.kind === "Receipt")
        amount = -(receipt?.amount ?? Math.round((delta * price) / 1000));
      else if (pool.units > 0) amount = stockShare(pool, -delta);
      // Retain any rounding remainder on hand until the last units leave.
      if (after > 0)
        values.set(id, { units: after, cents: pool.cents - amount });
      else values.delete(id);
    } else if (after < 0) values.delete(id);
    if (m.kind === "Receipt" && after > 0) {
      const prior = before * (prices.get(id) ?? price);
      prices.set(
        id,
        Math.round(
          (prior + (receipt ? receipt.amount * 1000 : delta * price)) / after,
        ),
      );
    } else prices.set(id, price);
    if (m.job_id && ["Job Usage", "Return"].includes(m.kind)) {
      if ((pool || charged) && (delta < 0 || returning)) {
        const units = (charged?.units ?? 0) - delta;
        if (units > 0)
          issued.set(jobKey, { units, cents: (charged?.cents ?? 0) + amount });
        else issued.delete(jobKey);
      }
      usage.push({
        job: m.job_id,
        name: item?.name || "Stock",
        qty: -delta / 1000,
        cost: amount,
      });
    }
  }
  return { usage, values };
}
