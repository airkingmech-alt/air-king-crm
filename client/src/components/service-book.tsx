import { RefrigerantBox } from "./refrigerant-box";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/auth-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";
import { crm } from "@/lib/crm-api";
import { fetchCatalogItems } from "@/lib/catalog-query";
import { updateVersioned } from "@shared/versioned-save";
import {
  starters,
  groups,
  matches,
  estimate,
  type Repair,
  type ServiceLine,
} from "@shared/service-pricing";
import { fmtCurrencyExact as money } from "@/data/mock-data";
import { canAccess } from "@shared/access";
import { AIR_KING_MARGIN } from "@/lib/pricebook-utils";

export function BookButton() {
  const [open, set] = useState(false);
  return (
    <Dialog open={open} onOpenChange={set}>
      <Button variant="outline" onClick={() => set(true)}>
        Service Price Book
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Service Price Book</DialogTitle>
          <DialogDescription>
            Edit shared repair prices and descriptions.
          </DialogDescription>
        </DialogHeader>
        <ServiceBook />
      </DialogContent>
    </Dialog>
  );
}
type Props = { add?: (line: ServiceLine) => void };
export function ServiceBook({ add }: Props) {
  const { profile } = useAuth();
  const company = profile!.company_id;
  const qc = useQueryClient();
  const key = ["price-book", company];
  const catalog = useQuery({
    queryKey: key,
    queryFn: () => fetchCatalogItems(company),
  });
  const map = new Map(starters.map((r) => [r.key, r]));
  const saved = new Map<string, any>();
  for (const row of catalog.data ?? []) {
    const r = row.metadata?.serviceGuide as Repair | undefined;
    if (!r?.key) continue;
    saved.set(r.key, row);
    if (!row.active || row.item_type !== "service") {
      map.delete(r.key);
      continue;
    }
    map.set(r.key, {
      ...r,
      name: row.name,
      description: row.description || row.name,
      mid: row.price_cents / 100,
    });
  }
  const book = Array.from(map.values());
  const [notice, setNotice] = useState("");
  const [group, G] = useState("");
  const [note, N] = useState("");
  const [choice, C] = useState<Repair>();
  const [error, E] = useState("");
  const [busy, B] = useState(false);
  const [suggestions, S] = useState<string[]>();
  const options = book.filter(
    (r) =>
      !group ||
      r.group === group ||
      ([groups[2], groups[5]].includes(group) && r.group === groups[1]),
  );
  const list = suggestions
    ? options.filter((r) => suggestions.includes(r.key))
    : matches(note, options);
  async function ask() {
    B(true);
    E("");
    S(undefined);
    try {
      const input = options.slice(0, 100);
      const result = await crm("crm/invoices/repair-matches", "POST", {
        note,
        repairs: input.map((r) => r.name.slice(0, 80)),
      });
      S(result.indices.map((i: number) => input[i].key));
    } catch {
      E(
        "AI unavailable. Showing free matches. Check the server’s OpenAI settings if this continues.",
      );
    } finally {
      B(false);
    }
  }
  async function save(r: Repair) {
    B(true);
    E("");
    try {
      const old = saved.get(r.key);
      const fields = {
        name: r.name.trim(),
        description: r.description.trim(),
        category: r.group,
        price_cents: Math.round(r.mid * 100),
        metadata: {
          ...old?.metadata,
          serviceGuide: { ...r, source: undefined },
        },
      };
      if (old) await updateVersioned(supabase, "price_book_items", old, fields);
      else {
        const { error } = await supabase
          .from("price_book_items")
          .insert({
            ...fields,
            company_id: company,
            item_type: "service",
            sku: "SVC-" + r.key,
            unit: "each",
            cost_cents: 0,
            taxable: true,
            active: true,
          });
        if (error) throw error;
      }
      await qc.invalidateQueries({ queryKey: key });
      setNotice("Saved " + r.name + " to the shared Price Book.");
      C(undefined);
      N("");
      G(r.group);
      S(undefined);
    } catch (e: any) {
      E(e.message || "Could not save. Try refreshing the Price Book.");
    } finally {
      B(false);
    }
  }
  if (catalog.isPending) return <p>Loading repair prices…</p>;
  if (catalog.isError)
    return (
      <Button onClick={() => catalog.refetch()}>
        Retry loading repair prices
      </Button>
    );
  const custom: Repair = {
    key: crypto.randomUUID(),
    group: group || "Other",
    name: "",
    description: "",
    low: 0,
    mid: 0,
    high: 0,
    hours: 1,
    eligible: group !== groups[6],
    aliases: "",
  };
  return (
    <div className="space-y-3 text-sm">
      {notice && !choice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {choice ? (
        <PricePanel
          initial={choice}
          add={
            add
              ? (line) => {
                  C(undefined);
                  add(line);
                }
              : undefined
          }
          saved={saved.has(choice.key)}
          back={() => {
            C(undefined);
            E("");
          }}
          busy={busy}
          save={canAccess(profile, "pricebook") ? save : undefined}
        />
      ) : (
        <>
          <RefrigerantBox rows={catalog.data??[]} company={company} canSave={canAccess(profile,"pricebook")} add={add}/>
          <div className="flex items-center justify-between gap-2">
            <strong>{group || "What service was completed?"}</strong>
            {group && (
              <Button
                disabled={busy}
                variant="ghost"
                onClick={() => {
                  G("");
                  N("");
                  S(undefined);
                }}
              >
                All categories
              </Button>
            )}
          </div>
          {add ? (
            <>
              <Textarea
                rows={2}
                maxLength={600}
                disabled={busy}
                placeholder="Changed capacitor and cleaned condenser coil"
                aria-label="Work performed"
                value={note}
                onChange={(e) => {
                  N(e.target.value);
                  S(undefined);
                  E("");
                }}
              />
              <div className="flex items-center gap-3">
                <Button
                  disabled={busy || !note.trim()}
                  variant="outline"
                  onClick={ask}
                >
                  {busy ? "Checking…" : "Ask AI"}
                </Button>
                <span className="text-xs text-muted-foreground">
                  Typing is free. Ask AI sends this note and up to 100 repair
                  names to OpenAI. Usage charges apply. Omit customer details.
                </span>
              </div>
            </>
          ) : (
            <Input
              placeholder="Search repairs"
              value={note}
              onChange={(e) => N(e.target.value)}
            />
          )}
          {!group && !note.trim() && (
            <div className="grid grid-cols-2 gap-2">
              {groups.map((g) => (
                <Button
                  key={g}
                  disabled={busy}
                  className="h-auto min-h-14 whitespace-normal"
                  variant="outline"
                  onClick={() => {
                    G(g);
                    S(undefined);
                  }}
                >
                  {g}
                </Button>
              ))}
            </div>
          )}
          {(group || note.trim()) && (
            <>
              <strong className="block">
                {suggestions
                  ? "AI suggestions · confirm each repair"
                  : "What repair was done?"}
              </strong>
              {suggestions && (
                <button className="underline" onClick={() => S(undefined)}>
                  Show free matches
                </button>
              )}
              <div className="space-y-2">
                {list.map((r) => (
                  <button
                    key={r.key}
                    disabled={busy}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-left hover:bg-muted"
                    onClick={() => {
                      C(r);
                      E("");
                    }}
                  >
                    <span>
                      {r.name}
                      <small className="block text-muted-foreground">
                        {saved.has(r.key)
                          ? "Air King"
                          : r.source
                            ? "KC midpoint"
                            : "Starter estimate"}
                      </small>
                    </span>
                    <strong>{money(r.mid)}</strong>
                  </button>
                ))}
              </div>
              {!list.length && (
                <p>No matches. Try a shorter phrase or add a custom service.</p>
              )}
            </>
          )}
          <Button
            disabled={busy}
            className="w-full"
            variant="secondary"
            onClick={() => C(custom)}
          >
            + Custom service
          </Button>
          {add && (
            <Button
              disabled={busy}
              className="w-full"
              variant="outline"
              onClick={() =>
                add({
                  description: "Service call",
                  quantity: "1",
                  unitPrice: "99",
                })
              }
            >
              Add service call · $99
            </Button>
          )}
        </>
      )}
    </div>
  );
}

type Panel = Props & {
  initial: Repair;
  saved: boolean;
  back: () => void;
  busy: boolean;
  save?: (r: Repair) => Promise<void>;
};
function PricePanel({ initial: r, saved, back, busy, save, add }: Panel) {
  const [name, A] = useState(r.name),
    [desc, D] = useState(r.description),
    [price, P] = useState(r.mid ? String(r.mid) : "");
  const [part, F] = useState(""),
    [hours, H] = useState(String(r.hours)),
    [rate, R] = useState("99"),
    [margin, M] = useState(String(AIR_KING_MARGIN * 100));
  const [eligible, T] = useState(r.eligible),
    [aliases, L] = useState(r.aliases),
    [category, G] = useState(r.group);
  const [range, U] = useState(
    [r.low, r.mid, r.high].map((n) => (n ? String(n) : "")),
  );
  const valid = (v: string) =>
    /^\d+(\.\d{1,2})?$/.test(v) && Number(v) < 10000000;
  const ok = [part, hours, rate, margin].every(valid) && Number(margin) < 100;
  const target = estimate(+part, +hours, +rate, +margin);
  const labels = ["Low", "Medium", "High"];
  const field = (label: string, v: string, set: (s: string) => void) => (
    <label className="block min-w-0 text-xs">
      {label}
      <Input
        className="mt-1"
        inputMode="decimal"
        value={v}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  const values = range.map((v) => Number(v || price));
  const canSave =
    name.trim() &&
    valid(hours) &&
    range.every((v) => valid(v || price)) &&
    values[0] <= values[1] &&
    values[1] <= values[2] &&
    values[1] > 0;
  return (
    <div className="space-y-3">
      <Button variant="ghost" disabled={busy} onClick={back}>
        ← Repairs
      </Button>
      <h3 className="text-lg font-semibold">{r.name || "Custom service"}</h3>
      {r.name && add && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {[r.low, r.mid, r.high].map((n, i) => (
              <Button
                key={i}
                className="h-16 flex-col px-0 text-xs sm:text-sm"
                variant={price === String(n) ? "default" : "outline"}
                onClick={() => P(String(n))}
              >
                {labels[i]}
                <strong>{money(n)}</strong>
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {saved ? (
              "Air King prices"
            ) : r.source ? (
              <a
                className="underline"
                href={r.source}
                target="_blank"
                rel="noreferrer"
              >
                Kansas City guide · medium is the midpoint
              </a>
            ) : (
              "Starter estimates · verify for this job"
            )}
          </p>
        </>
      )}
      {!r.name && (
        <Input
          aria-label="Service name"
          placeholder="Service name"
          value={name}
          onChange={(e) => A(e.target.value)}
        />
      )}
      <label className="block">
        Customer description
        <Textarea
          placeholder={name || "Describe the completed work"}
          value={desc}
          onChange={(e) => D(e.target.value)}
        />
      </label>
      <label className="flex gap-2 items-center">
        <input
          type="checkbox"
          checked={eligible}
          onChange={(e) => T(e.target.checked)}
        />
        Eligible for Crown Care repair discount
      </label>
      {add && (
        <>
          <details className="rounded-lg bg-muted p-3" open={!r.name}>
            <summary className="cursor-pointer font-medium">
              Internal parts & labor calculator
            </summary>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {field("Actual part cost ($)", part, F)}
              {field("Labor hours", hours, H)}
              {field("Parts margin (%)", margin, M)}
              {field("Labor rate ($/hr)", rate, R)}
            </div>
            <div className="flex flex-wrap gap-2 my-2">
              <Button size="sm" variant="outline" onClick={() => R("99")}>
                Regular $99
              </Button>
              <Button size="sm" variant="outline" onClick={() => R("189")}>
                OT $189
              </Button>
            </div>
            {ok ? (
              <>
                <p>
                  Parts {money(target - Number(hours) * Number(rate))} + labor{" "}
                  {money(Number(hours) * Number(rate))}
                </p>
                <Button
                  className="mt-2"
                  variant="secondary"
                  onClick={() => P(target.toFixed(2))}
                >
                  Use {money(target)}
                </Button>
              </>
            ) : (
              <p>
                Enter part cost (0 for none), hours, rate and a margin under
                100%.
              </p>
            )}
          </details>
          {field("Flat price before membership ($)", price, P)}
          <Button
            disabled={busy || !valid(price) || !(desc.trim() || name.trim())}
            className="w-full h-12"
            onClick={() =>
              add({
                description: desc.trim() || name.trim(),
                quantity: "1",
                unitPrice: price,
                repair: eligible,
              })
            }
          >
            Add to invoice
          </Button>
        </>
      )}
      {save && (
        <details open={!add} className="rounded-lg border p-3">
          <summary className="cursor-pointer">Edit shared Price Book</summary>
          <div className="space-y-3 mt-3">
            {r.name && (
              <Input
                aria-label="Repair name"
                value={name}
                onChange={(e) => A(e.target.value)}
              />
            )}
            <select
              className="w-full bg-background p-2 border rounded"
              aria-label="Category"
              value={category}
              onChange={(e) => G(e.target.value)}
            >
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <div className="grid grid-cols-3 gap-2">
              {range.map((v, i) => (
                <div key={i}>
                  {field(labels[i] + " $", v, (s) =>
                    U(range.map((x, j) => (i === j ? s : x))),
                  )}
                </div>
              ))}
            </div>
            {add && (
              <Button
                variant="outline"
                disabled={!valid(price)}
                onClick={() => U([price, price, price])}
              >
                Use flat price for all three
              </Button>
            )}
            {field("Default labor hours", hours, H)}
            <label className="block">
              Search phrases, separated by |
              <Input value={aliases} onChange={(e) => L(e.target.value)} />
            </label>
            <p className="text-xs">
              Save for future jobs. Use ascending prices. This does not add a
              line to this invoice.
            </p>
            <Button
              disabled={busy || !canSave}
              onClick={() =>
                save({
                  ...r,
                  name,
                  description: desc.trim() || name,
                  eligible,
                  hours: +hours,
                  group: category,
                  aliases,
                  low: values[0],
                  mid: values[1],
                  high: values[2],
                })
              }
            >
              {busy ? "Saving…" : "Save shared prices"}
            </Button>
          </div>
        </details>
      )}
    </div>
  );
}
