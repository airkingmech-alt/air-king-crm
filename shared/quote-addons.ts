export interface AddOnService {
  id: string;
  name: string;
  price: number; // customer-facing installed price
  description: string;
  icon: string;
}

export const addOnServices: AddOnService[] = [
  { id: "duct-clean", name: "Whole-Home Duct Cleaning", price: 449, description: "Complete duct system cleaning to improve air quality and system efficiency", icon: "wind" },
  { id: "humidifier", name: "Whole-Home Humidifier", price: 649, description: "Balanced humidity throughout your home for comfort and health", icon: "droplet" },
  { id: "surge-protector", name: "HVAC Surge Protector", price: 299, description: "Protect your investment from power surges and voltage spikes", icon: "zap" },
  { id: "wifi-thermostat", name: "Wi-Fi Smart Thermostat", price: 399, description: "Control your system from anywhere with smart scheduling", icon: "thermostat" },
  { id: "media-cleaner", name: "Media Air Cleaner", price: 549, description: "Hospital-grade filtration for cleaner indoor air", icon: "filter" },
  { id: "crown-care", name: "Crown Care Membership", price: 189, description: "Two seasonal precision tune-ups plus priority service", icon: "crown" },
];



// These are reusable offers, not fixed installed-price catalog entries.
// Only options offered and priced on a specific quote reach its snapshot.
export const redlinkQuoteAddOns = [
  { id: "redlink-indoor-kit", name: "RedLINK Thermostat + Indoor Module", description: "Install and set up a compatible Honeywell Home Prestige IAQ RedLINK thermostat and indoor equipment interface module.", icon: "thermostat", partsOnlyEstimate: 817.50 },
  { id: "redlink-outdoor-module", name: "RedLINK Outdoor Equipment Module", description: "Install and set up a Honeywell Home RedLINK outdoor equipment remote module (ERM5220R1018). Requires compatible RedLINK controls and suitable outdoor power.", icon: "thermostat", partsOnlyEstimate: 206.61 },
] as const;

export type RedlinkAddOnId = typeof redlinkQuoteAddOns[number]["id"];
export type RedlinkAddOnPrices = Partial<Record<RedlinkAddOnId, number>>;

export function buildRedlinkAddOnSnapshot(prices: RedlinkAddOnPrices): AddOnService[] {
  if (Object.keys(prices).some(id => !redlinkQuoteAddOns.some(item => item.id === id))) throw new Error("Unknown RedLINK add-on.");
  return redlinkQuoteAddOns.flatMap(({ id, name, description, icon }) => {
    const price = prices[id];
    if (price === undefined) return [];
    const cents = Math.round(price * 100);
    if (!Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(cents) || Math.abs(price * 100 - cents) > 0.000001) throw new Error("Enter a positive installed selling price with at most two decimal places for each offered RedLINK add-on.");
    return [{ id, name, price, description, icon }];
  });
}

export const maxQuoteAddOns = 20;
export const maxLibraryAddOns = 100;
export type QuoteAddOnTemplate = Omit<AddOnService, "price"> & { price: number | null };
export type QuoteAddOnFields = Omit<AddOnService, "price"> & { price: string };

export const defaultQuoteAddOnTemplates: QuoteAddOnTemplate[] = [
  ...addOnServices.map(item => ({ ...item })),
  ...redlinkQuoteAddOns.map(({ id, name, description, icon }) => ({ id, name, description, icon, price: null })),
];

export function addOnFields({ id, name, description, icon, price }: QuoteAddOnTemplate): QuoteAddOnFields {
  return { id, name, description, icon, price: price === null ? "" : String(price) };
}

export function parseAddOnFields(fields: QuoteAddOnFields, allowBlank: true): QuoteAddOnTemplate;
export function parseAddOnFields(fields: QuoteAddOnFields, allowBlank?: false): AddOnService;
export function parseAddOnFields(fields: QuoteAddOnFields, allowBlank = false): QuoteAddOnTemplate {
  const value = fields.price.trim();
  if (allowBlank && !value) return { ...checkedAddOnDetails(fields), price: null };
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Enter an installed price in dollars and cents.");
  return { ...checkedAddOnDetails(fields), price: checkAddOnPrice(Number(value)) };
}

function checkedAddOnDetails(item: Omit<AddOnService, "price">) {
  const { id, icon } = item;
  const name = item.name.trim(), description = item.description.trim();
  if (name.length < 1 || name.length > 120) throw new Error("Enter a service name of 1 to 120 characters.");
  if (description.length > 500) throw new Error("Keep the description to 500 characters or fewer.");
  if (!/^[a-z0-9-]{1,80}$/.test(id) || !/^[a-z0-9-]{1,30}$/.test(icon)) throw new Error("Invalid add-on reference.");
  return { id, name, description, icon };
}

function checkAddOnPrice(price: number) {
  const cents = Math.round(price * 100);
  if (!Number.isFinite(price) || price < 0 || price > 1000000 || Math.abs(price * 100 - cents) > 0.000001) {
    throw new Error("Installed price must be $0 to $1,000,000, with at most two decimals.");
  }
  return cents / 100;
}

export function quoteAddOnSnapshot(items: readonly AddOnService[]): AddOnService[] {
  if (items.length > maxQuoteAddOns || new Set(items.map(item => item.id)).size !== items.length) throw new Error("Choose up to 20 distinct add-ons.");
  return items.map(item => ({ ...checkedAddOnDetails(item), price: checkAddOnPrice(item.price) }));
}
