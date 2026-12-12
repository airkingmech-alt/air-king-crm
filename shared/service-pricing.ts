export type ServiceLine = {
  description: string;
  quantity: string;
  unitPrice: string;
  repair?: boolean;
  perPound?: boolean;
};
export const groups = [
  "Furnace repair",
  "AC repair",
  "Heat pump repair",
  "Refrigeration repair",
  "Mini-split repair",
  "Rooftop repair",
  "Maintenance / tune-up",
  "Ductwork",
  "Indoor air quality",
  "Other",
];
export const references = [
  "https://nationalacsolutions.com/hvac/heating-furnace-repair/kansas-city-ks/",
  "https://hvacrepairkc.com/hvac-tips/hvac-repair-cost-kansas-city/",
];
export type Repair = {
  key: string;
  group: string;
  name: string;
  description: string;
  low: number;
  mid: number;
  high: number;
  hours: number;
  eligible: boolean;
  aliases: string;
  source?: string;
};
const rows: [number, string, number, number, number, string?, number?][] = [
  [0, "Burner replacement", 275, 650, 1.5, "burners|burner|burner assembly"],
  [0, "Burner cleaning", 99, 225, 1, "cleaned burners|clean burners"],
  [0, "Flame sensor replacement", 150, 300, 0.5, "flame sensor", 0],
  [0, "Igniter replacement", 225, 450, 0.75, "ignitor|igniter", 0],
  [0, "Pressure switch replacement", 175, 375, 0.75, "pressure switch"],
  [
    0,
    "Control board replacement",
    425,
    875,
    1.5,
    "control board|circuit board",
    0,
  ],
  [0, "Gas valve replacement", 525, 950, 1.5, "gas valve", 0],
  [0, "Inducer motor replacement", 450, 950, 1.5, "inducer|draft motor", 0],
  [0, "PSC blower motor replacement", 475, 900, 2, "psc motor|blower motor", 0],
  [0, "ECM blower motor replacement", 650, 1400, 2, "ecm motor", 0],
  [
    1,
    "Capacitor replacement",
    150,
    300,
    0.5,
    "capacitor|run cap|dual cap|capacitors",
    1,
  ],
  [1, "Contactor replacement", 100, 200, 0.5, "contactor", 1],
  [
    1,
    "Condenser coil cleaning",
    99,
    250,
    1,
    "cleaned condenser coil|cleaned condenser|coil wash|condenser cleaning",
  ],
  [1, "Condenser fan motor replacement", 425, 850, 1.5, "condenser fan motor"],
  [
    1,
    "Condensate drain clearing",
    99,
    250,
    1,
    "drain clog|cleared drain|clogged drain",
  ],
  [1, "Refrigerant leak search", 149, 450, 1.5, "leak check|leak test"],
  [1, "Evaporator coil replacement", 1200, 2800, 5, "evap coil"],
  [1, "Compressor replacement", 1500, 3500, 5, "compressor"],
  [2, "Defrost board replacement", 325, 750, 1, "defrost board"],
  [2, "Reversing valve replacement", 800, 1600, 4, "reversing valve"],
  [2, "Heat strip replacement", 300, 750, 1.5, "heat strips"],
  [3, "Walk-in evaporator fan replacement", 300, 725, 1.5, "walk in fan"],
  [3, "Defrost timer replacement", 225, 500, 1, "defrost timer"],
  [
    3,
    "Temperature controller replacement",
    250,
    600,
    1,
    "temperature controller",
  ],
  [4, "Mini-split deep cleaning", 175, 375, 1.5, "mini split cleaning"],
  [4, "Mini-split pump replacement", 275, 575, 1.5, "mini split pump"],
  [5, "Belt replacement", 125, 300, 0.75, "belt|belts"],
  [5, "Economizer repair", 350, 1100, 2, "economizer"],
  [6, "Furnace tune-up", 99, 179, 1, "furnace maintenance"],
  [6, "AC tune-up", 99, 179, 1, "ac maintenance"],
  [7, "Flex duct repair", 150, 450, 1.5, "flex duct"],
  [7, "Duct sealing", 150, 600, 2, "sealed duct"],
  [8, "Humidifier pad replacement", 75, 155, 0.5, "water panel|humidifier pad"],
  [8, "UV lamp replacement", 125, 350, 0.5, "uv bulb"],
  [9, "Thermostat replacement", 175, 475, 1, "thermostat"],
];
export const starters: Repair[] = rows.map(
  ([g, name, low, high, hours, aliases = "", ref]) => ({
    key: name.toLowerCase().replace(/\W+/g, "-"),
    group: groups[g],
    name,
    low,
    mid: (low + high) / 2,
    high,
    hours,
    aliases,
    eligible: g !== 6,
    source: ref === undefined ? undefined : references[ref],
    description:
      name === "Burner replacement"
        ? "Replaced furnace burners."
        : name.endsWith(" replacement")
          ? "Replaced " + name.slice(0, -12) + "."
          : "Completed " + name + ".",
  }),
);
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
export function matches(note: string, book: Repair[]) {
  const q = normalize(note);
  if (!q) return book;
  const phrases = q
    .split(/\b(?:and|then|also)\b/)
    .map((x) => " " + x.trim() + " ");
  return book.filter((r) => {
    const words = normalize(r.name + " " + r.aliases);
    if (words.includes(q)) return true;
    return phrases.some((part) => {
      if (/\b(no|not|didnt|declined|recommend|recommended|needs)\b/.test(part))
        return false;
      if (/clean|wash/.test(part) && /replacement/i.test(r.name)) return false;
      return [r.name, ...r.aliases.split("|")].some(
        (a) => normalize(a) && part.includes(" " + normalize(a) + " "),
      );
    });
  });
}
export function billLines(lines: ServiceLine[], percent: number) {
  return lines.map(({ description, quantity, unitPrice, repair, perPound }) => {
    if (perPound && description.trim() && unitPrice.trim()) {
      return {
        description:
          description.trim() +
          " · " +
          quantity +
          " lb @ $" +
          Number(unitPrice).toFixed(2) +
          "/lb",
        quantity,
        unitPrice,
      };
    }
    if (!repair || !percent || !unitPrice.trim())
      return { description, quantity, unitPrice };
    const price = Math.round(Number(unitPrice) * 100);
    return {
      description: description.trim()
        ? description.trim() + " (Crown Care " + percent + "% off)"
        : "",
      quantity,
      unitPrice: (Math.round((price * (100 - percent)) / 100) / 100).toFixed(2),
    };
  });
}
export function estimate(
  part: number,
  hours: number,
  rate: number,
  margin: number,
) {
  return Math.round((part / (1 - margin / 100) + hours * rate) * 100) / 100;
}

export const refrigerants = [
  "R-410A",
  "R-22",
  "R-32",
  "R-454B",
  "R-134A",
  "R-404A",
  "R-407C",
  "R-448A",
  "R-449A",
  "R-507A",
  "R-290",
  "R-600A",
];
export function refrigerantCode(value: string) {
  const name = value.trim().toUpperCase().replace(/\s+/g, " ");
  if (!/^[A-Z0-9][A-Z0-9 -]{0,24}$/.test(name)) return "";
  return name.replace(/^(?:R[ -]?)?(\d{2,4}[A-Z]?)$/, "R-$1");
}
export function refrigerantTotal(pounds: string, price: string) {
  if (
    !/^(?:\d+|\d*\.\d{1,3})$/.test(pounds) ||
    !/^(?:\d+|\d*\.\d{1,2})$/.test(price)
  )
    return null;
  const cents = Math.round(Number(pounds) * Number(price) * 100);
  return cents > 0 && Number.isSafeInteger(cents) && Number(price) < 10000000
    ? cents / 100
    : null;
}
