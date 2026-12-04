import assert from "node:assert/strict";
import { test } from "node:test";
import { customerInvoiceAddresses, normalizeInvoiceAddress } from "../shared/invoice-address";
import { invoiceEditChanges, invoiceEditForm } from "../client/src/lib/document-editing";
import type { Invoice } from "../client/src/data/mock-data";
import { publicFields } from "../server/crm/core";

const service = { address: "100 Sample Street", city: "Sample City", state: "MO", zip: "64001" };
const billing = { street: "200 Billing Street", unit: "Suite 2", city: "Bill City", state: "MO", postalCode: "64002" };
const invoice: Invoice = {
  id: "test-invoice", customerId: "test-customer", customerName: "Sample Customer",
  items: [{description: "Sample Service", amount: 100}], amount: 100,
  paidAmount: 0, status: "Draft", dueDate: "2027-01-01",
};

test("billing address comes first, otherwise use only a single unambiguous service address", () => {
  assert.equal(customerInvoiceAddresses({ billingAddress: billing, properties: [service] }).defaultAddress, "200 Billing Street, Suite 2\nBill City, MO 64002");
  assert.equal(customerInvoiceAddresses({ properties: [service, {...service}] }).defaultAddress, "100 Sample Street\nSample City, MO 64001");
  assert.equal(customerInvoiceAddresses({ properties: [service, {...service, address: "101 Sample Street"}] }).defaultAddress, "");
  assert.equal(customerInvoiceAddresses().defaultAddress, "");
});

test("quote-linked invoice address can be edited and cleared without repricing", () => {
  const original = {...invoice, quoteId: "test-quote"};
  const billingAddress = "200 Billing Street\nBill City, MO 64002";
  const form = {...invoiceEditForm(original), billingAddress: "  200 Billing Street\r\n\r\n Bill City, MO 64002 "};
  assert.equal(normalizeInvoiceAddress(form.billingAddress), billingAddress);
  assert.deepEqual(invoiceEditChanges(original, form, true), {billingAddress});
  const saved = {...original, billingAddress};
  assert.deepEqual(invoiceEditChanges(saved, {...invoiceEditForm(saved), billingAddress: ""}, true), {billingAddress: ""});
  assert.deepEqual(invoiceEditChanges(original, invoiceEditForm(original), true), {});
  assert.throws(() => invoiceEditChanges(original, {...form, billingAddress: "a\nb\nc\nd\ne"}, true), /four lines/);
  assert.throws(() => invoiceEditChanges({...saved, status: "Paid"}, form, true), /billing history/);
});

test("customer links show only the invoice address and keep it absent after removal", () => {
  assert.equal(publicFields("invoice", {...invoice, billingAddress: "100 Sample Street", privateMemo: "hidden"}).billingAddress, "100 Sample Street");
  assert.equal(publicFields("invoice", {...invoice, billingAddress: ""}).billingAddress, undefined);
  assert.equal(publicFields("invoice", {...invoice, privateMemo: "hidden"}).privateMemo, undefined);
});
