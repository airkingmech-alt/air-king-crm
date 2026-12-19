import { registerQuoteAddOnLibrary } from "./quote-addon-library";
import { quoteEfficiencyDeliveryBody } from '../../shared/quote-efficiency';
import { documentNumber } from "../../shared/document-number";
import {registerTextMessages} from "./text-messages";
import { currentCrownInquiryMetadata, publicCrownCatalog } from "../../shared/crown-tiers";
import { loadCrownCatalog, registerCrownCatalog } from "./crown-catalog";
import { registerAcceptedQuotes } from "./accepted-quotes";
import { registerCustomerImport } from "./customer-import";
import { directCheckoutReady, invoiceFeeBps } from "./card-fee";
import { registerCardCheckout, reconcileDirectPayments, settleDirectPayment } from "./card-checkout";
import { surchargeReady, surchargeEnabled, surchargeCheckoutOptions, verifiedSurcharge, SURCHARGE_API_VERSION, type SurchargeSession } from "./surcharge";
import { sendSentSms, smsProvider, sentConfigured, sentReadiness, authenticateSentWebhook, sentStatus, sentFailureReason, sentOptOut } from "./sentdm";
import { updateVersioned } from "../../shared/versioned-save";
import { saveCallback, saveSentCallback, processCallbacks } from "./callbacks";
import type { Express, Request, Response } from "express";
import Stripe from "stripe";
import twilio from "twilio";
import { Resend } from "resend";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  db,
  result,
  caller,
  entity,
  settings,
  origin,
  publicDocument,
  publicFields,
  linkFor,
  cents,
  phone,
  merge,
  mergeFields,
  event,
  type Row,
} from "./core";
import { context, queueMessage, readUnsubscribe } from "./delivery";
import {
  automationSchema,
  templateSchema,
  triggers,
  conditionFields,
  starters,
  bodies,
} from "./catalog";
import { tick } from "./worker";
import { customerSmsReadiness, queueCustomerSms } from "./sms-compose";
import { mapMetaLead, secureEqual, verifyMetaSignature } from "./meta-leads";
import {
  smsConfigured,
  requireSmsForChannels,
  requireAutomationProviders,
} from "./readiness";
const stripe = () => {
  if (!process.env.STRIPE_SECRET_KEY)
    throw new Error("Stripe is not connected.");
  return new Stripe(process.env.STRIPE_SECRET_KEY);
};
const wrap =
  (fn: (req: Request, res: Response) => Promise<any>) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (e: any) {
      res.status(e.status || 400).json({
        ...(e.code === "CROWN_CATALOG_STALE" ? { code: e.code } : {}),
        error:
          e instanceof z.ZodError
            ? "Please check the form fields."
            : String(e.message || "Unable to complete this request.").slice(
                0,
                300,
              ),
      });
    }
  };
const references = (r: Row, kind: string) => ({
  company_id: r.company_id,
  customer_id: r.customer_id,
  [kind + "_id"]: r.id,
});
const key = (req: Request) =>
  z.string().uuid().parse(req.headers["idempotency-key"]);
const publicLimiter = new Map<string, { n: number; until: number }>();
function limit(req: Request, res: Response, next: () => void) {
  const ip = req.ip || "unknown";
  const now = Date.now();
  if (publicLimiter.size > 10000)
    for (const [k, v] of Array.from(publicLimiter))
      if (v.until < now) publicLimiter.delete(k);
  const item = publicLimiter.get(ip);
  if (item && item.until > now) {
    if (++item.n > 120) {
      res.status(429).json({ error: "Please wait a moment and try again." });
      return;
    }
  } else publicLimiter.set(ip, { n: 1, until: now + 60000 });
  res.set({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
  });
  next();
}

async function authorizedLeadSource(req: Request, source: string) {
  const leadSources: Row[] = await result(db().from("lead_sources")
    .select("id,company_id,source_key,secret,enabled").eq("source_key", source).eq("enabled", true));
  const provided = Buffer.from(String(req.headers["x-lead-token"] || req.headers.authorization?.replace(/^Bearer /i, "") || ""));
  const leadSource = leadSources.find(candidate => {
    const expected = Buffer.from(String(candidate.secret || ""));
    return expected.length > 0 && provided.length === expected.length && timingSafeEqual(provided, expected);
  });
  if (!leadSource) throw Object.assign(new Error("Invalid lead intake token."), { status: 401 });
  return leadSource;
}

