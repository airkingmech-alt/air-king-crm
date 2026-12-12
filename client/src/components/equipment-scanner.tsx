import {
  equipmentSummary,
  retainEquipmentDetails,
} from "@shared/nameplate-details";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { crm } from "@/lib/crm-api";
import type { CustomerRecord as Customer } from "@/data/customer-record";
const labels: Record<string, string> = {
  brand: "Brand / manufacturer",
  model: "Model number",
  serial: "Serial number",
  capacity: "Equipment size",
  manufactureYear: "Manufacture year",
  efficiency: "Efficiency rating",
  refrigerant: "Refrigerant",
  notes: "Notes",
};
const fieldMap: Record<string, string> = {
  brand: "manufacturer",
  manufactureYear: "manufactureYear",
};
export function EquipmentScanner({ customer }: { customer: Customer }) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [image, setImage] = useState(""),
    [draft, setDraft] = useState<any>(null),
    [form, setForm] = useState<any>({});
  const [propertyId, setPropertyId] = useState(
    customer.properties[0]?.id || "",
  );
  const [systemId, setSystemId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const existing = customer.properties
    .find((p) => p.id === propertyId)
    ?.systems?.find((s) => s.id === systemId);
  const preview = retainEquipmentDetails(existing || {}, {
    ...form,
    manufactureYear: form.manufactureYear ? Number(form.manufactureYear) : null,
  });
  const isFurnace = preview.type === "Furnace";
  const changedSerial =
    existing?.serial &&
    form.serial?.trim() &&
    existing.serial.trim().toUpperCase() !== form.serial.trim().toUpperCase();
  async function analyze(file?: File) {
    if (!file) return;
    setBusy(true);
    setNotice("");
    setSystemId("");
    setDraft(null);
    setConfirmed(false);
    setImage("");
    try {
      if (
        !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(
          file.type,
        ) ||
        file.size > 5_000_000
      )
        throw new Error("Choose a JPG, PNG, WebP, or GIF under 5 MB.");
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("Could not read the photo."));
        reader.readAsDataURL(file);
      });
      setImage(data);
      const result = await crm("equipment/analyze", "POST", {
        customerId: customer.id,
        image: data,
        fileName: file.name,
      });
      setDraft(result);
      const fields = result.analysis.fields;
      setForm({
        brand: fields.manufacturer.value || "",
        model: fields.model.value || "",
        serial: fields.serial.value || "",
        type: fields.equipmentType.value || "",
        capacity: fields.capacity.value || "",
        manufactureYear: fields.manufactureYear.value || "",
        efficiency: fields.efficiency.value || "",
        refrigerant: fields.refrigerant.value || "",
        notes: result.analysis.note,
      });
      window.dispatchEvent(new Event("crm-refresh"));
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setNotice("");
    try {
      await crm("equipment/confirm", "POST", {
        customerId: customer.id,
        propertyId,
        photoId: draft.photoId,
        systemId: systemId || undefined,
        confirmed,
        equipment: {
          ...form,
          manufactureYear:
            form.manufactureYear === "" ? null : Number(form.manufactureYear),
        },
      });
      setNotice("Equipment saved to the customer profile.");
      setDraft(null);
      setImage("");
      setConfirmed(false);
      window.dispatchEvent(new Event("crm-refresh"));
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Scan Equipment Nameplate
      </Button>
      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Equipment nameplate</DialogTitle>
            <DialogDescription>
              Capture just the label in good light. Selecting a photo sends it
              to OpenAI GPT-4.1 mini and saves a successful scan as a customer
              photo. Check each field before saving equipment.
            </DialogDescription>
          </DialogHeader>
          <div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm">
              Take a photo
              <Input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void analyze(file);
                }}
              />
            </label>
            <label className="text-sm">
              Upload a photo
              <Input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void analyze(file);
                }}
              />
            </label>
          </div>
          {busy && (
            <p role="status">
              {draft
                ? "Saving confirmed equipment…"
                : "Reading nameplate with GPT-4.1 mini…"}
            </p>
          )}
          {notice && (
            <p role="status" className="rounded border p-3 text-sm">
              {notice}
            </p>
          )}
          {image && (
            <img
              src={image}
              alt="Equipment nameplate to review"
              className="max-h-60 mx-auto object-contain"
            />
          )}
          {draft && (
            <>
              <section className="rounded-xl border bg-muted/40 p-3 space-y-2">
                <h3 className="font-semibold text-sm">
                  Equipment details to save
                </h3>
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {equipmentSummary(preview).map(({ label, value }) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className="text-sm font-semibold [overflow-wrap:anywhere]">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
                {!preview.efficiency && (
                  <p className="text-xs">
                    Rating unavailable. Verify{" "}
                    {isFurnace
                      ? "AFUE in the furnace specifications"
                      : "the efficiency rating for the matched system"}{" "}
                    before entering it manually.
                  </p>
                )}
              </section>
              {changedSerial && (
                <p
                  role="alert"
                  className="text-sm font-medium text-destructive"
                >
                  Serial differs from {existing?.serial}. Check the selected
                  unit before updating it.
                </p>
              )}
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="text-sm">
                  Property
                  <select
                    className="block w-full rounded border p-2 bg-background"
                    value={propertyId}
                    onChange={(e) => {
                      setPropertyId(e.target.value);
                      setSystemId("");
                      setConfirmed(false);
                    }}
                  >
                    <option value="">Choose property</option>
                    {customer.properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.address}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm">
                  Save as
                  <select
                    className="block w-full rounded border p-2 bg-background"
                    value={systemId}
                    onChange={(e) => {
                      setSystemId(e.target.value);
                      setConfirmed(false);
                    }}
                  >
                    <option value="">New equipment</option>
                    {customer.properties
                      .find((p) => p.id === propertyId)
                      ?.systems?.map((s) => (
                        <option key={s.id} value={s.id}>
                          Update {s.brand} {s.type} {s.model}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="text-sm">
                  Equipment type
                  <select
                    className="block w-full rounded border p-2 bg-background"
                    value={form.type}
                    onChange={(e) => {
                      setForm({ ...form, type: e.target.value });
                      setConfirmed(false);
                    }}
                  >
                    <option value="">Choose type</option>
                    {[
                      "AC",
                      "Coil",
                      "Furnace",
                      "Air Handler",
                      "Heat Pump",
                      "Mini-Split",
                      "Package Unit",
                    ].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                  <span className="text-xs text-muted-foreground">
                    {draft.analysis.fields.equipmentType.confidence} confidence
                    · {draft.analysis.fields.equipmentType.evidence}
                  </span>
                </label>
                {Object.entries(labels).map(([key, label]) => {
                  const reading = draft.analysis.fields[fieldMap[key] || key];
                  return (
                    <label key={key} className="text-sm">
                      {key === "capacity"
                        ? isFurnace
                          ? "Furnace input / output (BTU/h)"
                          : "Capacity (tons or BTU/h)"
                        : key === "efficiency"
                          ? isFurnace
                            ? "Efficiency (% AFUE)"
                            : "Efficiency (SEER / SEER2 / EER)"
                          : label}
                      <Input
                        placeholder={
                          key === "notes"
                            ? "Optional"
                            : existing && preview[key as keyof typeof preview]
                              ? "Keep saved value"
                              : "Enter if verified"
                        }
                        value={form[key]}
                        onChange={(e) => {
                          setForm({ ...form, [key]: e.target.value });
                          setConfirmed(false);
                        }}
                      />
                      {reading && (
                        <span className="text-xs text-muted-foreground">
                          {reading.confidence} confidence · {reading.evidence}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                Leave unknown values blank. When updating a unit, blank fields
                keep the saved values. Scan notes are appended. Review any
                readings marked as inferred.
              </p>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                I reviewed the photo and corrected these details. Save them to
                this customer's equipment record.
              </label>
              <Button
                disabled={busy || !confirmed || !propertyId || !form.type}
                onClick={save}
              >
                Confirm & Save Equipment
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
