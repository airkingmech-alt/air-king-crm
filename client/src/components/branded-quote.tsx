import airKingLogo from "@/assets/air-king-logo.jpg";
import { homeownerEquipmentLines, type HomeownerOptionSource } from "@shared/homeowner-equipment";
import "./branded-quote.css";

const equipmentNames: Record<string, string> = {
  AC: "air conditioner", "heat pump": "heat pump", coil: "evaporator coil",
  furnace: "furnace", "air handler": "air handler", "electric heat kit": "electric heat kit",
};
const comparisonOrder = Object.keys(equipmentNames);

// Use only the saved homeowner wording. Retain all unrecognized and custom lines verbatim.
function equipmentTag(line: string) {
  const match = /^(?:(.+) )?(Champion|Guardian|Grandaire) (AC|coil|furnace|heat pump|air handler|electric heat kit)$/.exec(line);
  if (!match) return { name: line, detail: "", order: -1 };
  const [, specs, brand, kind] = match;
  const parts = specs ? specs.split(", ") : [];
  if (parts.some(part => !/^\d[\d,.]*(?:-ton|\+? SEER2?|% efficient| BTU| kW)$/.test(part))) {
    return { name: line, detail: "", order: -1 };
  }
  const detail = parts.map(part => part.replace(/-ton$/, part === "1-ton" ? " ton" : " tons")).join(" · ");
  return { name: `${brand} ${equipmentNames[kind]}`, detail, order: comparisonOrder.indexOf(kind) };
}

export function QuoteEquipmentTags({ option }: { option: HomeownerOptionSource }) {
  const lines = homeownerEquipmentLines(option);
  if (!lines.length) return option.equipment ? <p className="text-sm">Equipment details available on request</p> : null;
  const tags = lines.map(line => ({ line, ...equipmentTag(line) }));
  // Align comparable rows even when a duplicate option had items removed and added again.
  if (tags.every(tag => tag.order >= 0)) tags.sort((a, b) => a.order - b.order);
  return <ul className="quote-equipment-tags" aria-label="Included equipment">
    {tags.map((tag, index) => (
      <li key={index} title={tag.line}>
        <strong>{tag.name}</strong>
        {tag.detail && <span>{tag.detail}</span>}
      </li>
    ))}
  </ul>;
}

export function QuoteHeader({ number, title, customerName, status, createdAt }: {
  number: string; title: string; customerName: string; status: string; createdAt?: string;
}) {
  const label = ({ Won: "Accepted", Lost: "Declined", "Quote Sent": "Sent" } as Record<string, string>)[status] || status;
  const date = createdAt ? new Date(createdAt.includes("T") ? createdAt : createdAt + "T12:00:00") : null;
  return <header className="quote-header rounded-xl border bg-card text-card-foreground overflow-hidden">
    <div className="h-1.5 bg-[#b7192f]" />
    <div className="p-6 sm:p-8">
      <div className="flex flex-col sm:flex-row justify-between gap-6">
        <div>
          <img src={airKingLogo} alt="Air King logo" className="h-24 w-40 object-contain bg-white rounded-sm" />
          <p className="mt-2 font-semibold text-sm">Mechanical Services LLC</p>
          <address className="mt-2 text-xs not-italic leading-6 text-muted-foreground">
            1820 NE 288th St · Turney, MO 64493<br />
            <a href="tel:+18165196067" className="font-semibold text-foreground">(816) 519-6067</a><br />
            <a href="mailto:airkingmech@gmail.com">airkingmech@gmail.com</a>
          </address>
        </div>
        <div className="sm:text-right">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#b7192f]">Your comfort proposal</p>
          <p className="mt-2 text-xl font-bold tracking-tight break-all">{number}</p>
          {date && !Number.isNaN(date.getTime()) && <p className="mt-1 text-xs text-muted-foreground">Prepared {date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Chicago" })}</p>}
          <span className={`inline-flex mt-3 rounded-full border px-3 py-1 text-xs font-semibold ${label === "Accepted" ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-muted text-foreground"}`}>{label}</span>
        </div>
      </div>
      <div className="my-6 h-px bg-[linear-gradient(90deg,#c99828_0_30%,#e2e8f0_30%_100%)]" />
      <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
        <div><p className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Prepared especially for</p><p className="mt-2 font-semibold">{customerName}</p></div>
        <div><h1 className="text-xl sm:text-2xl font-bold tracking-tight leading-snug break-words">{title}</h1><p className="mt-2 text-xs text-muted-foreground">Local service. Clear options. Comfort you can count on.</p></div>
      </div>
    </div>
  </header>;
}

export function QuoteGuide() {
  return <div className="quote-guide grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl bg-[#13243a] text-white px-5 py-4 text-xs">
    {["Compare your options", "Choose your upgrades", "Review and approve"].map((text, i) => <div key={text} className="flex items-center gap-2"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-white/30 text-[#e6bf62] font-bold">{i + 1}</span>{text}</div>)}
  </div>;
}

export function QuoteFooter() {
  return <footer className="quote-footer border-t pt-5 pb-2 text-center text-xs text-muted-foreground leading-6">
    <p className="font-semibold text-foreground">Thank you for choosing Air King Mechanical Services LLC.</p>
    <p>1820 NE 288th St · Turney, MO 64493</p>
    <p><a href="tel:+18165196067">(816) 519-6067</a> · <a href="mailto:airkingmech@gmail.com">airkingmech@gmail.com</a></p>
  </footer>;
}

// Explicit empty equipment distinguishes service drafts from older quotes without selection metadata.
export function isServiceOnlyQuote(quote: { jobType?: string; equipmentSelectionMode?: string; equipmentItems?: unknown[] }) {
  return quote.jobType === "Maintenance" && quote.equipmentSelectionMode === "explicit" && Array.isArray(quote.equipmentItems) && quote.equipmentItems.length === 0;
}
export function ServiceQuoteTerms() {
  return <section className="rounded-xl border p-5 text-sm space-y-2 mb-6"><h2 className="font-semibold">Maintenance service terms</h2><p>The total covers the service scope described above. No equipment replacement is included. Any additional work requires a separate approved quote.</p><p>Proposal valid for 30 days. Balance due upon completion. Scheduling will be confirmed after approval.</p></section>;
}