export function registerCrm(app: Express) {
  // Only analyzed inbound calls create leads. The leads_source_dedupe index
  // makes concurrent deliveries and Retell retries safe.
  app.post("/api/webhooks/retell", wrap(async (req, res) => {
    const key = process.env.RETELL_WEBHOOK_KEY;
    const agent = process.env.RETELL_AGENT_ID;
    const company = process.env.SENT_DM_COMPANY_ID;
    if (!key || !agent || !company) return res.sendStatus(503);
    const parts = /^v=(\d{13}),d=([a-f0-9]{64})$/i.exec(req.get("x-retell-signature") || "");
    if (!parts || !Buffer.isBuffer(req.rawBody) || Math.abs(Date.now() - Number(parts[1])) > 300000)
      return res.sendStatus(401);
    const mac = createHmac("sha256", key).update(req.rawBody).update(parts[1]).digest();
    if (!timingSafeEqual(mac, Buffer.from(parts[2], "hex"))) return res.sendStatus(401);

    const call = req.body?.call;
    if (req.body?.event !== "call_analyzed" || call?.agent_id !== agent ||
        call.call_type !== "phone_call" || call.direction !== "inbound" ||
        call.call_status !== "ended") return res.sendStatus(204);
    if (typeof call.call_id !== "string" || !/^call_[\w-]{1,180}$/.test(call.call_id))
      return res.sendStatus(400);
    const fields = call.call_analysis?.custom_analysis_data || {};
    const clean = (value: unknown, limit = 240) =>
      typeof value === "string" && !/^(unknown|null|n\/a|not provided)$/i.test(value.trim())
        ? value.trim().slice(0, limit) : "";
    const callback = (value: unknown) => {
      const digits = clean(value, 40).replace(/\D/g, "");
      return /^1?\d{10}$/.test(digits) ? digits.slice(-10) : "";
    };
    const rawEmail = typeof fields.caller_email === "string" ? fields.caller_email.trim() : "";
    const email = rawEmail.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(rawEmail)
      ? rawEmail : null;
    const number = callback(fields.callback_number) || callback(call.from_number);
    const urgent = fields.is_emergency === true || clean(fields.is_emergency).toLowerCase() === "true";
    // Personal calls, including calls about HVAC, stay out of the shared Leads inbox.
    // Use only caller turns for relationship clues. The greeting mentions both options.
    const turns: string[] = Array.isArray(call.transcript_object)
      ? call.transcript_object.filter((t: Row) => t?.role === "user" && typeof t.content === "string")
          .map((t: Row) => t.content)
      : [];
    if (!turns.length && typeof call.transcript === "string") {
      for (const line of call.transcript.split(/\r?\n/)) {
        const match = /^(?:user|caller):\s*(.+)/i.exec(line.trim());
        if (match) turns.push(match[1]);
      }
    }
    const callerWords = turns.join(" ").replace(/[’‘]/g, "'").toLowerCase();
    const agentTurns: string[] = Array.isArray(call.transcript_object)
      ? call.transcript_object.filter((t: Row) => t?.role === "agent" && typeof t.content === "string")
          .map((t: Row) => t.content)
      : [];
    if (!agentTurns.length && typeof call.transcript === "string") {
      for (const line of call.transcript.split(/\r?\n/)) {
        const match = /^(?:agent|assistant):\s*(.+)/i.exec(line.trim());
        if (match) agentTurns.push(match[1]);
      }
    }
    const privateReply = /\bcolton(?: is|'s) (?:currently )?out of town\b|\b(?:he|colton)(?: will|'ll) call you back as soon as he can\b/i.test(agentTurns.join(" ").replace(/[’‘]/g,"'"));
    const route = clean(fields.call_route, 50).toLowerCase().replace(/[\s-]+/g,"_");
    const relationship = /\b(?:colton(?: nichols)?'s|(?:i'm|i am|this is|it's) his)\s+(?:(?:old|close|good|best|family|longtime|personal)\s+)?(?:friend|family|buddy|relative|brother|sister|wife|husband|spouse|mom|dad|mother|father|son|daughter|cousin|uncle|aunt|grandma|grandpa|niece|nephew|fianc[eé]e?)\b|\b(?:friend|buddy|relative|family member) (?:of|with) colton\b|\bcolton(?: is|'s) my (?:friend|brother|son|husband|dad|cousin|uncle)\b/i;
    const personalWords = turns.some(t => /^(?:(?:yes|yeah|hi|hey|it's|it is|just|i'm|a|um|uh|i am|calling)[\s,.!]+){0,5}(?:personal(?:ly| call)?|family(?: member)?|friend)(?:[.!?,\s]*$|[,!.]\s+)/i.test(t.trim().replace(/[’‘]/g,"'"))) ||
      /\b(?:calling (?:him )?personally|personal (?:call|matter|message) for colton|(?:reach|talk to|speak to) colton personally)\b/.test(callerWords);
    const personal = privateReply || route.startsWith("personal") || route === "family" || route === "friend" ||
      personalWords || relationship.test(callerWords) ||
      /\b(?:colton(?: nichols)?['’]s? (?:a )?(?:close |good |old )?friend|(?:i am|i'm|this is) (?:a |an |one of )?(?:good |old |close )?(?:friend|buddy|relative) of (?:his|colton)|(?:i'm|i am|we're|we are) (?:his |a )?family(?: member)?)\b/.test(callerWords);
    if (personal || route === "unclear") {
      // No lead and no team-visible activity for a personal call, even if SMS fails.
      // A caller may leave a callback number, but cannot select an alert destination.
      if (!personal && !urgent) return res.sendStatus(204);
      const owners = (process.env.LUCI_ALERT_PHONES || "").split(",").map(n => n.trim());
      const colton = process.env.LUCI_COLTON_MOBILE || "";
      const mike = process.env.LUCI_MIKE_MOBILE || "";
      if (![colton, mike].every(n => /^\+1[2-9]\d{9}$/.test(n) && owners.includes(n)) || colton === mike) {
        console.error("Luci private callback destinations unavailable");
        return res.sendStatus(503);
      }
      const name = clean(fields.caller_name, 55).replace(/[^\p{L}\p{M} '’-]/gu, "").trim() || "Caller";
      const dial = number ? number.slice(0,3) + "-" + number.slice(3,6) + "-" + number.slice(6) : "number unavailable";
      const heating = route === "personal_heating" ||
        (personal && /\b(?:send|pass|give) (?:that|this|your (?:information|details)|these details) (?:along )?to mike for a heating callback\b/i.test(agentTurns.join(" ")));
      const address = clean(fields.service_address, 110).replace(/[^\p{L}\d #,.'’-]/gu, "").replace(/\s+/g," ");
      const title = heating ? "Heating callback for Mike" : personal ? "Personal callback for Colton" : "Urgent call to review";
      const notice = (urgent ? "Urgent. " : "") + title + ": " + name + ", " + dial;
      const texts = [{ to: colton, body: notice }];
      if (heating) texts.push({ to: mike, body: notice + (address ? ". Location: " + address : "") });
      else if (!personal && urgent) texts.push({to: mike, body: notice});
      const sent = await Promise.all(texts.map(async ({to, body}) => {
        try {
          const blocked = await result(db().from("sms_phone_suppressions").select("phone")
            .eq("company_id", company).eq("phone", to).maybeSingle());
          if (blocked) {
            console.warn("Luci private callback SMS suppressed");
            return true;
          }
          // Stable provider key for each owner across duplicate webhooks and retries.
          const id = createHmac("sha256", key).update("personal:" + call.call_id + ":" + to).digest("hex");
          await sendSentSms({ id, company_id: company, recipient: to, category: "transactional",
            body: "Air King - " + body + ". See Retell call history. Reply STOP to stop texts." });
          return true;
        } catch {
          console.error("Luci private callback SMS unconfirmed");
          return false;
        }
      }));
      return res.sendStatus(sent.every(Boolean) ? 204 : 503);
    }
    if (!urgent && fields.resolved_without_callback === true) return res.sendStatus(204);
    const issue = clean(fields.issue_description, 1400);
    const priority = /^PRIORITY WARRANTY\b/i.test(issue) ? "PRIORITY - Warranty"
      : /^PRIORITY ESTIMATE\b/i.test(issue) ? "PRIORITY - Replacement estimate" : "";
    const timing = clean(fields.preferred_timing);
    const summary = clean(call.call_analysis?.call_summary, 2900);
    if (!number && !email && !issue && !clean(fields.caller_name) && !clean(fields.service_address))
      return res.sendStatus(204);
    const inserted = await db().from("leads").insert({
      company_id: company, source: "phone", source_ref: "retell:" + call.call_id, status: "new",
      name: clean(fields.caller_name, 160) || "Luci phone inquiry",
      email, phone: number || null, address: clean(fields.service_address) || null,
      service_type: urgent ? "URGENT - Luci service call" : priority || "Luci service call",
      message: [urgent ? "URGENT - review immediately" : "", issue,
        timing && "Requested timing: " + timing, summary || "Review call in Retell."].filter(Boolean).join("\n"),
      metadata: { provider: "retell", call_id: call.call_id, is_emergency: urgent, preferred_timing: timing },
    });
    if (inserted.error && inserted.error.code !== "23505") return res.sendStatus(503);
    // Only new, authenticated urgent calls can notify the configured owners.
    // No caller data, transcript, or caller-supplied destination enters the SMS.
    if (!inserted.error && urgent && process.env.LUCI_ALERT_PHONES) {
      const recipients = [...new Set(process.env.LUCI_ALERT_PHONES.split(",").map(n => n.trim()))];
      if (recipients.length !== 2 || !recipients.every(n => /^\+1[2-9]\d{9}$/.test(n))) {
        console.error("Luci owner alert configuration invalid");
      } else {
        await Promise.all(recipients.map(async (recipient, index) => {
          try {
            const blocked = await result(db().from("sms_phone_suppressions").select("phone")
              .eq("company_id", company).eq("phone", recipient).maybeSingle());
            if (blocked) {
              console.warn("Luci owner alert suppressed", index);
              return;
            }
            const id = createHmac("sha256", key).update("luci:" + call.call_id + ":" + recipient).digest("hex");
            await sendSentSms({
              id, company_id: company, recipient, category: "transactional",
              body: "Air King: Luci flagged an urgent call. Open the CRM Leads Inbox now and coordinate the callback. Reply STOP to stop texts.",
            });
            console.info("Luci owner alert accepted", index);
          } catch {
            console.error("Luci owner alert could not be confirmed", index);
          }
        }));
      }
    }
    return res.sendStatus(204);
  }));

  registerQuoteAddOnLibrary(app);
  registerTextMessages(app);
  registerAcceptedQuotes(app);
  registerCustomerImport(app);
  app.use("/api/public", limit);
  registerCrownCatalog(app);
  app.options("/api/public/crown-care/catalog", (_req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Lead-Token" });
    res.sendStatus(204);
  });
  app.get("/api/public/crown-care/catalog", wrap(async (req, res) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    const source = await authorizedLeadSource(req, "website");
    res.json(publicCrownCatalog(await loadCrownCatalog(source.company_id)));
  }));
  app.get("/api/health", (_req, res) => res.set("Cache-Control", "no-store").json({ status: "ok", commit: process.env.RENDER_GIT_COMMIT || null }));
  app.get("/api/webhooks/meta/leadgen", (req, res) => {
    const mode = String(req.query["hub.mode"] || "");
    const token = String(req.query["hub.verify_token"] || "");
    const challenge = String(req.query["hub.challenge"] || "");
    const expected = process.env.META_VERIFY_TOKEN || "";
    if (mode === "subscribe" && expected && secureEqual(token, expected)) {
      res.type("text/plain").send(challenge);
      return;
    }
    res.sendStatus(403);
  });
  app.post(
    "/api/webhooks/meta/leadgen",
    wrap(async (req, res) => {
      const appSecret = process.env.META_APP_SECRET || "";
      const pageToken = process.env.META_PAGE_ACCESS_TOKEN || "";
      const signature = String(req.headers["x-hub-signature-256"] || "");
      if (!appSecret || !pageToken)
        throw Object.assign(new Error("Meta lead ads are not connected."), { status: 503 });
      if (!Buffer.isBuffer(req.rawBody) || !verifyMetaSignature(req.rawBody, signature, appSecret))
        throw Object.assign(new Error("Invalid Meta webhook signature."), { status: 401 });

      const changes = (Array.isArray(req.body?.entry) ? req.body.entry : []).flatMap((entry: Row) =>
        (Array.isArray(entry.changes) ? entry.changes : [])
          .filter((change: Row) => change.field === "leadgen" && change.value?.leadgen_id)
          .map((change: Row) => ({ page_id: entry.id, ...change.value })),
      );
      const source = await result(
        db().from("lead_sources").select("company_id,enabled").eq("source_key", "meta").eq("enabled", true).maybeSingle(),
      );
      if (!source) throw Object.assign(new Error("Meta lead intake is disabled."), { status: 503 });

      for (const change of changes) {
        const leadId = encodeURIComponent(String(change.leadgen_id));
        const params = new URLSearchParams({
          fields: "id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data",
          access_token: pageToken,
        });
        const response = await fetch(`https://graph.facebook.com/v24.0/${leadId}?${params}`, {
          signal: AbortSignal.timeout(15000),
        });
        const lead = await response.json() as Row;
        if (!response.ok) throw new Error(`Meta could not provide lead ${leadId}: ${String(lead?.error?.message || response.status).slice(0, 160)}`);
        const mapped = mapMetaLead(lead, change);
        const inserted = await db().from("leads").insert({
          ...mapped,
          company_id: source.company_id,
          source: "meta",
          status: "new",
        });
        if (inserted.error && inserted.error.code !== "23505") throw new Error(inserted.error.message);
      }
      res.status(200).json({ received: true });
    }),
  );
  app.options("/api/public/leads/:source", (_req, res) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Lead-Token",
    });
    res.sendStatus(204);
  });
  app.post(
    "/api/public/leads/:source",
    wrap(async (req, res) => {
      res.set("Access-Control-Allow-Origin", "*");
      const source = z.string().min(1).max(80).regex(/^[a-z0-9_-]+$/).parse(req.params.source);
      const leadSource = await authorizedLeadSource(req, source);
      const payload = z.object({
        name: z.string().trim().min(1).max(160),
        email: z.union([z.email(), z.literal("")]).optional(),
        phone: z.string().trim().max(40).optional(),
        address: z.string().trim().max(240).optional(),
        city: z.string().trim().max(100).optional(),
        state: z.string().trim().max(40).optional(),
        postal_code: z.string().trim().max(20).optional(),
        service_type: z.string().trim().max(120).optional(),
        message: z.string().trim().max(5000).optional(),
        source_ref: z.string().trim().max(200).optional(),
        website: z.string().max(0).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }).parse(req.body);
      const { website: _honeypot, ...lead } = payload;
      const metadata = lead.metadata?.crownCare === undefined ? lead.metadata
        : currentCrownInquiryMetadata(lead.metadata, await loadCrownCatalog(leadSource.company_id));
      const inserted = await db()
        .from("leads")
        .insert({
          ...lead,
          metadata,
          email: lead.email || null,
          source_ref: lead.source_ref || null,
          company_id: leadSource.company_id,
          source: source,
          status: "new",
        })
        .select("id")
        .single();
      if (inserted.error && inserted.error.code !== "23505") throw new Error(inserted.error.message);
      const row = inserted.data;
      res.status(row ? 201 : 200).json({ accepted: true, duplicate: !row, lead_id: row?.id || null });
    }),
  );
  app.get(
    "/api/crm/lead-sources",
    wrap(async (req, res) => {
      const c = await caller(req, true);
      const rows = await result(
        db()
          .from("lead_sources")
          .select("id,name,source_key,enabled,secret")
          .eq("company_id", c.company)
          .order("name"),
      );
      res.json(rows.map((row: Row) => ({
        ...row,
        endpoint: `${origin()}/api/public/leads/${row.source_key}`,
      })));
    }),
  );
  app.get(
    "/api/crm/config",
    wrap(async (req, res) => {
      const c = await caller(req);
      const config = await settings(c.company);
      res.json({
        settings: config,
        role: c.role,
        triggers,
        conditionFields,
        mergeFields,
        connections: {
          stripe: !!process.env.STRIPE_SECRET_KEY,
          stripe_mode: process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_")
            ? "live"
            : "test",
          stripe_webhook: !!process.env.STRIPE_WEBHOOK_SECRET,
          twilio: smsProvider() === "twilio" && smsConfigured(),
          sms: smsConfigured() && (smsProvider() !== "sentdm" || sentReadiness(process.env, c.company).ready),
          sentdm_readiness: smsProvider() === "sentdm" ? sentReadiness(process.env, c.company) : null,
          sms_provider: smsProvider(),
          sentdm: sentConfigured(),
          sms_marketing: smsProvider() === "twilio" && smsConfigured(),
          email: !!process.env.RESEND_API_KEY,
          email_webhook: !!process.env.RESEND_WEBHOOK_SECRET,
          worker: !!process.env.CRM_WORKER_SECRET,
          unsubscribe: !!process.env.COMMUNICATION_SIGNING_SECRET,
          marketing: process.env.MARKETING_SENDING_ENABLED === "true",
          marketing_address: !!process.env.MARKETING_POSTAL_ADDRESS,
          meta: !!process.env.META_APP_SECRET && !!process.env.META_PAGE_ACCESS_TOKEN && !!process.env.META_VERIFY_TOKEN,
          meta_webhook: `${origin()}/api/webhooks/meta/leadgen`,
          surcharge_available: directCheckoutReady(c.company) || surchargeReady(c.company),
        },
      });
    }),
  );
  app.put(
    "/api/crm/config",
    wrap(async (req, res) => {
      const c = await caller(req, true);
      const schema = z.object({
        company_name: z.string().min(1).max(120),
        timezone: z.string().refine((x) => {
          try {
            new Intl.DateTimeFormat("en", { timeZone: x });
            return true;
          } catch {
            return false;
          }
        }),
        sms_start: z.number().int().min(0).max(23),
        sms_end: z.number().int().min(1).max(24),
        sending_enabled: z.boolean(),
        payments_enabled: z.boolean(),
        fee_enabled: z.boolean(),
        fee_basis_points: z.number().int().min(0).max(300),
        fee_fixed_cents: z.number().int().min(0).max(100),
        sender_name: z.string().min(1).max(120),
        sender_email: z.union([z.email(), z.literal("")]),
        reply_to_email: z.union([z.email(), z.literal("")]),
        review_url: z.union([
          z.url().refine((s) => s.startsWith("https://")),
          z.literal(""),
        ]),
      });
      const data = schema.parse(req.body);
      if (data.sms_start >= data.sms_end)
        throw new Error("Sending start time must be before the end time.");
      if (data.fee_enabled && (!(directCheckoutReady(c.company) || surchargeReady(c.company)) || data.fee_basis_points !== 300 || data.fee_fixed_cents !== 0))
        throw new Error("Complete Stripe checkout setup first. Credit-card fees are capped at 3% with no fixed fee.");
      if (
        data.payments_enabled &&
        (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET)
      )
        throw new Error(
          "Connect Stripe and its webhook before enabling payments.",
        );
      await result(
        db()
          .from("crm_settings")
          .update({ data, updated_at: new Date().toISOString() })
          .eq("company_id", c.company),
      );
      res.json({ message: "Settings saved" });
    }),
  );
  for (const [path, table, schema] of [
    ["templates", "message_templates", templateSchema],
    ["automations", "automations", automationSchema],
  ] as const) {
    app.get(
      "/api/crm/" + path,
      wrap(async (req, res) => {
        const c = await caller(req);
        const rows = await result(
          db()
            .from(table)
            .select("*")
            .eq("company_id", c.company)
            .order("created_at"),
        );
        const runs =
          path === "automations"
            ? await result(
                db()
                  .from("automation_runs")
                  .select("automation_id,status")
                  .eq("company_id", c.company),
              )
            : [];
        res.json(
          rows.map((r: Row) => ({
            ...r,
            ...(path === "automations"
              ? {
                  runs_count: runs.filter((x: Row) => x.automation_id === r.id)
                    .length,
                  success_count: runs.filter(
                    (x: Row) =>
                      x.automation_id === r.id && x.status === "completed",
                  ).length,
                  failure_count: runs.filter(
                    (x: Row) =>
                      x.automation_id === r.id && x.status === "failed",
                  ).length,
                }
              : {}),
          })),
        );
      }),
    );
    const save = wrap(async (req, res) => {
      const c = await caller(req, true);
      const data: any = schema.parse(req.body);
      if (path === "templates") {
        merge(data.body, {});
        merge(data.subject, {});
        if (data.channel === "sms" && data.body.length > 1500)
          throw new Error("Keep text messages under 1,500 characters.");
      }
      if (path === "automations") requireAutomationProviders(data);
      if (path === "automations")
        for (const step of data.steps) {
          if (["email", "sms"].includes(step.action)) {
            if (!step.template_id)
              throw new Error("Choose a message template for each send step.");
            const t = await entity(
              "message_templates",
              step.template_id,
              c.company,
            );
            if (t.channel !== step.action || t.archived)
              throw new Error(
                "Choose an available template for the selected channel.",
              );
          }
        }
      if (req.params.id) {
        await entity(table, String(req.params.id), c.company);
        await updateVersioned(db(),table,{id:String(req.params.id),company_id:c.company,updated_at:req.body.updated_at},
          {...data,updated_at:new Date().toISOString()});
      } else
        await result(
          db()
            .from(table)
            .insert({ ...data, company_id: c.company }),
        );
      res.json({ message: "Saved" });
    });
    app.post("/api/crm/" + path, save);
    app.put("/api/crm/" + path + "/:id", save);
  }
  app.post(
    "/api/crm/automations/:id/toggle",
    wrap(async (req, res) => {
      const c = await caller(req, true);
      const enabled = z.boolean().parse(req.body.enabled);
      const automation = await entity(
        "automations",
        String(req.params.id),
        c.company,
      );
      requireAutomationProviders({ enabled, steps: automation.steps });
      if(enabled) {
        await updateVersioned(db(),"automations",{id:String(req.params.id),company_id:c.company,updated_at:req.body.updated_at},
          {enabled,updated_at:new Date().toISOString()});
      } else {
        // Turning off must always work; advancing the version rejects stale editor saves.
        await result(db().from("automations").update({enabled:false,updated_at:new Date().toISOString()})
          .eq("id",automation.id).eq("company_id",c.company));
      }
      res.json({ enabled });
    }),
  );
  app.get(
    "/api/crm/runs",
    wrap(async (req, res) => {
      const c = await caller(req);
      res.json(
        await result(
          db()
            .from("automation_runs")
            .select("*")
            .eq("company_id", c.company)
            .order("created_at", { ascending: false })
            .limit(200),
        ),
      );
    }),
  );
  app.get(
    "/api/crm/messages",
    wrap(async (req, res) => {
      const c = await caller(req);
      res.json(
        await result(
          db()
            .from("communications")
            .select("*")
            .eq("company_id", c.company)
            .order("created_at", { ascending: false })
            .limit(200),
        ),
      );
    }),
  );
  app.post(
    "/api/crm/starters",
    wrap(async (req, res) => {
      const c = await caller(req, true);
      // Company advisory lock in SQL provides serialized installation across requests.
      const existing = await result(
        db()
          .from("automations")
          .select("id")
          .eq("company_id", c.company)
          .limit(1),
      );
      if (existing.length)
        throw new Error(
          "Starter setup is already complete. You can add or duplicate automations individually.",
        );
      const definitions = [];
      for (const [name, trigger, bodyKey, category, steps] of starters) {
        const templates = [];
        for (const channel of ["email", "sms"])
          templates.push({
            purpose: bodyKey,
            name: name + " — " + (channel === "sms" ? "Text" : "Email"),
            description: "Editable Air King starter",
            channel,
            category,
            subject:
              bodyKey === "receipt" ? "Thank you for your payment" : name,
            body: bodies[bodyKey],
            active: true,
          });
        definitions.push({
          name,
          trigger,
          description: name + " — edit timing and messages before enabling.",
          templates,
          steps: steps.map(([wait_minutes, action]) => ({
            wait_minutes,
            action,
            conditions: [],
          })),
        });
      }
      await result(
        db().rpc("crm_install_starters", {
          p_company: c.company,
          p_definitions: definitions,
        }),
      );
      res.json({ message: "Starter automations created. All are turned off." });
    }),
  );
  app.get("/api/crm/replies", wrap(async (req, res) => {
    const c = await caller(req);
    const page = z.coerce.number().int().min(0).max(100000).parse(req.query.page || 0);
    const history = req.query.history === "true";
    let query = db().from("communication_events").select("*")
      .eq("company_id", c.company).eq("channel", "sms")
      .in("event_type", ["sms.received", "customer.opted_out"])
      .order("created_at", {ascending: false}).order("id");
    if (!history) query = query.is("read_at", null);
    res.json(await result(query.range(page * 100, page * 100 + 99)));
  }));
  app.post("/api/crm/replies/:id/read", wrap(async (req, res) => {
    const c = await caller(req);
    const id = z.string().uuid().parse(req.params.id);
    const rows = await result(db().from("communication_events")
      .update({read_at: new Date().toISOString(), read_by: c.id})
      .eq("company_id", c.company).eq("id", id).eq("channel", "sms")
      .in("event_type", ["sms.received", "customer.opted_out"]).is("read_at", null).select("id"));
    // Missing/foreign/already-read IDs do not reveal any other company's records.
    res.json({updated: rows.length});
  }));
  app.get("/api/crm/customers/:id/sms", wrap(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const c = await caller(req);
    res.json(await customerSmsReadiness(c.company, String(req.params.id)));
  }));
  app.post("/api/crm/customers/:id/sms", wrap(async (req, res) => {
    const c = await caller(req);
    const input = z.object({body:z.string().trim().min(1).max(1600).refine(value => !value.includes("{{")), recipient:z.string().min(1).max(20)}).strict().parse(req.body);
    const requestKey = z.string().uuid().parse(req.headers["idempotency-key"]);
    try {
      const message = await queueCustomerSms(c.company, String(req.params.id), c.id, requestKey, input.body, input.recipient);
      res.json({message});
    } catch (error:any) {
      // A database/history failure may follow durable queue insertion. Preserve
      // the client's request key and hide database internals on uncertain errors.
      if (!error.status) throw Object.assign(new Error("Queue confirmation unavailable. Retry the same request to confirm its status."), {status:503});
      throw error;
    }
  }));
  app.get("/api/crm/sms-readiness", wrap(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const c = await caller(req, true);
    const config = await settings(c.company);
    const pending = await result(db().from("provider_webhook_events").select("created_at,next_attempt_at")
      .eq("payload->>company_id", c.company).is("processed_at", null).order("created_at").limit(100));
    const processed = await result(db().from("provider_webhook_events").select("processed_at")
      .eq("payload->>company_id", c.company).not("processed_at", "is", null).order("processed_at", {ascending:false}).limit(1));
    res.json({provider:smsProvider(), local: smsProvider() === "sentdm" ? sentReadiness(process.env,c.company) : {ready:smsConfigured()},
      sending_enabled:!!config.sending_enabled, worker_secret_configured:!!process.env.CRM_WORKER_SECRET,
      worker_schedule_verified:false, last_callback_processed_at:processed[0]?.processed_at || null,
      pending_callbacks_observed:pending.length, pending_count_capped:pending.length === 100,
      oldest_pending_callback_at:pending[0]?.created_at || null,
      note:"Read-only observation. Secret presence and past callback processing do not prove a worker is currently scheduled. Do not invoke the tick endpoint as a health check."});
  }));
  app.get(
    "/api/crm/customers/:id/history",
    wrap(async (req, res) => {
      const c = await caller(req);
      await entity("customers", String(req.params.id), c.company);
      const [events, messages, prefs] = await Promise.all([
        result(
          db()
            .from("communication_events")
            .select("*")
            .eq("company_id", c.company)
            .eq("customer_id", req.params.id)
            .order("created_at", { ascending: false })
            .limit(200),
        ),
        result(
          db()
            .from("communications")
            .select("*")
            .eq("company_id", c.company)
            .eq("customer_id", req.params.id)
            .order("created_at", { ascending: false })
            .limit(200),
        ),
        result(
          db()
            .from("customer_communication_preferences")
            .select("*")
            .eq("company_id", c.company)
            .eq("customer_id", req.params.id)
            .maybeSingle(),
        ),
      ]);
      res.json({ events, messages, preferences: prefs });
    }),
  );
  app.put(
    "/api/crm/customers/:id/preferences",
    wrap(async (req, res) => {
      const c = await caller(req);
      const row = await entity("customers", String(req.params.id), c.company);
      const p = z
        .object({
          email_transactional: z.boolean(),
          sms_transactional: z.boolean(),
          email_marketing: z.boolean(),
          sms_marketing: z.boolean(),
          consent_source: z.string().min(3).max(500),
        })
        .parse(req.body);
      await result(
        db()
          .from("customer_communication_preferences")
          .upsert({
            ...p,
            company_id: c.company,
            customer_id: row.id,
            consent_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }),
      );
      await event(
        { company_id: c.company, customer_id: row.id, actor_id: c.id },
        "preferences.updated",
        p,
      );
      res.json({ message: "Preferences saved" });
    }),
  );
  app.post("/api/crm/customers/:id/service-text-consent", wrap(async (req,res)=>{
    const c=await caller(req);
    z.object({confirmed:z.literal(true)}).strict().parse(req.body);
    const customer=await entity("customers",String(req.params.id),c.company);
    const contact=customer.data.contacts?.find((x:Row)=>x.role==='Primary') || customer.data.contacts?.[0] || {};
    const recipient=phone(contact.phone);
    const prefs=await result(db().from("customer_communication_preferences").select("*").eq("company_id",c.company).eq("customer_id",customer.id).maybeSingle());
    const suppression=await result(db().from("sms_phone_suppressions").select("phone").eq("company_id",c.company).eq("phone",recipient).maybeSingle());
    if(prefs?.sms_stopped || suppression) throw Object.assign(new Error("This customer or phone has opted out. Recording permission here cannot remove that block."),{status:400});
    if(prefs?.sms_transactional) {res.json({recorded:true});return;}
    const source="Staff confirmed the customer agreed to service and invoice texts while adding the customer. Original agreement date was not supplied.";
    await result(db().from("customer_communication_preferences").upsert({company_id:c.company,customer_id:customer.id,sms_transactional:true,consent_source:source,updated_at:new Date().toISOString()}));
    await event({company_id:c.company,customer_id:customer.id,actor_id:c.id},"preferences.updated",{sms_transactional:true,consent_source:source,original_consent_date:null});
    res.json({recorded:true});
  }));
  app.post(
    "/api/crm/:kind/:id/link",
    wrap(async (req, res) => {
      const c = await caller(req);
      const kind = z.enum(["quote", "invoice"]).parse(req.params.kind);
      const row = await entity(kind + "s", String(req.params.id), c.company);
      res.json({ url: await linkFor(row, kind) });
    }),
  );
  app.get("/api/crm/:kind/:id/sms-readiness", wrap(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const c = await caller(req);
    const kind = z.enum(["quote", "invoice"]).parse(req.params.kind);
    const row = await entity(kind + "s", String(req.params.id), c.company);
    const customer = references(row, kind).customer_id;
    res.json({...await customerSmsReadiness(c.company, customer), customer_id:customer});
  }));
  app.post(
    "/api/crm/:kind/:id/send",
    wrap(async (req, res) => {
      const c = await caller(req);
      const kind = z.enum(["quote", "invoice"]).parse(req.params.kind);
      const row = await entity(kind + "s", String(req.params.id), c.company);
      const channels = z
        .array(z.enum(["email", "sms"]))
        .min(1)
        .max(2)
        .parse(req.body.channels);
      const requestKey = key(req);
      requireSmsForChannels(channels);
      const messages = [];
      for (const channel of Array.from(new Set(channels))) {
        const defaultTemplate = await result(
          db()
            .from("message_templates")
            .select("*")
            .eq("company_id", c.company)
            .eq("purpose", kind)
            .eq("channel", channel)
            .eq("active", true)
            .eq("archived", false)
            .limit(1),
        );
        const template = req.body.template_id
          ? await entity(
              "message_templates",
              z.string().uuid().parse(req.body.template_id),
              c.company,
            )
          : defaultTemplate[0] || {
              channel,
              category: "transactional",
              subject:
                kind === "quote"
                  ? "Your Air King Mechanical quote is ready."
                  : "Your Air King Mechanical invoice is ready.",
              body: bodies[kind],
            };
        if (
          template.channel !== channel ||
          template.archived ||
          template.active === false
        )
          throw new Error("Choose an active template for this channel.");
        messages.push(
          await queueMessage(
            references(row, kind),
            channel,
            kind === 'quote'
              ? { ...template, body: quoteEfficiencyDeliveryBody(template.body, row.data?.options) }
              : template,
            `manual:${c.company}:${requestKey}:${channel}`,
            "document_delivery",
            c.id,
          ),
        );
      }
      if (kind === "invoice" && row.data?.status === "Draft") {
        await result(
          db()
            .from("invoices")
            .update({
              data: {
                ...row.data,
                status: "Sent",
                sentDate: new Date().toISOString().slice(0, 10),
              },
              updated_at: new Date().toISOString(),
            })
            .eq("id", row.id)
            .eq("company_id", c.company),
        );
      }
      res.json({
        message: "Delivery queued. Check the customer timeline for results.",
        messages,
      });
    }),
  );
  app.get(
    "/api/crm/referrals",
    wrap(async (req, res) => {
      const c = await caller(req);
      await result(
        db()
          .from("coupons")
          .update({ status: "expired", updated_at: new Date().toISOString() })
          .eq("company_id", c.company)
          .eq("status", "active")
          .lt("expires_at", new Date().toISOString()),
      );
      const [referrals, coupons] = await Promise.all([
        result(
          db()
            .from("referrals")
            .select("*")
            .eq("company_id", c.company)
            .order("created_at", { ascending: false }),
        ),
        result(
          db()
            .from("coupons")
            .select("*")
            .eq("company_id", c.company)
            .order("created_at", { ascending: false }),
        ),
      ]);
      res.json({ referrals, coupons });
    }),
  );
  app.post(
    "/api/crm/referrals",
    wrap(async (req, res) => {
      const c = await caller(req);
      const input = z
        .object({
          referring_customer_id: z.string().min(1).max(100),
          referred_customer_id: z.string().min(1).max(100),
          completed_job_id: z
            .union([z.string().min(1).max(100), z.null()])
            .optional()
            .default(null),
          expires_at: z.iso.datetime(),
          notes: z.string().max(1000).default(""),
        })
        .parse(req.body);
      const coupon = await result(
        db().rpc("crm_issue_referral", {
          p_company: c.company,
          p_referrer: input.referring_customer_id,
          p_referred: input.referred_customer_id,
          p_job: input.completed_job_id,
          p_actor: c.id,
          p_expires: input.expires_at,
          p_notes: input.notes,
        }),
      );
      const row = Array.isArray(coupon) ? coupon[0] : coupon;
      await event(
        {
          company_id: c.company,
          customer_id: row.customer_id,
          job_id: input.completed_job_id || null,
          coupon_id: row.id,
          actor_id: c.id,
        },
        "coupon.issued",
        { coupon_id: row.id, amount_cents: row.amount_cents },
        `coupon-issued:${row.id}`,
      );
      res.json({ message: "$25 referral coupon created", coupon: row });
    }),
  );
  app.post(
    // Keep this distinct from /api/crm/:kind/:id/send. Express matches routes
    // in registration order, so a coupon /send request was being treated as a
    // quote/invoice delivery before it could reach this handler.
    "/api/crm/coupons/:id/email",
    wrap(async (req, res) => {
      const c = await caller(req);
      const coupon = await entity("coupons", String(req.params.id), c.company);
      if (
        coupon.status !== "active" ||
        (coupon.expires_at && Date.parse(coupon.expires_at) <= Date.now())
      )
        throw new Error("Only an active, unexpired coupon can be emailed.");
      const templates = await result(
        db()
          .from("message_templates")
          .select("*")
          .eq("company_id", c.company)
          .eq("purpose", "referral_coupon")
          .eq("channel", "email")
          .eq("active", true)
          .eq("archived", false)
          .limit(1),
      );
      if (!templates[0])
        throw new Error("The referral coupon email template is unavailable.");
      const message = await queueMessage(
        references(coupon, "coupon"),
        "email",
        templates[0],
        `coupon:${coupon.id}:${key(req)}`,
        "referral_coupon",
        c.id,
      );
      await result(
        db()
          .from("coupons")
          .update({
            emailed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", coupon.id)
          .eq("company_id", c.company),
      );
      res.json({
        message: "Referral coupon email queued",
        communication: message,
      });
    }),
  );
  app.post(
    "/api/crm/coupons/:id/remind",
    wrap(async (req, res) => {
      const c = await caller(req);
      const coupon = await entity("coupons", String(req.params.id), c.company);
      if (
        coupon.status !== "active" ||
        (coupon.expires_at && Date.parse(coupon.expires_at) <= Date.now())
      )
        throw new Error("This coupon is no longer available for reminders.");
      const templates = await result(
        db()
          .from("message_templates")
          .select("*")
          .eq("company_id", c.company)
          .eq("purpose", "coupon_reminder")
          .eq("channel", "email")
          .eq("active", true)
          .eq("archived", false)
          .limit(1),
      );
      if (!templates[0])
        throw new Error("The coupon reminder template is unavailable.");
      const message = await queueMessage(
        references(coupon, "coupon"),
        "email",
        templates[0],
        `coupon-reminder:${coupon.id}:${key(req)}`,
        "coupon_reminder",
        c.id,
      );
      await result(
        db()
          .from("coupons")
          .update({
            reminder_sent_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", coupon.id)
          .eq("company_id", c.company),
      );
      res.json({ message: "Coupon reminder queued", communication: message });
    }),
  );
  app.post(
    "/api/crm/coupons/:id/redeem",
    wrap(async (req, res) => {
      const c = await caller(req);
      const coupon = await entity("coupons", String(req.params.id), c.company);
      if (coupon.status !== "active")
        throw new Error("This coupon is not active.");
      if (coupon.expires_at && Date.parse(coupon.expires_at) <= Date.now())
        throw new Error("This coupon has expired.");
      const invoiceId = z
        .union([z.string().min(1).max(100), z.literal("")])
        .parse(req.body.invoice_id || "");
      if (invoiceId) {
        const invoice = await entity("invoices", invoiceId, c.company);
        if (invoice.customer_id !== coupon.customer_id)
          throw new Error("Choose an invoice for the coupon customer.");
      }
      const changed = await result(
        db()
          .from("coupons")
          .update({
            status: "used",
            used_at: new Date().toISOString(),
            used_invoice_id: invoiceId || null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", coupon.id)
          .eq("company_id", c.company)
          .eq("status", "active")
          .select(),
      );
      if (!changed[0]) throw new Error("This coupon was already updated.");
      await event(
        {
          company_id: c.company,
          customer_id: coupon.customer_id,
          coupon_id: coupon.id,
          invoice_id: invoiceId || null,
          actor_id: c.id,
        },
        "coupon.redeemed",
        { amount_cents: coupon.amount_cents },
        `coupon-redeemed:${coupon.id}`,
      );
      res.json({ message: "Coupon marked as used", coupon: changed[0] });
    }),
  );
  app.post(
    "/api/crm/quotes/:id/convert",
    wrap(async (req, res) => {
      const c = await caller(req);
      const input = z
        .object({
          option: z.string().trim().min(1).max(30),
          addons: z
            .array(
              z
                .string()
                .regex(/^[a-z0-9-]+$/)
                .max(80),
            )
            .max(20)
            .default([]),
        })
        .parse(req.body);
      const conversion = await result(
        db().rpc("crm_staff_convert_quote", {
          p_company: c.company,
          p_actor: c.id,
          p_quote: String(req.params.id),
          p_option: input.option,
          p_addons: input.addons,
        }),
      );
      res.json({
        message: "Quote accepted and sent to scheduling",
        ...conversion,
      });
    }),
  );
  app.post(
    "/api/crm/invoices/:id/void",
    wrap(async (req, res) => {
      const c = await caller(req, true);
      await result(
        db().rpc("crm_void_invoice", {
          p_invoice: String(req.params.id),
          p_company: c.company,
        }),
      );
      res.json({ message: "Invoice voided" });
    }),
  );
  app.get(
    "/api/crm/invoices/:id/payments",
    wrap(async (req, res) => {
      const c = await caller(req);
      await entity("invoices", String(req.params.id), c.company);
      res.json(
        await result(
          db()
            .from("payments")
            .select("*")
            .eq("invoice_id", req.params.id)
            .eq("company_id", c.company)
            .order("created_at", { ascending: false }),
        ),
      );
    }),
  );
  app.post(
    "/api/crm/invoices/:id/payments",
    wrap(async (req, res) => {
      const c = await caller(req);
      const row = await entity("invoices", String(req.params.id), c.company);
      await reconcileDirectPayments(row.id);
      const method = z
        .enum(["Cash", "Check", "ACH", "Other"])
        .parse(req.body.method);
      const payment = await result(
        db().rpc("crm_record_payment", {
          p_invoice: row.id,
          p_company: c.company,
          p_amount: cents(req.body.amount),
          p_method: method,
          p_external: `manual:${c.company}:${key(req)}`,
          p_actor: c.id,
          p_reference: z
            .string()
            .max(300)
            .parse(req.body.reference || ""),
        }),
      );
      res.json({ message: "Payment recorded", payment });
    }),
  );
  app.get(
    "/api/public/documents/:token",
    wrap(async (req, res) => {
      const { kind, row } = await publicDocument(String(req.params.token));
      const config = await settings(row.company_id);
      await result(
        db().rpc("crm_document_lifecycle", {
          p_kind: kind,
          p_id: row.id,
          p_company: row.company_id,
          p_action: "viewed",
        }),
      );
      const payments =
        kind === "invoice"
          ? await result(
              db()
                .from("payments")
                .select(
                  "amount_cents,fee_cents,method,source,paid_at,receipt_url",
                )
                .eq("invoice_id", row.id)
                .order("created_at"),
            )
          : [];
      res.json({
        kind,
        document: publicFields(kind, row.data),
        company: config.company_name,
        payments,
        payments_enabled:
          config.payments_enabled && !!process.env.STRIPE_SECRET_KEY && !!process.env.STRIPE_WEBHOOK_SECRET,
        fee_enabled: directCheckoutReady(row.company_id) ? invoiceFeeBps(row.data, config) > 0 : surchargeEnabled(row.company_id, config),
        fee_basis_points: directCheckoutReady(row.company_id) ? invoiceFeeBps(row.data, config) : 0,
        stripe_publishable_key: directCheckoutReady(row.company_id) ? process.env.STRIPE_PUBLISHABLE_KEY : undefined,
      });
    }),
  );
  app.post(
    "/api/public/documents/:token/decision",
    wrap(async (req, res) => {
      const { kind, row } = await publicDocument(String(req.params.token));
      if (kind !== "quote") throw new Error("This is not a quote.");
      const d = z
        .object({
          name: z.string().trim().min(2).max(150),
          decision: z.enum(["accepted", "declined"]),
          signature: z.string().max(150).default(""),
          option: z.string().max(30).default(""),
          addons: z
            .array(
              z
                .string()
                .regex(/^[a-z0-9-]+$/)
                .max(80),
            )
            .max(20)
            .default([]),
          message: z.string().max(2000).default(""),
          confirmed: z.boolean(),
        })
        .parse(req.body);
      if (d.decision === "accepted" && !d.confirmed)
        throw new Error(
          "Confirm that your typed name is your electronic signature.",
        );
      const decision = await result(
        db().rpc("crm_decide_quote", {
          p_quote: row.id,
          p_company: row.company_id,
          p_name: d.name,
          p_decision: d.decision,
          p_signature: d.signature,
          p_option: d.option,
          p_addons: d.addons,
          p_message: d.message,
        }),
      );
      res.json({ decision: decision.decision });
    }),
  );
  registerCardCheckout(app, wrap);
  app.post(
    "/api/public/documents/:token/checkout",
    wrap(async (req, res) => {
      const { kind, row } = await publicDocument(String(req.params.token));
      if (kind !== "invoice") throw new Error("Only invoices can be paid.");
      const config = await settings(row.company_id);
      if (!config.payments_enabled)
        throw new Error(
          "Online payments are not enabled yet. Please contact Air King.",
        );
      if (!process.env.STRIPE_WEBHOOK_SECRET) throw new Error("Stripe payment confirmation is not configured. Please contact Air King.");
      if (directCheckoutReady(row.company_id)) {
        await reconcileDirectPayments(row.id);
        const old = await result(db().from("checkout_attempts").select("session_url").eq("invoice_id",row.id)
          .eq("checkout_kind","hosted").in("state",["reserved","open"]).gt("expires_at",new Date().toISOString()).limit(1).maybeSingle());
        if(old?.session_url) { res.json({url:old.session_url}); return; }
        res.json({mode:"direct"}); return;
      }
      const checkoutClient = stripe();
      const attempt = await result(
        db().rpc("crm_reserve_surcharge_checkout", {
          p_invoice: row.id,
          p_company: row.company_id,
          p_surcharge_basis_points: surchargeEnabled(row.company_id, config) ? 300 : 0,
        }),
      );
      if (attempt.session_url) {
        res.json({ url: attempt.session_url });
        return;
      }
      const expiresAt = Math.floor(new Date(attempt.expires_at).getTime() / 1000);
      if (!Number.isFinite(expiresAt) || expiresAt < Math.floor(Date.now()/1000) + 31*60)
        throw new Error("This checkout reservation is expiring. Please try again after it expires, or contact Air King.");
      const withSurcharge = attempt.surcharge_basis_points === 300;
      const base = `${origin()}/#/customer/${req.params.token}`;
      const session = await checkoutClient.checkout.sessions.create(
        {
          mode: "payment",
          ...surchargeCheckoutOptions(withSurcharge),
          integration_identifier: "air_king_crm_full_balance_qmzpvrta",
          client_reference_id: attempt.id,
          line_items: [
            {
              price_data: {
                currency: "usd",
                unit_amount: attempt.amount_cents,
                product_data: { name: `Air King invoice ${documentNumber(row.data) || row.id}` },
              },
              quantity: 1,
            },
          ],
          metadata: { attempt_id: attempt.id, ...(withSurcharge ? { surcharge_cap_bps: "300" } : {}) },
          payment_intent_data: { metadata: { attempt_id: attempt.id } },
          success_url: base + "?payment=processing",
          cancel_url: base,
          expires_at: expiresAt,
        },
        { idempotencyKey: "checkout:" + attempt.id, ...(withSurcharge ? { apiVersion: SURCHARGE_API_VERSION } : {}) },
      );
      await result(
        db()
          .from("checkout_attempts")
          .update({
            state: "open",
            session_id: session.id,
            session_url: session.url,
          })
          .eq("id", attempt.id)
          .eq("state", "reserved"),
      );
      res.json({ url: session.url });
    }),
  );
  app.post(
    "/api/public/unsubscribe/:token",
    wrap(async (req, res) => {
      const data = readUnsubscribe(String(req.params.token));
      await entity("customers", data.customer, data.company);
      await result(
        db().from("customer_communication_preferences").upsert({
          customer_id: data.customer,
          company_id: data.company,
          email_marketing: false,
          sms_marketing: false,
          updated_at: new Date().toISOString(),
        }),
      );
      await event(
        { company_id: data.company, customer_id: data.customer },
        "customer.opted_out",
        { scope: "marketing" },
      );
      res.json({
        message: "You have been unsubscribed from marketing messages.",
      });
    }),
  );
  app.post(
    "/api/webhooks/stripe",
    wrap(async (req, res) => {
      if (!process.env.STRIPE_WEBHOOK_SECRET)
        throw new Error("Stripe webhook is not configured.");
      // Configuration errors are distinct from an invalid request signature.
      const webhookClient = stripe();
      let e: Stripe.Event;
      try {
        e = webhookClient.webhooks.constructEvent(
          req.rawBody as Buffer,
          req.headers["stripe-signature"] as string,
          process.env.STRIPE_WEBHOOK_SECRET,
        );
      } catch {
        res.status(400).json({ error: "Invalid webhook signature." });
        return;
      }
      if (e.type.startsWith("payment_intent.")) {
        const pi = e.data.object as Stripe.PaymentIntent;
        if (pi.metadata?.checkout_kind === "direct" && pi.metadata.attempt_id) {
          const a = await entity("checkout_attempts",pi.metadata.attempt_id);
          if(a.checkout_kind !== "direct" || (a.payment_intent_id && a.payment_intent_id !== pi.id)) throw new Error("Payment reference mismatch.");
          if(e.type === "payment_intent.succeeded") await settleDirectPayment(a,e.id,e.type);
          else await reconcileDirectPayments(a.invoice_id);
        }
      } else if (
        [
          "checkout.session.completed",
          "checkout.session.async_payment_succeeded",
        ].includes(e.type)
      ) {
        const s = e.data.object as Stripe.Checkout.Session;
        if (s.payment_status === "paid") {
          const a = await entity(
            "checkout_attempts",
            s.metadata?.attempt_id || "",
          );
          // Retrieve preview fields directly; webhook endpoint versions may omit them.
          const paidSession = a.surcharge_basis_points === 300
            ? await stripe().checkout.sessions.retrieve(s.id, {}, { apiVersion: SURCHARGE_API_VERSION }) as SurchargeSession
            : s;
          const intent = await stripe().paymentIntents.retrieve(
            String(paidSession.payment_intent), { expand: ["latest_charge"] },
          );
          const fee = verifiedSurcharge(paidSession, intent, { id: a.id, session_id: a.session_id, amount_cents: a.amount_cents, surcharge_basis_points: a.surcharge_basis_points },
            /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY || ""));
          const charge = intent.latest_charge as Stripe.Charge;
          const card = charge?.payment_method_details?.card;
          await result(
            db().rpc("crm_record_surcharge_payment", {
              p_invoice: a.invoice_id,
              p_company: a.company_id,
              p_amount: a.amount_cents,
              p_method: card ? `${card.brand} •••• ${card.last4}` : "Card",
              p_external: intent.id,
              p_attempt: a.id,
              p_event: e.id,
              p_event_type: e.type,
              p_fee: fee,
              p_receipt: charge?.receipt_url || null,
            }),
          );
        }
      } else if (
        [
          "checkout.session.expired",
          "checkout.session.async_payment_failed",
        ].includes(e.type)
      ) {
        const s = e.data.object as Stripe.Checkout.Session;
        const attempt = await result(
          db()
            .from("checkout_attempts")
            .select("*")
            .eq("session_id", s.id)
            .maybeSingle(),
        );
        if (attempt) {
          await result(
            db()
              .from("checkout_attempts")
              .update({
                state: e.type.endsWith("expired") ? "expired" : "failed",
              })
              .eq("id", attempt.id)
              .neq("state", "paid"),
          );
          const inv = await entity(
            "invoices",
            attempt.invoice_id,
            attempt.company_id,
          );
          await event(
            references(inv, "invoice"),
            "payment.failed",
            { session_id: s.id },
            e.id,
          );
        }
      }
      res.json({ received: true });
    }),
  );
  app.post("/api/webhooks/sentdm", wrap(async (req, res) => {
    if (!sentConfigured() || !Buffer.isBuffer(req.rawBody)) { res.sendStatus(503); return; }
    const verified = authenticateSentWebhook(req.rawBody, req.headers);
    if (!verified) { res.sendStatus(403); return; }
    const body = req.body;
    const payload = body?.payload;
    if (!payload || payload.account_id !== process.env.SENT_DM_ACCOUNT_ID) { res.sendStatus(403); return; }
    const createdAt = payload.updated_at || body.timestamp;
    if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) { res.sendStatus(400); return; }
    const id = verified.eventKey;
    const contact = body.event === "contact.opt_out";
    if (contact || body.event === "message.received") {
      if (!["sms", "mms"].includes(payload.channel)) { res.sendStatus(204); return; }
      if (contact && payload.opt_out !== true) { res.sendStatus(400); return; }
      if (!contact && (typeof payload.message_id !== "string" || !payload.message_id)) { res.sendStatus(400); return; }
      await saveSentCallback("sentdm-inbound", id, `sentdm:${payload.message_id || id}`, {
        company_id: process.env.SENT_DM_COMPANY_ID,
        from: phone(contact ? payload.from : payload.inbound_number),
        text: typeof payload.text === "string" ? payload.text.slice(0, 4000) : "",
        message_id: payload.message_id || null, opt_out: contact || sentOptOut(payload.text),
        event_type: body.event, created_at: createdAt,
      });
    } else {
      const status = sentStatus(body.event);
      if (!status) { res.sendStatus(204); return; }
      if (typeof payload.message_id !== "string" || !payload.message_id) { res.sendStatus(400); return; }
      await saveSentCallback("sms", id, `sentdm:${payload.message_id}`, {
        company_id: process.env.SENT_DM_COMPANY_ID, status, created_at: createdAt,
        failure_reason: sentFailureReason(payload),
      });
    }
    // Only durable receipt is on the request path. The existing authorized worker
    // processes pending callbacks; failures remain retryable without delaying ACK.
    res.sendStatus(204);
  }));
  const twilioValid = (req: Request) =>
    !!process.env.TWILIO_AUTH_TOKEN &&
    twilio.validateRequest(
      process.env.TWILIO_AUTH_TOKEN,
      req.headers["x-twilio-signature"] as string,
      origin() + req.originalUrl,
      req.body,
    );
  app.post(
    "/api/webhooks/twilio/status",
    wrap(async (req, res) => {
      if (!twilioValid(req)) {
        res.sendStatus(403);
        return;
      }
      await saveCallback(
        "sms",
        `twilio:${req.body.MessageSid}:${req.body.MessageStatus}`,
        req.body.MessageSid,
        { status: req.body.MessageStatus, error_code: req.body.ErrorCode },
      );
      await processCallbacks();
      res.sendStatus(204);
    }),
  );
  app.post(
    "/api/webhooks/twilio/inbound",
    wrap(async (req, res) => {
      if (!twilioValid(req)) {
        res.sendStatus(403);
        return;
      }
      const from = phone(req.body.From);
      const sent: Row[] = await result(
        db()
          .from("communications")
          .select("customer_id,company_id")
          .eq("channel", "sms")
          .eq("recipient", from),
      );
      const customers: Row[] = await result(
        db().from("customers").select("id,company_id,data"),
      );
      for (const c of customers) {
        if (
          (c.data.contacts || []).some((contact: Row) => {
            try {
              return phone(contact.phone) === from;
            } catch {
              return false;
            }
          })
        )
          sent.push({ customer_id: c.id, company_id: c.company_id });
      }
      const seen = new Set();
      for (const m of sent) {
        if (seen.has(m.customer_id)) continue;
        seen.add(m.customer_id);
        const stop =
          req.body.OptOutType === "STOP" ||
          /^(STOP|STOPALL|UNSUBSCRIBE|CANCEL|END|QUIT)$/i.test(
            String(req.body.Body).trim(),
          );
        if (stop)
          await result(
            db().from("customer_communication_preferences").upsert({
              customer_id: m.customer_id,
              company_id: m.company_id,
              sms_stopped: true,
              updated_at: new Date().toISOString(),
            }),
          );
        if (
          req.body.OptOutType === "START" ||
          /^(START|UNSTOP)$/i.test(String(req.body.Body).trim())
        )
          await result(
            db().from("customer_communication_preferences").upsert({
              customer_id: m.customer_id,
              company_id: m.company_id,
              sms_stopped: false,
              consent_source: "Customer replied START",
              consent_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }),
          );
        await event(
          {
            company_id: m.company_id,
            customer_id: m.customer_id,
            channel: "sms",
          },
          stop ? "customer.opted_out" : "sms.received",
          { body: String(req.body.Body).slice(0, 2000) },
          `inbound:${req.body.MessageSid}:${m.customer_id}`,
        );
      }
      res.type("text/xml").send("<Response/>");
    }),
  );
  app.post(
    "/api/webhooks/email",
    wrap(async (req, res) => {
      if (!process.env.RESEND_WEBHOOK_SECRET)
        throw new Error("Email webhook is not configured.");
      let payload: any;
      try {
        payload = new Resend(process.env.RESEND_API_KEY).webhooks.verify({
          payload: (req.rawBody as Buffer).toString(),
          headers: {
            id: String(req.headers["svix-id"]),
            timestamp: String(req.headers["svix-timestamp"]),
            signature: String(req.headers["svix-signature"]),
          },
          webhookSecret: process.env.RESEND_WEBHOOK_SECRET,
        });
      } catch {
        res.sendStatus(403);
        return;
      }
      await saveCallback(
        "email",
        String(req.headers["svix-id"]),
        payload.data.email_id,
        { status: payload.type, created_at: payload.created_at },
      );
      await processCallbacks();
      res.sendStatus(204);
    }),
  );
  app.post(
    "/api/internal/communications/tick",
    wrap(async (req, res) => {
      const secret = process.env.CRM_WORKER_SECRET;
      const provided = req.headers.authorization?.replace(/^Bearer /, "") || "";
      if (
        !secret ||
        secret.length !== provided.length ||
        !timingSafeEqual(Buffer.from(secret), Buffer.from(provided))
      ) {
        res.sendStatus(401);
        return;
      }
      res.json(await tick());
    }),
  );
}
