import { jobStart } from "./scheduling";

export const actions = ["travel", "start", "finish"] as const;
export type VisitAction = (typeof actions)[number];
export const progressLabel = {
  travel: "On My Way",
  start: "Start Job",
  finish: "Finish Job",
};
export const nextStatus = {
  travel: "Dispatched",
  start: "In Progress",
  finish: "Completed",
};
export const etaChoices = [0, 10, 15, 20, 30, 45, 60];
export type VisitStep = {
  id: string;
  at: string;
  actorId: string;
  eta: number;
  sms: boolean;
  recipientHash?: string;
  bodyHash?: string;
  automationId?: string;
  date: string;
  time: string;
  technician: string;
};
export type Progress = Partial<Record<VisitAction, VisitStep>>;
type Job = Record<string, any>;

export function availableSteps(job: Job): VisitAction[] {
  if (job.deletedAt || !Number.isFinite(jobStart(job))) return [];
  switch (job.status) {
    case "Scheduled":
      return ["travel", "start"];
    case "Dispatched":
      return ["start"];
    case "In Progress":
      return ["finish"];
    default:
      return [];
  }
}
export function recordStep(job: Job, action: VisitAction, step: VisitStep) {
  if (!availableSteps(job).includes(action))
    throw new Error(
      "This step is no longer available. Reopen the appointment.",
    );
  if (action === "travel" && !job.technician?.trim())
    throw new Error("Assign and save a technician before dispatching.");
  const progress: Progress =
    job.status === "Scheduled" ? {} : { ...job.visitProgress };
  progress[action] = step;
  return {
    ...job,
    status: nextStatus[action],
    visitProgress: progress,
    ...(action === "travel"
      ? { dispatchedAt: step.at }
      : action === "start"
        ? { startedAt: step.at }
        : { completedAt: step.at }),
  };
}
export function elapsed(from?: string, to?: string) {
  if (!from || !to) return "";
  const minutes = Math.floor((Date.parse(to) - Date.parse(from)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return "";
  if (minutes === 0) return "<1 min";
  return (
    (minutes >= 60 ? Math.floor(minutes / 60) + " hr " : "") +
    (minutes % 60 ? (minutes % 60) + " min" : "")
  ).trim();
}
export function textTemplate(
  action: VisitAction,
  eta: number,
  travelBody?: string,
) {
  if (action === "travel") {
    const base =
      travelBody ||
      "Hi {{customer_first_name}}, {{technician_name}} from Air King Mechanical is on the way.";
    return (
      base + (eta ? " Estimated arrival in about " + eta + " minutes." : "")
    );
  }
  return action === "start"
    ? "Hi {{customer_first_name}}, your Air King technician has started work on your appointment."
    : "Hi {{customer_first_name}}, your Air King technician has finished the visit. Thank you for choosing Air King Mechanical!";
}
export function staleUpdate(
  job: Job,
  action: VisitAction,
  id: string,
  now = Date.now(),
) {
  const step: VisitStep | undefined = job.visitProgress?.[action];
  if (
    job.deletedAt ||
    !step?.sms ||
    step.id !== id ||
    job.status !== nextStatus[action]
  )
    return true;
  if (
    step.date !== job.scheduledDate ||
    step.time !== job.scheduledTime ||
    step.technician !== (job.technician || "")
  )
    return true;
  const age = now - Date.parse(step.at);
  const limit =
    action === "travel"
      ? Math.min(step.eta || 15, 15)
      : action === "start"
        ? 15
        : 60;
  return !Number.isFinite(age) || age >= limit * 60000;
}
