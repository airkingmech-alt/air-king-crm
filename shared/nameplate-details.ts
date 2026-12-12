export function ageLabel(year?: number | null, now = new Date().getFullYear()) {
  if (!year || !Number.isInteger(year) || year < 1900 || year > now)
    return "Year unknown";
  const age = now - year;
  return age === 0
    ? "Built this year"
    : "About " + age + (age === 1 ? " year" : " years") + " old · " + year;
}

// Only convert a single, explicit cooling rating. Never treat furnace input as cooling.
export function displaySize(type: string, value?: string) {
  const raw = value?.trim() || "";
  const match =
    /^(?:cooling(?: capacity)?[ :]+)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.0+)?\s*(?:BTU\s*(?:\/\s*h(?:r)?|h)|BTU)$/i.exec(
      raw,
    );
  if (
    !match ||
    !["AC", "Heat Pump", "Mini-Split", "Package Unit"].includes(type)
  )
    return raw;
  if (type !== "AC" && !/^cooling/i.test(raw)) return raw;
  const btu = Number(match[1].replace(/,/g, ""));
  if (!Number.isSafeInteger(btu) || btu < 1000) return raw;
  const tons = Number((btu / 12000).toFixed(2));
  return (
    (tons * 12000 === btu ? "" : "≈ ") +
    tons +
    " " +
    (tons === 1 ? "ton" : "tons") +
    " · " +
    btu.toLocaleString("en-US") +
    " BTU/h cooling"
  );
}

type Equipment = {
  brand?: string;
  model?: string;
  serial?: string;
  type?: string;
  capacity?: string;
  manufactureYear?: number | null;
  efficiency?: string;
  refrigerant?: string;
  notes?: string;
};
export function equipmentSummary(system: Equipment) {
  return [
    ["Brand", system.brand],
    ["Age", ageLabel(system.manufactureYear)],
    ["Model", system.model],
    ["Serial", system.serial],
    [
      system.type === "Furnace" ? "Furnace size" : "Size",
      displaySize(system.type || "", system.capacity),
    ],
    ["Efficiency", system.efficiency],
  ].map(([label, value]) => ({
    label: label!,
    value: value?.trim() || "Not recorded",
  }));
}
export function retainEquipmentDetails(saved: Equipment, scan: Equipment) {
  const result = { ...scan };
  for (const k of [
    "brand",
    "model",
    "serial",
    "type",
    "capacity",
    "efficiency",
    "refrigerant",
  ] as const) {
    if (!scan[k]?.trim() && saved[k]) result[k] = saved[k];
  }
  if (scan.manufactureYear == null && saved.manufactureYear)
    result.manufactureYear = saved.manufactureYear;
  if (saved.notes?.trim() && !scan.notes?.includes(saved.notes)) {
    result.notes = [saved.notes, scan.notes].filter(Boolean).join("\n");
  }
  return result;
}
