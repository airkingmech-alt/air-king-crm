import {
  useEffect,
  useState,
  useRef,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  Plus,
  List,
  GripVertical,
} from "lucide-react";
import { jobStart, jobDuration } from "@shared/scheduling";
import {
  addDays,
  assignment,
  calendarDates,
  clock,
  dayDate,
  pack,
  segment,
  shiftDate,
  timeInput,
  weekday,
  type Mode,
  type Slot,
  type Appointment,
  type Crew,
} from "@shared/dispatch-layout";

const colors: Record<string, string> = {
  Completed: "green",
  "In Progress": "amber",
  Scheduled: "blue",
  Dispatched: "purple",
  "Needs Follow-up": "red",
};
const fmt = (day: string, opts: Intl.DateTimeFormatOptions) =>
  dayDate(day).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
const short = (day: string) => fmt(day, { month: "short", day: "numeric" });
const dateTitle = (day: string) =>
  fmt(day, { month: "short", day: "numeric", weekday: "long" });
const count = (n: number) => n + " job" + (n === 1 ? "" : "s");
type Props = {
  jobs: Appointment[];
  people: Crew[];
  today: string;
  busy: boolean;
  notice: string;
  open: (j: Appointment) => void;
  move: (j: Appointment, change: Record<string, unknown>) => void;
  create: (date: string) => void;
  list: () => void;
  location: (j: Appointment) => string;
};
export function DispatchBoard({
  jobs,
  people,
  today,
  busy,
  notice,
  open,
  move,
  create,
  list,
  location,
}: Props) {
  const [day, setDay] = useState(today);
  const [mode, setMode] = useState<Mode>(() =>
    window.innerWidth < 700 ? "Day" : "Week",
  );
  const [weekends, showWeekend] = useState(false);
  const [filter, filterBy] = useState("all");
  const [full, setFull] = useState(false);
  const [drag, setDrag] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const suppressClick = useRef(false);
  const timeline = useRef<HTMLDivElement>(null);
  const crew = people.filter((p) => p.full_name?.trim());
  const names = new Map(crew.map((p) => [p.id, p.full_name]));
  const active = jobs.filter((j) => j.status !== "Cancelled");
  const keys = new Map(active.map((j) => [j.id, assignment(j, crew)]));
  const key = (j: Appointment) => keys.get(j.id) || "unassigned";
  for (const j of active)
    if (!names.has(key(j)) && key(j) !== "unassigned")
      names.set(key(j), j.technician || "Former technician");
  names.set("unassigned", "Unassigned");
  const assigned = (j: Appointment) => names.get(key(j)) || "Unassigned";
  const visible = active.filter((j) => filter === "all" || key(j) === filter);
  const starts = new Map(visible.map((j) => [j.id, jobStart(j)]));
  const ready = (j: Appointment) =>
    ["Unscheduled", "Needs Follow-up"].includes(j.status) ||
    !Number.isFinite(starts.get(j.id));
  const queue = visible.filter((j) => ready(j) && j.status !== "Completed");
  const schedule = visible.filter((j) => !ready(j));
  const dates = calendarDates(day, mode, weekends || weekday(day) >= 5);
  const buckets = new Map<string, Slot[]>(dates.map((d) => [d, []]));
  const earliest = addDays(dates[0], -1);
  for (const j of schedule) {
    if (j.scheduledDate < earliest || j.scheduledDate > dates[dates.length - 1])
      continue;
    for (const d of [j.scheduledDate, addDays(j.scheduledDate, 1)]) {
      if (!buckets.has(d)) continue;
      const s = segment(j, d);
      if (s) buckets.get(d)!.push(s);
    }
  }
  for (const slots of Array.from(buckets.values()))
    slots.sort((a, b) => a.start - b.start || a.end - b.end);
  const on = (d: string) => buckets.get(d) || [];
  const current = on(day);
  const start = full
    ? 0
    : Math.min(8, ...current.map((s) => Math.floor(s.start / 60)));
  const end = full
    ? 24
    : Math.max(17, ...current.map((s) => Math.ceil(s.end / 60)));
  const hours = end - start;
  useEffect(() => {
    const el = timeline.current;
    if (el)
      el.scrollLeft = full ? Math.max(0, ((el.scrollWidth - 150) * 7) / 24) : 0;
  }, [day, mode, full]);
  const title =
    mode === "Day"
      ? dateTitle(day) + ", " + day.slice(0, 4)
      : mode === "Month"
        ? fmt(day, { month: "long", year: "numeric" })
        : short(dates[0]) +
          " – " +
          short(dates[dates.length - 1]) +
          ", " +
          dates[dates.length - 1].slice(0, 4);
  const lanes = Array.from(names).filter(([id]) =>
    filter === "all"
      ? crew.some((p) => p.id === id) || current.some((s) => key(s.job) === id)
      : filter === id,
  );
  const [expanded, expand] = useState("");
  function go(d: string) {
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(d) &&
      d >= "1000-01-01" &&
      d <= "9998-12-31" &&
      Number.isFinite(+dayDate(d))
    ) {
      setDay(d);
      expand("");
    }
  }
  function changeView(next: Mode) {
    setMode(next);
    expand("");
  }
  function openDay(d: string) {
    go(d);
    changeView("Day");
  }
  const label = (s: Slot) =>
    (s.continued ? "↳ " : "") +
    clock(s.start) +
    " – " +
    clock(s.end) +
    (s.overnight ? " →" : "");

  // Pointer capture keeps movement local. Only a valid drop submits the original job version.
  function gesture(e: ReactPointerEvent<HTMLButtonElement>, s: Slot) {
    suppressClick.current = false;
    if (
      (mode === "Day" && !e.currentTarget.closest("[data-lane]")) ||
      busy ||
      s.job.status === "Completed" ||
      s.continued ||
      e.button !== 0 ||
      !e.isPrimary
    )
      return;
    const button = e.currentTarget,
      rect = button.getBoundingClientRect(),
      origin = e.clientX;
    const resizing = (e.target as HTMLElement).closest("[data-resize]");
    const offset = ((origin - rect.left) / rect.width) * (s.end - s.start);
    let started = false,
      drop: Record<string, unknown> | undefined;
    const touch = e.pointerType !== "mouse";
    if (
      touch &&
      !(e.target as HTMLElement).closest("[data-handle],[data-resize]")
    )
      return;
    button.setPointerCapture(e.pointerId);
    const under = (p: PointerEvent) =>
      document
        .elementFromPoint(p.clientX, p.clientY)
        ?.closest<HTMLElement>("[data-lane],[data-date]");
    const update = (p: PointerEvent) => {
      if (!started && Math.hypot(p.clientX - origin, p.clientY - e.clientY) < 6)
        return;
      started = true;
      suppressClick.current = true;
      drop = undefined;
      const target = under(p);
      let text = "Release to cancel";
      if (resizing) {
        const lane = button.closest<HTMLElement>("[data-lane]");
        const delta = lane
          ? ((p.clientX - origin) * hours * 60) / lane.clientWidth
          : (p.clientY - e.clientY) * 1.5;
        const duration = Math.max(
          15,
          Math.min(1440, Math.round((jobDuration(s.job) + delta) / 15) * 15),
        );
        if (duration !== jobDuration(s.job))
          drop = { durationMinutes: duration };
        text = duration + " min · ends " + clock(s.start + duration);
      } else if (target?.dataset.lane) {
        const id = target.dataset.lane,
          box = target.getBoundingClientRect();
        const minutes =
          Math.abs(p.clientX - origin) < 6
            ? s.start
            : Math.max(
                0,
                Math.min(
                  1425,
                  Math.round(
                    (((p.clientX - box.left) / box.width) * hours * 60 +
                      start * 60 -
                      offset) /
                      15,
                  ) * 15,
                ),
              );
        const person = crew.find((x) => x.id === id);
        if (person || id === "unassigned" || id === key(s.job)) {
          if (minutes !== s.start || id !== key(s.job))
            drop = {
              scheduledTime: timeInput(minutes),
              technicianId: person?.id || null,
              technician:
                person?.full_name ||
                (id === "unassigned" ? "" : assigned(s.job)),
            };
          text = names.get(id) + " · " + clock(minutes);
        }
      } else if (target?.dataset.date) {
        const d = target.dataset.date;
        if (d !== s.job.scheduledDate) drop = { scheduledDate: d };
        text = short(d) + " · " + clock(s.start);
      }
      setDrag({
        text,
        x: Math.max(6, Math.min(innerWidth - 236, p.clientX - 70)),
        y: Math.max(5, p.clientY - 54),
      });
    };
    const cleanup = () => {
      button.onpointermove = null;
      button.onpointerup = null;
      button.onpointercancel = null;
      button.onlostpointercapture = null;
      setDrag(null);
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    };
    button.onpointermove = update;
    button.onpointercancel = button.onlostpointercapture = cleanup;
    button.onpointerup = (p) => {
      update(p);
      cleanup();
      if (drop) move(s.job, drop);
    };
  }
  function card(
    s: Slot,
    kind: "timeline" | "week" | "agenda",
    style?: CSSProperties,
  ) {
    const j = s.job,
      place = location(j);
    const summary = [j.customerName, place].filter(Boolean).join(" · ");
    const movable =
      !busy &&
      !s.continued &&
      j.status !== "Completed" &&
      !(kind === "agenda" && mode === "Day");
    const tiny = kind === "timeline" && s.end - s.start < 60;
    const description = [label(s), j.type, summary, assigned(j), j.status === "Dispatched" ? "On the way" : j.status].join(
      " · ",
    );
    return (
      <button
        key={j.id}
        type="button"
        aria-label={description}
        title={description}
        style={style}
        data-tone={colors[j.status]}
        className={"ak-job " + kind + (tiny ? " short" : "")}
        onClick={() => {
          if (!suppressClick.current) open(j);
        }}
        onPointerDown={(event) => gesture(event, s)}
      >
        <span className="ak-time">
          {kind === "timeline" &&
          s.end - s.start <= 90 &&
          !s.continued &&
          !s.overnight
            ? clock(s.start).replace(/ (AM|PM)$/, "") + "–" + clock(s.end)
            : label(s)}
        </span>
        <strong>{j.type}</strong>
        <span>{summary}</span>
        {kind !== "timeline" && (
          <span className="ak-owner">
            {assigned(j)} · {j.status === "Dispatched" ? "On the way" : j.status}
          </span>
        )}
        {movable && (
          <span className="ak-grip" data-handle="">
            <GripVertical size={15} />
          </span>
        )}
        {movable && !s.overnight && kind !== "agenda" && (
          <span
            data-resize=""
            title="Drag to adjust duration"
            className="ak-resize"
          />
        )}
      </button>
    );
  }
  function agenda(d: string) {
    return (
      <div className="ak-agenda">
        {on(d).length ? (
          on(d).map((s) => card(s, "agenda"))
        ) : (
          <p className="ak-empty">No appointments</p>
        )}
      </div>
    );
  }
  return (
    <div className="ak">
      <div className="ak-top">
        <h1>
          <span>AK</span>Schedule
        </h1>
        <div className="ak-switch">
          {(["Day", "Week", "Month"] as Mode[]).map((v) => (
            <button
              key={v}
              aria-pressed={v === mode}
              onClick={() => changeView(v)}
            >
              {v}
            </button>
          ))}
        </div>
        <select
          aria-label="Team member"
          value={filter}
          onChange={(e) => filterBy(e.target.value)}
        >
          <option value="all">All technicians</option>
          {Array.from(names).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <button
          className="ak-btn"
          onClick={list}
          title="List view"
          aria-label="List view"
        >
          <List size={17} />
        </button>
        <button
          className="ak-btn ak-primary"
          onClick={() => create(day)}
          data-testid="button-schedule-job"
        >
          <Plus size={16} /> New job
        </button>
      </div>
      {notice && (
        <p className="ak-notice" role="status">
          {notice}
        </p>
      )}
      <div className="ak-panel">
        <div className="ak-tools">
          <div className="ak-arrows">
            {[-1, 1].map((n) => (
              <button
                key={n}
                aria-label={(n < 0 ? "Previous " : "Next ") + mode}
                onClick={() => go(shiftDate(day, mode, n))}
              >
                {n < 0 ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
              </button>
            ))}
          </div>
          <h2>{title}</h2>
          <label className="ak-btn ak-jump" title="Jump to date">
            <CalendarDays size={17} />
            <input
              aria-label="Jump to date"
              type="date"
              value={day}
              onChange={(e) => go(e.target.value)}
            />
          </label>
          <button className="ak-btn" onClick={() => go(today)}>
            Today
          </button>
          {mode === "Week" && (
            <button
              className="ak-btn"
              aria-label={
                dates.length === 7 ? "Hide weekends" : "Show weekends"
              }
              aria-pressed={dates.length === 7}
              onClick={() => {
                if (dates.length === 7 && weekday(day) >= 5) go(dates[0]);
                showWeekend(dates.length !== 7);
              }}
            >
              {dates.length === 7 ? "Weekdays" : "Weekends"}
            </button>
          )}
          {mode === "Day" && (
            <button className="ak-btn ak-hours" onClick={() => setFull(!full)}>
              {full ? "Work hours" : "24 hours"}
            </button>
          )}
          <div className="ak-legend">
            {Object.keys(colors).map((k) => (
              <span key={k} data-tone={colors[k]}>
                <i />
                {k}
              </span>
            ))}
          </div>
        </div>
        {mode === "Day" && (
          <>
            <div className="ak-timeline" ref={timeline}>
              <div style={{ minWidth: 150 + hours * 102 }}>
                <div className="ak-line">
                  <div className="ak-person">Technician</div>
                  <div className="ak-ticks">
                    {Array.from({ length: hours }, (_, n) => (
                      <span key={n}>{clock((start + n) * 60)}</span>
                    ))}
                  </div>
                </div>
                {lanes.map(([id, name]) => {
                  const slots = pack(current.filter((s) => key(s.job) === id));
                  return (
                    <div className="ak-line" key={id}>
                      <div className="ak-person">
                        <b>
                          {name
                            .split(/\s+/)
                            .slice(0, 2)
                            .map((w) => w[0])
                            .join("")}
                        </b>
                        <div>
                          {name}
                          <small>{count(slots.length)}</small>
                        </div>
                      </div>
                      <div
                        className="ak-lane"
                        data-lane={id}
                        style={{
                          height:
                            110 + Math.max(0, ...slots.map((s) => s.row)) * 100,
                          backgroundSize: 100 / hours + "% 100%",
                        }}
                      >
                        {slots.map((s) =>
                          card(s, "timeline", {
                            top: 9 + s.row * 100,
                            left:
                              "calc(" +
                              ((s.start / 60 - start) * 100) / hours +
                              "% + 2px)",
                            width:
                              "calc(" +
                              ((s.end - s.start) * 100) / (hours * 60) +
                              "% - 4px)",
                          }),
                        )}
                      </div>
                    </div>
                  );
                })}
                {!lanes.length && (
                  <p className="ak-empty">No technicians or appointments</p>
                )}
              </div>
            </div>
            <div className="ak-phone">{agenda(day)}</div>
          </>
        )}
        {mode === "Week" && (
          <div
            className="ak-week"
            style={{
              gridTemplateColumns: "repeat(" + dates.length + ",minmax(0,1fr))",
            }}
          >
            {dates.map((d) => (
              <section
                key={d}
                data-date={d}
                className={d === today ? "is-today" : ""}
              >
                <button className="ak-date" onClick={() => openDay(d)}>
                  <b>{Number(d.slice(-2))}</b>
                  {fmt(d, { weekday: "short" })}
                  <small>{on(d).length}</small>
                </button>
                {on(d)
                  .slice(0, expanded === d ? undefined : 4)
                  .map((s) => card(s, "week"))}
                {!on(d).length && <span className="ak-empty">Open</span>}
                {on(d).length > 4 && (
                  <button
                    className="ak-more"
                    onClick={() => expand(expanded === d ? "" : d)}
                  >
                    {expanded === d
                      ? "Show fewer"
                      : "+" + (on(d).length - 4) + " more"}
                  </button>
                )}
              </section>
            ))}
          </div>
        )}
        {mode === "Month" && (
          <div className="ak-month">
            <div className="ak-grid">
              {dates.slice(0, 7).map((d) => (
                <strong key={d}>{fmt(d, { weekday: "short" })}</strong>
              ))}
              {dates.map((d) => (
                <button
                  key={d}
                  data-date={d}
                  aria-label={dateTitle(d) + ", " + count(on(d).length)}
                  aria-pressed={d === day}
                  className={
                    (d === today ? "is-today " : "") +
                    (d.slice(0, 7) !== day.slice(0, 7) ? "outside" : "")
                  }
                  onClick={() => go(d)}
                >
                  <b>{Number(d.slice(-2))}</b>
                  <div className="ak-bars">
                    {Object.keys(colors).map((status) => {
                      const n = on(d).filter(
                        (s) => s.job.status === status,
                      ).length;
                      return n ? (
                        <i
                          key={status}
                          data-tone={colors[status]}
                          style={{ width: Math.min(100, n * 12) + "%" }}
                        />
                      ) : null;
                    })}
                  </div>
                  {on(d).length > 0 && (
                    <small>
                      {on(d).length}
                      <span>{on(d).length === 1 ? " job" : " jobs"}</span>
                    </small>
                  )}
                </button>
              ))}
            </div>
            <aside>
              <button className="ak-more" onClick={() => openDay(day)}>
                {dateTitle(day)} →
              </button>
              {agenda(day)}
            </aside>
          </div>
        )}
        <div className="ak-queue">
          <strong>Ready to schedule · {queue.length}</strong>
          {queue.map((j) => (
            <button key={j.id} onClick={() => open(j)}>
              {j.customerName} · {j.type}
              <small>
                {j.status === "Needs Follow-up"
                  ? "Needs Follow-up"
                  : j.status !== "Unscheduled"
                    ? "Review time"
                    : "Unscheduled"}
              </small>
            </button>
          ))}
        </div>
      </div>
      <p className="ak-help">
        Central time · Select a job to edit.{" "}
        <span>Drag to move. Resize in Day or Week.</span>
      </p>
      {drag && (
        <div className="ak-drag" style={{ left: drag.x, top: drag.y }}>
          {drag.text}
        </div>
      )}
    </div>
  );
}
