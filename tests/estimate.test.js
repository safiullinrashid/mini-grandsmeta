'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const MGS = require('../calc.js');
const works = require('../data/works.json');
const rates = require('../data/rates.json');
const coefficients = require('../data/coefficients.json');
const { example, resourcePriceBook } = require('../data/meta.json');

const compute = (rows = example.rows, settings = rates, book = resourcePriceBook) =>
  MGS.computeTotals(works, rows, settings, coefficients, book);
const cents = amount => Math.round(amount * 100);

test('типовая КНС: все 42 строки, восемь разделов и независимый пересчёт', () => {
  const result = compute();
  assert.equal(result.rows.length, 42);
  assert.equal(Object.keys(result.byCategory).length, 8);
  assert.equal(result.rows.filter(item => item.work.priceMode === 'resource').length, 7);
  assert.equal(result.rows.filter(item => item.row.priceSources?.length).length, 34);

  let expected = 0;
  let displayedRows = 0;
  for (const { row, work, calc } of result.rows) {
    assert.equal(calc.incomplete, false, work.code);
    let price = row.volume * row.quotePrice;
    if (work.priceMode === 'resource') {
      price = 0;
      for (const [, , consumption, code] of work.resources) {
        const publication = resourcePriceBook.entries[code];
        const unitPrice = publication.current ?? cents(publication.base * publication.index) / 100;
        price += consumption * row.volume * unitPrice / work.divisor;
      }
    }
    assert.equal(cents(calc.total), cents(price), work.code);
    expected += price;
    displayedRows += cents(price);
  }

  assert.equal(cents(result.cost), cents(expected));
  assert.equal(cents(result.cost), displayedRows);
  assert.equal(cents(result.cost), 281389068);
  assert.equal(Object.values(result.byCategory).reduce((sum, group) => sum + cents(group.cost), 0), cents(result.cost));
});

test('рыночная строка меняется на объём × цену, ФОТ и настройки ФЕР в итог КНС не входят', () => {
  const before = compute();
  const updatedRows = example.rows.map(row => row.workId === 'КП-КНС-01'
    ? { ...row, volume: 3, quotePrice: 200000 }
    : row);
  const updated = compute(updatedRows, {
    ...rates,
    workerRate: 900,
    nrPercent: 50,
    spPercent: 35,
    useRentalInTotal: true,
    indices: { labor: 100, machines: 100, materials: 100 }
  });
  assert.equal(cents(updated.cost - before.cost), cents(600000 - 395818.68));
  assert.equal(updated.nr, 0);
  assert.equal(updated.sp, 0);
  assert.equal(cents(updated.workerPay), cents(before.workerPay * 2));
});

test('в ГЭСН делитель и коэффициент применяются к расходу, ручная цена заменяет один ресурс', () => {
  const work = MGS.findWork(works, 'ГЭСН 06-01-001-01');
  const row = { volume: 4.8, customCoeff: '1.25' };
  const expectedConcrete = 4.8 / 100 * 1.25 * 102;
  const before = MGS.computeRow(work, row, rates, coefficients, rates.machines, resourcePriceBook);
  row.resourcePrices = [null, null, null, null, null, null, 6000];
  const after = MGS.computeRow(work, row, rates, coefficients, rates.machines, resourcePriceBook);
  const concrete = after.resourceLines.find(line => line.code === '04.1.02.05-0114');
  assert.equal(concrete.quantity, expectedConcrete);
  assert.equal(concrete.method, 'Ручной ввод');
  assert.equal(cents(after.total - before.total), cents(expectedConcrete * (6000 - 5889.04)));
  assert.equal(after.incomplete, false);
  assert.equal(compute([{ ...row, workId: work.id }], rates, { entries: {} }).rows[0].calc.incomplete, true);
});

test('расчёт объёма по толщине и два дополнительных прохода катка', () => {
  const first = MGS.findWork(works, 'ГЭСН 01-02-001-02');
  const followup = MGS.findWork(works, 'ГЭСН 01-02-001-08');
  const computePass = (work, row) => MGS.computeRow(work, row, rates, coefficients, rates.machines, resourcePriceBook);
  const firstPass = computePass(first, { volumeMode: 'geometry', area: 200, thicknessCm: 30 });
  const followupPasses = computePass(followup, { volume: 2 * firstPass.vol });
  assert.equal(firstPass.vol, 60);
  assert.equal(firstPass.qty, 0.06);
  assert.equal(followupPasses.vol, 120);
  assert.equal(cents(firstPass.total), 106858);
  assert.equal(cents(followupPasses.total), 23753);
});
