import { actions, staleUpdate } from "../../shared/visit-progress";
import { documentNumber } from "../../shared/document-number";
import {hasSmsSendNowGrant} from "./sms-send-now-policy";
import { smsConfigured } from "./readiness";
import { smsProvider, sendSentSms } from "./sentdm";
import twilio from "twilio";
import { Resend } from "resend";
import { MARKETING_RELEASE_READY } from "./marketing-readiness";
import { marketingStopReason } from "./marketing-guard";
import {
  db, hash,
  result,
  entity,
  settings,
  linkFor,
  merge,
  money,
  phone,
  email,
  origin,
  conditionsPass,
  shouldStop,
  nextWindow,
  event,
  type Row,
} from "./core";

export async function context(ref: Row) {
  const customer = await entity("customers", ref.customer_id, ref.company_id);
  const contact =
    customer.data.contacts?.find((x: Row) => x.role === "Primary") ||
    customer.data.contacts?.[0] ||
    {};
  const quote = ref.quote_id
    ? await entity("quotes", ref.quote_id, ref.company_id)
    : null;
  const invoice = ref.invoice_id
    ? await entity("invoices", ref.invoice_id, ref.company_id)
    : null;
  const job = ref.job_id
    ? await entity("work_orders", ref.job_id, ref.company_id)
    : null;
  const coupon = ref.coupon_id
    ? await entity("coupons", ref.coupon_id, ref.company_id)
    : null;
  const referral = coupon?.referral_id
    ? await entity("referrals", coupon.referral_id, ref.company_id)
    : null;
  const referredCustomer = referral?.referred_customer_id
    ? await entity("customers", referral.referred_customer_id, ref.company_id)
    : null;
  const prefs = (await result(
    db()
      .from("customer_communication_preferences")
      .select("*")
      .eq("customer_id", customer.id)
      .eq("company_id", ref.company_id)
      .maybeSingle(),
  )) || {
    email_transactional: true,
    sms_transactional: false,
    email_marketing: false,
    sms_marketing: false,
  };
  const config = await settings(ref.company_id);
  const name = customer.data.name || "";
  const fields = {
    customer_name: name,
    customer_first_name: name.split(" ")[0],
    customer_last_name: name.split(" ").slice(1).join(" "),
    company_name: config.company_name,
    quote_number: quote ? documentNumber(quote.data) || quote.id : undefined,
    quote_total: money(
      quote?.data.options?.find(
        (o: Row) => o.tier === quote.data.selectedOption,
      )?.customerPrice ||
        quote?.data.options?.[0]?.customerPrice ||
        0,
    ),
    invoice_number: invoice ? documentNumber(invoice.data) || invoice.id : undefined,
    invoice_total: money(invoice?.data.amount || 0),
    amount_due: money(
      Math.max(
        0,
        (invoice?.data.amount || 0) - (invoice?.data.paidAmount || 0),
      ),
    ),
    appointment_date: job?.data.scheduledDate,
    appointment_time: job?.data.scheduledTime,
    job_address: job?.data.property,
    technician_name: job?.data.technician || "Your technician",
    review_link: config.review_url || "",
    receipt_amount: ref.metadata?.fee_cents > 0
      ? `${money((Number(ref.metadata.amount_cents) + Number(ref.metadata.fee_cents)) / 100)} (invoice ${money(ref.metadata.amount_cents / 100)} + credit-card surcharge ${money(ref.metadata.fee_cents / 100)})`
      : money((ref.metadata?.amount_cents || 0) / 100),
    coupon_code: coupon?.code || "",
    coupon_amount: money((coupon?.amount_cents || 0) / 100),
    coupon_expires: coupon?.expires_at
      ? new Date(coupon.expires_at).toLocaleDateString("en-US", {
          timeZone: config.timezone,
          month: "long",
          day: "numeric",
          year: "numeric",
        })
      : "No expiration",
    referred_customer_name: referredCustomer?.data?.name || "a neighbor",
  };
  const rules = {
    quote_pending: quote ? !shouldStop("quote", quote.data) : false,
    invoice_unpaid: invoice ? !shouldStop("invoice", invoice.data) : false,
    invoice_balance:
      (invoice?.data.amount || 0) - (invoice?.data.paidAmount || 0),
    has_email: !!contact.email,
    has_phone: !!contact.phone,
    allows_sms: !!prefs.sms_transactional && !prefs.sms_stopped,
    allows_marketing_email: !!prefs.email_marketing && !prefs.email_suppressed,
    job_type: job?.data.type || quote?.data.jobType,
    quote_amount: quote?.data.options?.[0]?.customerPrice || 0,
    months_since_service: customer.data.lastServiceAt
      ? (Date.now() - Date.parse(customer.data.lastServiceAt)) /
        (30.4375 * 86400000)
      : null,
    coupon_unused: coupon
      ? coupon.status === "active" &&
        (!coupon.expires_at || Date.parse(coupon.expires_at) > Date.now())
      : false,
  };
  return {
    customer,
    contact,
    quote,
    invoice,
    job,
    coupon,
    prefs,
    config,
    fields,
    rules,
  };
}
export function allowed(
  ctx: Awaited<ReturnType<typeof context>>,
  channel: string,
  category: string,
) {
  if (channel === "sms")
    return (
      !ctx.prefs.sms_stopped &&
      !!ctx.prefs[
        category === "marketing" ? "sms_marketing" : "sms_transactional"
      ]
    );
  return (
    !ctx.prefs.email_suppressed &&
    ctx.prefs[
      category === "marketing" ? "email_marketing" : "email_transactional"
    ] !== false &&
    (category !== "marketing" || ctx.prefs.email_marketing === true)
  );
}
export async function queueMessage(
  ref: Row,
  channel: "email" | "sms",
  template: Row,
  key: string,
  reason: string,
  actor?: string,
  run?: string,
) {
  const old = await result(
    db().from("communications").select("*").eq("dedupe_key", key).maybeSingle(),
  );
  if (old) return old;
  const ctx = await context(ref);
  let recipient = "",
    error = "";
  if (ctx.quote?.data.status === "Draft" && reason !== "document_delivery")
    error = "Draft quotes cannot be sent by automations. Use Send explicitly.";
  if (template.body.includes("{{review_link}}") && !ctx.config.review_url)
    error =
      "Add your Google review link in Integrations before sending review requests.";
  try {
    recipient =
      channel === "email" ? email(ctx.contact.email) : phone(ctx.contact.phone);
    if (ref.expected_recipient && ref.expected_recipient !== (channel === "email" ? recipient.toLowerCase() : recipient))
      throw new Error("Customer contact changed since the message was reviewed.");
    if (!allowed(ctx, channel, template.category))
      throw new Error(
        "Customer communication preferences do not allow this message.",
      );
  } catch (e: any) {
    error = e.message;
  }
  const values: Row = { ...ctx.fields };
  if (ctx.quote && !(ctx.quote.data.status === "Draft" && reason !== "document_delivery"))
    values.quote_link = await linkFor(ctx.quote, "quote");
  if (ctx.invoice) values.payment_link = await linkFor(ctx.invoice, "invoice");
  // Marketing unsubscribe uses a signed capability, never a customer ID exposed as authorization.
  if (template.category === "marketing")
    values.unsubscribe_link = unsubscribeUrl(ref.customer_id, ref.company_id);
  let body = merge(template.body, values);
  if (template.category === "marketing")
    body += `\n\nUnsubscribe: ${values.unsubscribe_link}`;
  if (ref.campaign_id && channel === "email") body += `\n${process.env.MARKETING_POSTAL_ADDRESS || ""}`;
  if (channel === "sms") body += "\nReply STOP to stop texts.";
  const message = {
    template_snapshot: { body: template.body, subject: template.subject, ...(ref.campaign_id ? {campaign_step_id:ref.campaign_step_id} : {}) },
    merge_values: values,
    company_id: ref.company_id,
    customer_id: ref.customer_id,
    quote_id: ref.quote_id || null,
    invoice_id: ref.invoice_id || null,
    job_id: ref.job_id || null,
    coupon_id: ref.coupon_id || null,
    ...(ref.campaign_id ? { campaign_id: ref.campaign_id, campaign_run_id: ref.campaign_run_id } : {}),
    channel,
    category: template.category,
    recipient,
    subject: merge(template.subject || "", values),
    body,
    template_id: template.id || null,
    automation_run_id: run || null,
    dedupe_key: key,
    reason,
    actor_id: actor || null,
    status: error ? "failed" : "pending",
    error: error || null,
    ...(ref.scheduled_at ? {scheduled_at:ref.scheduled_at} : {}),
  };
  const created = await result(
    db()
      .from("communications")
      .upsert(message, { onConflict: "dedupe_key", ignoreDuplicates: true })
      .select(),
  );
  await event(
    {
      company_id: ref.company_id,
      customer_id: ref.customer_id,
      quote_id: ref.quote_id || null,
      invoice_id: ref.invoice_id || null,
      job_id: ref.job_id || null,
      coupon_id: ref.coupon_id || null,
      ...(ref.campaign_id ? { campaign_id: ref.campaign_id, campaign_run_id: ref.campaign_run_id } : {}),
      channel,
      status: message.status,
    },
    error ? "communication.failed" : "communication.queued",
    { reason, message_id: created?.[0]?.id, error },
    "message-queued:" + key,
  );
  return (
    created?.[0] ||
    (await result(
      db().from("communications").select("*").eq("dedupe_key", key).single(),
    ))
  );
}
import { createHmac, timingSafeEqual } from "node:crypto";
export function unsubscribeUrl(customer: string, company: string) {
  const secret = process.env.COMMUNICATION_SIGNING_SECRET;
  if (!secret)
    throw new Error("Marketing unsubscribe signing is not configured.");
  const data = Buffer.from(JSON.stringify({ customer, company })).toString(
    "base64url",
  );
  const signature = createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
  return `${origin()}/#/unsubscribe/${data}.${signature}`;
}
export function readUnsubscribe(token: string) {
  const [data, signature] = token.split(".");
  const secret = process.env.COMMUNICATION_SIGNING_SECRET;
  if (!secret || !data || !signature)
    throw new Error("Invalid unsubscribe link.");
  const expected = createHmac("sha256", secret)
    .update(data)
    .digest("base64url");
  if (
    expected.length !== signature.length ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
  )
    throw new Error("Invalid unsubscribe link.");
  return JSON.parse(Buffer.from(data, "base64url").toString());
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function html(body: string, name: string) {
  const content = escapeHtml(body)
    .replace(/https:\/\/[^\s<]+/g, (match) => {
      const trailing = match.match(/[.,!?;:]+$/)?.[0] || "";
      const url = trailing ? match.slice(0, -trailing.length) : match;
      return `<a href="${url}" style="color:#0369a1">${url}</a>${trailing}`;
    })
    .replace(/\n/g, "<br>");
  return `<div style="font-family:Arial,sans-serif;background:#f0f9ff;padding:24px"><div style="max-width:600px;margin:auto;background:white;padding:28px;border-radius:12px"><h2 style="color:#075985">${escapeHtml(name)}</h2><div style="font-size:16px;line-height:1.6">${content}</div><hr><p style="color:#64748b">Air King Mechanical Services LLC · Lathrop, Missouri</p></div></div>`;
}
function couponHtml(body: string, name: string, values: Row) {
  const intro = escapeHtml(body.split("REFERRAL REWARD")[0].trim()).replace(
    /\n/g,
    "<br>",
  );
  return `<div style="font-family:Arial,sans-serif;background:#f0f9ff;padding:24px">
    <div style="max-width:600px;margin:auto;background:#fff;padding:28px;border-radius:14px">
      <h2 style="color:#075985;margin-top:0">${escapeHtml(name)}</h2>
      <p style="font-size:16px;line-height:1.6">${intro}</p>
      <div style="margin:24px 0;border:2px dashed #d4a53a;border-radius:14px;padding:26px;text-align:center;background:#fffbeb">
        <div style="color:#92400e;font-size:13px;font-weight:700;letter-spacing:2px">REFERRAL REWARD</div>
        <div style="color:#075985;font-size:40px;font-weight:800;margin:8px 0">${escapeHtml(values.coupon_amount || "$25")} OFF</div>
        <div style="font-size:17px;font-weight:700">YOUR NEXT SERVICE</div>
        <div style="margin-top:18px;font-family:monospace;font-size:20px;background:#fff;padding:10px;border-radius:8px">Code: ${escapeHtml(values.coupon_code || "")}</div>
        <div style="margin-top:10px;color:#64748b">Expires ${escapeHtml(values.coupon_expires || "")}</div>
      </div>
      <p style="font-size:14px;line-height:1.6;color:#475569">Mention this code when scheduling. One-time use; cannot be combined with another offer.</p>
      <hr style="border:0;border-top:1px solid #e2e8f0"><p style="color:#64748b">Air King Mechanical Services LLC · Lathrop, Missouri</p>
    </div>
  </div>`;
}
export async function stopReason(msg: Row, ctx: Awaited<ReturnType<typeof context>>) {
  if (msg.reason?.startsWith("visit:")) {
    const [,action,id]=msg.reason.split(":");
    const job=ctx.job?.data;
    if(!job || !actions.includes(action) || staleUpdate(job,action,id))
      return "The job changed or this visit update expired.";
    const step=job.visitProgress[action];
    if(step.recipientHash!==hash(msg.recipient)||step.bodyHash!==hash(merge(msg.template_snapshot.body,ctx.fields)))
      return "The confirmed phone or job message changed.";
  }
  if (msg.reason === "customer_care" || msg.reason?.startsWith("visit:") || msg.send_now_requested_at) {
    try { if (phone(ctx.contact.phone) !== msg.recipient) return "Customer primary phone changed. Review before sending."; }
    catch { return "Customer primary phone is unavailable."; }
  }
  if (msg.channel === "sms") {
    const stopped = await result(db().from("sms_phone_suppressions").select("phone")
      .eq("company_id", msg.company_id).eq("phone", phone(msg.recipient)).maybeSingle());
    if (stopped) return "Phone number is suppressed after an opt-out.";
  }
  if (ctx.quote?.data.status === "Draft" && msg.reason !== "document_delivery")
    return "Draft quotes cannot be sent by automations.";
  if (!allowed(ctx, msg.channel, msg.category))
    return "Customer opted out or consent is missing.";
  if (msg.campaign_id) {
    const guard = await marketingStopReason(msg,ctx.customer);
    if (guard) return guard;
    const campaign = await entity(
      "marketing_campaigns",
      msg.campaign_id,
      msg.company_id,
    );
    if (
      !campaign.enabled ||
      ["paused", "stopped", "archived", "failed"].includes(campaign.status)
    )
      return "Campaign is paused or turned off.";
    const days = Number(campaign.settings?.frequency_days || 7);
    const maximum = Number(campaign.settings?.max_contacts || 2);
    const recent: Row[] = await result(
      db()
        .from("communications")
        .select("id")
        .eq("company_id", msg.company_id)
        .eq("customer_id", msg.customer_id)
        .eq("category", "marketing")
        .in("status", ["sent", "delivered", "unknown"])
        .neq("id", msg.id)
        .gte("claimed_at", new Date(Date.now() - days * 86400000).toISOString()),
    );
    if (recent.length >= maximum)
      return "Customer reached the marketing frequency limit.";
    if (campaign.settings?.stop_on_booking) {
      const upcoming: Row[] = await result(
        db()
          .from("work_orders")
          .select("id,data")
          .eq("company_id", msg.company_id)
          .eq("customer_id", msg.customer_id),
      );
      if (
        upcoming.some((x) =>
          ["Scheduled", "Dispatched", "In Progress"].includes(x.data?.status),
        )
      )
        return "Customer already has an upcoming job.";
    }
  }
  if (msg.automation_run_id) {
    const run = await entity(
      "automation_runs",
      msg.automation_run_id,
      msg.company_id,
    );
    const a = await entity("automations", run.automation_id, msg.company_id);
    if (!a.enabled) return "Automation is turned off.";
    const step = a.steps[run.step_index];
    if (!step) return "Automation step was removed.";
    if (
      !conditionsPass([...a.conditions, ...step.conditions], ctx.rules) ||
      (a.stop_conditions.length && conditionsPass(a.stop_conditions, ctx.rules))
    )
      return "Automation conditions changed.";
    if (
      a.trigger.startsWith("quote.") &&
      !["quote.accepted", "quote.declined"].includes(a.trigger) &&
      ctx.quote &&
      shouldStop("quote", ctx.quote.data)
    )
      return "Quote is closed.";
    if (
      a.trigger.startsWith("invoice.") &&
      a.trigger !== "invoice.paid" &&
      ctx.invoice &&
      shouldStop("invoice", ctx.invoice.data)
    )
      return "Invoice no longer needs a reminder.";
  }
  return null;
}
export async function deliver(
  msg: Row,
  transport?: (message: Row) => Promise<string>,
) {
  if (msg.campaign_id && !MARKETING_RELEASE_READY) return;
  // Refresh worker snapshots before honoring a per-message request.
  const current = await result(db().from("communications").select("*").eq("id",msg.id).eq("company_id",msg.company_id).maybeSingle());
  if (!current || current.status !== "pending") return;
  msg = current;
  // Preview and paused campaigns preserve queued work without contacting providers.
  if (msg.campaign_id) {
    if (!MARKETING_RELEASE_READY) return;
    const campaign = await entity("marketing_campaigns", msg.campaign_id, msg.company_id);
    if (campaign.status === "paused") return;
  }
  let ctx;
  try {
    ctx = await context(msg);
  } catch {
    await result(
      db()
        .from("communications")
        .update({
          status: "cancelled",
          error: "Related record is unavailable.",
        })
        .eq("id", msg.id)
        .eq("status", "pending"),
    );
    return;
  }
  if (!ctx.config.sending_enabled) return;
  const stop = await stopReason(msg, ctx);
  if (stop) {
    await result(
      db()
        .from("communications")
        .update({ status: "cancelled", error: stop })
        .eq("id", msg.id)
        .eq("status", "pending"),
    );
    return;
  }
  if (msg.channel === "sms") {
    const now = new Date();
    const next = nextWindow(
      now,
      ctx.config.timezone,
      ctx.config.sms_start,
      ctx.config.sms_end,
    );
    if (next.getTime() > now.getTime() && !hasSmsSendNowGrant(msg,now)) {
      const defer = db().from("communications").update({scheduled_at:next.toISOString()}).eq("id",msg.id).eq("status","pending");
      // An explicit request arriving after this read must not be overwritten.
      await result(msg.send_now_requested_at ? defer.eq("send_now_requested_at",msg.send_now_requested_at) : defer.is("send_now_requested_at",null));
      return;
    }
    if (
      !transport &&
      !smsConfigured()
    )
      return;
  } else if (
    !transport &&
    (!process.env.RESEND_API_KEY || !ctx.config.sender_email)
  )
    return;
  const claimed = await result(db().rpc("crm_claim_message", { p_id: msg.id }));
  if (!claimed?.[0]) return;
  msg = claimed[0];
  let attempted = false;
  try {
    // Re-read after claiming; acceptance, payment, toggles and opt-outs win over queued messages.
    ctx = await context(msg);
    const finalStop = await stopReason(msg, ctx);
    if (msg.campaign_id && (await entity("marketing_campaigns",msg.campaign_id,msg.company_id)).status === "paused") {
      await result(db().from("communications").update({status:"pending",claim_token:null,claimed_at:null}).eq("id",msg.id).eq("claim_token",msg.claim_token));
      return;
    }
    if (finalStop || !ctx.config.sending_enabled) {
      await result(
        db()
          .from("communications")
          .update({
            status: "cancelled",
            error: finalStop || "Sending disabled.",
          })
          .eq("id", msg.id)
          .eq("claim_token", msg.claim_token),
      );
      return;
    }
    if (msg.channel === "sms") {
      const now = new Date(), next = nextWindow(now,ctx.config.timezone,ctx.config.sms_start,ctx.config.sms_end);
      if (next.getTime()>now.getTime() && !hasSmsSendNowGrant(msg,now,true)) {
        await result(db().from("communications").update({status:"pending",scheduled_at:next.toISOString(),claim_token:null,claimed_at:null}).eq("id",msg.id).eq("claim_token",msg.claim_token));
        return;
      }
    }
    const latestValues: Row = {
      ...msg.merge_values,
      ...ctx.fields,
      receipt_amount:
        msg.merge_values?.receipt_amount || ctx.fields.receipt_amount,
    };
    if (ctx.quote) latestValues.quote_link = await linkFor(ctx.quote, "quote");
    if (ctx.invoice)
      latestValues.payment_link = await linkFor(ctx.invoice, "invoice");
    if (msg.template_snapshot) {
      msg.body = merge(msg.template_snapshot.body, latestValues);
      msg.subject = merge(msg.template_snapshot.subject || "", latestValues);
      if (msg.category === "marketing")
        msg.body += "\n\nUnsubscribe: " + latestValues.unsubscribe_link;
      if (msg.campaign_id && msg.channel === "email") msg.body += `\n${process.env.MARKETING_POSTAL_ADDRESS || ""}`;
      if (msg.channel === "sms") msg.body += "\nReply STOP to stop texts.";
      await result(
        db()
          .from("communications")
          .update({
            body: msg.body,
            subject: msg.subject,
            merge_values: latestValues,
          })
          .eq("id", msg.id)
          .eq("claim_token", msg.claim_token),
      );
    }
    let providerId: string;
    attempted = true;
    if (transport) {
      providerId = await transport(msg);
    } else if (msg.channel === "sms" && smsProvider() === "sentdm") {
      providerId = await sendSentSms(msg as any);
    } else if (msg.channel === "sms") {
      const response = await twilio(
        process.env.TWILIO_ACCOUNT_SID!,
        process.env.TWILIO_AUTH_TOKEN!,
        { timeout: 15000, autoRetry: false },
      ).messages.create({
        messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID,
        to: msg.recipient,
        body: msg.body,
        statusCallback: `${origin()}/api/webhooks/twilio/status`,
      });
      providerId = response.sid;
    } else {
      const response = await new Resend(
        process.env.RESEND_API_KEY!,
      ).emails.send(
        {
          from: `${ctx.config.sender_name} <${ctx.config.sender_email}>`,
          ...(ctx.config.reply_to_email
            ? { replyTo: ctx.config.reply_to_email }
            : {}),
          to: msg.recipient,
          subject: msg.subject || "Air King Mechanical Services",
          text: msg.body,
          html:
            msg.reason === "referral_coupon"
              ? couponHtml(msg.body, ctx.config.sender_name, latestValues)
              : html(msg.body, ctx.config.sender_name),
        },
        { idempotencyKey: msg.id },
      );
      if (response.error)
        throw Object.assign(new Error(response.error.message), {
          status:
            response.error.name === "rate_limit_exceeded"
              ? 429
              : response.error.statusCode || undefined,
        });
      providerId = response.data!.id;
    }
    await result(
      db()
        .from("communications")
        .update({
          status: "sent",
          provider_id: providerId,
          provider_status: "accepted",
          sent_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", msg.id)
        .eq("claim_token", msg.claim_token),
    );
    await event(
      {
        company_id: msg.company_id,
        customer_id: msg.customer_id,
        quote_id: msg.quote_id,
        invoice_id: msg.invoice_id,
        job_id: msg.job_id,
        channel: msg.channel,
        status: "sent",
      },
      "communication.sent",
      {
        message_id: msg.id,
        reason: msg.reason,
        automation_run_id: msg.automation_run_id,
      },
      "sent:" + msg.id,
    );
    if (msg.reason === "document_delivery")
      await result(
        db().rpc("crm_document_lifecycle", {
          p_kind: msg.quote_id ? "quote" : "invoice",
          p_id: msg.quote_id || msg.invoice_id,
          p_company: msg.company_id,
          p_action: "sent",
        }),
      );
  } catch (e: any) {
    // A timeout or crash can happen after provider acceptance. Hold for review, never auto-resend it.
    const rateLimited = e.status === 429;
    const rejected = e.status >= 400 && e.status < 500;
    const status =
      rateLimited && msg.attempts < 4
        ? "pending"
        : rejected || !attempted
          ? "failed"
          : "unknown";
    await result(
      db()
        .from("communications")
        .update({
          status,
          error:
            status === "unknown"
              ? "Delivery could not be confirmed. Check the provider before resending."
              : String(e.message).slice(0, 300),
          scheduled_at: new Date(
            Date.now() + Math.pow(2, msg.attempts) * 60000,
          ).toISOString(),
        })
        .eq("id", msg.id)
        .eq("claim_token", msg.claim_token),
    );
    await event(
      {
        company_id: msg.company_id,
        customer_id: msg.customer_id,
        channel: msg.channel,
        status,
      },
      "communication.failed",
      { message_id: msg.id, reason: msg.reason },
      "failure:" + msg.id + ":" + msg.attempts,
    );
  }
}
