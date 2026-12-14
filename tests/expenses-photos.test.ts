import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerExpenses, originalPaths } from "../server/crm/expenses";
import { original, receiptHash } from "../server/crm/expense-scan";
import { checkReceiptFiles } from "../shared/expenses";
const id = "d3870da0-55df-439e-a192-c3a31c368a2c";
const receipt = {
  id,
  vendor: "Demo",
  date: "2026-12-14",
  reference: "TEST",
  tax: 0,
  discount: 0,
  note: "",
  total: 100,
  lines: [
    {
      description: "Part",
      part: "",
      category: "Materials",
      dest: "general",
      unit: 100,
      qty: 1,
    },
  ],
};
const native = globalThis.fetch;
const headers = { Authorization: "Bearer test" };
const jpeg = (n: number) => new Uint8Array([255, 216, 255, n]);
const asUrl = (n: number) =>
  "data:image/jpeg;base64," + Buffer.from(jpeg(n)).toString("base64");
function upload(order: number[], scan = false) {
  const body = new FormData();
  body.set("fields", JSON.stringify(scan ? {} : { receipt }));
  for (const n of order)
    body.append(
      "page",
      new Blob([jpeg(n)], { type: "image/jpeg" }),
      "photo.jpg",
    );
  return { method: "POST", headers, body };
}
const requests: any[] = [],
  uploads: string[] = [],
  removed: string[] = [],
  writes: any[] = [];
let base: string,
  server: ReturnType<express.Express["listen"]>,
  failAt = 0,
  signed = "",
  allowed = true;
before(async () => {
  process.env.SUPABASE_URL = "https://photos-test.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test";
  process.env.OPENAI_API_KEY = "test";
  globalThis.fetch = async (input: any, init?: any) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "api.openai.com") {
      const body = await request.json();
      requests.push(body);
      return Response.json({
        status: "completed",
        output: [
          { content: [{ type: "output_text", text: JSON.stringify(receipt) }] },
        ],
      });
    }
    assert.equal(url.hostname, "photos-test.invalid");
    const path = url.pathname;
    if (path === "/auth/v1/user") return Response.json({ id });
    if (path.endsWith("/profiles"))
      return Response.json({
        id,
        company_id: "team",
        role: "technician",
        permissions: {},
      });
    if (path.endsWith("/record_job_expense")) {
      writes.push(await request.json());
      return Response.json("saved");
    }
    if (path.endsWith("/job_expenses")) {
      assert.equal(url.searchParams.get("company_id"), "eq.team");
      assert.equal(url.searchParams.get("actor"), "eq." + id);
      return Response.json(
        allowed ? { object_path: writes[0].p_object } : null,
      );
    }
    if (path.includes("/object/sign/")) {
      signed = path;
      return Response.json({ signedURL: "/temporary-link" });
    }
    if (path.includes("/object/job-expense-originals")) {
      if (request.method === "DELETE") {
        removed.push(...(await request.json()).prefixes);
        return Response.json([]);
      }
      if (uploads.length + 1 === failAt)
        return Response.json({ message: "failed" }, { status: 400 });
      const key = path.split("/job-expense-originals/")[1];
      uploads.push(key);
      return Response.json({ Key: key });
    }
    throw Error("Unhandled synthetic request");
  };
  const app = express();
  app.use(express.json());
  registerExpenses(app);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  base =
    "http://127.0.0.1:" + (server.address() as any).port + "/api/crm/expenses";
});
after(() => {
  globalThis.fetch = native;
  server.close();
});
test("one ordered AI request for all pages, bounded size and order-independent duplicate detection", async () => {
  const result = await native(base + "/scan", upload([2, 1], true));
  assert.equal(result.status, 200, await result.text());
  assert.equal(requests.length, 1);
  assert.deepEqual(
    requests[0].input[0].content.map((i: any) => i.image_url),
    [asUrl(2), asUrl(1)],
  );
  assert.match(requests[0].instructions, /overlap/);
  const a = original(asUrl(1)),
    b = original(asUrl(2));
  assert.equal(receiptHash([a]), a.hash);
  assert.equal(receiptHash([a, b]), receiptHash([b, a]));
  assert.throws(() =>
    checkReceiptFiles([
      { type: "image/jpeg", size: 1 },
      { type: "application/pdf", size: 2 },
    ]),
  );
  assert.throws(() =>
    checkReceiptFiles(Array(3).fill({ type: "image/jpeg", size: 10000000 })),
  );
  assert.throws(() =>
    checkReceiptFiles(Array(9).fill({ type: "image/jpeg", size: 1 })),
  );
});
test("duplicate page is rejected before storage", async () => {
  const result = await native(base, upload([1, 1]));
  assert.equal(result.status, 400);
  assert.equal(uploads.length, 0);
});
test("two originals attach to a single expense, access and page bounds checked before signing", async () => {
  const result = await native(base, upload([1, 2]));
  assert.equal(result.status, 200, await result.text());
  assert.equal(writes.length, 1);
  assert.equal(uploads.length, 2);
  assert.deepEqual(originalPaths(writes[0].p_object), uploads);
  assert.deepEqual(originalPaths(uploads[0]), [uploads[0]]);
  const link = base + "/original/" + id + "?page=";
  assert.equal((await native(link + "2", { headers })).status, 200);
  assert.ok(signed.endsWith(uploads[1]));
  signed = "";
  assert.equal((await native(link + "3", { headers })).status, 400);
  allowed = false;
  assert.equal((await native(link + "1", { headers })).status, 400);
  assert.equal(signed, "");
});
test("partial upload is cleaned up and never posts inventory or an expense", async () => {
  failAt = uploads.length + 2;
  const saved = writes.length;
  const result = await native(base, upload([4, 5]));
  assert.equal(result.status, 400);
  assert.equal(writes.length, saved);
  assert.deepEqual(removed, [uploads.at(-1)]);
});
