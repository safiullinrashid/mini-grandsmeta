'use strict';

const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright-core');
const XLSX = require('../sheetjs-0.20.2.min.js');
const catalog = require('../data/works.json');
const meta = require('../data/meta.json');

const origin = 'http://mini-grandsmeta.test';
const files = [
  'index.html', 'style.css', 'calc.js', 'script.js', 'data-embedded.js', 'sheetjs-0.20.2.min.js',
  'data/meta.json', 'data/works.json'
];
const estimateRows = '#estimate-body tr[data-row-id]';
const defaultTotal = 2813890.68;
let browser;

before(async () => {
  browser = await chromium.launch({ channel: process.env.MGS_BROWSER_CHANNEL || undefined });
});

after(async () => {
  await browser?.close();
});

async function openEstimate(t, overrides = {}) {
  const context = await browser.newContext();
  t.after(() => context.close());
  await context.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    if (path in overrides) return route.fulfill({ json: overrides[path] });
    if (!files.includes(path)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: resolve(__dirname, '..', path) });
  });
  const errors = [];
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(origin);
  return page;
}

function estimateRow(page, code) {
  return page.locator(estimateRows).filter({ has: page.locator('td.col-code').getByText(code, { exact: true }) });
}

async function change(page, selector, value) {
  const input = page.locator(selector);
  await input.fill(String(value));
  await input.press('Tab');
}

async function total(page) {
  const formatted = await page.locator('#tot-cost').textContent();
  return Number(formatted.replace(/[\s₽]/g, '').replace(',', '.'));
}

async function download(page, selector) {
  const task = page.waitForEvent('download');
  await page.locator(selector).click();
  const file = await task;
  return { name: file.suggestedFilename(), contents: await readFile(await file.path()) };
}

async function upload(page, selector, contents) {
  await page.locator(selector).setInputFiles({
    name: 'project.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(contents))
  });
}

test('первое открытие, разделы, источники и инструкция', async t => {
  const page = await openEstimate(t);
  assert.equal(await page.locator(estimateRows).count(), 42);
  assert.equal(await page.locator('#estimate-body .cat-row').count(), 8);
  assert.equal(await page.locator('#estimate-table thead th').count(), 12);
  assert.doesNotMatch(await page.locator('#estimate-table thead').textContent(), /к оплате/);
  assert.doesNotMatch(await page.locator('#sum-machine-hint').textContent(), /к оплате/);
  assert.equal(await total(page), defaultTotal);
  assert.equal(await page.locator('#tot-nr-row').isVisible(), false);
  assert.equal(await page.locator('#tot-sp-row').isVisible(), false);
  assert.equal(await page.locator('#estimate-source-body tr:has(a)').count(), 41);
  assert.match(await page.locator('#meta-updated').textContent(), /Татарстан.*2026/);
  await page.locator('#btn-directory').click();
  await page.getByText('Как посчитать смету на КНС', { exact: true }).click();
  assert.ok(await page.getByText('Соберите объёмы по чертежам', { exact: false }).isVisible());
});

test('правка цены и объёма, сохранение, перезагрузка, удаление и восстановление сметы', async t => {
  const page = await openEstimate(t);
  const row = estimateRow(page, 'КП-КНС-01');
  await row.locator('.row-edit').click();
  await page.locator('#row-volume').fill('3');
  await page.locator('#row-quote').fill('200000');
  await page.locator('#btn-row-save').click();
  assert.equal(await total(page), 3018072);
  assert.match(await row.textContent(), /Цена изменена вручную/);
  await page.reload();
  assert.equal(await total(page), 3018072);

  page.once('dialog', dialog => dialog.accept());
  await row.locator('.row-del').click();
  assert.equal(await page.locator(estimateRows).count(), 41);
  assert.equal(await total(page), 2418072);
  page.once('dialog', dialog => dialog.accept());
  const backup = await download(page, '#btn-example');
  assert.equal(JSON.parse(backup.contents).rows.length, 41);
  assert.equal(await total(page), defaultTotal);
});

