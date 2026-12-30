import type { EquipmentCategory, PricebookItem } from '../data/pricebook';
import { needsCatalogPrice, type CatalogMetadata } from '../../../shared/pricebook-catalog';
import { formatHomeownerEquipment } from '../../../shared/homeowner-equipment';
import { blowerTons } from './quote-equipment-size';

export type QuoteSupplier = 'Kearney' | 'Baker';
export interface SupplierRow {
  id: string; item_type: string; category: string; brand: string | null; model: string | null;
  sku?: string | null; name: string; active: boolean; unit: string; cost_cents: number;
  metadata?: CatalogMetadata | null;
}
const types = new Map<string, EquipmentCategory>([
  ['Air Conditioners', 'Condenser'], ['Heat Pumps', 'Heat Pump'], ['Air Handlers', 'Air Handler'],
  ['Gas Furnaces', 'Furnace'], ['Evaporator Coils', 'Evaporator Coil'], ['Electric Heat Kits', 'Heat Strip'],
]);
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

// Read the authenticated Price Book. Keep a small snapshot of the chosen rows only.
// A quote starts with supplier cost. Installed pricing already adds purchase tax and margin.
export function bakerEquipment(row: SupplierRow): PricebookItem | undefined {
  const meta = row.metadata ?? {};
  const category = types.get((meta.subcategory || '').split(' – ')[0]);
  if (!category || !row.id || !row.model?.trim() || row.item_type !== 'equipment' ||
      row.category !== 'Grandaire Equipment' || row.brand !== 'Grandaire' || meta.supplier !== 'Baker' ||
      !row.active || meta.catalog_archived || row.unit !== 'each' || needsCatalogPrice({metadata:meta}) ||
      !Number.isSafeInteger(row.cost_cents) || row.cost_cents <= 0) return;
  const model = row.model.trim();
  const inputBtuh = positive(meta.input_btuh), kw = positive(meta.kw);
  const afue = positive(meta.afue_percent);
  const tier = afue ? afue + '% AFUE' : typeof meta.tier === 'string' ? meta.tier : undefined;
  const dimensions = meta.dimensions_wdh;
  const cabinetWidth = Array.isArray(dimensions) && typeof dimensions[0] === 'string' ? dimensions[0] : undefined;
  const heatKitFit = category === 'Heat Strip' && meta.source_description?.startsWith('WBHL')
    ? meta.source_description.replace(/Ton-/, 'ton -') : undefined;
  return {
    id: row.id, brand: 'Grandaire', category, model, cost: row.cost_cents / 100,
    description: [row.name.replace(' – ' + model, ''),heatKitFit].filter(Boolean).join(' · '), tonnage: positive(meta.tonnage),
    tier, kw, inputBtuh, cabinetWidth, supplierSku: row.sku || undefined,
    reviewNote: meta.source_notes?.filter(note => !/supplied no price/i.test(note)).join(' ') || undefined,
  };
}

export function equipmentLabel(item: PricebookItem) {
  const width = item.cabinetWidth && ['Furnace','Evaporator Coil','Air Handler'].includes(item.category)
    ? item.cabinetWidth + '" wide' : '';
  const style = item.description.match(/\b(Power-V|Cased|Two-Stage|Single-Stage|Apartment)\b/i)?.[0];
  const heatKitFit = item.category === 'Heat Strip' ? item.description.match(/WBHL.*/)?.[0] : undefined;
  const blower = blowerTons(item);
  const details = [blower && blower + '-ton blower', formatHomeownerEquipment(item), width, style, heatKitFit, item.model].filter(Boolean);
  return details.join(' · ');
}
export function equipmentOrder(a: PricebookItem, b: PricebookItem) {
  return (a.tonnage ?? a.inputBtuh ?? a.kw ?? 0) - (b.tonnage ?? b.inputBtuh ?? b.kw ?? 0)
    || (a.cabinetWidth ?? '').localeCompare(b.cabinetWidth ?? '', 'en', {numeric:true})
    || a.model.localeCompare(b.model, 'en', {numeric:true});
}

export function ensureSupplier(items: PricebookItem[], supplier?: QuoteSupplier) {
  const baker = supplier === 'Baker' || (!supplier && items.some(item => item.brand === 'Grandaire'));
  if (items.some(item => (item.brand === 'Grandaire') !== baker))
    throw new Error('Use a separate option for each equipment supplier.');
  return baker ? 'Baker' : 'Kearney';
}

export function resolveEquipment(
  ids: string[], snapshots: PricebookItem[] = [], catalog: PricebookItem[],
) {
  const selected = ids.map(id => {
    const saved = snapshots.filter(item => item.id === id);
    if (saved.length && (saved[0].brand !== 'Grandaire' || !saved[0].model?.trim() ||
        !Number.isFinite(saved[0].cost) || saved[0].cost <= 0 || catalog.some(item => item.id === id && item.brand !== 'Grandaire')))
      throw new Error('Check the selected Baker model and cost.');
    const matches = saved.length ? saved : catalog.filter(item => item.id === id);
    if (matches.length !== 1) throw new Error('Selected equipment is missing or duplicated in the pricebook.');
    return matches[0];
  });
  const supplierEquipment = [...new Map(selected.filter(i => i.brand === 'Grandaire').map(i => [i.id, i])).values()];
  return { selected, supplierEquipment: structuredClone(supplierEquipment) };
}
