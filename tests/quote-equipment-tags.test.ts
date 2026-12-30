import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "esbuild";
import { formatHomeownerEquipment, homeownerOption } from "../shared/homeowner-equipment";

test("Grandaire descriptions use nominal size, input capacity and only supplied efficiency", () => {
  const unit = { brand: "Grandaire", model: "SAMPLE123", description: "Internal supplier notes" };
  const ac = { ...unit, category: "Condenser", tonnage: 2.5 };
  assert.equal(formatHomeownerEquipment(ac), "2.5-ton Grandaire AC");
  assert.equal(formatHomeownerEquipment({ ...ac, tier: "15 SEER2" }), "2.5-ton, 15 SEER2 Grandaire AC");
  assert.equal(formatHomeownerEquipment({ ...ac, category: "Evaporator Coil" }), "2.5-ton Grandaire coil");
  const furnace = { ...unit, category: "Furnace", tier: "96.2% AFUE", description: "78,000 BTU/h output" };
  assert.equal(formatHomeownerEquipment(furnace), "96.2% efficient, Grandaire furnace");
  assert.equal(formatHomeownerEquipment({ ...furnace, inputBtuh: 80000 }), "96.2% efficient, 80,000 BTU Grandaire furnace");
  assert.equal(formatHomeownerEquipment({ ...unit, category: "Heat Strip", kw: 7.5 }), "7.5 kW Grandaire electric heat kit");
});

test("equipment tags distinguish saved types, keep custom wording and omit internal fields", async () => {
  const temp = await mkdtemp(path.join(process.cwd(), ".quote-tags-"));
  try {
    const outfile = path.join(temp, "components.mjs");
    await build({
      entryPoints: ["client/src/components/branded-quote.tsx"], outfile, platform: "node",
      format: "esm", packages: "external", bundle: true, jsx: "automatic", loader: { ".jpg": "empty", ".css": "empty" },
    });
    const { QuoteEquipmentTags } = await import(pathToFileURL(outfile).href);
    const source = {
      equipment: "SAMPLE123 + SAMPLE456 + SAMPLE789", supplier: "Baker", equipmentCost: 1234,
      homeownerEquipment: ["2.5-ton, 15 SEER2 Grandaire AC", "2.5-ton Grandaire coil", "96.2% efficient, 80,000 BTU Grandaire furnace"],
    };
    const render = (option: object) => renderToStaticMarkup(createElement(QuoteEquipmentTags, { option }));
    const html = render(source);
    assert.equal(html, render(homeownerOption(source)));
    assert.equal(html, render({ ...source, homeownerEquipment: [...source.homeownerEquipment].reverse() }));
    assert.match(html, /<strong>Grandaire air conditioner<\/strong><span>2.5 tons · 15 SEER2<\/span>/);
    assert.match(html, /<strong>Grandaire evaporator coil<\/strong><span>2.5 tons<\/span>/);
    assert.match(html, /<strong>Grandaire furnace<\/strong><span>96.2% efficient · 80,000 BTU<\/span>/);
    assert.doesNotMatch(html, /Baker|SAMPLE|1234/);
    assert.match(render({ equipmentSummary: "Reuse existing Champion furnace" }), /<strong>Reuse existing Champion furnace<\/strong>/);
    assert.doesNotMatch(render({ equipment: "UNKNOWN999" }), /UNKNOWN999/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
