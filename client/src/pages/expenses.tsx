import { useState, useRef, useMemo, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import {
  Camera,
  FileUp,
  Plus,
  Truck,
  Warehouse,
  ClipboardList,
  Check,
  ArrowLeft,
  Trash2,
  FileText,
  ArrowRight,
  RefreshCw,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { crm } from "@/lib/crm-api";
import {
  allocate,
  checkReceiptFiles,
  maxReceiptPhotos,
  extended,
  lineAmounts,
  localDay,
  money,
  normalize,
  partKey,
  priorPurchases,
  receiptInput,
  stockShare,
  type Job,
  type Saved,
  type Workspace,
  type JobCost,
} from "@shared/expenses";
import {
  compareUnits,
  parseUnitCost,
  unitMoney,
  unitIncrease,
} from "@shared/unit-prices";
import "./expenses.css";
import { JobCostOverview } from "./job-cost-overview";

const path = "crm/expenses";
const usd = (n: number) => (Number.isFinite(n) ? money(n) : "—");
const dollars = (n: number) => (n / 100).toFixed(2);
const toCents = (v: string) =>
  /^\d+(\.\d{0,2})?$|^\.\d{1,2}$/.test(v.trim())
    ? Math.round(Number(v) * 100)
    : NaN;
const percent = (n: number | null) => (n == null ? "—" : n.toFixed(1) + "%");
const sum = (values: number[]) => values.reduce((s, n) => s + n, 0);
const contains = (q: string, ...values: string[]) =>
  normalize(values.join(" ")).includes(normalize(q));
const jobTitle = (j: Job) =>
  [j.name, j.type, j.date, j.address].filter(Boolean).join(" · ");
const place = (s: Workspace, d: string) => {
  if (d === "general") return "General expense";
  if (d === "unassigned") return "Unassigned";
  if (d.startsWith("job:")) {
    const j = s.jobs.find((j) => "job:" + j.id === d);
    return j ? jobTitle(j) : "Previous job";
  }
  const l = s.locations.find((l) => "stock:" + l.id === d);
  return l
    ? (l.type.includes("Truck") ? "Truck • " : "Shop • ") + l.name
    : "Previous location";
};
function Field({
  title,
  value,
  set,
  kind = "text",
  hint,
  required = false,
}: {
  title: string;
  value: string;
  set: (s: string) => void;
  kind?: string;
  hint?: string;
  required?: boolean;
}) {
  const numeric = kind === "money" || kind === "qty";
  return (
    <label>
      {title}
      <input
        type={numeric ? "text" : kind}
        inputMode={numeric ? "decimal" : undefined}
        placeholder={hint ?? (kind === "money" ? "0.00" : "")}
        value={value}
        onChange={(e) => set(e.target.value)}
        required={required}
      />
    </label>
  );
}
function Destinations({ s }: { s: Workspace }) {
  return (
    <>
      <option value="unassigned">Unassigned</option>
      <option value="general">General expense</option>
      <optgroup label="Stock">
        {s.locations.map((l) => (
          <option key={l.id} value={"stock:" + l.id}>
            {place(s, "stock:" + l.id)}
          </option>
        ))}
      </optgroup>
      <optgroup label="Jobs">
        {s.jobs.map((j) => (
          <option value={"job:" + j.id} key={j.id}>
            {jobTitle(j)}
          </option>
        ))}
      </optgroup>
    </>
  );
}
function Recent({
  s,
  select,
  chosen,
  jobsOnly = false,
}: {
  s: Workspace;
  select: (v: string) => void;
  chosen: string;
  jobsOnly?: boolean;
}) {
  const [search, setSearch] = useState("");
  const today = localDay();
  const matches = s.jobs.filter((j) => contains(search, jobTitle(j), j.tech));
  const recent = [
    ...matches.filter((j) => j.date <= today),
    ...matches.filter((j) => j.date > today).reverse(),
  ];
  const pick = (id: string, icon: ReactNode, title: string, sub: string) => (
    <button
      type="button"
      key={id}
      aria-pressed={chosen === id}
      onClick={() => select(id)}
      className="ex-choice"
    >
      {chosen === id ? <Check /> : icon}
      <span>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
    </button>
  );
  return (
    <div className="ex-stack">
      {!jobsOnly && (
        <div className="ex-tiles">
          {s.locations.map((l) =>
            pick(
              "stock:" + l.id,
              l.type.includes("Truck") ? <Truck /> : <Warehouse />,
              l.type.includes("Truck") ? "Truck stock" : "Shop stock",
              l.name,
            ),
          )}
          {pick(
            "general",
            <ClipboardList />,
            "General expense",
            "Business overhead",
          )}
          {pick("unassigned", <FileText />, "Unassigned", "Review later")}
        </div>
      )}
      <div className="ex-between">
        <h3>Recent jobs</h3>
        <input
          aria-label="Find a job"
          type="search"
          placeholder="Find customer or street"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="ex-tiles">
        {recent
          .slice(0, search ? 12 : 4)
          .map((j) =>
            pick(
              "job:" + j.id,
              <ClipboardList />,
              j.name,
              [j.date, j.type, j.address].filter(Boolean).join(" · "),
            ),
          )}
      </div>
      {!recent.length && (
        <small>No matching jobs. Check your Schedule access.</small>
      )}
      <label>
        {jobsOnly ? "Job" : "Assign all items to"}
        <select value={chosen} onChange={(e) => select(e.target.value)}>
          {!chosen && (
            <option value="" disabled>
              {jobsOnly ? "Choose a job" : "Split between destinations"}
            </option>
          )}
          {jobsOnly ? (
            s.jobs.map((j) => (
              <option key={j.id} value={"job:" + j.id}>
                {jobTitle(j)}
              </option>
            ))
          ) : (
            <Destinations s={s} />
          )}
        </select>
      </label>
    </div>
  );
}
const newLine = (dest: string) => ({
  description: "",
  part: "",
  qty: "1",
  unit: "",
  category: "Materials",
  dest,
});
type DraftLine = ReturnType<typeof newLine> & { splitId?: string };
type Entry = { pages?: File[]; auto?: boolean };
function ticketBody(pages: File[], fields: object) {
  if (!pages.length) return fields;
  const form = new FormData();
  form.append("fields", JSON.stringify(fields));
  for (const f of pages)
    form.append("page", f, "receipt." + f.type.split("/")[1]);
  return form;
}
function Thumbnail({ file, index }: { file: File; index: number }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <details className="ex-thumbnail">
      <summary>
        <img src={url || undefined} alt={"View photo " + (index + 1)} />
      </summary>
      <img src={url || undefined} alt={"Receipt section " + (index + 1)} />
    </details>
  );
}
function TicketPages({
  pages,
  update,
  disabled,
  scan,
  problem,
}: {
  pages: File[];
  update: (p: File[]) => void;
  disabled: boolean;
  scan: () => void;
  problem: (msg: string) => void;
}) {
  const camera = useRef<HTMLInputElement>(null),
    gallery = useRef<HTMLInputElement>(null);
  const pdf = pages[0]?.type === "application/pdf";
  const add = (input: HTMLInputElement) => {
    const next = Array.from(input.files || []);
    input.value = "";
    if (!next.length) return;
    try {
      const all = pages.concat(next);
      checkReceiptFiles(all);
      update(all);
    } catch (e: any) {
      problem(e.message);
    }
  };
  const move = (i: number, j: number) => {
    const next = pages.slice();
    [next[i], next[j]] = [next[j], next[i]];
    update(next);
  };
  return (
    <fieldset className="ex-stack" disabled={disabled}>
      <input
        hidden
        type="file"
        ref={camera}
        capture="environment"
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => add(e.currentTarget)}
      />
      <input
        hidden
        multiple
        type="file"
        ref={gallery}
        accept={
          pages.length
            ? "image/jpeg,image/png,image/webp"
            : "image/jpeg,image/png,image/webp,application/pdf"
        }
        onChange={(e) => add(e.currentTarget)}
      />
      {!pdf && (
        <div>
          <h3>
            {pages.length
              ? pages.length + " of " + maxReceiptPhotos + " photos"
              : "Attach a receipt (optional)"}
          </h3>
          <small>
            One ticket, top to bottom. Overlap by one line and include the final
            total. Up to 10 MB each, 24 MB combined.
          </small>
        </div>
      )}
      {pages.map((f, i) => (
        <div key={i} className="ex-ticket-row">
          {pdf ? <FileText /> : <Thumbnail file={f} index={i} />}
          <div>
            <b>{pdf ? "PDF" : "Photo " + (i + 1)}</b>
            <small>{(f.size / 1048576).toFixed(1)} MB</small>
          </div>
          <div className="ex-flex">
            {pages.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label={"Move photo " + (i + 1) + " up"}
                  disabled={i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={"Move photo " + (i + 1) + " down"}
                  disabled={i === pages.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  ↓
                </button>
              </>
            )}
            <button
              type="button"
              aria-label={pdf ? "Remove PDF" : "Remove photo " + (i + 1)}
              onClick={() => update(pages.filter((_, n) => n !== i))}
            >
              <Trash2 />
            </button>
          </div>
        </div>
      ))}
      {!pdf && pages.length < maxReceiptPhotos && (
        <div className="ex-ticket-actions">
          <button type="button" onClick={() => camera.current?.click()}>
            <Camera />
            {pages.length ? "Take another photo" : "Take photo"}
          </button>
          <button type="button" onClick={() => gallery.current?.click()}>
            <FileUp />
            {pages.length ? "Add photos" : "Attach files"}
          </button>
        </div>
      )}
      {!!pages.length && (
        <>
          <button type="button" className="ex-primary" onClick={scan}>
            {pages.length === 1
              ? "Scan with AI"
              : "Scan " + pages.length + " photos together"}
          </button>
          <small>
            AI scans the whole ticket in one request. You can also enter the
            items manually.
          </small>
        </>
      )}
    </fieldset>
  );
}
type Submit = (
  endpoint: string,
  payload: unknown,
  message: string,
) => Promise<boolean>;
type Panel = { s: Workspace; post: Submit; busy: boolean };
function EntryForm({
  s,
  post,
  busy,
  entry,
  initial,
  back,
  error,
}: { entry: Entry; initial: string; back: () => void; error: string } & Panel) {
  const [id] = useState(() => crypto.randomUUID());
  const [vendor, setVendor] = useState(""),
    [date, setDate] = useState(localDay()),
    [reference, setReference] = useState(""),
    [tax, setTax] = useState("0"),
    [discount, setDiscount] = useState("0"),
    [total, setTotal] = useState(""),
    [note, setNote] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([newLine(initial)]),
    [dest, setDest] = useState(initial);
  const [pages, setPages] = useState<File[]>(entry.pages ?? []);
  const [scanned, setScanned] = useState<File[]>();
  const changed = !!scanned && scanned !== pages;
  const [reading, setReading] = useState(!!entry.auto),
    [notice, setNotice] = useState(""),
    [problem, setProblem] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [expanded, expand] = useState<number | null>(null);
  useEffect(() => setConfirmed(false), [vendor, date, total, reference]);
  const latest = useRef(initial),
    started = useRef(false);
  const history = useMemo(() => priorPurchases(s.receipts), [s]);
  const setAll = (d: string) => {
    latest.current = d;
    setDest(d);
    setLines((old) => old.map((l) => ({ ...l, dest: d })));
  };
  const patch = (i: number, edit: Partial<DraftLine>) =>
    setLines((old) => old.map((l, k) => (k === i ? { ...l, ...edit } : l)));
  async function scan() {
    if (!pages.length) return;
    setReading(true);
    setNotice("");
    setProblem("");
    try {
      const r = await crm(path + "/scan", "POST", ticketBody(pages, {}));
      if (!r.lines?.length)
        throw new Error(r.note || "No items detected. Please enter manually.");
      const val = (n: string | number | null) => (n == null ? "" : String(n));
      setScanned(pages);
      expand(null);
      setVendor(r.vendor);
      setDate(r.date);
      setReference(r.reference);
      setTax(val(r.tax ?? 0));
      setDiscount(val(r.discount ?? 0));
      setTotal(val(r.total));
      setLines(
        r.lines.map((l: any) => ({
          description: l.description,
          part: l.part,
          qty: val(l.qty),
          unit: val(l.unit),
          category: s.categories.includes(l.category) ? l.category : "Other",
          dest: latest.current,
        })),
      );
      setNotice(
        (pages.length > 1
          ? "Check overlapping rows and the printed total before saving. "
          : "Check every item and the printed total before saving. ") +
          (r.note || ""),
      );
    } catch (e: any) {
      setProblem(e.message + " All files stay attached for manual entry.");
    } finally {
      setReading(false);
    }
  }
  useEffect(() => {
    if (entry.auto && !started.current) {
      started.current = true;
      void scan();
    }
  }, []);
  const prepared = lines.map(({ unit, ...l }) => ({
    ...l,
    ...parseUnitCost(unit),
    qty: Number(l.qty),
  }));
  const amounts = lineAmounts(prepared);
  const subtotal = sum(amounts),
    expected = subtotal + toCents(tax || "0") - toCents(discount || "0");
  const parsed = receiptInput.safeParse({
    id,
    vendor,
    date,
    reference,
    tax: toCents(tax || "0"),
    discount: toCents(discount || "0"),
    total: toCents(total),
    note,
    lines: prepared,
  });
  const same = s.receipts.find(
    (r) =>
      normalize(vendor) === normalize(r.vendor) &&
      reference.trim() &&
      normalize(r.reference).replace(/\s/g, "") ===
        normalize(reference).replace(/\s/g, ""),
  );
  const match = expected === toCents(total) && expected > 0;
  const distribution = new Map<string, number>();
  if (
    parsed.success &&
    match &&
    parsed.data.discount <= subtotal &&
    subtotal > 0 &&
    subtotal <= 2_000_000_000
  ) {
    for (const l of allocate(parsed.data).lines)
      distribution.set(l.dest, (distribution.get(l.dest) || 0) + l.amount);
  }
  const submit = async () => {
    setProblem("");
    if (!parsed.success)
      return setProblem(
        "Enter the vendor, date, printed total and each item's description, positive quantity and nonnegative unit cost. Use up to three decimals for quantity and two for tax, discount and total. Unit costs accept any number of decimal places.",
      );
    try {
      allocate(parsed.data);
    } catch (e: any) {
      return setProblem(e.message);
    }
    if (
      changed &&
      !window.confirm(
        "The photos changed after the scan. Save the current items without rescanning?",
      )
    )
      return;
    await post(
      path,
      ticketBody(pages, { receipt: parsed.data, confirm: confirmed }),
      "Expense saved. Stock and job costs updated.",
    );
  };
  return (
    <section className="ex-stack">
      <div className="ex-between">
        <button className="ex-link" disabled={busy} onClick={back}>
          <ArrowLeft /> Cancel
        </button>
        <h2>{pages.length ? "Review receipt" : "Manual expense"}</h2>
      </div>
      <div className="ex-panel ex-stack">
        <TicketPages
          pages={pages}
          disabled={busy || reading}
          update={(next) => {
            setPages(next);
            setProblem("");
            setNotice("");
          }}
          problem={setProblem}
          scan={() => {
            if (
              !lines.some((l) => l.description || l.unit) ||
              window.confirm(
                "Replace the receipt fields and items with a new scan of all attached pages?",
              )
            )
              void scan();
          }}
        />
        {changed && (
          <p className="ex-warning">
            Photos changed. Scan again or check that the current items match all
            attached photos before saving.
          </p>
        )}
        {reading && (
          <p role="status" className="ex-info">
            Reading the receipt… Choose the job or stock location now.
          </p>
        )}
        {notice && <p className="ex-info">{notice}</p>}
        {problem && (
          <p role="alert" className="ex-warning">
            {problem}
          </p>
        )}
        <h2>Where did this purchase go?</h2>
        <Recent
          s={s}
          chosen={
            lines.every((l) => l.dest === lines[0].dest) ? lines[0].dest : ""
          }
          select={setAll}
        />
      </div>
      <fieldset disabled={reading || busy} className="ex-stack">
        <div className="ex-panel ex-grid">
          <Field
            title="Vendor"
            value={vendor}
            set={setVendor}
            hint="Supplier or store"
          />
          <Field
            title="Invoice / receipt #"
            value={reference}
            set={setReference}
          />
          <Field title="Purchase date" kind="date" value={date} set={setDate} />
          <Field title="Notes" value={note} set={setNote} hint="Optional" />
          {same && (
            <p className="ex-warning">
              This vendor invoice is already in your receipts.
            </p>
          )}
        </div>
        <div className="ex-between">
          <h2>Items ({lines.length})</h2>
          <small>
            Enter all the decimals printed for each unit cost. Line totals round
            to cents.
          </small>
        </div>
        {lines.map((l, i) => {
          const prior = history
            .get(partKey(l))
            ?.find(
              (h) =>
                normalize(h.vendor) === normalize(vendor) && h.date <= date,
            );
          const increase =
            s.owner && prior ? unitIncrease(prepared[i], prior) : "";
          if (
            lines.length >= 4 &&
            i !== expanded &&
            l.description.trim() &&
            Number(l.qty) > 0 &&
            Number.isFinite(prepared[i].unit)
          ) {
            return (
              <button
                className="ex-choice ex-compact"
                key={i}
                onClick={() => expand(i)}
              >
                <span>
                  <b>{l.description}</b>
                  <small>
                    {l.part} · {l.qty} × {unitMoney(prepared[i])} · {l.category}
                  </small>
                  <small>{place(s, l.dest)}</small>
                  {prior && increase && (
                    <small className="ex-warning">Up {increase} per item</small>
                  )}
                </span>
                <span>
                  <b>{usd(amounts[i])}</b>
                  <small>Edit</small>
                </span>
              </button>
            );
          }
          return (
            <div key={i} className="ex-panel ex-stack">
              <div className="ex-between">
                <b>
                  Item {i + 1} · {usd(amounts[i])}
                </b>
                <button
                  aria-label={"Remove item " + (i + 1)}
                  disabled={lines.length === 1}
                  onClick={() => setLines(lines.filter((_, k) => k !== i))}
                >
                  <Trash2 />
                </button>
              </div>
              <div className="ex-grid">
                <Field
                  title="Description"
                  value={l.description}
                  set={(description) => patch(i, { description })}
                />
                <Field
                  title="Part number"
                  value={l.part}
                  set={(part) => patch(i, { part })}
                  hint="Optional"
                />
                <Field
                  title="Quantity"
                  kind="qty"
                  value={l.qty}
                  set={(qty) => patch(i, { qty })}
                />
                <Field
                  title="Unit cost ($)"
                  hint="e.g. 0.12345"
                  kind="money"
                  value={l.unit}
                  set={(unit) => patch(i, { unit })}
                />
                <label>
                  Category
                  <select
                    value={l.category}
                    onChange={(e) => patch(i, { category: e.target.value })}
                  >
                    {s.categories.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Assign item
                  <select
                    value={l.dest}
                    onChange={(e) => patch(i, { dest: e.target.value })}
                  >
                    <Destinations s={s} />
                  </select>
                </label>
              </div>
              {prior && increase && (
                <p className="ex-warning">
                  Price up {increase} each from {unitMoney(prior)} on{" "}
                  {prior.date}.
                </p>
              )}
              {Number(l.qty) > 1 && (
                <button
                  className="ex-link"
                  onClick={() => {
                    const splitId = l.splitId ?? crypto.randomUUID();
                    setLines(
                      lines.flatMap((v, k) =>
                        k !== i
                          ? [v]
                          : [
                              {
                                ...v,
                                splitId,
                                qty: String(
                                  Math.round((Number(v.qty) - 1) * 1000) / 1000,
                                ),
                              },
                              { ...v, splitId, qty: "1" },
                            ],
                      ),
                    );
                  }}
                >
                  Split off one unit
                </button>
              )}
              {lines.length >= 4 && (
                <button onClick={() => expand(null)}>Done editing</button>
              )}
            </div>
          );
        })}
        <button
          onClick={() => {
            expand(lines.length);
            setLines([...lines, newLine(dest)]);
          }}
        >
          <Plus /> Add item
        </button>
        <div className="ex-panel ex-stack">
          <div className="ex-between">
            <b>Subtotal</b>
            <b>{usd(subtotal)}</b>
          </div>
          <div className="ex-grid">
            <Field
              title="Sales tax ($)"
              kind="money"
              value={tax}
              set={setTax}
            />
            <Field
              title="Discount ($)"
              kind="money"
              value={discount}
              set={setDiscount}
            />
            <Field
              title="Printed total ($)"
              kind="money"
              value={total}
              set={setTotal}
            />
          </div>
          <div className="ex-between">
            <b>Calculated total</b>
            <h2>{usd(expected)}</h2>
          </div>
          {Array.from(distribution.entries()).map(([d, n]) => (
            <div className="ex-between ex-rule" key={d}>
              <span>{place(s, d)}</span>
              <b>{usd(n)}</b>
            </div>
          ))}
          {total && !match && (
            <p className="ex-warning">
              Total doesn't balance. Check quantities, prices, discounts and
              tax.
            </p>
          )}
          <small>
            Tax and discounts are shared across items by value. Saving posts
            stock immediately. Check amounts first, as saved amounts are locked.
          </small>
          {lines.some((l) => l.dest.startsWith("stock:")) && (
            <p className="ex-info">
              Use a consistent part number to combine stock. Without one,
              matching descriptions are grouped. Receive serialized equipment in
              Inventory.
            </p>
          )}
          {error && (
            <p role="alert" className="ex-warning">
              {error}
            </p>
          )}
          {error.startsWith("Possible duplicate") && (
            <label className="ex-flex">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{" "}
              This is a separate purchase
            </label>
          )}
          {problem && <p className="ex-warning">{problem}</p>}
          <button
            className="ex-primary"
            onClick={submit}
            disabled={
              !!same ||
              !match ||
              busy ||
              reading ||
              (error.startsWith("Possible duplicate") && !confirmed)
            }
          >
            {busy ? "Saving…" : "Confirm & save " + usd(expected)}
          </button>
        </div>
      </fieldset>
    </section>
  );
}

function ReceiptRow({ s, post, busy, r }: { r: Saved } & Panel) {
  const [lines, setLines] = useState(r.lines),
    [error, setError] = useState("");
  const changed = lines.some((l, i) => l.dest !== r.lines[i].dest);
  const { actor, created, file, fileCount = 1, revision, ...purchase } = r;
  const original = async (page: number) => {
    try {
      const result = await crm(path + "/original/" + r.id + "?page=" + page);
      const a = document.createElement("a");
      a.href = result.url;
      a.rel = "noreferrer noopener";
      a.target = "_blank";
      a.click();
    } catch (e: any) {
      setError(e.message);
    }
  };
  return (
    <details className="ex-panel">
      <summary>
        <span>
          {r.vendor} {r.reference && "· #" + r.reference}
        </span>
        <strong>{usd(r.total)}</strong>
        <small>
          {r.date} · {lines.length} item{lines.length === 1 ? "" : "s"}{" "}
          {fileCount > 1
            ? "· " + fileCount + " photos"
            : file
              ? "· Original on file"
              : ""}{" "}
          {s.report &&
            "· " +
              (s.report.staff.find((t) => t.id === actor)?.name ||
                "Former staff")}
        </small>
        <small>
          {Array.from(new Set(r.lines.map((l) => place(s, l.dest)))).join(
            " / ",
          )}
        </small>
      </summary>
      <div className="ex-stack">
        {file &&
          Array.from({ length: fileCount }, (_, i) => (
            <button key={i} onClick={() => original(i + 1)}>
              <FileText />
              {fileCount > 1
                ? "Download photo " + (i + 1)
                : "Download original"}
            </button>
          ))}
        {error && <p role="alert">{error}</p>}
        {r.note && <p>{r.note}</p>}
        {lines.map((l, i) => (
          <div className="ex-rule" key={i}>
            <div className="ex-between">
              <b>{l.description}</b>
              <b>{usd(l.amount)}</b>
            </div>
            <small>
              {l.part} · {l.category} · {l.qty} × {unitMoney(l)}
            </small>
            {s.owner && !r.lines[i].dest.startsWith("stock:") ? (
              <label>
                Assignment
                <select
                  value={l.dest}
                  onChange={(e) =>
                    setLines(
                      lines.map((line, k) =>
                        i === k ? { ...line, dest: e.target.value } : line,
                      ),
                    )
                  }
                >
                  <Destinations s={s} />
                </select>
              </label>
            ) : (
              <small>{place(s, l.dest)}</small>
            )}
          </div>
        ))}
        <small>
          Allocated amounts include {usd(r.tax)} tax and {usd(r.discount)}{" "}
          discounts.
        </small>
        {changed && (
          <button
            disabled={busy}
            className="ex-primary"
            onClick={() =>
              post(
                path,
                {
                  revision,
                  receipt: {
                    ...purchase,
                    lines: lines.map(({ amount, ...l }) => l),
                  },
                },
                "Assignments updated.",
              )
            }
          >
            Save assignments
          </button>
        )}
      </div>
    </details>
  );
}
function Receipts({ filter, ...p }: Panel & { filter: string }) {
  const [q, search] = useState(""),
    [unassigned, toggle] = useState(false);
  const list = p.s.receipts.filter(
    (r) =>
      (!filter || r.lines.some((l) => l.dest === filter)) &&
      (!unassigned || r.lines.some((l) => l.dest === "unassigned")) &&
      contains(
        q,
        r.vendor,
        r.reference,
        r.date,
        ...r.lines.map((l) =>
          [l.part, l.description, l.category, place(p.s, l.dest)].join(" "),
        ),
      ),
  );
  return (
    <div className="ex-stack">
      <div className="ex-between">
        <h2>
          {p.s.owner ? "Receipts" : "My receipts"} ({list.length})
        </h2>
        <button aria-pressed={unassigned} onClick={() => toggle(!unassigned)}>
          Unassigned
        </button>
      </div>
      <input
        type="search"
        placeholder="Search vendor, invoice, job, item or part #"
        aria-label="Find a receipt"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      {list.map((r) => (
        <ReceiptRow {...p} key={r.id + ":" + r.revision} r={r} />
      ))}
      {!list.length && (
        <p className="ex-panel">
          No receipts here yet. Scan a purchase or add one manually.
        </p>
      )}
    </div>
  );
}
function Stock({ s, post, busy, initial }: Panel & { initial: string }) {
  const [q, search] = useState(""),
    [location, setLocation] = useState(""),
    [item, setItem] = useState(""),
    [job, setJob] = useState(initial),
    [qty, setQty] = useState("1");
  const id = useRef(crypto.randomUUID());
  const selected = s.stock.find(
    (b) => b.location === location && b.item === item,
  );
  const units = Math.round(Number(qty) * 1000);
  return (
    <div className="ex-stack">
      <div className="ex-between">
        <h2>Truck & shop stock</h2>
        <Link href="/inventory">Manage inventory</Link>
      </div>
      <small>
        Issue available stock to a job once. Stock value uses the weighted
        average purchase cost, including tax and discounts.
      </small>
      {selected ? (
        <div className="ex-panel ex-stack">
          <div className="ex-between">
            <h3>
              {selected.name} · {selected.available} available
            </h3>
            <button onClick={() => setItem("")}>Cancel</button>
          </div>
          <Field title="Quantity used" kind="qty" value={qty} set={setQty} />
          <Recent s={s} select={setJob} chosen={job} jobsOnly />
          <button
            className="ex-primary"
            disabled={
              busy ||
              !job ||
              !(
                units > 0 &&
                units <= selected.available * 1000 &&
                Math.abs(units - Number(qty) * 1000) < 0.00001
              )
            }
            onClick={async () => {
              if (
                await post(
                  path + "/use",
                  { id: id.current, item, location, job: job.slice(4), units },
                  "Stock applied to the job.",
                )
              ) {
                setItem("");
                id.current = crypto.randomUUID();
              }
            }}
          >
            Apply to job{" "}
            {selected.unit !== undefined &&
              units > 0 &&
              usd(
                selected.value
                  ? stockShare(selected.value, units)
                  : Math.round((units * selected.unit) / 1000),
              )}
          </button>
        </div>
      ) : (
        <>
          <input
            type="search"
            placeholder="Find part, truck or shop"
            aria-label="Find stock"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          {!s.stock.length && (
            <p className="ex-panel">
              No available parts. Save a receipt to stock first. Technicians can
              issue parts from their assigned locations.
            </p>
          )}
          {s.stock
            .filter((b) =>
              contains(q, b.sku, b.name, place(s, "stock:" + b.location)),
            )
            .map((b) => (
              <div className="ex-panel ex-between" key={b.item + b.location}>
                <div>
                  <b>{b.name}</b>
                  <small>
                    {place(s, "stock:" + b.location)} · {b.sku}
                  </small>
                  <small>
                    {b.available} available{" "}
                    {b.value
                      ? "· " +
                        usd(
                          stockShare(b.value, Math.round(b.available * 1000)),
                        ) +
                        " available value"
                      : b.unit !== undefined && "· " + usd(b.unit) + " each"}
                  </small>
                </div>
                <button
                  onClick={() => {
                    setItem(b.item);
                    setLocation(b.location);
                    setQty("1");
                  }}
                >
                  Use on job <ArrowRight />
                </button>
              </div>
            ))}
        </>
      )}
    </div>
  );
}
function CostEditor({
  c,
  s,
  busy,
  post,
  open,
}: { c: JobCost; open: boolean } & Panel) {
  const [manual, setManual] = useState(dollars(c.manual)),
    [skip, setSkip] = useState(c.skip),
    [note, setNote] = useState(c.note),
    [rev, setRev] = useState(c.overridden ? dollars(c.revenue ?? 0) : "");
  const lines = s.receipts.flatMap((r) =>
    r.lines
      .filter((l) => l.dest === "job:" + c.job.id)
      .map((l) => ({ ...l, vendor: r.vendor })),
  );
  return (
    <details className="ex-panel" open={open || undefined}>
      <summary>
        <span>{c.job.name}</span>
        <strong>
          {c.profit === null
            ? "Needs review"
            : usd(c.profit) + " · " + percent(c.margin)}
        </strong>
        <small>
          {c.job.date} · {c.job.type} · {c.job.status} · {c.job.address}
        </small>
        <small>
          {c.revenue === null
            ? "No linked revenue"
            : usd(c.revenue) + " revenue"}{" "}
          · {usd(c.cost)} recorded costs {c.missingLabor ? "· Check labor" : ""}
        </small>
      </summary>
      <div className="ex-stack">
        <div className="ex-rule">
          <div className="ex-between">
            <h3>Direct purchases · {usd(c.direct)}</h3>
            {!open && (
              <Link href={"/expenses/job/" + encodeURIComponent(c.job.id)}>
                Job receipts →
              </Link>
            )}
          </div>
          {lines.map((l, i) => (
            <p key={i} className="ex-between">
              <span>
                {l.vendor} · {l.description} ({l.category})
                <small>
                  {l.qty} × {unitMoney(l)} before receipt tax and discounts
                </small>
              </span>
              <b>{usd(l.amount)}</b>
            </p>
          ))}
        </div>
        <div className="ex-rule">
          <h3>Stock used · {usd(c.stock)}</h3>
          {c.usage.map((m, i) => (
            <p className="ex-between" key={i}>
              <span>
                {m.qty} × {m.name}
              </span>
              <b>{usd(m.cost)}</b>
            </p>
          ))}
        </div>
        <div className="ex-rule">
          <h3>Labor · {usd((c.skip ? 0 : (c.auto ?? 0)) + c.manual)}</h3>
          <p>
            {c.job.tech || "No assigned technician"} ·{" "}
            {c.minutes !== null
              ? (c.minutes / 60).toFixed(2) + " hr on site"
              : "Start or finish missing"}{" "}
            · {c.rate === null ? "Rate missing" : usd(c.rate) + "/hr"}
          </p>
          <small>
            {c.auto !== null
              ? "Timed cost " + usd(c.auto)
              : "Set an effective rate in Setup or use manual labor."}{" "}
            Travel is excluded. Add extra crew costs manually.
          </small>
        </div>
        <label className="ex-flex">
          <input
            type="checkbox"
            checked={skip}
            onChange={(e) => setSkip(e.target.checked)}
          />{" "}
          Use manual labor only for this job
        </label>
        <div className="ex-grid">
          <Field
            kind="money"
            title={skip ? "Total labor ($)" : "Additional labor ($)"}
            value={manual}
            set={setManual}
          />
          <Field
            kind="money"
            title="Revenue override ($)"
            hint={
              c.billed === null
                ? "No linked invoice"
                : usd(c.billed) + " linked"
            }
            value={rev}
            set={setRev}
          />
        </div>
        <small>
          Leave revenue blank to use linked invoices. Enter the full revenue
          here to replace that figure.
        </small>
        <label>
          Job review & lessons
          <textarea
            rows={4}
            maxLength={1000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What went well? What cost more than expected? What would you change on the next job?"
          />
        </label>
        <small>Saved with this job when you choose Save job costs.</small>
        <button
          className="ex-primary"
          disabled={
            busy ||
            !Number.isFinite(toCents(manual)) ||
            (!!rev && !Number.isFinite(toCents(rev)))
          }
          onClick={() =>
            post(
              path + "/costs",
              {
                job: c.job.id,
                revenue: rev ? toCents(rev) : null,
                manual: toCents(manual),
                skip,
                note,
              },
              "Job costs saved.",
            )
          }
        >
          Save job costs
        </button>
      </div>
    </details>
  );
}
function Costs({ filter, ...p }: Panel & { filter: string }) {
  const [q, search] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const costs = p.s.report!.costs.filter(
    (c) =>
      (!filter || "job:" + c.job.id === filter) &&
      (!from || c.job.date >= from) &&
      (!to || c.job.date <= to) &&
      contains(q, jobTitle(c.job)),
  );
  return (
    <div className="ex-stack">
      <h2>Job profitability</h2>
      <small>
        Revenue uses linked issued invoice totals, including any fees, or an
        owner override. Draft and void invoices are excluded. Gross profit is
        revenue less recorded purchases, stock used and labor. No overhead is
        deducted.
      </small>
      {!filter && (
        <input
          aria-label="Search jobs"
          type="search"
          placeholder="Find a job"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      )}
      <div className="ex-grid">
        <label>
          From job date
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          Through job date
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
      </div>
      <JobCostOverview costs={costs} />
      <h3>Job details & saved reviews</h3>
      {costs.map((c) => (
        <CostEditor
          key={JSON.stringify([
            c.job.id,
            c.manual,
            c.skip,
            c.revenue,
            c.overridden,
            c.note,
          ])}
          c={c}
          {...p}
          open={!!filter}
        />
      ))}
      {!costs.length && <p>No matching jobs.</p>}
    </div>
  );
}
function PriceHistory({ s }: { s: Workspace }) {
  const [q, search] = useState("");
  const all = useMemo(
    () => Array.from(priorPurchases(s.receipts).values()),
    [s.receipts],
  );
  return (
    <div className="ex-stack">
      <h2>Purchase prices</h2>
      <small>
        Compare like units before changing the Price Book. Matches use the part
        number or, if absent, the exact description. Suggestions use the latest
        unit cost before receipt tax and discounts. No price changes are
        automatic.
      </small>
      <input
        type="search"
        aria-label="Search parts"
        placeholder="Find vendor or part number"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      {!all.length && <p>No price history yet.</p>}
      {all
        .filter((group) =>
          group.some((h) => contains(q, h.vendor, h.description, h.part)),
        )
        .map((group) => {
          const h = group[0],
            part = normalize(h.part);
          const book = part
            ? s.report!.catalog.filter((c) =>
                [c.sku, c.model].some((v) => v && normalize(v) === part),
              )
            : [];
          const vendors = new Map<string, typeof h>();
          for (const v of group)
            if (!vendors.has(normalize(v.vendor)))
              vendors.set(normalize(v.vendor), v);
          const offers = Array.from(vendors.values()).sort(compareUnits);
          const alerts = offers.flatMap((v) => {
            const old = group.find(
              (g) =>
                g.id !== v.id && normalize(g.vendor) === normalize(v.vendor),
            );
            const increase = old && unitIncrease(v, old);
            return old && increase
              ? [v.vendor + " up " + increase + " since " + old.date]
              : [];
          });
          return (
            <details className="ex-panel" key={partKey(h)}>
              <summary>
                <span>
                  {h.description} {h.part && "· " + h.part}
                </span>
                <strong>{unitMoney(h)}</strong>
                <small>
                  Lowest recent price · {offers[0].vendor}{" "}
                  {unitMoney(offers[0])} · {group.length} purchases
                </small>
                {alerts.map((a) => (
                  <small key={a} className="ex-warning">
                    {a}
                  </small>
                ))}
                {book.some(
                  (b) => compareUnits({ unit: b.cost_cents }, h) !== 0,
                ) && (
                  <small>
                    Price Book cost differs · Review suggested update
                  </small>
                )}
              </summary>
              <div className="ex-stack">
                <h3>Latest by supplier</h3>
                {offers.map((v) => (
                  <p className="ex-between" key={v.vendor}>
                    <span>
                      {v.vendor} · {v.date}
                    </span>
                    <b>{unitMoney(v)}</b>
                  </p>
                ))}
                <div className="ex-info">
                  {book.map((b) => (
                    <p key={b.name}>
                      {b.name} · Current catalog cost {usd(b.cost_cents)}
                    </p>
                  ))}
                  <p>
                    Suggested cost {unitMoney(h)} · Sale{" "}
                    {usd(extended({ ...h, qty: 1.25 }))} at 20% margin
                  </p>
                  <Link
                    href={
                      "/pricebook?part=" +
                      encodeURIComponent(h.part || h.description)
                    }
                  >
                    Review in Price Book →
                  </Link>
                </div>
                <h3>Purchase history</h3>
                {group.map((v, i) => (
                  <p className="ex-between" key={i}>
                    <span>
                      {v.date} · {v.vendor} · Qty {v.qty}
                    </span>
                    <b>{unitMoney(v)}</b>
                  </p>
                ))}
              </div>
            </details>
          );
        })}
    </div>
  );
}

function Breakdown({
  title,
  values,
}: {
  title: string;
  values: Map<string, number>;
}) {
  const rows = Array.from(values.entries()).sort((a, b) => b[1] - a[1]);
  return (
    <section className="ex-panel ex-stack">
      <h3>{title}</h3>
      {!rows.length && <small>No activity</small>}
      {rows.map(([label, value]) => (
        <div key={label}>
          <div className="ex-between">
            <span>{label}</span>
            <b>{usd(value)}</b>
          </div>
          <div className="ex-bar">
            <i
              style={{
                width: Math.max(0, (value / (rows[0][1] || 1)) * 100) + "%",
              }}
            />
          </div>
        </div>
      ))}
    </section>
  );
}
function Dashboard({ s }: { s: Workspace }) {
  const [month, setMonth] = useState(localDay().slice(0, 7));
  const report = s.report!;
  const bills = s.receipts.filter((r) => r.date.startsWith(month));
  const vendors = new Map<string, number>(),
    people = new Map<string, number>(),
    categories = new Map<string, number>();
  const add = (g: Map<string, number>, label: string, n: number) =>
    g.set(label, (g.get(label) || 0) + n);
  let truck = 0,
    backlog = 0;
  for (const r of bills) {
    add(vendors, normalize(r.vendor), r.total);
    add(
      people,
      report.staff.find((p) => p.id === r.actor)?.name || "Former staff",
      r.total,
    );
    for (const l of r.lines) {
      add(categories, l.category, l.amount);
      if (l.dest === "unassigned") backlog += l.amount;
      if (
        s.locations.some(
          (p) => "stock:" + p.id === l.dest && p.type.includes("Truck"),
        )
      )
        truck += l.amount;
    }
  }
  const jobs = report.costs.filter(
    (c) => c.job.status === "Completed" && c.job.date.startsWith(month),
  );
  const ranked = jobs
    .filter((c) => c.profit !== null)
    .sort((a, b) => b.profit! - a.profit!);
  const revenue = sum(ranked.map((j) => j.revenue!)),
    profit = sum(ranked.map((j) => j.profit!));
  const stat = (title: string, v: string) => (
    <div className="ex-panel">
      <small>{title}</small>
      <h2>{v}</h2>
    </div>
  );
  return (
    <div className="ex-stack">
      <div className="ex-between">
        <h2>Spending & margins</h2>
        <label>
          Purchase / job month
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
        </label>
        <button onClick={() => setMonth("")}>All time</button>
      </div>
      <div className="ex-grid">
        {stat("Purchases", usd(sum(bills.map((b) => b.total))))}
        {stat("Truck purchases", usd(truck))}
        {stat("Unassigned", usd(backlog))}
      </div>
      <div className="ex-grid">
        <Breakdown title="By vendor" values={vendors} />
        <Breakdown title="By employee who entered it" values={people} />
        <Breakdown title="By category" values={categories} />
      </div>
      <h2>Completed jobs</h2>
      <small>
        By scheduled month, with all recorded direct costs. {ranked.length} of{" "}
        {jobs.length} jobs have revenue and labor. Review missing entries in Job
        costs. Inventory purchases count against profit only when used.
      </small>
      <div className="ex-grid">
        {stat("Issued / adjusted revenue", ranked.length ? usd(revenue) : "—")}
        {stat("Gross profit", ranked.length ? usd(profit) : "—")}
        {stat(
          "Gross margin",
          revenue ? percent((profit / revenue) * 100) : "—",
        )}
      </div>
      <div className="ex-tiles">
        {["Most profitable", "Least profitable"].map((title, i) => (
          <section className="ex-panel ex-stack" key={title}>
            <h3>{title}</h3>
            {(i ? [...ranked].reverse() : ranked).slice(0, 5).map((c) => (
              <div className="ex-between" key={c.job.id}>
                <span>
                  {c.job.name}
                  <small>
                    {c.job.type} · {c.job.date}
                  </small>
                </span>
                <b>
                  {usd(c.profit!)} · {percent(c.margin)}
                </b>
              </div>
            ))}
            {!ranked.length && (
              <small>No completed jobs with both revenue and labor.</small>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
function Setup({ s, post, busy }: Panel) {
  const [category, setCategory] = useState(""),
    [employee, setEmployee] = useState(""),
    [date, setDate] = useState(localDay()),
    [rate, setRate] = useState(""),
    [name, setName] = useState(""),
    [type, setType] = useState("Service Truck"),
    [assigned, setAssigned] = useState("");
  const report = s.report!;
  const people = report.staff.map((p) => (
    <option value={p.id} key={p.id}>
      {p.name}
    </option>
  ));
  return (
    <div className="ex-stack">
      <div className="ex-panel ex-stack">
        <h2>Employee cost rates</h2>
        <small>
          Enter your actual hourly cost, not the customer billing rate. A rate
          applies from the selected date until the next rate. Replacing a rate
          recalculates jobs in that period.
        </small>
        <div className="ex-grid">
          <label>
            Employee
            <select
              value={employee}
              onChange={(e) => setEmployee(e.target.value)}
            >
              <option value="">Choose employee</option>
              {people}
            </select>
          </label>
          <Field
            title="Effective from"
            kind="date"
            value={date}
            set={setDate}
          />
          <Field
            title="Hourly cost ($)"
            kind="money"
            value={rate}
            set={setRate}
          />
        </div>
        <button
          disabled={
            busy || !employee || !date || !Number.isFinite(toCents(rate))
          }
          onClick={async () => {
            if (
              await post(
                path + "/rates",
                { employee, date, rate: toCents(rate) },
                "Rate saved.",
              )
            )
              setRate("");
          }}
        >
          {report.rates.some((r) => r.employee === employee && r.date === date)
            ? "Replace effective rate"
            : "Save rate"}
        </button>
        {report.rates.map((r) => (
          <p className="ex-between" key={r.employee + r.date}>
            {report.staff.find((p) => p.id === r.employee)?.name} · {r.date}
            <b>{usd(r.rate)} / hr</b>
          </p>
        ))}
      </div>
      <div className="ex-panel ex-stack">
        <h2>Trucks & shops</h2>
        <small>
          New locations appear in Inventory. Assign a truck to let its
          technician issue parts to jobs.
        </small>
        {s.locations.map((l) => (
          <p key={l.id}>
            {l.name} · {l.type}
          </p>
        ))}
        <div className="ex-grid">
          <Field title="New location name" value={name} set={setName} />
          <label>
            Type
            <select value={type} onChange={(e) => setType(e.target.value)}>
              {["Service Truck", "Install Truck", "Shop", "Warehouse"].map(
                (v) => (
                  <option key={v}>{v}</option>
                ),
              )}
            </select>
          </label>
          <label>
            Assign to
            <select
              value={assigned}
              onChange={(e) => setAssigned(e.target.value)}
            >
              <option value="">Unassigned</option>
              {people}
            </select>
          </label>
        </div>
        <button
          disabled={busy || !name.trim()}
          onClick={async () => {
            if (
              await post(
                "crm/inventory/locations",
                {
                  id: crypto.randomUUID(),
                  name,
                  type,
                  assigned_to: assigned || null,
                  active: true,
                  details: {},
                },
                "Location added.",
              )
            )
              setName("");
          }}
        >
          Add location
        </button>
        <Link href="/inventory">Edit existing trucks in Inventory →</Link>
      </div>
      <div className="ex-panel ex-stack">
        <h2>Categories</h2>
        <small>{s.categories.join(" · ")}</small>
        <Field title="Custom category" value={category} set={setCategory} />
        <button
          disabled={
            busy ||
            !category.trim() ||
            s.categories.some((c) => normalize(c) === normalize(category))
          }
          onClick={async () => {
            if (
              await post(
                path + "/categories",
                { name: category },
                "Category added.",
              )
            )
              setCategory("");
          }}
        >
          Add category
        </button>
      </div>
    </div>
  );
}
export default function Expenses({
  costingOnly = false,
}: {
  costingOnly?: boolean;
}) {
  const { profile } = useAuth();
  const qc = useQueryClient();
  const request = useQuery<Workspace>({
    queryKey: [
      "expenses",
      profile?.company_id,
      profile?.id,
      profile?.role,
      profile?.permissions,
    ],
    queryFn: () => crm(path),
    enabled: !!profile,
    gcTime: 0,
    retry: false,
  });
  const [active, tab] = useState("Receipts"),
    [entry, setEntry] = useState<Entry>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const { job: selectedJob } = useParams();
  const filter =
    selectedJob ||
    new URLSearchParams(window.location.hash.split("?")[1] || "").get("job") ||
    "";
  const camera = useRef<HTMLInputElement>(null),
    file = useRef<HTMLInputElement>(null),
    lock = useRef(false),
    top = useRef<HTMLDivElement>(null);
  const reset = () => {
    setError("");
    setNotice("");
  };
  const open = (value: Entry) => {
    reset();
    setEntry(value);
    top.current?.scrollIntoView();
  };
  const attach = (input: HTMLInputElement, auto: boolean) => {
    const pages = Array.from(input.files || []);
    input.value = "";
    if (!pages.length) return;
    try {
      checkReceiptFiles(pages);
      open({ pages, auto: auto && pages.length === 1 });
    } catch (e: any) {
      setError(e.message);
    }
  };
  const post: Submit = async (endpoint, body, message) => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    reset();
    try {
      await crm(endpoint, "POST", body);
      if (entry) {
        setEntry(undefined);
        tab("Receipts");
      }
      setNotice(message);
      void qc.invalidateQueries({ queryKey: ["inventory"] });
      const updated = await request.refetch();
      if (updated.error)
        setError(
          "Saved, but refresh failed. Reload before entering anything again.",
        );
      top.current?.scrollIntoView();
      return true;
    } catch (e: any) {
      setError(
        e.message || "Save unconfirmed. Check receipts before retrying.",
      );
      if (!entry) top.current?.scrollIntoView();
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const s = request.data;
  if (!s)
    return (
      <div className="ak-exp">
        {request.isError ? (
          <>
            <p role="alert">{request.error.message}</p>
            <button onClick={() => request.refetch()}>Retry</button>
          </>
        ) : (
          <p>{costingOnly ? "Loading job costs…" : "Loading expenses…"}</p>
        )}
      </div>
    );
  const job = s.jobs.find((j) => j.id === filter);
  const initial = job ? "job:" + job.id : "";
  const panel = { s, post, busy };
  const tabs = [
    "Receipts",
    ...(s.canUse ? ["Stock"] : []),
    ...(s.report ? ["Job costs", "Dashboard", "Part prices", "Setup"] : []),
  ];
  return (
    <div ref={top} className="ak-exp ex-stack">
      <div className="ex-between">
        <div>
          <small className="ex-kicker">
            {costingOnly ? "AIR KING / OPERATIONS" : "AIR KING / PURCHASING"}
          </small>
          <h1>{costingOnly ? "Job Costing" : "Expenses"}</h1>
        </div>
        {!entry && (
          <button
            aria-label={costingOnly ? "Refresh job costs" : "Refresh expenses"}
            disabled={busy}
            onClick={() => request.refetch()}
          >
            <RefreshCw />
          </button>
        )}
      </div>
      {job && !entry && (
        <div className="ex-info ex-between">
          <span>Job · {jobTitle(job)}</span>
          <Link href={costingOnly ? "/job-costing" : "/expenses"}>
            All jobs
          </Link>
        </div>
      )}
      {notice && (
        <div role="status" className="ex-success">
          {notice}
        </div>
      )}
      {error && !entry && (
        <p className="ex-warning" role="alert">
          {error}
        </p>
      )}
      {costingOnly ? (
        s.report ? (
          <Costs {...panel} filter={initial} />
        ) : (
          <p role="alert">Owner access required.</p>
        )
      ) : entry ? (
        <EntryForm
          {...panel}
          entry={entry}
          initial={initial || "unassigned"}
          error={error}
          back={() => {
            if (window.confirm("Discard this unsaved receipt?")) {
              setEntry(undefined);
              reset();
            }
          }}
        />
      ) : (
        <>
          <input
            hidden
            type="file"
            ref={camera}
            capture="environment"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              attach(e.currentTarget, false);
            }}
          />
          <input
            hidden
            type="file"
            ref={file}
            multiple
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(e) => {
              attach(e.currentTarget, true);
            }}
          />
          <div className="ex-actions">
            <button
              className="ex-primary"
              disabled={busy}
              onClick={() => camera.current?.click()}
            >
              <Camera />
              Scan receipt
            </button>
            <button disabled={busy} onClick={() => file.current?.click()}>
              <FileUp />
              Upload receipt
            </button>
            <button disabled={busy} onClick={() => open({})}>
              <Plus />
              Manual expense
            </button>
          </div>
          <small>
            For long tickets, take or select up to 8 photos. Single uploads scan
            automatically. AI sends the receipt to OpenAI. Use manual entry to
            attach files without scanning.
          </small>
          <nav aria-label="Expenses">
            {tabs.map((t) => (
              <button
                key={t}
                disabled={busy}
                aria-pressed={active === t}
                onClick={() => {
                  tab(t);
                  reset();
                }}
              >
                {t}
              </button>
            ))}
          </nav>
          {active === "Receipts" && <Receipts {...panel} filter={initial} />}
          {active === "Stock" && s.canUse && (
            <Stock {...panel} initial={initial} />
          )}
          {s.report && active === "Job costs" && (
            <Costs {...panel} filter={initial} />
          )}
          {s.report && active === "Dashboard" && <Dashboard s={s} />}
          {s.report && active === "Part prices" && <PriceHistory s={s} />}
          {s.report && active === "Setup" && <Setup {...panel} />}
        </>
      )}
    </div>
  );
}
