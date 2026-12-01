import type { Express, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defaultQuoteAddOnTemplates, maxLibraryAddOns } from "../../shared/quote-addons";
import { caller, db } from "./core";

const itemsSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500),
  price: z.number().min(0).max(1000000).refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.000001).nullable(),
  icon: z.string().regex(/^[a-z0-9-]{1,30}$/),
}).strict()).max(maxLibraryAddOns).refine(items => new Set(items.map(row => row.id)).size === items.length);
const updateSchema = z.object({ version: z.union([z.uuid(), z.null()]), items: itemsSchema }).strict();
const wrap = (action: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
  res.set("Cache-Control", "no-store");
  try { await action(req, res); }
  catch (error) {
    const status = Number((error as { status?: number }).status);
    res.status([401, 403].includes(status) ? status : 503).json({
      error: [401, 403].includes(status) && error instanceof Error ? error.message : "The add-on library is unavailable. No change was confirmed.",
    });
  }
};

export function registerQuoteAddOnLibrary(app: Express) {
  const path = "/api/crm/quotes/add-on-library";
  app.get(path, wrap(async (req, res) => {
    const user = await caller(req);
    const saved = await db().from("quote_addon_libraries").select("version,items").eq("company_id", user.company).maybeSingle();
    if (saved.error) throw new Error("Library read failed.");
    res.json(saved.data ? { version: saved.data.version, items: itemsSchema.parse(saved.data.items) }
      : { version: null, items: defaultQuoteAddOnTemplates });
  }));
  app.put(path, wrap(async (req, res) => {
    const user = await caller(req, true);
    const input = updateSchema.safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Check the name, description, price, and add-on list." }); return; }
    const { version, items } = input.data;
    const change = { version: randomUUID(), items, updated_at: new Date().toISOString() };
    const table = db().from("quote_addon_libraries");
    const saved = version === null
      ? await table.insert({ company_id: user.company, ...change }).select("version,items").single()
      : await table.update(change).eq("company_id", user.company).eq("version", version).select("version,items").maybeSingle();
    if (saved.error && saved.error.code !== "23505") throw new Error("Library save failed.");
    if (!saved.data) { res.status(409).json({ error: "The library changed. Reopen it and review the latest version before saving." }); return; }
    res.json(saved.data);
  }));
}
