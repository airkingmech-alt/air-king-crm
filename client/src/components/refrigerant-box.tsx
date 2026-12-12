import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabase";
import { updateVersioned } from "@shared/versioned-save";
import { needsCatalogPrice } from "@shared/pricebook-catalog";
import { fmtCurrencyExact as money } from "@/data/mock-data";
import {
  refrigerants,
  refrigerantCode,
  refrigerantTotal,
  type ServiceLine,
} from "@shared/service-pricing";

type Row = {
  id: string;
  company_id: string;
  updated_at: string;
  name: string;
  unit: string;
  category: string;
  price_cents: number;
  active: boolean;
  metadata?: Record<string, unknown>;
};
type Props = {
  rows: Row[];
  company: string;
  canSave: boolean;
  add?: (line: ServiceLine) => void;
};

export function RefrigerantBox({ rows, company, canSave, add }: Props) {
  const cache = useQueryClient();
  const [selected, select] = useState("");
  const [custom, setCustom] = useState("");
  const [lbs, setLbs] = useState("");
  const [override, setOverride] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [message, notify] = useState("");
  const rates = new Map<string, Row>();
  for (const row of rows) {
    if (
      row.company_id !== company ||
      !row.active ||
      !/^lbs?\.?$/i.test(row.unit?.trim()) ||
      needsCatalogPrice(row)
    )
      continue;
    const code = refrigerantCode(row.name.replace(/\s+refrigerant$/i, ""));
    if (
      code &&
      (row.metadata?.refrigerantRate ||
        /^refrigerants?$/i.test(row.category) ||
        refrigerants.includes(code)) &&
      (!rates.has(code) || row.metadata?.refrigerantRate)
    )
      rates.set(code, row);
  }
  const options = Array.from(
    new Set([...refrigerants, ...Array.from(rates.keys())]),
  );
  const code = selected === "custom" ? refrigerantCode(custom) : selected;
  const row = rates.get(code);
  const duplicate = selected === "custom" && options.includes(code);
  const rate =
    override ??
    (row && row.price_cents > 0 ? (row.price_cents / 100).toFixed(2) : "");
  const valid = !!code && !duplicate && refrigerantTotal("1", rate) !== null;
  const total = refrigerantTotal(lbs, rate);
  function choose(value: string) {
    select(value);
    setCustom("");
    setOverride(undefined);
    notify("");
  }
  async function save() {
    if (!valid || saving || !canSave) return;
    setSaving(true);
    notify("");
    try {
      const price_cents = Math.round(Number(rate) * 100);
      if (row)
        await updateVersioned(supabase, "price_book_items", row, {
          price_cents,
        });
      else {
        const { error } = await supabase.from("price_book_items").insert({
          company_id: company,
          item_type: "part",
          category: "Refrigerants",
          name: code,
          description: code + " refrigerant per lb",
          unit: "lb",
          sku: "REF-LB-" + code,
          active: true,
          taxable: true,
          price_cents,
          cost_cents: 0,
          metadata: { refrigerantRate: true },
        });
        if (error) throw error;
      }
      await cache.invalidateQueries({ queryKey: ["price-book", company] });
      select(code);
      setOverride(rate);
      notify(
        "Saved " +
          code +
          " at " +
          money(price_cents / 100) +
          " per lb for future invoices.",
      );
    } catch (e: any) {
      notify(
        e.code === "23505"
          ? "This refrigerant already exists. Check archived Price Book items."
          : e.message || "Could not save the rate.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <details className="rounded-xl border border-primary/30 bg-muted/30 p-3">
      <summary className="cursor-pointer font-semibold py-1">
        Refrigerant{" "}
        <span className="font-normal text-muted-foreground">
          · price per lb
        </span>
      </summary>
      <fieldset disabled={saving} className="mt-3 min-w-0 space-y-3">
        <select
          aria-label="Refrigerant type"
          className="w-full rounded-md border bg-background p-2.5"
          value={selected}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Choose refrigerant</option>
          {options.map((c) => (
            <option key={c} value={c}>
              {c}
              {rates.get(c)?.price_cents
                ? " · " + money(rates.get(c)!.price_cents / 100) + "/lb"
                : ""}
            </option>
          ))}
          <option value="custom">+ Add another refrigerant</option>
        </select>
        {selected === "custom" && (
          <>
            <Input
              aria-label="New refrigerant"
              placeholder="Example R-448A"
              value={custom}
              maxLength={25}
              onChange={(e) => {
                setCustom(e.target.value);
                notify("");
              }}
            />
            {duplicate && (
              <p>Already listed. Select {code} above to change its rate.</p>
            )}
            {custom && !code && (
              <p>
                Enter a refrigerant code or name using letters, numbers, spaces
                or hyphens.
              </p>
            )}
          </>
        )}
        {selected && (
          <>
            <div className="flex items-end gap-3">
              {add && (
                <label className="flex-1 min-w-0">
                  Pounds used
                  <Input
                    aria-label="Pounds used"
                    inputMode="decimal"
                    placeholder="2.5"
                    value={lbs}
                    onChange={(e) => setLbs(e.target.value)}
                  />
                </label>
              )}
              <label className="flex-1 min-w-0">
                Price per lb ($)
                <Input
                  aria-label="Price per pound"
                  inputMode="decimal"
                  placeholder="Enter price"
                  value={rate}
                  onChange={(e) => {
                    setOverride(e.target.value);
                    notify("");
                  }}
                />
              </label>
            </div>
            {add && (
              <Button
                className="w-full h-11"
                type="button"
                disabled={!valid || total === null}
                onClick={() => {
                  if (!valid || total === null) return;
                  add({
                    description: code + " refrigerant",
                    quantity: String(Number(lbs)),
                    unitPrice: Number(rate).toFixed(2),
                    perPound: true,
                  });
                  setLbs("");
                  choose("");
                }}
              >
                Add refrigerant to invoice{" "}
                {valid && total !== null ? "· " + money(total) : ""}
              </Button>
            )}
            {canSave && (
              <Button
                type="button"
                className="w-full"
                variant="outline"
                disabled={!valid || saving}
                onClick={save}
              >
                {saving ? "Saving…" : "Save rate to Price Book"}
              </Button>
            )}
            {add && (
              <p className="text-xs text-muted-foreground">
                Price changes apply to this invoice only unless you save the
                rate separately.
              </p>
            )}
          </>
        )}
        {message && <p role="status">{message}</p>}
      </fieldset>
    </details>
  );
}
