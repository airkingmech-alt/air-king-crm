// Receipts historically stored unit in whole cents. Keep that field for compatibility.
// When a supplier prints extra decimals, unitPrice holds the exact USD text.
export type UnitCost = { unit: number; unitPrice?: string };

export function parseUnitCost(input: string): UnitCost {
  const text = input.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return { unit: NaN };
  const [integer, fraction = ""] = text.split(".");
  const whole = Number(integer);
  if (whole > 10_000_000 || (whole === 10_000_000 && /[1-9]/.test(fraction)))
    return { unit: NaN };
  const unit =
    whole * 100 +
    Number(fraction.slice(0, 2).padEnd(2, "0")) +
    (fraction[2] >= "5" ? 1 : 0);
  return fraction.length > 2
    ? { unit, unitPrice: whole + "." + fraction }
    : { unit };
}

export function consistentUnit(cost: UnitCost) {
  if (cost.unitPrice === undefined) return true;
  const parsed = parseUnitCost(cost.unitPrice);
  return parsed.unit === cost.unit && parsed.unitPrice === cost.unitPrice;
}

function decimal(cost: UnitCost) {
  return cost.unitPrice ?? (cost.unit / 100).toFixed(2);
}

export function unitMoney(cost: UnitCost) {
  if (!Number.isFinite(cost.unit)) return "—";
  const [whole, fraction] = decimal(cost).split(".");
  return "$" + Number(whole).toLocaleString("en-US") + "." + fraction;
}

// Multiply decimal dollars by thousandths of a unit, then round once to
// integer cents. Reading the next digit avoids floating-point half-cent errors.
export function extended(line: UnitCost & { qty: number }) {
  const units = Math.round(line.qty * 1000);
  if (!Number.isSafeInteger(units) || units < 0 || !Number.isFinite(line.unit))
    return NaN;
  const [whole, fraction] = decimal(line).split(".");
  const product = (BigInt(whole + fraction) * BigInt(units)).toString();
  const cut = product.length - (fraction.length + 1);
  if (cut < 0) return 0;
  return Number(product.slice(0, cut)) + (product[cut] >= "5" ? 1 : 0);
}

export function compareUnits(a: UnitCost, b: UnitCost) {
  if (a.unit !== b.unit) return a.unit - b.unit;
  const [aw, af] = decimal(a).split(".");
  const [bw, bf] = decimal(b).split(".");
  if (aw !== bw) return Number(aw) - Number(bw);
  const left = af.padEnd(bf.length, "0");
  const right = bf.padEnd(af.length, "0");
  return left === right ? 0 : left > right ? 1 : -1;
}

export function unitIncrease(current: UnitCost, prior: UnitCost) {
  if (!(compareUnits(current, prior) > 0)) return "";
  const [a, af] = decimal(current).split(".");
  const [b, bf] = decimal(prior).split(".");
  const places = Math.max(af.length, bf.length);
  const delta =
    BigInt(a + af.padEnd(places, "0")) - BigInt(b + bf.padEnd(places, "0"));
  const digits = delta.toString().padStart(places + 1, "0");
  return unitMoney(
    parseUnitCost(digits.slice(0, -places) + "." + digits.slice(-places)),
  );
}
