import { useAuth } from "@/context/auth-context";
import { canAccess } from "@shared/access";
import { availableSteps } from "@shared/visit-progress";
import { VisitControls, type VisitChoice } from "./visit-controls";
import { ServiceAddressActions } from "./service-address-actions";
import { jobServiceAddress } from "../../../shared/service-address";
import { useEffect, useRef, useState } from "react";
import { DispatchBoard } from "./dispatch-board";
import type { Appointment } from "@shared/dispatch-layout";
import { useQuery } from "@tanstack/react-query";
import { crm } from "@/lib/crm-api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Link } from "wouter";
import { useData } from "@/context/data-context";
import { EquipmentScanner } from "./equipment-scanner";
import {
  conflictingJobs,
  jobDuration,
  jobStart,
} from "../../../shared/scheduling";
import "./dispatch-calendar.css";

function businessNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`;
}
export function DispatchCalendar({
  onCreate,
  onList,
}: {
  onCreate: (date: string) => void;
  onList: () => void;
}) {
  const { customers } = useData();

  const { data, isPending, error, refetch } = useQuery({
    queryKey: ["dispatch-calendar"],
    queryFn: () => crm("scheduling"),
    refetchInterval: 30000,
  });
  const {profile} = useAuth();
  const [selected, setSelected] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const refresh = () => {
      void refetch();
    };
    window.addEventListener("crm-refresh", refresh);
    return () => window.removeEventListener("crm-refresh", refresh);
  }, [refetch]);
  const jobs = (data?.jobs || []).map((r: any) => ({
    ...r.data,
    id: r.id,
    version: r.version,
  }));
  const appointmentForm = (job: any) => {
    const draft = ["Unscheduled", "Needs Follow-up"].includes(job.status);
    return {
      scheduledDate:
        job.scheduledDate || (draft ? businessNow().slice(0, 10) : ""),
      scheduledTime: job.scheduledTime || (draft ? "09:00" : ""),
      durationMinutes: jobDuration(job),
      technician: job.technician || "",
      technicianId: job.technicianId || null,
    };
  };
  const open = (job: any) => {
    setSelected(job);
    setNotice("");
    setForm(appointmentForm(job));
  };
  async function updateVisit(choice: VisitChoice) {
    if (lock.current || !selected) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      const result = await crm(
        "scheduling/" + encodeURIComponent(selected.id) + "/progress",
        "POST",
        { ...choice, version: selected.version },
      );
      open(result.job);
      const message: Record<string, string> = {
        none: "No visit text requested.",
        automation: "On-the-way text requested through Automations.",
        pending: "Text queued.",
        sent: "Text sent.",
        delivered: "Text delivered.",
        failed: "Text failed. Check customer communications.",
        cancelled: "Text cancelled.",
      };
      setNotice(
        "Status saved. " +
          (message[result.notification] ||
            "Text delivery unconfirmed. Check customer communications before resending."),
      );
      window.dispatchEvent(new Event("crm-refresh"));
    } catch (error: any) {
      setNotice(
        error.status
          ? error.message
          : "Update unconfirmed. Reopen this appointment to check its status.",
      );
    } finally {
      lock.current = false;
      setBusy(false);
      await refetch();
    }
  }
  async function save(job: any, change: any) {
    if (lock.current) throw new Error("Wait for the current change to finish.");
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      const conflicts = conflictingJobs(
        {
          ...job,
          ...change,
          status: ["Unscheduled", "Needs Follow-up"].includes(job.status)
            ? "Scheduled"
            : job.status,
        },
        jobs,
      );
      let allowConflict = false;
      const incomplete = conflicts.filter(
        (conflict) => !Number.isFinite(jobStart(conflict)),
      );
      if (incomplete.length)
        throw new Error(
          `Review the missing or invalid appointment time for ${incomplete.map((c) => c.customerName).join(", ")} before booking this technician on that date.`,
        );
      if (conflicts.length) {
        allowConflict = window.confirm(
          `Schedule conflict with ${conflicts.map((c) => c.customerName).join(", ")}. Save this overlapping appointment anyway?`,
        );
        if (!allowConflict)
          throw new Error("Change cancelled. Appointment was not moved.");
      }
      await crm(`scheduling/${encodeURIComponent(job.id)}`, "PATCH", {
        change,
        version: job.version,
        allowConflict,
      });
      setNotice("Schedule saved.");
      setSelected(null);
      window.dispatchEvent(new Event("crm-refresh"));
    } finally {
      lock.current = false;
      setBusy(false);
      await refetch();
    }
  }
  async function move(job: Appointment, change: Record<string, unknown>) {
    try {
      await save(job, {
        scheduledDate: job.scheduledDate,
        scheduledTime: job.scheduledTime,
        durationMinutes: jobDuration(job),
        technician: job.technician || "",
        technicianId: job.technicianId || null,
        ...change,
      });
    } catch (e: any) {
      setNotice(e.message);
    }
  }
  if (isPending) return <p role="status">Loading calendar…</p>;
  if (error)
    return (
      <div role="alert">
        Unable to load the calendar.{" "}
        <Button onClick={() => refetch()}>Try Again</Button>
      </div>
    );
  const needsScheduleReview = (j: Record<string, any>) =>
    ["Scheduled", "Dispatched", "In Progress"].includes(j.status) &&
    !Number.isFinite(jobStart(j));
  const showProgress =
    selected &&
    (availableSteps(selected).length > 0 || !!selected.visitProgress);
  const closed =
    selected && ["Completed", "Cancelled"].includes(selected.status);
  const properties = new Map(customers.map((c) => [c.id, c.properties]));
  return (
    <section className="dispatch-calendar min-w-0">
      <DispatchBoard
        jobs={jobs}
        people={data.people}
        today={businessNow().slice(0, 10)}
        busy={busy}
        notice={notice}
        open={open}
        move={move}
        list={onList}
        create={onCreate}
        location={(job) => {
          const address =
            jobServiceAddress(job, properties.get(job.customerId)) ||
            job.property ||
            "";
          const parts = address.split(",").map((x) => x.trim());
          return parts.length >= 3 ? parts[parts.length - 2] : address;
        }}
      />
      <Dialog
        open={!!selected}
        onOpenChange={(v) => !busy && !v && setSelected(null)}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selected?.customerName} · {selected?.type}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            {jobServiceAddress(
              selected,
              customers.find((c) => c.id === selected?.customerId)?.properties,
            ) || selected?.property}
          </p>
          {selected && needsScheduleReview(selected) && (
            <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              <strong>Review appointment details</strong>
              <br />
              Enter a valid date and time, then save the appointment to use the visit buttons.
            </p>
          )}
          {showProgress && selected && (
            <VisitControls
              key={selected.id + selected.version}
              job={selected}
              busy={busy}
              notice={notice}
              dirty={
                JSON.stringify(form) !==
                JSON.stringify(appointmentForm(selected))
              }
              submit={updateVisit}
            />
          )}
          <ServiceAddressActions
            address={jobServiceAddress(
              selected,
              customers.find((c) => c.id === selected?.customerId)?.properties,
            )}
          />
          <p className="text-sm whitespace-pre-wrap">{selected?.description}</p>
          {!showProgress && (
            <p className="text-sm">Status: {selected?.status}</p>
          )}
          {customers.find((c) => c.id === selected?.customerId) && (
            <EquipmentScanner
              customer={customers.find((c) => c.id === selected?.customerId)!}
            />
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">
              Date
              <Input
                disabled={busy || closed}
                type="date"
                value={form.scheduledDate || ""}
                onChange={(e) =>
                  setForm({ ...form, scheduledDate: e.target.value })
                }
              />
            </label>
            <label className="text-sm">
              Time (Central)
              <Input
                disabled={busy || closed}
                type="time"
                value={form.scheduledTime || ""}
                onChange={(e) =>
                  setForm({ ...form, scheduledTime: e.target.value })
                }
              />
            </label>
            <label className="text-sm">
              Duration (minutes)
              <Input
                disabled={busy || closed}
                type="number"
                min={15}
                max={1440}
                step={15}
                value={form.durationMinutes || 60}
                onChange={(e) =>
                  setForm({ ...form, durationMinutes: Number(e.target.value) })
                }
              />
            </label>
            <label className="text-sm">
              Team member
              <select
                className="block w-full rounded border p-2 bg-background"
                disabled={busy || closed}
                value={form.technicianId || ""}
                onChange={(e) => {
                  const person = data.people.find(
                    (p: any) => p.id === e.target.value,
                  );
                  setForm({
                    ...form,
                    technicianId: person?.id || null,
                    technician: person?.full_name || "",
                  });
                }}
              >
                <option value="">
                  {form.technician && !form.technicianId
                    ? `${form.technician} (existing)`
                    : "Unassigned"}
                </option>
                {data.people
                  .filter((p: any) => p.full_name)
                  .map((p: any) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            {selected && selected.status !== "Cancelled" && canAccess(profile, "expenses") && (
              <Link href={`/expenses?job=${encodeURIComponent(selected.id)}`}>
                <Button variant="outline">Job Expenses</Button>
              </Link>
            )}
            <Link href={`/customers/${selected?.customerId}`}>
              <Button variant="outline">Customer & Equipment</Button>
            </Link>
            {!closed && (
              <Button
                disabled={busy}
                onClick={() =>
                  save(selected, form).catch((e) => setNotice(e.message))
                }
              >
                {busy ? "Saving…" : "Save Appointment"}
              </Button>
            )}
          </div>
          {notice && !showProgress && (
            <p role="status" className="text-sm">
              {notice}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
