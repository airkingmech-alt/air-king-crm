import { jobStart, jobDuration } from "./scheduling";

export type Mode = "Day" | "Week" | "Month";
export type Appointment = {
  id: string;
  version: string;
  customerName: string;
  customerId: string;
  type: string;
  property?: string;
  scheduledDate: string;
  scheduledTime: string;
  status: string;
  durationMinutes?: number;
  technician?: string;
  technicianId?: string | null;
};
export type Crew = { id: string; full_name: string };
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const dayDate = (day: string) => new Date(day + "T00:00:00Z");
export const addDays = (day: string, n: number) =>
  iso(new Date(+dayDate(day) + 86400000 * n));
export const weekday = (day: string) => (dayDate(day).getUTCDay() + 6) % 7;
export function shiftDate(day: string, mode: Mode, n: number) {
  if (mode !== "Month") return addDays(day, n * (mode === "Week" ? 7 : 1));
  const d = dayDate(day),
    date = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + n + 1, 0);
  d.setUTCDate(Math.min(date, d.getUTCDate()));
  return iso(d);
}
export function calendarDates(day: string, mode: Mode, weekends: boolean) {
  if (mode === "Day") return [day];
  const anchor = mode === "Month" ? day.slice(0, 7) + "-01" : day;
  const first = addDays(anchor, -weekday(anchor));
  const last = addDays(shiftDate(anchor, "Month", 1), -1);
  const count =
    mode === "Week"
      ? weekends
        ? 7
        : 5
      : Math.ceil((weekday(anchor) + dayDate(last).getUTCDate()) / 7) * 7;
  return Array.from({ length: count }, (_, i) => addDays(first, i));
}
export function assignment(job: Appointment, crew: Crew[]) {
  if (job.technicianId) return job.technicianId;
  const name = job.technician?.trim().toLowerCase();
  if (!name) return "unassigned";
  const matches = crew.filter((p) => p.full_name.trim().toLowerCase() === name);
  return matches.length === 1 ? matches[0].id : "legacy:" + name;
}
export function segment(job: Appointment, day: string) {
  const start = (jobStart(job) - Number(dayDate(day))) / 60000,
    end = start + jobDuration(job);
  if (!Number.isFinite(start) || end <= 0 || start >= 1440) return null;
  return {
    job,
    start: Math.max(0, start),
    end: Math.min(1440, end),
    continued: start < 0,
    overnight: end > 1440,
  };
}
export type Slot = NonNullable<ReturnType<typeof segment>>;
export function pack(slots: Slot[]) {
  const ends: number[] = [];
  return slots.map((slot) => {
    let row = ends.findIndex((end) => end <= slot.start);
    if (row < 0) row = ends.length;
    ends[row] = slot.end;
    return { ...slot, row };
  });
}
export function clock(min: number) {
  const h = Math.floor(min / 60) % 24,
    m = Math.floor(min % 60);
  return (
    String(h % 12 || 12) +
    (m ? ":" + String(m).padStart(2, "0") : "") +
    (h >= 12 ? " PM" : " AM")
  );
}
export const timeInput = (min: number) =>
  String(Math.floor(min / 60)).padStart(2, "0") +
  ":" +
  String(min % 60).padStart(2, "0");