test('поиск, добавление из каталога и проверка отрицательного объёма', async t => {
  const page = await openEstimate(t);
  await page.locator('#btn-add-work').click();
  await page.locator('#add-search').fill('УЧ-КНС-26');
  const button = page.locator('#add-body .add-work');
  assert.equal(await button.count(), 1);
  await page.locator('#add-volume').fill('-1');
  await button.click();
  assert.equal(await page.locator(estimateRows).count(), 42);
  assert.ok(await page.locator('#modal-add.modal-open').isVisible());
  await page.locator('#add-volume').fill('10');
  page.once('dialog', dialog => dialog.dismiss());
  await button.click();
  assert.ok(await page.locator('#modal-add.modal-open').isVisible());
  page.once('dialog', dialog => dialog.accept('1400'));
  await button.click();
  assert.equal(await page.locator(estimateRows).count(), 43);
  assert.equal(await total(page), 2827890.68);

  await page.locator('#btn-directory').click();
  await page.locator('#dir-search').fill('01-01-018-02');
  await page.locator('#dir-volume').fill('10');
  await page.locator('#dir-body [data-work-id="01-01-018-02"]').click();
  assert.equal(await page.locator(estimateRows).count(), 44);
  assert.ok(await total(page) > 2827890.68);
});

test('уплотнение по геометрии, переопределение ресурса и срок в двух режимах', async t => {
  const page = await openEstimate(t);
  const compact = estimateRow(page, 'ГЭСН 01-02-001-02');
  await compact.locator('.row-edit').click();
  await page.locator('#row-by-geometry').check();
  await page.locator('#row-area').fill('200');
  await page.locator('#row-thickness').fill('25');
  assert.match(await page.locator('#row-thickness-note').textContent(), /30 см/);
  await page.locator('#btn-row-save').click();
  assert.equal(await compact.locator('[data-field="volume"]').inputValue(), '50');
  assert.equal(await total(page), 2813712.59);
  const concrete = estimateRow(page, 'ГЭСН 06-01-001-01');
  await concrete.locator('.row-edit').click();
  await page.getByLabel(/Своя цена за м³.*Тяжёлый бетон/).fill('6000');
  await page.locator('#btn-row-save').click();
  assert.equal(await total(page), 2814255.85);
  await change(page, '#sched-people', 10);
  assert.equal(await page.locator('#sched-days').textContent(), '17 раб. дн.');
  await page.getByText('Знаю срок → нужна численность', { exact: true }).click();
  await change(page, '#sched-deadline', 20);
  assert.equal(await page.locator('#sched-required').textContent(), '9 чел.');
  await page.reload();
  assert.equal(await page.locator('#sched-required').textContent(), '9 чел.');
});

test('ставки, техника и коэффициенты сохраняются, отменённые изменения пропадают', async t => {
  const page = await openEstimate(t);
  const initialPayroll = await page.locator('#sum-payroll').textContent();
  await page.locator('#btn-resources').click();
  await page.locator('#rate-worker').fill('-10');
  await page.locator('#btn-save-resources').click();
  assert.ok(await page.locator('#modal-resources.modal-open').isVisible());
  assert.equal(await total(page), defaultTotal);
  await page.locator('#rate-worker').fill('500');
  await page.locator('[data-tab="machines"]').click();
  await page.locator('#btn-add-machine').click();
  await page.locator('#machines-body tr').last().locator('[data-machine-field="name"]').fill('Тестовый кран');
  await page.locator('[data-tab="coeffs"]').click();
  await page.locator('#btn-add-coeff').click();
  const coeff = page.locator('#coeffs-body tr').last();
  await coeff.locator('[data-coeff-field="name"]').fill('Тестовый коэффициент');
  await coeff.locator('[data-coeff-field="value"]').fill('1.50');
  await page.locator('#btn-save-resources').click();
  await page.reload();
  assert.equal(await total(page), defaultTotal);
  assert.notEqual(await page.locator('#sum-payroll').textContent(), initialPayroll);
  await page.locator('#btn-resources').click();
  assert.equal(await page.locator('#rate-worker').inputValue(), '500');
  await page.locator('[data-tab="machines"]').click();
  const savedMachine = page.locator('#machines-body tr').last();
  assert.equal(await savedMachine.locator('[data-machine-field="name"]').inputValue(), 'Тестовый кран');
  await savedMachine.locator('.machine-del').click();
  await page.locator('[data-tab="coeffs"]').click();
  assert.equal(await page.locator('#coeffs-body tr').last().locator('[data-coeff-field="value"]').inputValue(), '1.5');
  await page.keyboard.press('Escape');
  await page.locator('#btn-resources').click();
  assert.equal(await page.locator('#machines-body tr').last().locator('[data-machine-field="name"]').inputValue(), 'Тестовый кран');
});

