import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pricebook, type PricebookItem } from '../client/src/data/pricebook';
import { blowerTons, coolingSizes, quoteSizing, selectedCoolingTons } from '../client/src/lib/quote-equipment-size';
import { equipmentLabel } from '../client/src/lib/supplier-equipment';

const furnace = (model: string): PricebookItem => ({
  brand: 'Grandaire', category: 'Furnace', id: model, model, description:'Synthetic gas furnace', cost: 1,
  inputBtuh: 55000, tonnage: 2, tier: '96% AFUE',
});

test('blower codes distinguish furnaces with the same heating input and legacy tonnage', () => {
  for (const item of pricebook.filter(i => i.category === 'Furnace')) {
    const code = item.model.match(/(\d{2})S?MPS1$/)?.[1];
    const nominal = new Map([['10',2.5],['12',3],['16',4],['20',5]]).get(code!);
    assert.ok(nominal, item.model);
    assert.equal(blowerTons(item), nominal, item.model);
    assert.ok(equipmentLabel(item).startsWith(nominal + '-ton blower'), item.model);
  }
  for (const [model, tons] of [
    ['WFER055A036A',3], ['WFER055A042A',3.5], ['WFST055B048A',4], ['WFST055A030A',2.5],
    ['WFSX055C060A',5], ['WFSX120D066A',5],
  ] as const) assert.equal(blowerTons(furnace(model)), tons);
  assert.match(equipmentLabel(furnace('WFER055A036A')), /3-ton blower.*55,000 BTU/);
});

test('round only the selected cooling size and exclude unknown or intermediate blowers', () => {
  const units = ['024','030','036','042','048','054','060'].map(code => furnace('WFER055A' + code + 'A'));
  const unknown = furnace('UNVERIFIED036A');
  assert.equal(blowerTons(unknown), undefined);
  assert.ok(quoteSizing('').matches(unknown));
  assert.deepEqual(coolingSizes(units), []);
  for (const [size, expected] of [[1.5,2],[2,2],[2.5,3],[3,3],[3.5,4],[4,4],[4.5,5],[5,5]]) {
    const {matches} = quoteSizing(String(size));
    assert.deepEqual([...units, unknown].filter(matches).map(blowerTons), [expected]);
    assert.ok(matches({...unknown, category:'Heat Strip'}));
    for (const category of ['Condenser','Heat Pump','Evaporator Coil','Air Handler'] as const) {
      assert.ok(matches({...unknown, category, tonnage:size}));
      if (size !== expected) assert.ok(!matches({...unknown, category, tonnage:expected}));
    }
  }
  assert.deepEqual(pricebook.filter(i => i.category === 'Furnace' && quoteSizing('2').matches(i)), []);
});

test('saved outdoor selection drives the blower until another cooling size is specified', () => {
  const coil = {...furnace('Coil'), category:'Evaporator Coil' as const, tonnage:3.5};
  const ac = {...coil, category:'Condenser' as const, tonnage:2.5};
  const hp = {...coil, category:'Heat Pump' as const, tonnage:5};
  const gas = furnace('WFER055A036A');
  assert.equal(selectedCoolingTons([gas, undefined]), undefined);
  assert.equal(selectedCoolingTons([coil, gas]), 3.5);
  assert.equal(selectedCoolingTons([ac, hp, coil]), 5);
  const inferred = selectedCoolingTons([ac, coil, gas]);
  assert.equal(inferred, 2.5);
  assert.ok(quoteSizing('', inferred).matches(gas));
  assert.ok(!quoteSizing('3.5', inferred).matches(gas));
  assert.ok(quoteSizing('3.5', inferred).matches(coil));
});
