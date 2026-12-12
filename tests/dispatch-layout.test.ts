import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calendarDates,
  shiftDate,
  assignment,
  segment,
  pack,
  clock,
  timeInput,
  type Appointment,
} from "../shared/dispatch-layout";
const job: Appointment = {
  id: "1",
  customerId: "2",
  customerName: "Test",
  type: "AC",
  scheduledDate: "2026-12-16",
  scheduledTime: "10:00",
  status: "Scheduled",
  version: "abc",
  technician: "Pat",
  durationMinutes: 90,
};
test("workweek starts on Monday and weekends are optional", () => {
  assert.deepEqual(
    calendarDates("2026-12-16", "Week", false),
    [14, 15, 16, 17, 18].map((d) => "2026-12-" + d),
  );
  assert.equal(calendarDates("2026-12-20", "Week", true)[6], "2026-12-20");
  assert.equal(shiftDate("2026-12-30", "Week", 1), "2027-01-06");
});
test("month navigation respects leap years and six-row months", () => {
  assert.equal(shiftDate("2028-01-31", "Month", 1), "2028-02-29");
  assert.equal(shiftDate("2026-03-31", "Month", -1), "2026-02-28");
  assert.equal(calendarDates("2026-03-15", "Month", false).length, 42);
  assert.equal(calendarDates("2026-03-15", "Month", false)[0], "2026-02-23");
});
test("Central wall times and overnight work retain both portions", () => {
  const late = { ...job, scheduledTime: "23:45" };
  assert.equal(segment(late, "2026-12-16")!.end, 1440);
  const next = segment(late, "2026-12-17")!;
  assert.equal(next.continued, true);
  assert.equal(next.end, 75);
  assert.equal(segment({ ...late, durationMinutes: 15 }, "2026-12-17"), null);
  assert.equal(segment({ ...late, scheduledTime: "" }, "2026-12-16"), null);
  assert.equal(clock(1440), "12 AM");
  assert.equal(clock(735), "12:15 PM");
  assert.equal(timeInput(495), "08:15");
});
test("simultaneous jobs stack while adjacent jobs share a lane", () => {
  const slots = ["10:00", "10:15", "11:30"].map((scheduledTime) =>
    segment({ ...job, scheduledTime }, job.scheduledDate)!,
  );
  assert.deepEqual(
    pack(slots).map((s) => s.row),
    [0, 1, 0],
  );
});
test("legacy names only resolve uniquely, explicit IDs take precedence", () => {
  const crew = [
    { id: "a", full_name: "PAT" },
    { id: "b", full_name: "Pat" },
  ];
  assert.equal(assignment(job, crew), "legacy:pat");
  assert.equal(assignment(job, crew.slice(0, 1)), "a");
  assert.equal(assignment({ ...job, technicianId: "b" }, crew), "b");
  assert.equal(assignment({ ...job, technician: "" }, crew), "unassigned");
});
