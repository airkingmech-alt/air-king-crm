import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Truck, Play, CheckCircle2 } from "lucide-react";
import {
  actions,
  availableSteps,
  elapsed,
  etaChoices,
  progressLabel,
  type VisitAction,
  type Progress,
} from "@shared/visit-progress";
import { crm } from "@/lib/crm-api";
import { Button } from "@/components/ui/button";
import type { Appointment } from "@shared/dispatch-layout";

const icons = { travel: Truck, start: Play, finish: CheckCircle2 };
const past = { travel: "On the way", start: "Started", finish: "Finished" };
const when = (value: string) =>
  new Date(value).toLocaleTimeString("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
  });
export type VisitChoice = {
  action: VisitAction;
  eta: number;
  text?: { recipient: string; body: string };
};
type Props = {
  job: Appointment & { visitProgress?: Progress };
  busy: boolean;
  dirty: boolean;
  submit: (choice: VisitChoice) => Promise<void>;
  notice: string;
};
export function VisitControls({ job, busy, dirty, submit, notice }: Props) {
  const [action, choose] = useState<VisitAction>();
  const [notify, toggle] = useState(false);
  const [eta, setEta] = useState(0);
  const steps = availableSteps(job);
  const history = job.visitProgress || {};
  const preview = useQuery<{ recipient: string; body: string }>({
    queryKey: ["visit-preview", job.id, job.version, action, eta],
    queryFn: () =>
      crm("scheduling/" + encodeURIComponent(job.id) + "/progress", "POST", {
        action,
        eta,
        preview: true,
        version: job.version,
      }),
    enabled: !!action && notify && !busy,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  if (!steps.length && !Object.keys(history).length) return null;
  const travel = elapsed(history.travel?.at, history.start?.at);
  const work = elapsed(history.start?.at, history.finish?.at);
  return (
    <section
      aria-label="Visit progress"
      className="rounded-xl border bg-muted/30 p-3 space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-sm">
          {job.technician || "Unassigned"}
        </h3>
        <span className="text-xs font-medium">
          {job.status === "Dispatched" ? "On the way" : job.status}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {actions.map((key) => {
          const Icon = icons[key],
            stamp = history[key],
            available =
              steps.includes(key) &&
              !(key === "travel" && !job.technician?.trim());
          return (
            <button
              key={key}
              type="button"
              disabled={!available || busy || dirty}
              aria-pressed={action === key}
              className={
                "min-h-[80px] rounded-lg border p-1 flex flex-col justify-center items-center gap-1 text-xs font-semibold " +
                (stamp
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : available
                    ? key === steps[0] || action === key
                      ? "bg-blue-700 text-white border-blue-700"
                      : "bg-background hover:bg-muted"
                    : "text-muted-foreground opacity-60")
              }
              onClick={() => {
                choose(key);
                toggle(key === "travel");
                setEta(0);
              }}
            >
              <Icon size={18} />
              {stamp ? past[key] : progressLabel[key]}
              {stamp && (
                <time dateTime={stamp.at} className="font-normal">
                  {when(stamp.at)}
                </time>
              )}
            </button>
          );
        })}
      </div>
      {(travel || work) && (
        <p className="text-xs text-muted-foreground">
          {[travel && "Travel " + travel, work && "On site " + work]
            .filter(Boolean)
            .join(" · ")}{" "}
          · Central time
        </p>
      )}
      {dirty && (
        <p className="text-xs">
          Save appointment edits before updating the visit.
        </p>
      )}
      {!job.technician && job.status === "Scheduled" && (
        <p className="text-xs">
          Assign a technician and save the appointment to use On My Way.
        </p>
      )}
      {action && !dirty && (
        <div className="border-t pt-3 space-y-3 text-sm">
          {action === "travel" && (
            <label className="flex items-center justify-between font-medium">
              Arrival estimate
              <select
                className="bg-background border rounded-md p-2"
                value={eta}
                disabled={busy}
                onChange={(e) => setEta(Number(e.target.value))}
              >
                {etaChoices.map((n) => (
                  <option key={n} value={n}>
                    {n ? n + " minutes" : "No ETA"}
                  </option>
                ))}
              </select>
            </label>
          )}
          {action === "finish" && (
            <p>Complete this appointment and record the finish time?</p>
          )}
          {action === "start" && job.status === "Scheduled" && (
            <p>Start now without sending an on-the-way update?</p>
          )}
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={notify}
              disabled={busy}
              onChange={(e) => toggle(e.target.checked)}
            />
            Text customer
          </label>
          {notify &&
            (preview.isError ? (
              <div
                role="alert"
                className="text-amber-800 bg-amber-50 p-2 rounded-lg"
              >
                {preview.error.message} Uncheck Text customer to save without
                texting.
              </div>
            ) : preview.isPending ? (
              <p role="status">Checking customer texting preferences…</p>
            ) : (
              <div className="rounded-lg border bg-background p-3">
                <strong className="text-xs">To {preview.data.recipient}</strong>
                <p className="mt-1 whitespace-pre-wrap">{preview.data.body}</p>
                <p className="text-xs text-muted-foreground">
                  Reply STOP to stop texts.
                </p>
              </div>
            ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="flex-1"
              disabled={
                busy ||
                !!(
                  notify &&
                  (!preview.data || preview.isFetching || preview.isError)
                )
              }
              onClick={() =>
                submit({
                  action,
                  eta,
                  ...(notify ? { text: preview.data } : {}),
                })
              }
            >
              {busy
                ? "Saving…"
                : notify
                  ? progressLabel[action] + " & Text"
                  : progressLabel[action] + " Only"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => choose(undefined)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </section>
  );
}
