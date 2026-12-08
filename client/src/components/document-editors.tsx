import { customerInvoiceAddresses, INVOICE_ADDRESS_MAX } from "@shared/invoice-address";
import { addOnFields } from "@shared/quote-addons";
import { QuoteAddOnPicker } from "@/components/quote-addon-library";
import { potentialChampionRebates, championRebateSummary } from "../../../shared/champion-rebates";
import { QuoteRebates } from "./quote-rebates";
import { refreshManualOption } from "@/lib/document-editing";
import { documentNumber } from "../../../shared/document-number";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { Pencil, Plus, Trash2 } from "lucide-react";
import type { Invoice, Quote, QuoteOption } from "@/data/mock-data";
import { fmtCurrencyExact } from "@/data/mock-data";
import { pricebook, addOnServices, getQuoteEquipment } from "@/data/pricebook";
import { useAuth } from "@/context/auth-context";
import { useData } from "@/context/data-context";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { invoiceEquipmentLine, persistInvoiceRevision, invoiceEditChanges, invoiceEditForm, invoiceIsSettled, invoiceScopeLocked, quoteEditChanges, quoteEditForm, quoteIsAccepted, quoteJobTypes, recalculateQuoteOption, persistDocumentEdit, type QuoteOptionForm } from "@/lib/document-editing";

