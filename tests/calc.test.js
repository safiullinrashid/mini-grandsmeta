'use strict';

/* Проверка расчётов: node tests/calc.test.js */

const fs = require('fs');
const path = require('path');
const MGS = require('../calc.js');

const root = path.join(__dirname, '..');
const works = JSON.parse(fs.readFileSync(path.join(root, 'data', 'works.json'), 'utf8'));
const rates = JSON.parse(fs.readFileSync(path.join(root, 'data', 'rates.json'), 'utf8'));
const coeffs = JSON.parse(fs.readFileSync(path.join(root, 'data', 'coefficients.json'), 'utf8'));
const meta = JSON.parse(fs.readFileSync(path.join(root, 'data', 'meta.json'), 'utf8'));
const priceBook = meta.resourcePriceBook;

let fails = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log('OK   ' + name);
  } else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' — ' + detail));
  }
}

function close(a, b, eps) {
  return Math.abs(a - b) <= (eps == null ? 1e-6 : eps);
}

check('справочник содержит работы с уникальными идентификаторами',
  works.length > 0 && new Set(works.map(function (w) { return w.id; })).size === works.length, works.length);
check('в справочнике есть земляные работы', works.some(function (w) { return w.category === MGS.CATEGORY_ORDER[0]; }));

const excavator = MGS.findWork(works, '01-01-018-02');
const excavatorSmall = MGS.computeRow(excavator, { volume: 10 }, rates, coeffs, rates.machines);
check('механизированная работа: чел.-ч = 0', excavatorSmall.laborHours === 0, excavatorSmall.laborHours);
check('маш.-ч на единицу = оплата машиниста / 11', close(MGS.machineHoursPerUnit(excavator, {}, rates), 614.25 / 11), MGS.machineHoursPerUnit(excavator, {}, rates));
check('объём 10 м³ даёт маш.-ч меньше 4', excavatorSmall.machineHours < 4, excavatorSmall.machineHours);
check('аренда: минимум 4 маш.-ч', excavatorSmall.billedMachineHours === 4, excavatorSmall.billedMachineHours);
check('аренда = 4 × 2800', excavatorSmall.rentalCost === 11200, excavatorSmall.rentalCost);
check('маш.-ч растут от объёма, а не равны м³', close(MGS.computeRow(excavator, { volume: 1000 }, rates, coeffs, rates.machines).machineHours, excavatorSmall.machineHours * 100), '');

const concrete = MGS.findWork(works, '06-01-001-01');
const c = MGS.computeRow(concrete, { volume: 8 }, rates, coeffs, rates.machines);
check('чел.-ч = 0,08 × 135', close(c.laborHours, 10.8), c.laborHours);
check('зарплата рабочего = чел.-ч × 450', close(c.workerPay, 4860), c.workerPay);
check('зарплата машиниста по ставке бетононасоса', close(c.machinistPayroll, c.machineHours * 800), c.machinistPayroll);
check('общая ставка машиниста без назначенной техники',
  close(MGS.computeRow(concrete, { volume: 8 }, rates, coeffs, []).machinistPayroll, c.machineHours * 700));
check('при нулевом объёме аренды нет', MGS.computeRow(excavator, { volume: 0 }, rates, coeffs, rates.machines).rentalCost === 0);
check('нулевой минимум аренды учитывается', close(MGS.computeRow(excavator, { volume: 10 },
  { ...rates, minMachineHours: 0 }, coeffs, rates.machines).billedMachineHours, excavatorSmall.machineHours));
const roller = MGS.findWork(works, '01-02-001-02');
const seamWork = MGS.findWork(works, 'ГЭСН 06-03-022-01');
const seam = MGS.computeRow(seamWork,
  { volume: 50, resourcePrices: seamWork.resources.map(() => 100) }, rates, coeffs, rates.machines);
check('ГЭСН для шва: нормы на 100 м, цена по расходу ресурсов',
  close(seam.laborHours, 8.595) && close(seam.machineHours, 0.69)
  && close(seam.machinistPayroll, 28) && close(seam.total, 12120.65) && !seam.incomplete);
check('отсутствие цен ресурсов помечает итог как предварительный',
  MGS.computeRow(seamWork, { volume: 50 }, rates, coeffs, rates.machines).incomplete);
check('текущая цена приоритетна, при отсутствии применяется базисная цена с индексом',
  MGS.resolveResourcePrice({ current: 200, base: 100, index: 1.7 }).price === 200
  && MGS.resolveResourcePrice(priceBook.entries['01.7.06.02-0012']).price === 457.99
  && MGS.resolveResourcePrice({ base: 100 }).price === null);