test('Excel, CSV, печать, сохранение и загрузка проекта, отклонение неверной цены в JSON', async t => {
  const page = await openEstimate(t);
  const xlsx = await download(page, '#btn-export-xlsx');
  assert.equal(xlsx.name, 'smeta-kns.xlsx');
  const workbook = XLSX.read(xlsx.contents, { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, ['Смета', 'Зарплаты', 'Справочник', 'Ресурсы', 'Основания расчёта']);
  const sheetsRows = sheet => XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { header: 1 });
  const estimate = sheetsRows('Смета');
  assert.deepEqual(estimate.find(row => row[0] === '№').slice(-3), ['Маш.-ч', 'Стоимость, ₽', 'Плановый ФОТ, ₽']);
  assert.equal(estimate.find(row => row[0] === 'ИТОГО по смете')[1].toFixed(2), '2813890.68');
  assert.ok(!estimate.some(row => ['Накладные расходы (НР)', 'Сметная прибыль (СП)'].includes(row[0])));
  const sources = sheetsRows('Основания расчёта');
  assert.equal(sources.length, 44);
  assert.match(sources.find(row => row[1] === 'КП-КНС-03')[7], /akc-pro\.ru[^\n]*\n[^\n]*ekfgroup\.com/);

  const csv = await download(page, '#btn-export-csv');
  assert.equal(csv.name, 'smeta-kns.csv');
  assert.match(csv.contents.toString(), /ИТОГО по смете;2813890\.68/);
  assert.doesNotMatch(csv.contents.toString(), /Маш\.-ч к оплате/);
  assert.doesNotMatch(csv.contents.toString(), /^(Накладные расходы \(НР\)|Сметная прибыль \(СП\));/m);
  assert.match(csv.contents.toString(), /https:\/\/kazan\.rodlex\.ru/);

  await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
  await page.locator('#btn-print').click();
  assert.equal(await page.locator('body').getAttribute('data-printed'), 'yes');

  const json = await download(page, '#btn-save-json');
  const saved = JSON.parse(json.contents);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#btn-clear').click();
  assert.equal(await page.locator(estimateRows).count(), 0);
  await upload(page, '#load-json-file', saved);
  await page.waitForFunction(() => document.querySelectorAll('#estimate-body tr[data-row-id]').length === 42);
  assert.equal(await total(page), defaultTotal);

  saved.rows.find(row => row.workId === 'КП-КНС-01').quotePrice = -300;
  const error = new Promise(resolve => page.once('dialog', dialog => {
    resolve(dialog.message());
    return dialog.dismiss();
  }));
  await upload(page, '#load-json-file', saved);
  assert.match(await error, /положительные цены/);
  assert.equal(await total(page), defaultTotal);
});

