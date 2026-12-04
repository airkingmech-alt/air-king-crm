export const INVOICE_ADDRESS_MAX = 300;
export const INVOICE_ADDRESS_MAX_LINES = 4;

export function normalizeInvoiceAddress(value: string): string {
  return value.replace(/\r\n?/g, "\n").split("\n").map(line => line.trim()).filter(Boolean).join("\n");
}

export function invoiceAddressOptions(properties: readonly { address?: string; city?: string; state?: string; zip?: string }[] = []) {
  return Array.from(new Set(properties.flatMap(property => {
    if (!property.address?.trim()) return [];
    const locality = [property.city?.trim(), [property.state?.trim(), property.zip?.trim()].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const value = normalizeInvoiceAddress([property.address, locality].filter(Boolean).join("\n"));
    return Array.from(value).length <= INVOICE_ADDRESS_MAX && value.split("\n").length <= INVOICE_ADDRESS_MAX_LINES ? [value] : [];
  })));
}

export function customerInvoiceAddresses(customer?: {
  billingAddress?: { street?: string; unit?: string; city?: string; state?: string; postalCode?: string };
  properties?: Parameters<typeof invoiceAddressOptions>[0];
}) {
  const billing = customer?.billingAddress;
  const street = [billing?.street?.trim(), billing?.unit?.trim()].filter(Boolean).join(", ");
  const preferred = billing?.street?.trim() ? invoiceAddressOptions([{
    address: street, city: billing.city, state: billing.state, zip: billing.postalCode,
  }])[0] : undefined;
  const service = invoiceAddressOptions(customer?.properties);
  return {
    options: Array.from(new Set([...(preferred ? [preferred] : []), ...service])),
    defaultAddress: preferred ?? (!billing?.street?.trim() && service.length === 1 ? service[0] : ""),
  };
}
