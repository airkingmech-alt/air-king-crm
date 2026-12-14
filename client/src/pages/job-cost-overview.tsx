import { useState } from "react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { money, type JobCost } from "@shared/expenses";

const labor = (c: JobCost) => c.manual + (c.skip ? 0 : (c.auto ?? 0));
export function JobCostOverview({ costs }: { costs: JobCost[] }) {
  const [target, setTarget] = useState("45");
  const goal = Number(target);
  const valid = target.trim() !== "" && goal >= 0 && goal < 100;
  const complete = costs.filter(
    (c) => c.profit !== null && c.revenue !== null && c.revenue > 0,
  );
  const revenue = complete.reduce((s, c) => s + c.revenue!, 0);
  const profit = complete.reduce((s, c) => s + c.profit!, 0);
  const groups = [
    {
      name: "Direct purchases",
      value: complete.reduce((s, c) => s + c.direct, 0),
      color: "#3b82f6",
    },
    {
      name: "Truck stock",
      value: complete.reduce((s, c) => s + c.stock, 0),
      color: "#a78bfa",
    },
    {
      name: "Labor",
      value: complete.reduce((s, c) => s + labor(c), 0),
      color: "#14b8a6",
    },
  ];
  const months = new Map<
    string,
    { name: string; revenue: number; profit: number }
  >();
  for (const c of complete) {
    const name = c.job.date.slice(0, 7) || "Undated";
    const m = months.get(name) ?? { name, revenue: 0, profit: 0 };
    m.revenue += c.revenue! / 100;
    m.profit += c.profit! / 100;
    months.set(name, m);
  }
  const trend = Array.from(months.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const review = costs
    .slice()
    .sort(
      (a, b) =>
        (a.profit === null ? -Infinity : (a.margin ?? 0)) -
        (b.profit === null ? -Infinity : (b.margin ?? 0)),
    );
  const dollars = (v: any) => money(Math.round(Number(v) * 100));
  return (
    <div className="jc-overview">
      <div className="jc-hero">
        <div>
          <span>YOUR JOB PERFORMANCE</span>
          <h2>Know what every job earns.</h2>
          <p>
            Spot strong results, review cost overruns, and bring the lessons to
            your next estimate.
          </p>
        </div>
        <label>
          Review target · gross margin
          <input
            type="number"
            min="0"
            max="99.9"
            step="0.1"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <small>
            {valid
              ? "Adjust for this review. Default 45% is an illustrative industry reference."
              : "Enter a percentage from 0 to below 100."}
          </small>
        </label>
      </div>
      <div className="jc-metrics">
        {[
          ["Linked revenue", money(revenue)],
          ["Recorded gross profit", money(profit)],
          [
            "Weighted margin",
            revenue ? ((profit / revenue) * 100).toFixed(1) + "%" : "—",
          ],
          ["Needs cost review", String(costs.length - complete.length)],
        ].map(([label, value]) => (
          <div className="jc-card" key={label}>
            <small>{label}</small>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <small>
        Charts use {complete.length} jobs with positive revenue and recorded
        labor in the current filter. Missing receipts can still overstate
        profit. Revenue includes invoice fees and taxes where included in the
        invoice total. Overhead is excluded. Dates follow scheduled jobs.
      </small>
      <div className="jc-charts">
        <section className="jc-card">
          <h3>Revenue & gross profit</h3>
          <small>By job month · dollars · Blue revenue / teal gross profit</small>
          {trend.length ? (
            <div
              className="jc-chart"
              role="img"
              aria-label="Monthly revenue and recorded gross profit"
            >
              <ResponsiveContainer>
                <BarChart data={trend}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" />
                  <YAxis
                    width={65}
                    tickFormatter={(v) => "$" + Number(v).toLocaleString()}
                  />
                  <Tooltip formatter={dollars} />
                  <Bar
                  isAnimationActive={false}
                    name="Revenue"
                    dataKey="revenue"
                    fill="#3b82f6"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                  isAnimationActive={false}
                    name="Gross profit"
                    dataKey="profit"
                    fill="#14b8a6"
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p>Add revenue and labor to see your trend.</p>
          )}
          <details>
            <summary>View chart figures</summary>
            {trend.map((m) => (
              <p key={m.name}>
                {m.name} · Revenue {dollars(m.revenue)} · Profit{" "}
                {dollars(m.profit)}
              </p>
            ))}
          </details>
        </section>
        <section className="jc-card">
          <h3>Where the money goes</h3>
          <small>Recorded costs for the same jobs</small>
          {groups.some((g) => g.value > 0) &&
          groups.every((g) => g.value >= 0) ? (
            <div
              className="jc-chart"
              role="img"
              aria-label="Direct purchases, stock and labor cost breakdown"
            >
              <ResponsiveContainer>
                <PieChart>
                  <Pie
                  isAnimationActive={false}
                    data={groups}
                    dataKey="value"
                    innerRadius="55%"
                    outerRadius="80%"
                  >
                    {groups.map((g) => (
                      <Cell key={g.name} fill={g.color} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v: any) => money(Number(v))} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p>
              No positive cost breakdown yet, or net credits require review.
            </p>
          )}
          {groups.map((g) => (
            <p className="ex-between" key={g.name}>
              <span>
                <i style={{ background: g.color }} /> {g.name}
              </span>
              <b>{money(g.value)}</b>
            </p>
          ))}
        </section>
      </div>
      <Scenario costs={costs} goal={valid ? goal : 45} />
      <section className="jc-card">
        <div className="ex-between">
          <h3>Job review</h3>
          <small>Based on recorded costs and your review target</small>
        </div>
        <div className="jc-reviews">
          {review.map((c) => {
            const ready =
              c.profit !== null && c.revenue !== null && c.revenue > 0;
            const good =
              ready && valid && c.margin !== null && c.margin >= goal;
            const gap =
              ready && valid
                ? Math.max(0, Math.ceil(c.cost / (1 - goal / 100)) - c.revenue!)
                : 0;
            return (
              <article key={c.job.id}>
                <div className="ex-between">
                  <b>{c.job.name}</b>
                  <span className={good ? "jc-good" : "jc-review"}>
                    {!ready
                      ? "Missing data"
                      : !valid
                        ? "Set target"
                        : good
                          ? "On target"
                          : "Review opportunity"}
                  </span>
                </div>
                <small>
                  {c.job.type} · {c.job.date}
                </small>
                <p>
                  {!ready
                    ? "Confirm linked revenue and all crew labor before judging this job."
                    : good
                      ? "Recorded margin meets your target. Confirm all receipts and callbacks are captured, then save what worked."
                      : "Review the scope, supplier purchases, crew hours and any unbilled extras."}
                </p>
                {ready && (
                  <p>
                    <b>{c.margin?.toFixed(1)}% margin</b> · {money(c.profit!)}{" "}
                    gross profit
                    {gap > 0 && valid
                      ? " · " +
                        money(gap) +
                        " more revenue would reach this target at the same cost."
                      : ""}
                  </p>
                )}
                <small>
                  Open the job below to review receipts, labor and save lessons.
                </small>
              </article>
            );
          })}
          {!costs.length && <p>No jobs match this view.</p>}
        </div>
      </section>
      <details className="jc-card">
        <summary>Kansas City context & benchmark sources</summary>
        <p>
          Public local prices provide market context. Competitors’ actual job
          costs, wages and profit margins are not available here.
        </p>
        <p>
          <a
            href="https://hahasheatingandcooling.com/cooling/"
            target="_blank"
            rel="noreferrer"
          >
            Haha’s Heating and Cooling
          </a>{" "}
          advertises an $89 diagnostic fee waived on approved repairs. Air
          King’s stated service call is $99. Different fee and waiver policies
          make this a pricing reference only.
        </p>
        <p>
          <a
            href="https://www.angi.com/articles/insider-s-price-guide-new-heating-and-cooling-system/mo/kansas-city"
            target="_blank"
            rel="noreferrer"
          >
            Angi’s Kansas City guide
          </a>{" "}
          lists installation labor billing at $75–$125 per hour. Billing rates
          do not represent employee wage costs.
        </p>
        <p>
          <a
            href="https://get.servicetitan.com/rs/304-EAE-038/images/KPI_EBook_Final.pdf"
            target="_blank"
            rel="noreferrer"
          >
            ServiceTitan’s historical KPI guide
          </a>{" "}
          recommends 45% replacement gross margin after support wages and
          commissions, and 60% service gross margin. These are national
          recommendations, not measured Kansas City averages. Your recorded job
          costs may omit these expenses, so the comparison is approximate.
        </p>
        <small>
          Sources reviewed December 13, 2026. Targets are review aids and do not
          change invoice pricing. Add overhead, payroll burden, travel and
          callbacks when evaluating final profitability.
        </small>
      </details>
    </div>
  );
}

function Scenario({ costs, goal }: { costs: JobCost[]; goal: number }) {
  const [selected, setSelected] = useState("");
  const job = costs.find((c) => c.job.id === selected);
  const [values, setValues] = useState(["0", "0", "0", "0"]);
  const [baseline, setBaseline] = useState<number | null>(null);
  const choose = (id: string) => {
    setSelected(id);
    const c = costs.find((c) => c.job.id === id);
    setValues(
      c
        ? [
            String((c.revenue ?? 0) / 100),
            String((c.direct + c.stock) / 100),
            String(labor(c) / 100),
            "0",
          ]
        : ["0", "0", "0", "0"],
    );
    setBaseline(c?.profit ?? null);
  };
  const valid = values.every(
    (v) => /^\d+(\.\d{0,2})?$/.test(v) && Number(v) <= 100000000,
  );
  const [revenue, materials, pay, extra] = values.map((v) =>
    Math.round(Number(v) * 100),
  );
  const cost = materials + pay + extra;
  const profit = revenue - cost;
  return (
    <section className="jc-card jc-scenario">
      <div className="ex-between">
        <div>
          <h3>What if we changed the numbers?</h3>
          <small>
            Try a price change or cost saving. These estimates are temporary and
            never update invoices or saved job costs.
          </small>
        </div>
        <button onClick={() => choose(selected)}>Reset scenario</button>
      </div>
      <label>
        Start with a job
        <select value={selected} onChange={(e) => choose(e.target.value)}>
          <option value="">Blank estimate</option>
          {costs.map((c) => (
            <option key={c.job.id} value={c.job.id}>
              {c.job.name} · {c.job.date} · {c.job.type}
            </option>
          ))}
        </select>
      </label>
      {job && (job.profit === null || job.revenue === null) && (
        <p className="ex-warning">
          This job has missing revenue or labor. Fill in your estimates below
          before comparing.
        </p>
      )}
      <div className="jc-metrics">
        {[
          "Scenario revenue ($)",
          "Materials & stock ($)",
          "Crew labor ($)",
          "Other costs / overhead ($)",
        ].map((label, i) => (
          <label key={label}>
            {label}
            <input
              inputMode="decimal"
              value={values[i]}
              onChange={(e) =>
                setValues(values.map((v, k) => (k === i ? e.target.value : v)))
              }
            />
          </label>
        ))}
      </div>
      {valid ? (
        <div className="jc-scenario-results" aria-live="polite">
          <div>
            <small>Scenario profit after entered costs</small>
            <strong>{money(profit)}</strong>
            <span>
              {revenue > 0
                ? ((profit / revenue) * 100).toFixed(1) + "% margin"
                : "Enter revenue to calculate margin"}
            </span>
          </div>
          <div>
            <small>Change from saved gross profit</small>
            <strong>
              {baseline === null
                ? "—"
                : (profit - baseline >= 0 ? "+" : "") +
                  money(profit - baseline)}
            </strong>
            <span>Any extra overhead is included only in this scenario.</span>
          </div>
          <div>
            <small>Revenue needed for {goal}% margin</small>
            <strong>{money(Math.ceil(cost / (1 - goal / 100)))}</strong>
            <span>Break-even at {money(cost)} of revenue</span>
          </div>
        </div>
      ) : (
        <p role="alert">
          Enter nonnegative dollar amounts with up to two decimals.
        </p>
      )}
      <small>
        Use a consistent revenue basis when comparing. Reduce sales tax from
        revenue if you want a result excluding tax. Missing expenses are not
        estimated automatically.
      </small>
    </section>
  );
}