const selectClass = "flex h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "The change could not be saved. Try again.";
async function saveEdit(kind: "quote" | "invoice", original: Quote | Invoice, changes: Record<string, unknown>) {
  return persistDocumentEdit(kind, original, changes, (name, args) => supabase.rpc(name, args));
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block space-y-1.5"><span className="text-sm font-medium">{label}</span>{children}</label>;
}
function EquipmentEditor({ option, initialIds, labor, materials, onApply }: { option: QuoteOptionForm; initialIds: string[]; labor: string; materials: string; onApply: (option: QuoteOptionForm) => void }) {
  const [ids, setIds] = useState(option.equipmentItems ?? initialIds);
  // A manual description explicitly clears the saved model list. Keep the
  // temporary equipment picker in sync with that deliberate parent edit.
  useEffect(() => { setIds(option.equipmentItems ?? initialIds); }, [JSON.stringify(option.equipmentItems), JSON.stringify(initialIds)]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  return <details className="rounded-md border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Change equipment / recalculate price</summary>
    <div className="mt-3 space-y-3">
      <p className="text-xs text-muted-foreground">This uses current model costs, 9% purchase tax on equipment and materials, and a 20% margin. Confirm matching and availability after changing models. Prices change only when you apply below. Changing models requires reviewing coverage and confirming any suggested rebate again.</p>
      <Field label={`${option.tier} equipment search`}><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search model or description" /></Field>
      <Field label={`${option.tier} add equipment`}><select className={selectClass} value="" onChange={event => { if (event.target.value && !ids.includes(event.target.value)) setIds([...ids, event.target.value]); }}>
        <option value="">Choose equipment…</option>
        {pricebook.filter(item => !search || `${item.model} ${item.description}`.toLowerCase().includes(search.toLowerCase())).map(item => <option key={item.id} value={item.id}>{item.model} · {fmtCurrencyExact(item.cost)}</option>)}
      </select></Field>
      {ids.map(id => <div key={id} className="flex items-center justify-between gap-2"><span className="break-words">{pricebook.find(item => item.id === id)?.model || `${id} (not in current catalog)`}</span><Button size="sm" variant="ghost" type="button" aria-label={`Remove ${id}`} onClick={() => setIds(ids.filter(item => item !== id))}><Trash2 size={14} /></Button></div>)}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button type="button" variant="outline" onClick={() => { try { onApply(recalculateQuoteOption(option, ids, labor, materials)); setError(""); } catch (error) { setError(errorMessage(error)); } }}>Apply equipment & recalculate {option.tier.toLowerCase()} price</Button>
    </div>
  </details>;
}

function ManualOptionSettings({ option, savedOption, onChange }: { option: QuoteOptionForm; savedOption?: QuoteOption; onChange: (changes: Partial<QuoteOptionForm>) => void }) {
  let preview: QuoteOptionForm | undefined; let error = "";
  const pricingKeys = ["equipmentItems", "manualEquipment", "partsWarranty", "laborWarranty", "rebateConfirmed", "customerPriceOverride"] as const;
  const changed = !savedOption || pricingKeys.some(key => JSON.stringify(option[key]) !== JSON.stringify(savedOption[key])) || option.manualLaborText !== String(savedOption.laborCost ?? 0) || option.manualMaterialsText !== String(savedOption.materialsCost ?? 0);
  try { preview = changed ? refreshManualOption(option) : option; } catch (cause) { error = errorMessage(cause); }
  const suggestion = potentialChampionRebates(pricebook.filter(item => option.equipmentItems?.includes(item.id)));
  const rebateWindow = suggestion ? championRebateSummary(suggestion) : undefined;
  return <div className="space-y-3" aria-label={`${option.label} pricing and coverage`}>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="This option labor cost ($)"><Input inputMode="decimal" value={option.manualLaborText ?? String(option.laborCost ?? 0)} onChange={e => onChange({ manualLaborText: e.target.value })} required /></Field>
      <Field label="This option materials cost ($)"><Input inputMode="decimal" value={option.manualMaterialsText ?? String(option.materialsCost ?? 0)} onChange={e => onChange({ manualMaterialsText: e.target.value })} required /></Field>
    </div>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!option.partsWarranty} onChange={e => onChange({ partsWarranty: e.target.checked })} />10-year parts warranty</label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!option.laborWarranty} onChange={e => onChange({ laborWarranty: e.target.checked })} />10-year labor warranty · $350 internal cost allowance</label>
    {suggestion && <QuoteRebates offer={suggestion} />}
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={!!option.rebateConfirmed} disabled={!suggestion || (!option.rebateConfirmed && (rebateWindow?.expired || rebateWindow?.beforeWindow))} onChange={e => onChange({ rebateConfirmed: e.target.checked })} />Include the suggested potential rebate after my review</label>
    {!suggestion && <p className="text-xs text-muted-foreground">No potential rebate found for the selected pricebook models.</p>}
    {option.manualEquipment?.map((item, index) => <div key={item.id} className="grid gap-2 rounded border p-3 sm:grid-cols-2">
      <Field label="Manual brand"><select className={selectClass} value={item.brand} onChange={e => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.map((row, i) => i === index ? { ...row, brand: e.target.value as typeof item.brand } : row) })}><option>Champion</option><option>Guardian</option></select></Field>
      <Field label="Manual category"><select className={selectClass} value={item.category} onChange={e => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.map((row, i) => i === index ? { ...row, category: e.target.value as typeof item.category } : row) })}>{["Condenser","Furnace","Evaporator Coil","Heat Pump","Air Handler","Heat Strip","Accessory"].map(category => <option key={category}>{category}</option>)}</select></Field>
      <Field label="Manual model"><Input value={item.model} onChange={e => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.map((row, i) => i === index ? { ...row, model: e.target.value } : row) })} /></Field>
      <Field label="Manual equipment cost ($)"><Input type="number" min="0.01" step="0.01" value={item.cost} onChange={e => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.map((row, i) => i === index ? { ...row, cost: Number(e.target.value) } : row) })} /></Field>
      <Field label="Manual description"><Input value={item.description} onChange={e => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.map((row, i) => i === index ? { ...row, description: e.target.value } : row) })} /></Field>
      <Button type="button" variant="outline" onClick={() => onChange({ rebateConfirmed: false, manualEquipment: option.manualEquipment!.filter((_, i) => i !== index) })}>Remove manual equipment</Button>
    </div>)}
    <Button type="button" variant="outline" onClick={() => onChange({ rebateConfirmed: false, manualEquipment: [...(option.manualEquipment || []), { id: `manual-${crypto.randomUUID()}`, brand: 'Champion', category: 'Accessory', model: '', description: '', cost: 0 }] })}>Add manual equipment</Button>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={option.customerPriceOverride !== undefined} onChange={e => onChange({ customerPriceOverride: e.target.checked ? Number(preview?.customerPrice || option.customerPrice) : undefined })} />Override this option’s calculated selling price</label>
    {option.customerPriceOverride !== undefined && <Field label="This option selling price ($)"><Input type="number" min="0.01" step="0.01" value={option.customerPriceOverride} onChange={e => onChange({ customerPriceOverride: Number(e.target.value) })} required /></Field>}
    {error ? <p role="alert" className="text-destructive text-sm">{error}</p> : <div className="rounded bg-muted p-3 text-sm space-y-1"><p>Internal total: {fmtCurrencyExact(preview!.totalCost)}</p><p className="font-semibold">This option selling price: {fmtCurrencyExact(Number(preview!.customerPrice))}</p><p className="text-xs">Only the customer’s selected option is charged. Rebates do not reduce this price.</p></div>}
  </div>;
}