const modern = works.filter(function (w) { return w.priceMode === 'resource'; });
check('все ресурсные нормы обеспечены ценами Татарстана',
  modern.length >= 8 && modern.every(function (w) {
    return !MGS.computeRow(w, { volume: w.divisor }, rates, coeffs, rates.machines, priceBook).incomplete;
  }));
const example = MGS.computeTotals(works, meta.example.rows, rates, coeffs, priceBook);
check('учебная смета содержит все восемь этапов и каждую позицию можно посчитать',
  example.rows.length === meta.example.rows.length && Object.keys(example.byCategory).length === 8 &&
  example.rows.every(function ({ row, work, calc }) {
    return row.volume > 0 && Boolean(row.volumeBasis) && calc.total > 0 && !calc.incomplete &&
      (work.priceMode === 'resource' ? Boolean(work.source) : row.quotePrice > 0 && Boolean(row.priceBasis));
  }));
const regional = MGS.computeRow(seamWork, { volume: 24, resourcePrices: [null, 400] },
  rates, coeffs, rates.machines, priceBook);
check('ручная цена меняет только выбранный ресурс, пустое поле возвращает цену ФГИС ЦС',
  regional.resourceLines[0].price === 305.68 && regional.resourceLines[1].price === 400 &&
  regional.resourceLines[1].method === 'Ручной ввод' &&
  close(regional.total - MGS.computeRow(seamWork, { volume: 24 }, rates, coeffs, rates.machines, priceBook).total,
    (400 - 375.79) * 16.89 * 24 / 100));
const regionalCompaction = MGS.computeRow(MGS.findWork(works, 'ГЭСН 01-02-001-02'),
  { volumeMode: 'geometry', area: 200, thicknessCm: 30 }, rates, coeffs, rates.machines, priceBook);
check('уплотнение по ФСНБ-2022 поддерживает расчёт объёма по геометрии',
  regionalCompaction.vol === 60 && close(regionalCompaction.direct, 1068.579864));
const quote = MGS.computeRow(MGS.findWork(works, 'КП-КНС-01'), { volume: 2, quotePrice: 12500 }, rates, coeffs, rates.machines);
check('КП считается по введённой цене без индексов, НР и СП', quote.total === 25000 && quote.nr === 0 && quote.sp === 0);
const geometry = MGS.computeRow(roller, { volume: 120, volumeMode: 'geometry', area: 200, thicknessCm: 25 }, rates, coeffs, rates.machines);
check('объём слоя = площадь × толщина в метрах', geometry.vol === 50 && geometry.qty === 0.05);
check('прораб = 15 % от ФОТ', close(c.foremanPay, (c.workerPay + c.machinistPayroll) * 0.15), c.foremanPay);
check('взносы = 30,2 % от ФОТ', close(c.insurance, c.payroll * 0.302), c.insurance);
check('прямые затраты с индексами 45/14/9', close(c.direct, 1053 * 0.08 * 45 + 1566.06 * 0.08 * 14 + 909.27 * 0.08 * 9), c.direct);
check('НР = 10 % прямых', close(c.nr, c.direct * 0.1), c.nr);
check('СП = 5 % прямых', close(c.sp, c.direct * 0.05), c.sp);
check('итого = прямые + НР + СП', close(c.total, c.direct + c.nr + c.sp), c.total);

check('коэффициент из справочника', MGS.resolveCoeff({ coeffId: 'kns2' }, coeffs) === 1.2);
check('свой коэффициент перекрывает справочник', MGS.resolveCoeff({ coeffId: 'kns2', customCoeff: '1.5' }, coeffs) === 1.5);
check('ручная норма перекрывает ФЕР', close(MGS.computeRow(concrete, { volume: 8, manualNorm: '100' }, rates, coeffs, rates.machines).laborHours, 8), '');
check('ручные маш.-ч перекрывают расчёт', close(MGS.computeRow(concrete, { volume: 8, manualMachineNorm: '2' }, rates, coeffs, rates.machines).machineHours, 0.16), '');

const byPeople = MGS.computeSchedule(160, { mode: 'people', people: 8, shift: 8, deadline: 30 });
check('срок = 160 / (8 × 8) = 3 дня', byPeople.days === 3, byPeople.days);
const byDeadline = MGS.computeSchedule(160, { mode: 'deadline', people: 8, shift: 8, deadline: 5 });
check('численность = 160 / (5 × 8) = 4 чел.', byDeadline.people === 4, byDeadline.people);

if (fails) {
  console.log('\nFAILED: ' + fails);
  process.exit(1);
}
console.log('\nALL TESTS PASSED');
