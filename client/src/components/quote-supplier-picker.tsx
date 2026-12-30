import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useQuoteCatalog } from "@/hooks/use-quote-catalog";
import { equipmentLabel, equipmentOrder, type QuoteSupplier } from "@/lib/supplier-equipment";
import { coolingSizes, quoteSizing, selectedCoolingTons } from "@/lib/quote-equipment-size";
import { pricebook, type EquipmentCategory, type PricebookItem } from "@/data/pricebook";
import { fmtCurrencyExact } from "@/data/mock-data";

const typeLabels: Record<EquipmentCategory,string> = {
  "Condenser": "Air conditioner", "Furnace": "Furnace", "Evaporator Coil": "Evaporator coil",
  "Heat Pump": "Heat pump", "Air Handler": "Air handler", "Heat Strip": "Electric heat kit", "Accessory": "Accessory",
};
const kearney = pricebook.filter(i => i.model !== "RG19080C20MPS1" && i.cost > 0).sort(equipmentOrder);
const control = "block mt-1 w-full min-w-0 rounded-md border border-input bg-background px-2 py-2 text-sm font-normal";
export function QuoteSupplierPicker({ label, supplier, ids, snapshots, onSwitch, onAdd, hasEquipment }: {
  label: string; supplier: QuoteSupplier; ids: string[]; hasEquipment: boolean;
  snapshots?: PricebookItem[];
  onSwitch: (supplier: QuoteSupplier) => void; onAdd: (item: PricebookItem) => void;
}) {
  const [search, setSearch] = useState("");
  const [size, setSize] = useState("");
  const [brand, setBrand] = useState("Champion");
  const [pending, setPending] = useState<QuoteSupplier>();
  const baker = supplier === "Baker";
  const catalog = useQuoteCatalog(baker);
  const switchTo = (next: QuoteSupplier) => {
    setPending(undefined); setSearch(""); setBrand("Champion"); onSwitch(next);
  };
  const products = baker ? catalog.items : kearney.filter(i => brand === "All" || i.brand === brand);
  const sizes = coolingSizes(products);
  const selected = ids.map(id => snapshots?.find(i => i.id === id) ?? (baker ? catalog.items : kearney).find(i => i.id === id));
  const sizing = quoteSizing(size, selectedCoolingTons(selected));
  const terms = search.trim().toLowerCase().split(/\s+/);
  const choices = products.filter(i => !ids.includes(i.id) && sizing.matches(i)
    && terms.every(term => [equipmentLabel(i), i.description, i.supplierSku].join(" ").toLowerCase().includes(term)));
  return <div className="min-w-0 space-y-3">
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">Equipment supplier</legend>
      <div className="grid grid-cols-2 gap-2">
        {(["Kearney","Baker"] as const).map(name => <button key={name} type="button" aria-label={label+" "+name} aria-pressed={supplier===name}
          onClick={() => name===supplier ? setPending(undefined) : hasEquipment ? setPending(name) : switchTo(name)}
          className={"flex min-h-16 items-center justify-between rounded-lg border p-3 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring " +
            (supplier===name ? "border-primary bg-primary/5 ring-1 ring-primary" : "border-input hover:bg-muted")}>
          <span><span className="block font-semibold">{name}</span><span className="text-xs text-muted-foreground">{name==="Kearney" ? (!baker && brand==="Guardian" ? "Guardian" : !baker && brand==="All" ? "Champion & Guardian" : "Champion") : "Grandaire"}</span></span>
          {supplier===name && <Check size={17} className="shrink-0 text-primary" aria-hidden/>}
        </button>)}
      </div>
    </fieldset>
    {pending && <div role="alert" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
      Switch to {pending}? This clears the equipment, manual items, rebate and price override for this option. Labor and materials stay the same.
      <div className="mt-2 flex flex-wrap gap-2"><Button type="button" size="sm" onClick={() => switchTo(pending)}>Switch to {pending}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => setPending(undefined)}>Cancel</Button></div>
    </div>}
    {catalog.loading && <p role="status" className="text-sm">Loading Grandaire equipment…</p>}
    {catalog.error && <p role="alert" className="text-sm text-destructive">{catalog.error} <button type="button" className="underline" onClick={catalog.retry}>Retry</button></p>}
    {!catalog.error && !catalog.loading && <>
      <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
        {!baker && <label className="min-w-0 text-sm font-medium">Kearney brand
          <select className={control} value={brand} onChange={e=>setBrand(e.target.value)}>
            <option>Champion</option><option>Guardian</option><option value="All">All brands</option>
          </select></label>}
        <label className="min-w-0 text-sm font-medium">Cooling size
          <select aria-label={label+" cooling size"} className={control} value={size} onChange={e=>setSize(e.target.value)}>
            <option value="">All sizes</option>{sizes.map(n=><option value={n} key={n}>{n} ton</option>)}
            {size && !sizes.includes(Number(size)) && <option value={size}>{size} ton</option>}
          </select></label>
        <label className="col-span-2 block min-w-0 flex-1 text-sm font-medium">Search equipment
          <Input value={search} onChange={e=>setSearch(e.target.value)} className="mt-1 font-normal" placeholder="Model, size or description" /></label>
      </div>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        {(Object.keys(typeLabels) as EquipmentCategory[]).filter(type=>products.some(i=>i.category===type)).map(type=>{
          const list = choices.filter(i=>i.category===type);
          const blower = type === "Furnace" ? sizing.blower : undefined;
          const unavailable = blower && !products.some(i=>i.category==="Furnace" && sizing.matches(i));
          return <label className="block min-w-0 text-sm font-medium" key={type}>{typeLabels[type]}
            {blower && <span className="font-normal text-muted-foreground"> · {blower}-ton blower</span>}
            <select aria-label={label+" add "+type} value="" disabled={!list.length} className={control}
              onChange={e=>{ const item=list.find(i=>i.id===e.target.value); if(item) {onAdd(item);setSearch("");} }}>
              <option value="">{list.length ? "Choose "+typeLabels[type].toLowerCase()+"…" : unavailable ? "No "+blower+"-ton blower listed" : "No matching models"}</option>
              {list.map(item=><option value={item.id} key={item.id}>{equipmentLabel(item)} · {fmtCurrencyExact(item.cost)}</option>)}
            </select>
          </label>;
        })}
      </div>
      {sizing.blower && selected.some(i=>i?.category==="Furnace" && !sizing.matches(i)) &&
        <p role="status" className="text-sm text-amber-800">Check the furnace already added. The current cooling size calls for a {sizing.blower}-ton blower.</p>}
      {baker && <p className="text-xs text-muted-foreground">Only priced models are listed. Confirm the equipment match and cabinet fit before sending.</p>}
    </>}
  </div>;
}
