import type { EquipmentCategory, PricebookItem } from '../data/pricebook';

const outdoor = new Set<EquipmentCategory>(['Condenser', 'Heat Pump']);
const cooling = new Set<EquipmentCategory>([...outdoor, 'Air Handler', 'Evaporator Coil']);

export function coolingSizes(items: PricebookItem[]) {
  return Array.from(new Set(items.flatMap(i => cooling.has(i.category) && i.tonnage ? [i.tonnage] : [])))
    .sort((a,b) => a-b);
}

// Nominal cooling blower class only. The legacy furnace tonnage field is
// derived from heating input and must never determine cooling airflow.
export function blowerTons(item: PricebookItem) {
  if (item.category !== 'Furnace') return;
  const model = item.model.trim().toUpperCase();
  if (item.brand === 'Grandaire') {
    // WFSX Series A product data, p. 5, cooling capacity at 400 CFM/ton.
    if (model === 'WFSX120D066A') return 5;
    const code = model.match(/^WF(?:ER|ST|SX)\d{3}[A-D](024|030|036|042|048|054|060)A$/)?.[1];
    return code ? Number(code) / 12 : undefined;
  }
  // Champion and Guardian use hundreds of CFM after the cabinet letter.
  const code = item.brand === 'Champion'
    ? model.match(/^Z(?:8ES|9E[ST])\d{3}[A-Z](08|10|12|16|20)SMPS1$/)?.[1]
    : item.brand === 'Guardian' ? model.match(/^(?:RG19|RL18)\d{3}[A-Z](08|10|12|16|20)MPS1$/)?.[1] : undefined;
  return code ? Number(code) / 4 : undefined;
}

// Use the most recently added outdoor unit, then indoor equipment if quoting
// a coil alone. An explicit size always wins when comparing another system.
export function selectedCoolingTons(selected: (PricebookItem | undefined)[]) {
  let outdoorTons, indoorTons;
  for (const item of selected) {
    if (!item?.tonnage) continue;
    if (outdoor.has(item.category)) outdoorTons = item.tonnage;
    else if (cooling.has(item.category)) indoorTons = item.tonnage;
  }
  return outdoorTons ?? indoorTons;
}

export function quoteSizing(size: string, inferredTons?: number) {
  const explicit = Number(size) || undefined;
  const tons = explicit ?? inferredTons;
  // Round the requested cooling size only, never a furnace's own blower.
  const blower = tons ? Math.ceil(tons) : undefined;
  const matches = (item: PricebookItem) => {
    if (item.category === 'Furnace') return !blower || blowerTons(item) === blower;
    return !explicit || !cooling.has(item.category) || item.tonnage === explicit;
  };
  return { tons, blower, matches };
}