export function QuoteEditor({ quote }: { quote: Quote }) {
  const { acceptSavedRecord } = useData();
  const { toast } = useToast();
  const [original, setOriginal] = useState<Quote | null>(null);
  const [form, setForm] = useState(() => quoteEditForm(quote));
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  if (quoteIsAccepted(quote) && !original) return null;
  const setOption = (index: number, changes: Partial<QuoteOptionForm>) => setForm(current => ({ ...current, options: current.options.map((option, i) => i === index ? { ...option, ...changes } : option) }));
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!original || pending.current) return;
    pending.current = true; setSaving(true); setError("");
    try {
      const saved = await saveEdit("quote", original, quoteEditChanges(original, form));
      acceptSavedRecord("quotes", saved); setOriginal(null);
      toast({ title: "Quote saved", description: "The updated quote is ready to review." });
    } catch (error) { setError(errorMessage(error)); }
    finally { pending.current = false; setSaving(false); }
  };
  return <>
    <Button size="sm" variant="outline" data-testid="button-edit-quote" onClick={() => { setOriginal(structuredClone(quote)); setForm(quoteEditForm(quote)); setError(""); }}><Pencil size={14} className="mr-1.5" />Edit Quote</Button>
    <Dialog open={!!original} onOpenChange={open => { if (!open && !pending.current) setOriginal(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>Edit Quote {documentNumber(quote)}</DialogTitle><DialogDescription>Save changes to this quote. Its existing status and links stay with it. Existing customer links show the saved version.</DialogDescription></DialogHeader>
        <form onSubmit={save} className="space-y-5" data-testid="form-edit-quote">
          <fieldset disabled={saving} className="min-w-0 space-y-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Customer name on quote"><Input value={form.customerName} onChange={event => setForm({ ...form, customerName: event.target.value })} maxLength={300} required /></Field>
              <Field label="Job type"><select value={form.jobType} className={selectClass} onChange={event => setForm({ ...form, jobType: event.target.value as Quote["jobType"] })}>{quoteJobTypes.map(type => <option key={type}>{type}</option>)}</select></Field>
            </div>
            <Field label="Quote title"><Input value={form.title} onChange={event => setForm({ ...form, title: event.target.value })} maxLength={2000} required /></Field>
            <Field label="Scope / labor description"><Textarea value={form.laborDescription} onChange={event => setForm({ ...form, laborDescription: event.target.value })} rows={4} maxLength={10000} /></Field>
            {!form.options.every(option => option.manualConfiguration) && <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Internal labor cost ($)"><Input inputMode="decimal" value={form.laborCost} onChange={event => setForm({ ...form, laborCost: event.target.value })} required /></Field>
              <Field label="Internal materials cost ($)"><Input inputMode="decimal" value={form.materialsCost} onChange={event => setForm({ ...form, materialsCost: event.target.value })} required /></Field>
            </div>}
            <p className="text-xs text-muted-foreground">Manual options keep their own labor, materials, warranty and price settings. Quoted prices stay as entered. Use each option's recalculation control to apply new labor, materials, or equipment costs.</p>
            {form.options.map((option, index) => <section key={option.tier} className="min-w-0 rounded-lg border p-4 space-y-3">
              <div className="flex justify-between items-center gap-2"><h3 className="font-semibold">{option.manualConfiguration ? option.label : `${option.tier} option`}</h3>{form.options.length > 1 && <Button variant="ghost" size="sm" type="button" aria-label={`Remove ${option.tier} option`} onClick={() => setForm({ ...form, options: form.options.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>}</div>
              <div className="grid gap-3 sm:grid-cols-2"><Field label={`${option.tier} option name`}><Input value={option.label} maxLength={200} required onChange={event => setOption(index, { label: event.target.value })} /></Field>{!option.manualConfiguration && <Field label={`${option.tier} customer price ($)`}><Input inputMode="decimal" value={option.customerPrice} required onChange={event => setOption(index, { customerPrice: event.target.value })} /></Field>}</div>
              {option.manualConfiguration && <ManualOptionSettings option={option} savedOption={(original || quote).options.find(o => o.tier === option.tier)} onChange={changes => setOption(index, changes)} />}
              {!option.manualConfiguration && <><Field label={`${option.tier} equipment description`}><Textarea value={option.equipmentSummary ?? option.equipment} rows={3} maxLength={10000} onChange={event => setOption(index, { equipment: event.target.value, equipmentSummary: event.target.value, homeownerEquipment: undefined, equipmentItems: [], rebateOffer: undefined, ...(option.equipmentItems?.length ? { featureText: "", efficiency: "Manual equipment description; verify matching and efficiency" } : {}) })} /></Field>
              <p className="text-xs text-muted-foreground">Typing a manual equipment description clears this option’s model list and model-specific features for review. Use the equipment control below to select exact models.</p>
              <Field label={`${option.tier} efficiency / match details`}><Input value={option.efficiency} maxLength={2000} onChange={event => setOption(index, { efficiency: event.target.value })} /></Field>
              <Field label={`${option.tier} included features (one per line)`}><Textarea value={option.featureText} maxLength={10000} onChange={event => setOption(index, { featureText: event.target.value })} /></Field></>}
              <EquipmentEditor option={option} initialIds={getQuoteEquipment(original || quote, option.tier).map(item => item.id)} labor={form.laborCost} materials={form.materialsCost} onApply={updated => setOption(index, updated)} />
              {option.manualConfiguration && form.options.length < 4 && <Button type="button" variant="outline" onClick={() => { const tier = (["Value", "Good", "Better", "Best"] as const).find(t => !form.options.some(o => o.tier === t))!; setForm({ ...form, options: [...form.options, { ...structuredClone(option), tier, label: `${option.label} copy`, rebateConfirmed: false, rebateOffer: undefined }] }); }}>Duplicate option</Button>}
            </section>)}
            {form.options.length < 4 && <Button variant="outline" type="button" onClick={() => { const tier = (["Value", "Good", "Better", "Best"] as const).find(tier => !form.options.some(option => option.tier === tier))!; setForm({ ...form, options: [...form.options, { ...(form.options.every(o => o.manualConfiguration) ? { manualConfiguration: true, laborCost: 1200, materialsCost: 450, manualLaborText: "1200", manualMaterialsText: "450", partsWarranty: false, laborWarranty: false, rebateConfirmed: false } : {}), tier, label: `Option ${form.options.length + 1}`, equipment: "", efficiency: "Matched-system efficiency to be verified", totalCost: 0, customerPrice: "", featureText: "", equipmentItems: [] }] }); }}><Plus size={14} className="mr-1.5" />Add option</Button>}
            {original?.status === "Draft" && <QuoteAddOnPicker items={form.addOnOffers ?? (original.addOnCatalog || addOnServices).map(addOnFields)} onChange={items => {
              const ids = new Set(items.map(item => item.id));
              setForm(current => ({ ...current, addOnOffers: items, selectedAddOns: current.selectedAddOns.filter(id => ids.has(id)) }));
            }} />}
            <section className="space-y-2"><h3 className="font-semibold text-sm">Preselected add-ons</h3>{(form.addOnOffers ?? ((original || quote).addOnCatalog || addOnServices)).map(addon => <label key={addon.id} className="flex gap-2 items-start text-sm"><input type="checkbox" className="mt-1" checked={form.selectedAddOns.includes(addon.id)} onChange={event => setForm({ ...form, selectedAddOns: event.target.checked ? [...form.selectedAddOns, addon.id] : form.selectedAddOns.filter(id => id !== addon.id) })} /><span>{addon.name} · {addon.price === "" ? "Enter a price" : fmtCurrencyExact(Number(addon.price))}</span></label>)}</section>
          </fieldset>
          {error && <p role="alert" className="text-sm text-destructive" data-testid="document-edit-error">{error}</p>}
          <DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => setOriginal(null)}>Cancel</Button><Button type="submit" disabled={saving} data-testid="button-save-quote">{saving ? "Saving…" : "Save Quote"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}

export function InvoiceEditor({ invoice }: { invoice: Invoice }) {
  const { acceptSavedRecord, workOrders, customers } = useData();
  const { profile } = useAuth();
  const savedAddresses = customerInvoiceAddresses(customers?.find(customer => customer.id === invoice.customerId)).options;
  const { toast } = useToast();
  const [original, setOriginal] = useState<Invoice | null>(null);
  const [form, setForm] = useState(() => invoiceEditForm(invoice));
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const [equipment, setEquipment] = useState({ name: "", model: "", serial: "" });
  const [showEquipment, setShowEquipment] = useState(false);
  const current = original ?? invoice;
  const revise = profile?.role === "owner" && current.status !== "Void" &&
    (invoiceIsSettled(current) || invoiceScopeLocked(current, workOrders) || current.status !== "Draft");
  const locked = !revise && invoiceScopeLocked(current, workOrders);
  if (current.status === "Void" || (!revise && invoiceIsSettled(current))) return <p className="max-w-xs text-xs text-muted-foreground">{invoice.status === "Void" ? "Void invoice" : "Payment recorded"}: the original billing history is retained. Contact the owner about a correction or adjustment.</p>;
  const total = form.items.reduce((sum, item) => sum + (Number.isFinite(Number(item.amount)) ? Math.round(Number(item.amount) * 100) : 0), 0) / 100;
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!original || pending.current) return;
    pending.current = true; setSaving(true); setError("");
    try {
      if (showEquipment && Object.values(equipment).some(value => value.trim()))
        throw new Error("Add the pending equipment details or cancel that line before saving.");
      const changes = invoiceEditChanges(original, form, locked, revise);
      const saved = revise
        ? await persistInvoiceRevision(original, changes, reason, (name, args) => supabase.rpc(name, args))
        : await saveEdit("invoice", original, changes);
      acceptSavedRecord("invoices", saved); setOriginal(null);
      toast({ title: "Invoice saved", description: "The updated invoice is ready to review." });
    } catch (error) { setError(errorMessage(error)); }
    finally { pending.current = false; setSaving(false); }
  };
  return <>
    <Button size="sm" variant="outline" data-testid="button-edit-invoice" onClick={() => { setOriginal(structuredClone(invoice)); setForm(invoiceEditForm(invoice)); setReason(""); setEquipment({ name: "", model: "", serial: "" }); setShowEquipment(false); setError(""); }}><Pencil size={14} className="mr-1.5" />{revise ? "Revise Invoice" : "Edit Invoice"}</Button>
    <Dialog open={!!original} onOpenChange={open => { if (!open && !pending.current) setOriginal(null); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{revise ? "Revise" : "Edit"} Invoice {documentNumber(invoice)}</DialogTitle><DialogDescription>Save changes without sending a message or recording a payment. Existing customer links show the saved invoice.</DialogDescription></DialogHeader>
        <form onSubmit={save} className="space-y-4" data-testid="form-edit-invoice">
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            {locked && <div className="rounded-md bg-amber-50 text-amber-950 p-3 text-sm">This invoice uses accepted quote pricing. Project details and the due date can be edited here. To change the approved scope or price, open the quote and create a draft revision.{invoice.quoteId && <Link href={`/proposals/${invoice.quoteId}`} className="ml-1 underline">Open Quote</Link>}</div>}
            <Field label="Customer name on invoice"><Input value={form.customerName} disabled={locked} maxLength={300} required onChange={event => setForm({ ...form, customerName: event.target.value })} /></Field>
            <Field label="Billing address on invoice"><Textarea value={form.billingAddress} rows={3} maxLength={INVOICE_ADDRESS_MAX} placeholder={"Street address\nCity, state ZIP"} aria-describedby="invoice-billing-address-hint" onChange={event => setForm({ ...form, billingAddress: event.target.value })} /></Field>
            <div className="flex flex-wrap gap-2">
              {savedAddresses.length === 1 && <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, billingAddress: savedAddresses[0] })}>Use saved address</Button>}
              {savedAddresses.length > 1 && <select aria-label="Use a saved customer address" className={selectClass} value="" onChange={event => { const value = savedAddresses[Number(event.target.value)]; if (value) setForm({ ...form, billingAddress: value }); }}>
                <option value="" disabled>Use a saved customer address</option>
                {savedAddresses.map((address, index) => <option key={address} value={index}>{address.replaceAll("\n", ", ")}</option>)}
              </select>}
              <Button type="button" variant="ghost" size="sm" disabled={!form.billingAddress} onClick={() => setForm({ ...form, billingAddress: "" })}>Remove address</Button>
            </div>
            <p id="invoice-billing-address-hint" className="text-xs text-muted-foreground">Changes apply only to this invoice, including its customer link and PDF. They do not change the customer profile.</p>
            <Field label="Project name"><Input value={form.projectName} maxLength={200} onChange={event => setForm({ ...form, projectName: event.target.value })} /></Field>
            <div className="grid gap-3 sm:grid-cols-2"><Field label="Construction stage"><select className={selectClass} value={form.constructionStage} onChange={event => setForm({ ...form, constructionStage: event.target.value })}><option value="">Not applicable</option><option>Rough-in</option><option>Finish</option></select></Field><Field label="Due date"><Input type="date" value={form.dueDate} required onChange={event => setForm({ ...form, dueDate: event.target.value })} /></Field></div>
            <section className="space-y-3"><h3 className="font-semibold text-sm">Invoice items</h3>{form.items.map((item, index) => <div key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_130px_auto]">
              <Field label={`Item ${index + 1} description`}><Textarea value={item.description} disabled={locked} required maxLength={2000} onChange={event => setForm({ ...form, items: form.items.map((line, i) => i === index ? { ...line, description: event.target.value } : line) })} /></Field>
              <Field label={`Item ${index + 1} amount ($)`}><Input inputMode="decimal" value={item.amount} disabled={locked} required onChange={event => setForm({ ...form, items: form.items.map((line, i) => i === index ? { ...line, amount: event.target.value } : line) })} /></Field>
              {!locked && <Button type="button" variant="ghost" size="sm" aria-label={`Remove item ${index + 1}`} className="sm:mt-6" disabled={form.items.length < 2} onClick={() => setForm({ ...form, items: form.items.filter((_, i) => i !== index) })}><Trash2 size={14} /></Button>}
            </div>)}{!locked && <Button type="button" variant="outline" onClick={() => setForm({ ...form, items: [...form.items, { description: "", amount: "" }] })}><Plus size={14} className="mr-1.5" />Add item</Button>}</section>
            {!locked && <div className="space-y-2">
              {showEquipment ? <div className="space-y-2 rounded-md border p-3">
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="Equipment name"><Input value={equipment.name} maxLength={100} onChange={event => setEquipment({ ...equipment, name: event.target.value })} placeholder="Furnace, AC, coil…" /></Field>
                  <Field label="Model number"><Input value={equipment.model} maxLength={100} onChange={event => setEquipment({ ...equipment, model: event.target.value })} /></Field>
                  <Field label="Serial number"><Input value={equipment.serial} maxLength={100} onChange={event => setEquipment({ ...equipment, serial: event.target.value })} /></Field>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={() => {
                    try {
                      if (form.items.length >= 100) throw new Error("Remove an item before adding another.");
                      const line = invoiceEquipmentLine(equipment.name, equipment.model, equipment.serial);
                      setForm({ ...form, items: [...form.items, line] }); setEquipment({ name: "", model: "", serial: "" }); setShowEquipment(false); setError("");
                    } catch (error) { setError(errorMessage(error)); }
                  }}>Add equipment line</Button>
                  <Button type="button" variant="ghost" onClick={() => { setShowEquipment(false); setEquipment({ name: "", model: "", serial: "" }); setError(""); }}>Cancel equipment line</Button>
                </div>
              </div> : <Button type="button" variant="outline" onClick={() => setShowEquipment(true)}><Plus size={14} className="mr-1.5" />Add model and serial</Button>}
            </div>}
            <div className="text-right text-sm">
              <p className="font-semibold">Invoice total: {fmtCurrencyExact(total)}</p>
              {revise && <><p>Payments already recorded: {fmtCurrencyExact(current.paidAmount)}</p>
                <p className="font-semibold">Balance after revision: {fmtCurrencyExact(Math.round((total - current.paidAmount) * 100) / 100)}</p></>}
            </div>
            {profile?.role === "owner" && !!current.editHistory?.some(entry => entry.reason) && (
              <details className="rounded-md border p-3 text-sm">
                <summary className="cursor-pointer font-medium">Previous revisions (internal)</summary>
                <ul className="mt-2 space-y-2">
                  {current.editHistory.filter(entry => entry.reason).slice().reverse().map((entry, index) => (
                    <li key={index}>
                      <p className="break-words">{entry.reason}</p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(entry.editedAt).toLocaleString()}
                        {typeof entry.before?.amount === "number" && typeof entry.after?.amount === "number" &&
                          ` · ${fmtCurrencyExact(entry.before.amount)} to ${fmtCurrencyExact(entry.after.amount)}`}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {revise && <Field label="Reason for revision (internal)"><Textarea required maxLength={500} value={reason}
              placeholder="Example: Removed options not installed and added equipment tags."
              onChange={event => setReason(event.target.value)} /></Field>}
          </fieldset>
          {error && <p role="alert" className="text-sm text-destructive" data-testid="document-edit-error">{error}</p>}
          <DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => setOriginal(null)}>Cancel</Button><Button type="submit" disabled={saving} data-testid="button-save-invoice">{saving ? "Saving…" : "Save Invoice"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}
