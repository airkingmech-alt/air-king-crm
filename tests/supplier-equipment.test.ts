import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bakerEquipment, equipmentLabel, type SupplierRow } from '../client/src/lib/supplier-equipment';
import { buildManualQuoteOption, type ManualQuoteOptionInput } from '../client/src/lib/manual-quote-options';
import { buildQuoteDraft, calculateQuotePricing } from '../client/src/lib/quote-pricing';
import { quoteEditForm, quoteEditChanges, recalculateQuoteOption } from '../client/src/lib/document-editing';
import { getQuoteEquipment } from '../client/src/data/pricebook';
import { publicFields } from '../server/crm/core';

const row: SupplierRow = {
  id:'11111111-1111-4111-8111-111111111111', model:'SYNTHETIC30', brand:'Grandaire', active:true,
  item_type:'equipment', unit:'each', category:'Grandaire Equipment', cost_cents:12345,
  name:'Grandaire demo coil', metadata:{supplier:'Baker', price_status:'priced', tonnage:2.5,
    dimensions_wdh:['17-1/2','20','25'], subcategory:'Evaporator Coils – 2.5 Ton'},
};
const part = bakerEquipment(row)!;
const option:ManualQuoteOptionInput = {tier:'Good',label:'Second option',supplier:'Baker',
  equipmentItems:[row.id], supplierEquipment:[part], laborCost:45, materialsCost:10,
  partsWarranty:false,laborWarranty:false,rebateConfirmed:false};

test('Baker filters by category, active status, usable cost and confirmed unit',()=>{
  assert.equal(part.cost,123.45);
  assert.match(equipmentLabel(part),/2.5-ton Grandaire coil.*17-1\/2.*SYNTHETIC30/);
  for (const change of [{active:false},{cost_cents:0},{cost_cents:NaN},{unit:'box'},{brand:'Champion'},
    {metadata:{...row.metadata, price_status:'missing' as const}},{metadata:{...row.metadata,unit_status:'missing' as const}},
    {metadata:{...row.metadata,supplier:'other'}},{metadata:{...row.metadata,catalog_archived:true}}]) {
    assert.equal(bakerEquipment({...row,...change}),undefined);
  }
  assert.throws(()=>buildManualQuoteOption({...option,equipmentItems:[row.id,'chp-xc336']}),/each equipment supplier/);
  assert.throws(()=>buildManualQuoteOption({...option,rebateConfirmed:true}),/rebate/);
});

test('save, reopen and edit preserve the selected supplier and costs without exposing them to customers',()=>{
  const first={...option,tier:'Value' as const,supplier:'Kearney' as const,supplierEquipment:[],equipmentItems:['chp-xc336'],label:'First option'};
  const draft=buildQuoteDraft({customerId:'sample',customerName:'Demo',jobType:'Changeout',title:'Test',laborDescription:'Install chosen equipment.',equipmentCost:0,
    laborCost:0,materialsCost:0,equipmentItems:[],manualOptions:[first,option]},'Q-SAMPLE','2026-12-29');
  const saved=JSON.parse(JSON.stringify(draft));
  assert.equal(getQuoteEquipment(saved,'Good')[0].cost,123.45);
  assert.equal(getQuoteEquipment(saved,'Value')[0].brand,'Champion');
  const form=quoteEditForm(saved);
  assert.deepEqual(quoteEditChanges(saved,form),{});
  form.options[1].manualLaborText='60';
  const changes=quoteEditChanges(saved,form) as typeof draft;
  assert.deepEqual(changes.options[0],saved.options[0]);
  assert.equal(changes.options[1].customerPrice,calculateQuotePricing(123.45,60,10).customerPrice);
  const view=JSON.stringify(publicFields('quote',{...saved,...changes}));
  assert.match(view,/2.5-ton Grandaire coil/);
  assert.doesNotMatch(view,/supplierEquipment|123\.45|SYNTHETIC30|Baker|Kearney/);
  const changed=recalculateQuoteOption({...form.options[1],supplier:'Kearney'},['chp-xc336'],'0','0');
  assert.equal(changed.supplier,'Kearney');
  assert.equal(changed.supplierEquipment,undefined);
  assert.match(changed.equipmentSummary!,/Champion/);
});
