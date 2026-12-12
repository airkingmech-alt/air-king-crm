import test from "node:test";
import assert from "node:assert/strict";
import {
  availableSteps,
  elapsed,
  recordStep,
  staleUpdate,
  textTemplate,
} from "../shared/visit-progress";
const job = {
  status: "Scheduled",
  technician: "Tech",
  scheduledDate: "2026-12-12",
  scheduledTime: "10:00",
};
const step = {
  at: "2026-12-12T15:45:00Z",
  actorId: "staff",
  eta: 10,
  sms: true,
  id: "1",
  technician: "Tech",
  date: job.scheduledDate,
  time: job.scheduledTime,
};
const travel = recordStep(job, "travel", step);
const start = recordStep(travel, "start", {
  ...step,
  id: "2",
  at: "2026-12-12T16:00:00Z",
  sms: false,
});
const finish = recordStep(start, "finish", {
  ...step,
  id: "3",
  at: "2026-12-12T17:00:00Z",
});
test("progress captures all three actions, preserves job data and measures time", () => {
  assert.equal(travel.status, "Dispatched");
  assert.equal(start.status, "In Progress");
  assert.equal(finish.status, "Completed");
  assert.equal(finish.visitProgress.travel?.actorId, "staff");
  assert.equal(finish.visitProgress.start?.sms, false);
  assert.equal(
    elapsed(finish.visitProgress.travel?.at, finish.visitProgress.start?.at),
    "15 min",
  );
  assert.equal(
    elapsed(finish.visitProgress.start?.at, finish.visitProgress.finish?.at),
    "1 hr",
  );
  assert.deepEqual(availableSteps(finish), []);
});
test("can start onsite but never dispatch twice or finish early", () => {
  assert.equal(recordStep(job, "start", step).status, "In Progress");
  assert.throws(() => recordStep(job, "finish", step));
  assert.throws(() => recordStep(travel, "travel", step));
  assert.throws(() => recordStep({ ...job, technician: "" }, "travel", step));
  for (const status of ["Cancelled", "Unscheduled", "Completed"])
    assert.deepEqual(availableSteps({ ...job, status }), []);
  assert.deepEqual(availableSteps({ ...job, scheduledDate: "" }), []);
});
test("only the current approved update can be delivered, before its ETA", () => {
  const now = Date.parse(step.at);
  assert.equal(staleUpdate(travel, "travel", "1", now), false);
  for (const change of [
    { scheduledTime: "11:00" },
    { technician: "New" },
    { deletedAt: step.at },
    { status: "In Progress" },
  ])
    assert.ok(staleUpdate({ ...travel, ...change }, "travel", "1", now));
  assert.ok(staleUpdate(travel, "travel", "1", now + 600000));
  assert.ok(staleUpdate(travel, "travel", "older", now));
  assert.ok(
    staleUpdate(start, "start", "2", Date.parse(start.visitProgress.start!.at)),
  );
});
test("travel reuses customized wording with optional ETA", () => {
  assert.equal(textTemplate("travel", 0, "Existing"), "Existing");
  assert.match(
    textTemplate("travel", 15, "Existing"),
    /^Existing .*15 minutes/,
  );
  assert.match(textTemplate("finish", 0), /finished/);
});

import { stopReason } from "../server/crm/delivery";
import { hash } from "../server/crm/core";
test("delivery cancels a changed message or number before contacting the provider", async () => {
  const recipient = "+18165550123";
  const jobData = recordStep(job, "travel", {
    ...step,
    at: new Date().toISOString(),
    recipientHash: hash(recipient),
    bodyHash: hash("Approved"),
  });
  const ctx = {
    job: { data: jobData },
    fields: {},
    contact: { phone: "+18165550124" },
  } as any;
  const msg = {
    reason: "visit:travel:1",
    recipient,
    template_snapshot: { body: "Approved" },
  };
  assert.match((await stopReason(msg, ctx)) || "", /primary phone changed/);
  assert.match(
    (await stopReason(
      { ...msg, template_snapshot: { body: "Changed" } },
      ctx,
    )) || "",
    /confirmed phone or job message changed/,
  );
  assert.match(
    (await stopReason({ ...msg, reason: "visit:travel:2" }, ctx)) || "",
    /expired/,
  );
});
