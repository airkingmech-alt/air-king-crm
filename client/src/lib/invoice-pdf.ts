import { jsPDF } from "jspdf";
import airKingLogo from "@/assets/air-king-logo.jpg";
import { fmtCurrencyExact, type Invoice } from "@/data/mock-data";
import { documentNumber } from "../../../shared/document-number";

export type InvoicePdfRecord = Pick<Invoice,
  "id" | "documentNumber" | "customerName" | "billingAddress" | "projectName" | "constructionStage" |
  "status" | "dueDate" | "sentDate" | "items" | "amount" | "paidAmount"
> & { customerNotes?: string };

const terms = "Payment is due by the date shown above. Approved additions or changes may be billed separately. Equipment warranties are subject to manufacturer registration and terms. Please contact Air King Mechanical Services LLC promptly with questions about this invoice.";
const navy = "#192234";
const grey = "#4e5a68";
const scarlet = "#b7192f";
const edge = "#dce1e6";

const displayDate = (value?: string) => {
  if (!value) return "";
  const date = new Date(value.includes("T") ? value : `${value}T12:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });
};

// Filename is a local label, not an internal record or payment link.
export function invoicePdfFilename(invoice: InvoicePdfRecord) {
  const number = documentNumber(invoice).replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80);
  return `Air-King-Invoice-${number || "invoice"}.pdf`;
}

export function createInvoicePdf(invoice: InvoicePdfRecord, logo?: Uint8Array) {
  const doc = new jsPDF({ unit: "pt", format: "letter", compress: true, putOnlyUsedFonts: true });
  const left = 46;
  const right = 566;
  const width = right - left;
  const bottom = 736;
  const line = 15;
  const number = documentNumber(invoice);
  const status = invoice.status === "Partial" ? "Partially Paid" : invoice.status;
  let y = 0;

  doc.setProperties({ title: `Air King Invoice ${number}`, author: "Air King Mechanical Services LLC" });
  function text(value: string, x: number, at: number, size = 10, bold = false, color = navy, align: "left" | "right" | "center" = "left") {
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size).setTextColor(color);
    doc.text(value, x, at, { align });
  }
  function wrapped(value: string, space = width, size = 10, bold = false): string[] {
    // Keep invoice description line breaks while allowing long tags or notes to wrap.
    doc.setFont("helvetica", bold ? "bold" : "normal").setFontSize(size);
    return value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      .split("\n").flatMap(part => part ? doc.splitTextToSize(part, space) as string[] : [""]);
  }
  function rule(at: number) {
    doc.setDrawColor(edge).setLineWidth(.65).line(left, at, right, at);
  }
  function serviceHeading() {
    text("SERVICE & EQUIPMENT", left, y, 9, true, grey);
    text("AMOUNT", right, y, 9, true, grey, "right");
    rule(y + 7);
    y += 24;
  }
  function newPage(repeatTable = false) {
    doc.addPage();
    doc.setFillColor(scarlet).rect(left, 37, width, 4, "F");
    text("Air King Mechanical Services LLC", left, 63, 10, true);
    text(`Invoice ${number}`, right, 63, 10, true, navy, "right");
    y = 88;
    if (repeatTable) serviceHeading();
  }
  function paragraph(value: string, size = 10, colour = navy, options: { bold?: boolean; repeatTable?: boolean; maxWidth?: number } = {}) {
    wrapped(value, options.maxWidth, size, options.bold).forEach((part) => {
      if (y + 4 > bottom) newPage(options.repeatTable);
      if (part) text(part, left, y, size, options.bold, colour);
      y += line;
    });
  }

  doc.setFillColor(scarlet).rect(left, 37, width, 6, "F");
  if (logo?.length) {
    const props = doc.getImageProperties(logo);
    const scale = Math.min(127 / props.width, 61 / props.height);
    doc.addImage(logo, "JPEG", left, 55, props.width * scale, props.height * scale);
  } else {
    text("AIR KING", left, 83, 23, true, scarlet);
  }
  text("Mechanical Services LLC", left, 131, 11, true);
  text("1820 NE 288th St · Turney, MO 64493", left, 147, 9, false, grey);
  text("airkingmech@gmail.com · (816) 519-6067", left, 161, 9, false, grey);
  text("Licensed & insured · Champion Elite Dealer", left, 175, 9, false, grey);
  text("INVOICE", right, 70, 10, true, grey, "right");
  text(number, right, 98, 26, true, navy, "right");
  if (invoice.sentDate) text(`Sent ${displayDate(invoice.sentDate)}`, right, 118, 10, false, grey, "right");
  doc.setDrawColor(scarlet).setLineWidth(1.5).line(left, 187, right, 187);
  text("BILL TO", left, 209, 9, true, grey);
  text("PAYMENT DETAILS", 350, 209, 9, true, grey);
  const names = wrapped(invoice.customerName, 285, 12, true);
  names.forEach((part, index) => text(part, left, 229 + index * line, 12, true));
  text(`Due ${displayDate(invoice.dueDate)}`, 350, 229, 10, true);
  text(`Status: ${status}`, 350, 246, 10, false, grey);
  const addressTop = 229 + names.length * line;
  const addressLines = invoice.billingAddress?.trim().split("\n").flatMap(part => wrapped(part, 285, 10)) ?? [];
  addressLines.forEach((part, index) => text(part, left, addressTop + index * line, 10, false, grey));
  y = Math.max(270, addressTop + addressLines.length * line + 6);

  if (invoice.projectName || invoice.constructionStage) {
    const prefix = invoice.constructionStage ? `New construction · ${invoice.constructionStage}` : "Project";
    paragraph(invoice.projectName ? `${prefix} — ${invoice.projectName}` : prefix, 11, navy, { bold: true });
    y += 6;
  }
  if (invoice.customerNotes?.trim()) {
    if (y + 27 > bottom) newPage();
    text("INVOICE NOTES", left, y, 9, true, grey);
    y += 16;
    paragraph(invoice.customerNotes);
    y += 6;
  }
  if (y + 42 > bottom) newPage();
  serviceHeading();
  for (const item of invoice.items) {
    // Keep each line's total with its first line, then flow long descriptions across pages.
    if (y + 4 > bottom) newPage(true);
    text(fmtCurrencyExact(item.amount), right, y, 10, true, navy, "right");
    paragraph(item.description, 10, navy, { maxWidth: width - 108, repeatTable: true });
    if (y + 10 <= bottom) rule(y - 4);
    y += 10;
  }

  if (y + (invoice.paidAmount > 0 ? 116 : 100) > bottom) newPage();
  text("Invoice total", 342, y, 10);
  text(fmtCurrencyExact(invoice.amount), right, y, 11, true, navy, "right");
  y += 18;
  if (invoice.paidAmount > 0) {
    text("Payments received", 342, y, 10, false, grey);
    text(`-${fmtCurrencyExact(invoice.paidAmount)}`, right, y, 10, false, grey, "right");
    y += 18;
  }
  doc.setFillColor("#fbeced").rect(left, y, width, 34, "F");
  doc.setFillColor(scarlet).rect(left, y, 3, 34, "F");
  text("Balance due", left + 12, y + 22, 11, true);
  text(fmtCurrencyExact(Math.max(0, invoice.amount - invoice.paidAmount)), right - 11, y + 23, 17, true, scarlet, "right");
  y += 55;
  text("Terms & Conditions", left, y, 10, true);
  y += 17;
  paragraph(terms, 9, grey);
  if (y + 20 > bottom) newPage();
  text("Thank you for trusting Air King Mechanical Services LLC.", left + width / 2, y + 8, 9, false, grey, "center");

  const pages = doc.getNumberOfPages();
  if (pages > 1) for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    text(`Page ${page} of ${pages}`, right, 765, 8, false, grey, "right");
  }
  return doc;
}

export async function downloadInvoicePdf(invoice: InvoicePdfRecord) {
  let bytes: Uint8Array | undefined;
  // The logo is the same local bundle asset as the invoice view. An unavailable
  // image must not prevent staff from saving an otherwise complete invoice.
  try {
    const response = await fetch(airKingLogo);
    if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    // The document falls back to the AIR KING heading.
  }
  let doc;
  try { doc = createInvoicePdf(invoice, bytes); }
  catch (error) {
    if (!bytes) throw error;
    doc = createInvoicePdf(invoice);
  }
  doc.save(invoicePdfFilename(invoice));
}
