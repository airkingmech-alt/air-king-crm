import { db, entity, result, hash, merge, nextWindow, type Row } from "./core";
import { context, queueMessage } from "./delivery";
import { customerSmsReadiness } from "./sms-compose";
import {
  textTemplate,
  type VisitAction,
  type VisitStep,
} from "../../shared/visit-progress";

export async function prepareVisitText(
  company: string,
  job: Row,
  action: VisitAction,
  eta: number,
) {
  const ref = {
    company_id: company,
    customer_id: job.customerId,
    job_id: job.id,
  };
  const [sms, ctx] = await Promise.all([
    customerSmsReadiness(company, job.customerId),
    context(ref),
  ]);
  if (!sms.ready) throw new Error(sms.issues.join(" "));
  if (!sms.sending_enabled)
    throw new Error("Text sending is paused in Integrations.");
  const now = new Date();
  if (nextWindow(now, sms.timezone, sms.sms_start, sms.sms_end) > now)
    throw new Error(
      "Outside customer texting hours. You can still update the job.",
    );
  let automationId: string | undefined;
  let template: Row = { category: "transactional", channel: "sms" };
  if (action === "travel") {
    const rules: Row[] = await result(
      db()
        .from("automations")
        .select("id,steps")
        .eq("company_id", company)
        .eq("trigger", "technician.on_the_way")
        .eq("enabled", true),
    );
    const rule = rules.find((r) =>
      r.steps?.some((s: Row) => s.action === "sms"),
    );
    if (rule) {
      const step = rule.steps.find((s: Row) => s.action === "sms");
      template = await entity("message_templates", step.template_id, company);
      if (
        !template.active ||
        template.archived ||
        template.channel !== "sms" ||
        template.category !== "transactional"
      )
        throw new Error("Check the on-the-way template in Automations.");
      automationId = rule.id;
    }
  }
  template = { ...template, body: textTemplate(action, eta, template.body) };
  const body = merge(template.body, ctx.fields);
  return { ref, template, recipient: sms.recipient, body, automationId };
}
export async function queueVisitText(
  preview: Awaited<ReturnType<typeof prepareVisitText>>,
  action: VisitAction,
  step: VisitStep,
) {
  const msg = await queueMessage(
    { ...preview.ref, expected_recipient: preview.recipient },
    "sms",
    preview.template,
    "visit:" + preview.ref.company_id + ":" + step.id,
    "visit:" + action + ":" + step.id,
    step.actorId,
  );
  return msg.status;
}
export function approvedText(
  preview: Awaited<ReturnType<typeof prepareVisitText>>,
) {
  return {
    recipientHash: hash(preview.recipient),
    bodyHash: hash(preview.body),
    automationId: preview.automationId,
  };
}
