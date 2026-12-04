// Optional browser regression: use Playwright + Chromium and Poppler (pdftotext/pdfinfo).
// All inputs and requests are synthetic and local; no production state is read or written.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const out = process.env.PDF_OUTPUT_DIR || await mkdtemp(join(tmpdir(), "airking-invoice-pdf-"));
const logo = await readFile("client/src/assets/air-king-logo.jpg");
const fixture = {
  id: "PRIVATE-ROW-ID", documentNumber: "000042", customerId: "PRIVATE-CUSTOMER-ID",
  customerName: "Renée Sample", projectName: "Outdoor AC — model XC660E2S11A",
  billingAddress: "200 Sample Billing St, Suite 2\nTest City, MO 64002",
  dueDate: "2026-12-27", sentDate: "2026-11-27", status: "Partial",
  amount: 10824.18, paidAmount: 1000, items: [
    { description: "Air conditioner and furnace\nStartup and operational testing", amount: 10175.18 },
    { description: "Whole-home humidifier", amount: 649 },
  ],
};
const long = { ...fixture, billingAddress: "", id: "PRIVATE-LONG-ID", documentNumber: "000043", items: Array.from({ length: 30 }, (_, i) => ({ description: `Service ${i + 1} — continued-work detail. ` + "Checked installed equipment and controls. ".repeat(7), amount: i + 1 })) };
const result = await build({
  stdin: { contents: `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
    import { Route, Router } from "wouter";
    import { useHashLocation } from "wouter/use-hash-location";
    import Invoices from "./client/src/pages/invoices";
    import InvoiceView from "./client/src/pages/invoice-view";
    const qc=new QueryClient();
    createRoot(document.getElementById("root")).render(<QueryClientProvider client={qc}>
       <Router hook={useHashLocation}><Route path="/invoices" component={Invoices}/>
       <Route path="/invoices/view/:id" component={InvoiceView}/></Router>
    </QueryClientProvider>);
  `, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true, platform: "browser", jsx: "automatic", write: false, tsconfig: "tsconfig.json",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "invoice-fixtures", setup(b) {
    const fake = {
      "data-context": `export const useData = () => ({ invoices: ${JSON.stringify([fixture, long])}, customers: [], workOrders: [] });`,
      "auth-context": "export const useAuth = () => ({profile:null});",
      "crm-api": "export async function crm() { throw new Error('Unexpected real API call'); }",
      "document-actions": "export function DocumentActions(){return 'STAFF CONTROLS SECRET'}; export function InvoicePayments(){return 'INTERNAL PAYMENT CONTROLS'};",
      "document-editors": "export function InvoiceEditor(){return 'Edit Invoice';}",
      "delete-record": "export function DeleteRecord(){return null;}",
      "supabase": "export const supabase = {};",
      "air-king-logo.jpg": "export default '/logo.jpg';",
    };
    b.onResolve({ filter: /(?:data-context|auth-context|crm-api|document-actions|document-editors|delete-record|supabase|air-king-logo\.jpg)$/ }, args => {
      const key = args.path.split("/").at(-1);
      if (Object.hasOwn(fake, key)) return { path: key, namespace: "invoice-fixtures" };
    });
    b.onLoad({ filter: /.*/, namespace: "invoice-fixtures" }, args => ({ contents: fake[args.path] }));
  }}],
});
const server = createServer((req, res) => {
  if (req.url === "/app.js") { res.setHeader("Content-Type", "application/javascript"); return res.end(result.outputFiles[0].contents); }
  if (req.url === "/logo.jpg") { res.setHeader("Content-Type", "image/jpeg"); return res.end(logo); }
  res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><div id="root"></div><script src="/app.js"></script>');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, headless: true, args: ["--no-sandbox"] });
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  const base = `http://127.0.0.1:${server.address().port}/#`;
  await page.route("**/*", route => route.request().url().startsWith("http://127.0.0.1") ? route.continue() : route.abort());
  page.on("pageerror", error => errors.push(error.message));
  async function getPdf(button, filename) {
    const pending = page.waitForEvent("download");
    await button.click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), filename);
    const path = join(out, filename);
    await download.saveAs(path);
    assert.match((await readFile(path)).subarray(0, 8).toString(), /^%PDF-/);
    return { path, text: execFileSync("pdftotext", [path, "-"], { encoding: "utf8" }) };
  }
  await page.goto(`${base}/invoices/view/PRIVATE-ROW-ID`);
  assert.match(await page.getByTestId("invoice-billing-address").innerText(), /200 Sample Billing St/);
  const detail = await getPdf(page.getByRole("button", { name: "Download invoice PDF" }), "Air-King-Invoice-000042.pdf");
  for (const expected of ["000042", "Renée Sample", "XC660E2S11A", "200 Sample Billing St, Suite 2", "Test City, MO 64002", "December 27, 2026", "$10,175.18", "$649.00", "$10,824.18", "$1,000.00", "$9,824.18", "Partially Paid", "Terms & Conditions"]) assert.ok(detail.text.includes(expected), expected);
  assert.doesNotMatch(detail.text, /PRIVATE-|STAFF CONTROLS SECRET|INTERNAL PAYMENT CONTROLS/);
  await page.goto(`${base}/invoices`);
  await page.setViewportSize({ width: 390, height: 844 });
  const multi = await getPdf(page.getByTestId("button-download-invoice-PRIVATE-LONG-ID"), "Air-King-Invoice-000043.pdf");
  const info = execFileSync("pdfinfo", [multi.path], { encoding: "utf8" });
  assert.ok(Number(info.match(/Pages:\s+(\d+)/)?.[1]) > 1, info);
  assert.doesNotMatch(multi.text, /200 Sample Billing St|Test City, MO 64002/);
  assert.match(multi.text, /Service 1\b/);
  assert.match(multi.text, /Service 30\b/);
  assert.match(multi.text, /Page 1 of [2-9]/);
  assert.match(multi.text, /Terms & Conditions/);
  assert.deepEqual(errors, []);
  console.log("PASS staff invoice detail and mobile-width invoice list download real PDFs with exact amounts, billing details, deliberate omission and multipage output.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  if (!process.env.PDF_OUTPUT_DIR) await rm(out, { recursive: true, force: true });
}