test('расценка ФЕР меняет сумму и сохраняется, ГЭСН и прайсы редактируются отдельно', async t => {
  const page = await openEstimate(t);
  await page.locator('#btn-add-work').click();
  await page.locator('#add-search').fill('01-01-018-02');
  await page.locator('#add-volume').fill('1000');
  await page.locator('#add-body [data-work-id="01-01-018-02"]').click();
  const before = await total(page);

  await page.locator('#btn-resources').click();
  await page.locator('[data-tab="prices"]').click();
  const search = page.locator('#prices-search');
  for (const code of ['ГЭСН 01-01-018-02', 'КП-КНС-01']) {
    await search.fill(code);
    assert.ok(await page.locator('#prices-empty').isVisible());
    assert.equal(await page.locator('#prices-body tr').count(), 0);
  }
  await search.fill('01-01-018-02');
  const machine = '#prices-body [data-work-field="machinePay"]';
  await change(page, machine, '2503.86');
  assert.match(await page.locator('#prices-body tr td').nth(3).textContent(), /503,86/);
  await page.locator('#btn-save-resources').click();
  assert.equal((await total(page) - before).toFixed(2), '161.00');
  await page.reload();
  assert.equal((await total(page) - before).toFixed(2), '161.00');
  await page.locator('#btn-resources').click();
  await page.locator('[data-tab="prices"]').click();
  await search.fill('01-01-018-02');
  assert.equal(await page.locator(machine).inputValue(), '2503.86');
});

test('начисленные НР и СП отображаются, нулевое начисление скрывается отдельно', async t => {
  const page = await openEstimate(t);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#btn-clear').click();
  await page.locator('#btn-empty-add').click();
  await page.locator('#add-search').fill('01-01-018-02');
  await page.locator('#add-volume').fill('100');
  await page.locator('#add-body [data-work-id="01-01-018-02"]').click();
  assert.ok(await page.locator('#tot-nr-row').isVisible());
  assert.ok(await page.locator('#tot-sp-row').isVisible());

  await page.locator('#btn-resources').click();
  await page.locator('#rate-nr').fill('0');
  await page.locator('#btn-save-resources').click();
  assert.equal(await page.locator('#tot-nr-row').isVisible(), false);
  assert.ok(await page.locator('#tot-sp-row').isVisible());
  assert.match(await page.locator('#sum-cost-hint').textContent(), /· СП /);
  assert.doesNotMatch(await page.locator('#sum-cost-hint').textContent(), /· НР /);
  const { contents } = await download(page, '#btn-export-csv');
  assert.match(contents.toString(), /^Сметная прибыль \(СП\);[1-9]/m);
  assert.doesNotMatch(contents.toString(), /^Накладные расходы \(НР\);/m);
});

test('уведомление о новой версии и применение каталога с сохранением сметы', async t => {
  const nextMeta = { ...meta, revision: meta.revision + 1 };
  const page = await openEstimate(t, { 'data/meta.json': nextMeta, 'data/works.json': catalog });
  await page.waitForFunction(() => document.getElementById('btn-refresh').textContent === 'Новые данные доступны');
  await page.locator('#btn-refresh').click();
  page.once('dialog', dialog => dialog.accept());
  const backup = await download(page, '#btn-fetch-data');
  assert.equal(JSON.parse(backup.contents).meta.revision, meta.revision);
  await page.waitForFunction(() => document.querySelector('#data-message').textContent.startsWith('Данные обновлены'));
  assert.equal(await total(page), defaultTotal);
  await page.keyboard.press('Escape');
  await page.reload();
  assert.equal(await page.locator('#btn-refresh').textContent(), '↻ Обновить данные');
});

test('ошибка обновления и импорт каталога из файла', async t => {
  const page = await openEstimate(t, { 'data/works.json': [] });
  await page.locator('#btn-refresh').click();
  await page.locator('#btn-fetch-data').click();
  await page.waitForFunction(() => document.getElementById('data-message').textContent.startsWith('Не удалось обновить'));
  assert.equal(await total(page), defaultTotal);

  const updatedMeta = { ...meta, revision: meta.revision + 1 };
  await upload(page, '#import-file', { works: catalog, meta: updatedMeta });
  await page.waitForFunction(() => document.getElementById('data-message').textContent === 'Импорт выполнен.');
  assert.equal(await page.locator(estimateRows).count(), 42);
  assert.equal(await total(page), defaultTotal);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('mgs_v3_meta')).revision), updatedMeta.revision);
});
