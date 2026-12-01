import { useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/context/auth-context";
import { crm } from "@/lib/crm-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fmtCurrencyExact } from "@/data/mock-data";
import {
  addOnFields, maxLibraryAddOns, maxQuoteAddOns, parseAddOnFields,
  type QuoteAddOnFields, type QuoteAddOnTemplate,
} from "@shared/quote-addons";

type Library = { version: string | null; items: QuoteAddOnTemplate[] };
const route = "crm/quotes/add-on-library";
const blank = (): QuoteAddOnFields => ({ id: `custom-${crypto.randomUUID()}`, name: "", description: "", icon: "package", price: "" });

function useLibrary(enabled = true) {
  const { profile } = useAuth();
  return useQuery({
    queryKey: [route, profile?.company_id, profile?.id],
    enabled: enabled && !!profile,
    queryFn: async () => await crm(route) as Library,
    staleTime: 0,
    retry: false,
  });
}

function AddOnFields({ item, onChange, template = false }: {
  item: QuoteAddOnFields; onChange: (item: QuoteAddOnFields) => void; template?: boolean;
}) {
  return <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
    <Label className="block">Service name<Input className="mt-1" maxLength={120} value={item.name} onChange={e => onChange({ ...item, name: e.target.value })} /></Label>
    <Label className="block">{template ? "Default price ($)" : "Installed price ($)"}<Input className="mt-1" inputMode="decimal" placeholder={template ? "Price per quote" : ""} value={item.price} onChange={e => onChange({ ...item, price: e.target.value })} /></Label>
    <Label className="block sm:col-span-2">Short description (optional)<Textarea className="mt-1" rows={2} maxLength={500} value={item.description} onChange={e => onChange({ ...item, description: e.target.value })} /></Label>
  </div>;
}

export function QuoteAddOnLibraryButton() {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<QuoteAddOnFields | null>(null);
  const [remove, setRemove] = useState<QuoteAddOnTemplate | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const query = useLibrary(open);
  const cache = useQueryClient();
  if (profile?.role !== "owner" && profile?.role !== "admin") return null;

  const start = (item?: QuoteAddOnTemplate) => {
    if (!query.data) return;
    setVersion(query.data.version); setEdit(item ? addOnFields(item) : blank()); setRemove(null); setError("");
  };
  const save = async () => {
    if (!query.data || pending.current) return;
    if (query.data.version !== version) { setError("The library changed. Cancel and reopen this edit to review the current version."); return; }
    pending.current = true; setBusy(true); setError("");
    try {
      let items = query.data.items;
      if (remove) items = items.filter(item => item.id !== remove.id);
      else if (edit) {
        const parsed = parseAddOnFields(edit, true);
        items = items.some(item => item.id === parsed.id) ? items.map(item => item.id === parsed.id ? parsed : item) : [...items, parsed];
      } else return;
      const saved: Library = await crm(route, "PUT", { version, items });
      const queryKey = [route, profile.company_id, profile.id];
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, saved);
      setEdit(null); setRemove(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The save was not confirmed.");
      if ((e as { status?: number }).status === 409) void query.refetch();
    } finally { pending.current = false; setBusy(false); }
  };
  return <><Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>Add-on Library</Button>
    <Dialog open={open} onOpenChange={next => { if (!busy) { setOpen(next); if (!next) { setEdit(null); setRemove(null); setError(""); } } }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>Quote Add-on Library</DialogTitle>
          <DialogDescription>Save services you offer often. Leave the default price blank to enter it on each quote. Changes here never update quotes you already saved.</DialogDescription></DialogHeader>
        {query.isPending && <p role="status">Loading add-ons…</p>}
        {query.isError && <div role="alert" className="text-sm">Could not load the library. <Button type="button" size="sm" variant="outline" onClick={() => void query.refetch()}>Retry</Button></div>}
        {query.data && !(edit || remove) && <div className="space-y-3">
          <Button type="button" size="sm" disabled={query.data.items.length >= maxLibraryAddOns} onClick={() => start()}>New library add-on</Button>
          {!query.data.items.length && <p className="text-sm text-muted-foreground">Your library is empty.</p>}
          <ul className="space-y-2">{query.data.items.map(item => <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 rounded border p-2 text-sm">
            <div className="min-w-0 break-words"><div className="font-medium">{item.name}</div><div>{item.price === null ? "Price per quote" : fmtCurrencyExact(item.price)}</div></div>
            <div className="flex gap-2"><Button type="button" size="sm" variant="outline" aria-label={`Edit ${item.name}`} onClick={() => start(item)}>Edit</Button>
              <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${item.name}`} onClick={() => { setVersion(query.data.version); setRemove(item); setError(""); }}>Delete</Button></div>
          </li>)}</ul>
        </div>}
        {(edit || remove) && <fieldset disabled={busy} className="space-y-4">
          {edit && <AddOnFields item={edit} onChange={setEdit} template />}
          {remove && <p>Delete <strong>{remove.name}</strong> from the library? It will remain on previously saved quotes.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={() => { setEdit(null); setRemove(null); setError(""); }}>Cancel</Button>
            <Button type="button" variant={remove ? "destructive" : "default"} onClick={() => void save()}>{busy ? "Saving…" : remove ? "Delete from library" : "Save to library"}</Button></div>
        </fieldset>}
      </DialogContent>
    </Dialog>
  </>;
}

export function QuoteAddOnPicker({ items, onChange }: { items: QuoteAddOnFields[]; onChange: (items: QuoteAddOnFields[]) => void }) {
  const library = useLibrary();
  const available = (library.data?.items || []).filter(item => !items.some(selected => selected.id === item.id));
  return <section aria-label="Optional quote add-ons" className="space-y-3 rounded-md border p-3">
    <h3 className="font-semibold">Optional quote add-ons</h3>
    <p className="text-sm text-muted-foreground">Offer a service separately from the base price. Changes here are for this quote only.</p>
    <div className="flex flex-wrap items-end gap-2">
      <Label className="block grow">Add from library
        <select className="mt-1 block min-h-10 w-full rounded-md border bg-background p-2 text-sm" value="" disabled={!available.length || items.length >= maxQuoteAddOns} onChange={event => {
          const item = available.find(item => item.id === event.target.value);
          if (item) onChange([...items, addOnFields(item)]);
        }}><option value="">{library.isPending ? "Loading…" : "Choose a saved service"}</option>{available.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      </Label>
      <Button type="button" variant="outline" disabled={items.length >= maxQuoteAddOns} onClick={() => onChange([...items, blank()])}>Add one-time service</Button>
    </div>
    {library.isError && <p role="status" className="text-sm text-muted-foreground">Library unavailable. You can still add a one-time service. <Button type="button" size="sm" variant="ghost" onClick={() => void library.refetch()}>Retry library</Button></p>}
    {items.map((item, index) => <div key={item.id} className="space-y-2 rounded-md border p-3">
      <div className="flex justify-between gap-2"><p className="text-sm font-medium">Add-on {index + 1}</p><Button type="button" variant="ghost" size="sm" aria-label={`Remove add-on ${index + 1}`} onClick={() => onChange(items.filter(entry => entry.id !== item.id))}>Remove</Button></div>
      <AddOnFields item={item} onChange={next => onChange(items.map(entry => entry.id === item.id ? next : entry))} />
    </div>)}
  </section>;
}
