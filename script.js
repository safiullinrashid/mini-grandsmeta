'use strict';

/* ============================================================
   Мини-ГрандСмета — типовая КНС
   Состояние, сохранение, интерфейс и экспорт.
   Расчёты вынесены в calc.js (window.MGS).
   ============================================================ */

const LS = {
  works: 'mgs_v3_works',
  rates: 'mgs_v3_rates',
  coeffs: 'mgs_v3_coeffs',
  meta: 'mgs_v3_meta',
  rows: 'mgs_v3_rows',
  settings: 'mgs_v3_settings',
  nextId: 'mgs_v3_nextid'
};

const EMB = window.MGS_DATA || { works: [], rates: {}, coefficients: [], meta: {} };
const MGS = window.MGS;

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function num(v) {
  const n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
  return isFinite(n) ? n : 0;
}

function fmt(n, digits) {
  const d = digits == null ? 2 : digits;
  return num(n).toLocaleString('ru-RU', {
    minimumFractionDigits: d,
    maximumFractionDigits: d
  });
}

function money(n, digits) {
  return fmt(n, digits == null ? 0 : digits) + ' ₽';
}

function hasCharge(amount) {
  return Math.abs(amount) >= 0.005;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function lsGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function lsHas(key) {
  try {
    return localStorage.getItem(key) != null;
  } catch (e) {
    return false;
  }
}

function lsSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('Не удалось сохранить', key, e);
  }
}

function prettyUnit(unit) {
  return String(unit == null ? '' : unit)
    .replace(/м\s*2/g, 'м²')
    .replace(/м\s*3/g, 'м³')
    .replace(/\s+/g, ' ')
    .trim();
}

function inputUnit(work) {
  const unit = prettyUnit(work.unit);
  return num(work.divisor) > 1 ? unit.replace(/^\d+\s+/, '') : unit;
}

function defaultSettings() {
  return { mode: 'people', people: 8, shift: 8, deadline: 30 };
}

/* ---------- стартовый набор работ типовой КНС ---------- */


function buildSeedRows() {
  return (EMB.meta?.example?.rows || []).map(function (row, index) {
    return {
      id: index + 1,
      coeffId: '',
      customCoeff: '',
      manualNorm: '',
      manualMachineNorm: '',
      ...row,
      exampleVolume: row.volume,
      examplePrice: row.quotePrice
    };
  });
}

/* ---------- состояние ---------- */

const state = {
  works: lsHas(LS.works) ? lsGet(LS.works, []) : clone(EMB.works || []),
  rates: lsHas(LS.rates) ? lsGet(LS.rates, {}) : clone(EMB.rates || {}),
  coeffs: lsHas(LS.coeffs) ? lsGet(LS.coeffs, []) : clone(EMB.coefficients || []),
  meta: lsHas(LS.meta) ? lsGet(LS.meta, {}) : clone(EMB.meta || {}),
  rows: lsHas(LS.rows) ? lsGet(LS.rows, []) : buildSeedRows(),
  settings: lsHas(LS.settings) ? lsGet(LS.settings, defaultSettings()) : defaultSettings()
};

state.settings = Object.assign(defaultSettings(), state.settings || {});
state.rates = state.rates || {};
state.rates.indices = Object.assign({ labor: 1, machines: 1, materials: 1 }, state.rates.indices || {});

let rowSeq = lsGet(LS.nextId, null);
if (!rowSeq) {
  rowSeq = state.rows.reduce(function (max, r) { return Math.max(max, num(r.id)); }, 0) + 1;
}

let resourceSnapshot = null;
let rowEditId = null;

function persist() {
  lsSet(LS.works, state.works);
  lsSet(LS.rates, state.rates);
  lsSet(LS.coeffs, state.coeffs);
  lsSet(LS.meta, state.meta);
  lsSet(LS.rows, state.rows);
  lsSet(LS.settings, state.settings);
  lsSet(LS.nextId, rowSeq);
}

/* ---------- DOM ---------- */

function el(id) {
  return document.getElementById(id);
}

function showToast(text) {
  const box = el('toast');
  if (!box) return;
  box.textContent = text;
  box.classList.add('toast-visible');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(function () {
    box.classList.remove('toast-visible');
  }, 2600);
}

/* ---------- модальные окна ---------- */

function openModal(id) {
  const modal = el(id);
  if (!modal) return;
  modal.classList.add('modal-open');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-lock');
}

function closeModal(id) {
  const modal = el(id);
  if (!modal) return;
  modal.classList.remove('modal-open');
  modal.setAttribute('aria-hidden', 'true');
  if (!document.querySelector('.modal.modal-open')) {
    document.body.classList.remove('modal-lock');
  }
  if (id === 'modal-resources' && resourceSnapshot) {
    restoreResourceSnapshot();
  }
}

function restoreResourceSnapshot() {
  if (!resourceSnapshot) return;
  state.rates = resourceSnapshot.rates;
  state.works = resourceSnapshot.works;
  state.coeffs = resourceSnapshot.coeffs;
  resourceSnapshot = null;
  renderAll();
}

document.addEventListener('click', function (e) {
  const closer = e.target.closest('[data-close]');
  if (closer) {
    closeModal(closer.getAttribute('data-close'));
    return;
  }
  const backdrop = e.target.closest('.modal-backdrop');
  if (backdrop && backdrop.parentElement) {
    closeModal(backdrop.parentElement.id);
  }
});

document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    const open = document.querySelector('.modal.modal-open');
    if (open) closeModal(open.id);
  }
});

/* ============================================================
   РАСЧЁТ И РЕНДЕР
   ============================================================ */

function currentTotals() {
  return MGS.computeTotals(state.works, state.rows, state.rates, state.coeffs, state.meta.resourcePriceBook);
}

function catalogPrice(work) {
  if (work.priceMode === 'quote') return 'По КП';
  if (work.priceMode !== 'resource') return money(work.basePrice, 2);
  const result = MGS.computeRow(work, { volume: work.divisor }, state.rates, state.coeffs,
    state.rates.machines, state.meta.resourcePriceBook);
  return result.incomplete ? 'Нужны цены' : money(result.direct, 2);
}

function renderAll() {
  const totals = currentTotals();
  renderMeta();
  renderSummary(totals);
  renderRoles(totals);
  renderSchedule(totals);
  renderEstimate(totals);
  renderBreakdown(totals);
  renderEstimateSources(totals);
}

function renderMeta() {
  const node = el('meta-updated');
  if (!node) return;
  const date = state.meta && state.meta.updatedAt ? state.meta.updatedAt : '—';
  node.textContent = state.meta.resourcePriceBook
    ? state.meta.resourcePriceBook.label + ' · данные от ' + formatDate(date)
    : 'данные от ' + formatDate(date);
}

function formatDate(value) {
  if (!value) return '—';
  const parts = String(value).split('-');
  if (parts.length === 3) return parts[2] + '.' + parts[1] + '.' + parts[0];
  return value;
}

function renderSummary(totals) {
  const shift = num(state.settings.shift) || 8;
  const shifts = shift > 0 ? totals.laborHours / shift : 0;

  el('sum-cost').textContent = money(totals.cost);
  el('sum-cost-hint').textContent =
    totals.rows.some(function (item) { return item.calc.incomplete; })
      ? 'Предварительный итог. Заполните недостающие цены ресурсов.'
      : totals.rows.some(function (item) { return item.row.volumeBasis; })
        ? 'Учебный расчёт. Основания объёмов и цен — под сметой.'
        : [
          'Прямые ' + money(totals.direct),
          hasCharge(totals.nr) ? 'НР ' + money(totals.nr, 2) : '',
          hasCharge(totals.sp) ? 'СП ' + money(totals.sp, 2) : ''
        ].filter(Boolean).join(' · ');

  el('sum-payroll').textContent = money(totals.payroll);
  el('sum-labor').textContent = fmt(totals.laborHours, 1) + ' чел.-ч';
  el('sum-labor-hint').textContent = fmt(shifts, 1) + ' смен по ' + fmt(shift, 1) + ' ч';

  el('sum-machine').textContent = fmt(totals.machineHours, 1) + ' маш.-ч';
  el('sum-machine-hint').textContent = 'Аренда ' + money(totals.rental);
}

function renderRoles(totals) {
  const r = state.rates;
  el('role-worker').textContent = money(totals.workerPay);
  el('role-worker-detail').textContent =
    fmt(totals.laborHours, 1) + ' чел.-ч × ' + fmt(r.workerRate, 0) + ' ₽';

  el('role-machinist').textContent = money(totals.machinistPayroll);
  el('role-machinist-detail').textContent =
    fmt(totals.machineHours, 1) + ' маш.-ч по ставкам техники';

  el('role-foreman').textContent = money(totals.foremanPay);
  el('role-foreman-detail').textContent =
    fmt(r.foremanPercent, 1) + ' % от ФОТ рабочих и машинистов';

  el('role-insurance').textContent = money(totals.insurance);
  el('role-insurance-detail').textContent =
    fmt(r.insurancePercent, 1) + ' % от ФОТ';

  el('role-total').textContent = money(totals.payroll + totals.insurance);
}

function renderSchedule(totals) {
  const s = state.settings;
  const shift = num(s.shift) || 8;
  const hours = totals.laborHours;
  const isPeople = s.mode !== 'deadline';

  const peopleInput = el('sched-people');
  const deadlineInput = el('sched-deadline');
  const peopleField = el('field-people');
  const deadlineField = el('field-deadline');

  peopleInput.disabled = !isPeople;
  deadlineInput.disabled = isPeople;
  peopleField.classList.toggle('field-disabled', !isPeople);
  deadlineField.classList.toggle('field-disabled', isPeople);

  peopleInput.value = s.people;
  deadlineInput.value = s.deadline;
  el('sched-shift').value = shift;

  let days = 0;
  let required = 0;
  if (hours > 0) {
    if (isPeople) {
      const people = Math.max(1, Math.round(num(s.people)));
      days = Math.ceil(hours / (people * shift));
      required = people;
    } else {
      const deadline = Math.max(1, Math.round(num(s.deadline)));
      days = deadline;
      required = Math.ceil(hours / (deadline * shift));
    }
  }

  el('sched-result-label').textContent = isPeople ? 'Срок выполнения' : 'Заданный срок';
  el('sched-days').textContent = hours > 0 ? days + ' раб. дн.' : '—';
  el('sched-required').textContent = hours > 0 ? required + ' чел.' : '—';
  el('sched-calendar').textContent = hours > 0 ? Math.ceil(days * 1.4) + ' календ. дн.' : '—';

  const radios = document.querySelectorAll('input[name="sched-mode"]');
  radios.forEach(function (radio) {
    radio.checked = radio.value === s.mode;
  });

  if (hours <= 0) {
    el('sched-note').textContent = 'Добавьте работы с объёмами — трудозатраты появятся автоматически.';
  } else if (isPeople) {
    el('sched-note').textContent =
      'Срок = ' + fmt(hours, 1) + ' чел.-ч ÷ (' + required + ' чел. × ' + fmt(shift, 1) +
      ' ч) = ' + days + ' раб. дн. Календарный срок учитывает выходные (× 1,4).';
  } else {
    el('sched-note').textContent =
      'Численность = ' + fmt(hours, 1) + ' чел.-ч ÷ (' + days + ' дн. × ' + fmt(shift, 1) +
      ' ч) = ' + required + ' чел. Календарный срок учитывает выходные (× 1,4).';
  }
}

function coeffOptions(row) {
  let html = '<option value="">1,00</option>';
  state.coeffs.forEach(function (c) {
    html += '<option value="' + esc(c.id) + '"' + (String(row.coeffId) === String(c.id) ? ' selected' : '') + '>' +
      esc(c.name) + ' (' + fmt(c.value, 2) + ')</option>';
  });
  if (row.customCoeff !== '' && row.customCoeff != null) {
    html += '<option value="__custom" selected>свой: ' + fmt(row.customCoeff, 2) + '</option>';
  }
  return html;
}

function groupEstimate(totals) {
  const groups = Object.create(null);
  totals.rows.forEach(function (item) {
    (groups[item.category] ||= []).push(item);
  });
  return groups;
}

function renderEstimate(totals) {
  const body = el('estimate-body');
  const empty = el('estimate-empty');
  const totalsBox = el('estimate-totals');
  const table = el('estimate-table');
  if (!body) return;

  if (!totals.rows.length) {
    body.innerHTML = '';
    table.hidden = true;
    empty.hidden = false;
    totalsBox.hidden = true;
    return;
  }

  table.hidden = false;
  empty.hidden = true;
  totalsBox.hidden = false;

  const groups = groupEstimate(totals);

  const cats = MGS.orderedCategories(groups);
  let html = '';
  let n = 0;

  cats.forEach(function (cat) {
    const items = groups[cat];
    const catCost = items.reduce(function (sum, item) { return sum + item.calc.total; }, 0);
    const catPayroll = items.reduce(function (sum, item) { return sum + item.calc.payroll; }, 0);
    html += '<tr class="cat-row"><td colspan="9">' + esc(cat) + '</td>' +
      '<td class="col-cost">' + money(catCost) + '</td>' +
      '<td class="col-cost">' + money(catPayroll) + '</td><td></td></tr>';

    items.forEach(function (item) {
      n += 1;
      const row = item.row;
      const work = item.work;
      const calc = item.calc;
      const normMark = MGS.manual(row.manualNorm) ? ' <span class="manual-mark" title="Введено вручную">ручн.</span>' : '';
      const machineNote = calc.machineName
        ? '<span class="row-machine">Техника: ' + esc(calc.machineName) + '</span>'
        : '';
      const edition = work.priceMode === 'quote' && row.priceBasis
        ? (Number.isFinite(row.examplePrice) && row.quotePrice !== row.examplePrice
          ? 'Цена изменена вручную'
          : row.priceSources?.length ? 'По опубликованным ценам' : 'Расчётное допущение')
        : work.edition;
      const editionNote = edition ? '<span class="row-edition">' + esc(edition) + '</span>' : '';

      html += '<tr data-row-id="' + esc(row.id) + '">' +
        '<td class="col-num">' + n + '</td>' +
        '<td class="col-code">' + esc(work.code) + '</td>' +
        '<td class="col-name"><span class="work-name">' + esc(work.name) + '</span>' +
          machineNote + editionNote + '</td>' +
        '<td class="col-unit">' + esc(inputUnit(work)) + '</td>' +
        '<td class="col-vol"><input class="cell-input" type="number" min="0" step="any" ' +
          'data-field="volume" value="' + esc(calc.vol) + '"' +
          ((work.layerThicknessCm || work.code === '01-02-001-02') && row.volumeMode === 'geometry' ? ' readonly title="Измените площадь или толщину в карточке строки"' : '') + ' ' +
          'aria-label="Объём"></td>' +
        '<td class="col-norm">' + fmt(calc.norm, 2) + normMark + '</td>' +
        '<td class="col-coeff"><select class="cell-select" data-field="coeffId" aria-label="Коэффициент">' +
          coeffOptions(row) + '</select></td>' +
        '<td class="col-hours">' + fmt(calc.laborHours, 1) + '</td>' +
        '<td class="col-mhours">' + fmt(calc.machineHours, 2) + '</td>' +
        '<td class="col-cost">' + (calc.incomplete ? 'Нужны цены' : money(calc.total, 2)) + '</td>' +
        '<td class="col-cost">' + money(calc.payroll, 2) + '</td>' +
        '<td class="col-actions">' +
          '<button class="icon-btn row-edit" title="Изменить строку" aria-label="Изменить строку">✎</button>' +
          '<button class="icon-btn icon-btn-danger row-del" title="Удалить строку" aria-label="Удалить строку">✕</button>' +
        '</td>' +
      '</tr>';
    });
  });

  body.innerHTML = html;

  el('tot-direct').textContent = money(totals.direct, 2);
  el('tot-nr-row').hidden = !hasCharge(totals.nr);
  el('tot-nr').textContent = money(totals.nr, 2);
  el('tot-sp-row').hidden = !hasCharge(totals.sp);
  el('tot-sp').textContent = money(totals.sp, 2);
  el('tot-rental').textContent = money(totals.rental, 2);
  el('tot-cost').textContent = money(totals.cost, 2);
}

function estimateSources(totals) {
  const groups = groupEstimate(totals);
  return MGS.orderedCategories(groups).flatMap(function (category) { return groups[category]; })
    .map(function (item, index) {
      const { row, work, calc } = item;
      const volumeBasis = row.volumeBasis
        ? (Number.isFinite(row.exampleVolume) && calc.vol !== row.exampleVolume ? 'Объём изменён. Исходно: ' : '') +
          'Учебные объёмы. ' + row.volumeBasis
        : 'Объём введён в смету';
      let priceBasis;
      let links = [{ label: 'Документ с нормой', url: work.source }];
      if (work.priceMode === 'resource') {
        const regionalPrices = state.meta.resourcePriceBook?.label;
        priceBasis = [work.edition, regionalPrices ? 'ФГИС ЦС: ' + regionalPrices : 'Ручные цены'].filter(Boolean).join(' · ');
        const priceBook = state.meta.sources?.find(function (source) {
          return source.collection.startsWith('ФГИС ЦС');
        });
        if (regionalPrices && priceBook) links.push({ label: 'ФГИС ЦС · цены ресурсов', url: priceBook.url });
        const manual = calc.resourceLines.filter(function (resource) { return resource.method === 'Ручной ввод'; }).length;
        if (manual) priceBasis += ' · ' + manual + ' цен введено вручную';
        if (calc.incomplete) priceBasis += ' · есть ресурсы без цены';
      } else if (work.priceMode === 'quote') {
        priceBasis = row.priceBasis || 'Цена введена вручную';
        if (Number.isFinite(row.examplePrice) && row.quotePrice !== row.examplePrice) {
          priceBasis = 'Цена изменена. Исходная калькуляция: ' + priceBasis;
        }
        priceBasis = money(row.quotePrice, 2) + ' / ' + inputUnit(work) + ' · ' + priceBasis;
        links = Array.isArray(row.priceSources) ? row.priceSources : [];
      } else {
        priceBasis = work.edition || 'Расценка из справочника';
      }
      return { number: index + 1, code: work.code, name: work.name,
        volume: calc.vol, unit: inputUnit(work), volumeBasis, priceBasis,
        links: links.filter(function (link) {
          return typeof link?.label === 'string' && typeof link.url === 'string' && /^https?:\/\//i.test(link.url);
        }) };
    });
}

function renderEstimateSources(totals) {
  el('estimate-source-panel').hidden = !totals.rows.length;
  const isExample = totals.rows.some(function (item) { return item.row.volumeBasis; });
  el('estimate-assumptions').textContent = isExample ? EMB.meta.example?.description || '' : '';
  el('estimate-price-note').textContent = isExample ? EMB.meta.example?.pricing || '' : '';
  el('estimate-source-body').innerHTML = estimateSources(totals).map(function (item) {
    const links = item.links.map(function (link) {
      return '<a href="' + esc(link.url) + '" target="_blank" rel="noopener">' + esc(link.label) + '</a>';
    }).join(' · ');
    return '<tr><td>' + item.number + '</td><td>' + esc(item.code) + ' · ' + esc(item.name)
      + '</td><td>' + fmt(item.volume, 2) + ' ' + esc(item.unit) + '</td><td>' + esc(item.volumeBasis)
      + '</td><td>' + esc(item.priceBasis) + (links ? '<br>' + links : '') + '</td></tr>';
  }).join('');
}

function renderBreakdown(totals) {
  const body = el('breakdown-body');
  if (!body) return;
  const cats = MGS.orderedCategories(totals.byCategory || {});
  if (!cats.length) {
    body.innerHTML = '<tr><td colspan="7" class="muted-cell">Пока нет данных — добавьте работы в смету.</td></tr>';
    return;
  }
  let html = '';
  cats.forEach(function (cat) {
    const g = totals.byCategory[cat];
    html += '<tr>' +
      '<td class="breakdown-name">' + esc(cat) + '</td>' +
      '<td>' + g.count + '</td>' +
      '<td class="col-cost">' + money(g.cost, 2) + '</td>' +
      '<td class="col-cost">' + money(g.payroll, 2) + '</td>' +
      '<td>' + fmt(g.laborHours, 1) + '</td>' +
      '<td>' + fmt(g.machineHours, 1) + '</td>' +
      '<td class="col-cost">' + money(g.rental, 2) + '</td>' +
    '</tr>';
  });
  body.innerHTML = html;
}

/* ============================================================
   СТРОКИ СМЕТЫ
   ============================================================ */

function findRow(id) {
  return state.rows.find(function (r) { return String(r.id) === String(id); }) || null;
}

function addWorkRow(workId, volume) {
  const work = MGS.findWork(state.works, workId);
  if (!work) return;
  let quotePrice;
  const assumption = EMB.meta.example?.rows.find(function (item) { return item.workId === work.id; });
  if (work.priceMode === 'quote') {
    const value = window.prompt('Введите полную цену за ' + inputUnit(work) + ', ₽', assumption?.quotePrice ?? '');
    if (value === null) return;
    quotePrice = Number(value.trim().replace(',', '.'));
    if (!Number.isFinite(quotePrice) || quotePrice <= 0) {
      showToast('Укажите положительную цену за единицу');
      return;
    }
  }
  const row = {
    id: rowSeq++,
    workId: work.id,
    quotePrice: quotePrice,
    priceBasis: assumption?.priceBasis,
    priceSources: assumption?.priceSources,
    examplePrice: assumption?.quotePrice,
    volume: num(volume),
    coeffId: '',
    customCoeff: '',
    manualNorm: '',
    manualMachineNorm: ''
  };
  state.rows.push(row);
  persist();
  renderAll();
  showToast('Добавлено: ' + work.code + ' — ' + work.name);
  return row;
}

function bindEstimateEvents() {
  const body = el('estimate-body');
  if (!body) return;

  body.addEventListener('change', function (e) {
    const target = e.target;
    const tr = target.closest('tr[data-row-id]');
    if (!tr) return;
    const row = findRow(tr.getAttribute('data-row-id'));
    if (!row) return;
    const field = target.getAttribute('data-field');

    if (field === 'volume') {
      if (!target.reportValidity()) return;
      row.volume = num(target.value);
    } else if (field === 'coeffId') {
      const value = target.value;
      if (value === '__custom') return;
      row.coeffId = value;
      row.customCoeff = '';
    } else {
      return;
    }
    persist();
    renderAll();
  });

  body.addEventListener('click', function (e) {
    const edit = e.target.closest('.row-edit');
    const del = e.target.closest('.row-del');
    const tr = e.target.closest('tr[data-row-id]');
    if (!tr) return;
    const id = tr.getAttribute('data-row-id');

    if (edit) {
      openRowModal(id);
    } else if (del) {
      const row = findRow(id);
      if (!row) return;
      if (!confirm('Удалить строку из сметы?')) return;
      state.rows = state.rows.filter(function (r) { return String(r.id) !== String(id); });
      persist();
      renderAll();
      showToast('Строка удалена');
    }
  });
}

/* ---------- карточка строки ---------- */

function openRowModal(id) {
  const row = findRow(id);
  if (!row) return;
  const work = MGS.findWork(state.works, row.workId);
  if (!work) return;
  rowEditId = row.id;

  el('row-work-name').textContent = work.code + ' — ' + work.name;
  el('row-unit').textContent = inputUnit(work);
  el('row-application').textContent = work.application || '';
  el('row-resource-note').innerHTML = work.priceMode === 'resource' ? work.resources.map(function (item, i) {
    const official = MGS.resolveResourcePrice(state.meta.resourcePriceBook?.entries?.[item[3]]);
    const basis = official.base === undefined
      ? official.method : fmt(official.base, 2) + ' × ' + fmt(official.index, 2) + ' (ГОСР ' + official.group + ')';
    const value = official.price === null ? basis : money(official.price, 2) + ' за ' + item[1] + ' · ' + basis;
    return '<label class="field"><span>' + esc([item[3], item[0]].filter(Boolean).join(' · '))
      + '</span><small>' + fmt(item[2], 3) + ' ' + esc(item[1]) + ' на ' + esc(prettyUnit(work.unit))
      + ' · ' + esc(value) + '</small>'
      + '<input data-resource-price type="number" min="0" step="any" value="' + esc(row.resourcePrices?.[i] ?? '')
      + '" placeholder="' + (official.price ?? 'Введите цену') + '" aria-label="' + esc('Своя цена за ' + item[1] + ' · ' + item[0]) + '"></label>';
  }).join('') : '';
  el('row-quote-field').hidden = work.priceMode !== 'quote';
  el('row-quote-note').hidden = work.priceMode !== 'quote';
  el('row-quote').disabled = work.priceMode !== 'quote';
  el('row-quote').value = row.quotePrice ?? '';
  el('row-volume').value = row.volume == null ? 0 : row.volume;
  el('row-geometry').hidden = !work.layerThicknessCm && work.code !== '01-02-001-02';
  el('row-by-geometry').checked = !el('row-geometry').hidden && row.volumeMode === 'geometry';
  el('row-area').value = row.area ?? '';
  el('row-thickness').value = row.thicknessCm ?? work.layerThicknessCm ?? 30;
  el('row-passes').value = row.passes ?? '';
  el('row-norm').value = row.manualNorm == null ? '' : row.manualNorm;
  el('row-mnorm').value = row.manualMachineNorm == null ? '' : row.manualMachineNorm;
  el('row-norm').disabled = el('row-mnorm').disabled = work.priceMode === 'resource';
  el('row-norm').placeholder = work.norm;
  el('row-mnorm').placeholder = work.machineNorm ?? 'по норме';
  el('row-custom-coeff').value = row.customCoeff == null ? '' : row.customCoeff;
  el('row-coeff').innerHTML = coeffOptions(row);
  updateRowPreview();
  openModal('modal-row');
  el('row-volume').focus();
}

function tempRowFromModal() {
  return {
    volume: num(el('row-volume').value),
    quotePrice: num(el('row-quote').value),
    resourcePrices: Array.from(el('row-resource-note').querySelectorAll('[data-resource-price]'), function (input) {
      return input.value === '' ? null : Number(input.value);
    }),
    volumeMode: el('row-by-geometry').checked ? 'geometry' : 'manual',
    area: num(el('row-area').value),
    thicknessCm: num(el('row-thickness').value),
    passes: el('row-passes').value === '' ? null : Number(el('row-passes').value),
    coeffId: el('row-coeff').value === '__custom' ? '' : el('row-coeff').value,
    customCoeff: num(el('row-custom-coeff').value) > 0 ? el('row-custom-coeff').value : '',
    manualNorm: el('row-norm').disabled ? '' : el('row-norm').value,
    manualMachineNorm: el('row-mnorm').disabled ? '' : el('row-mnorm').value
  };
}

function updateRowPreview() {
  const row = findRow(rowEditId);
  if (!row) return;
  const work = MGS.findWork(state.works, row.workId);
  if (!work) return;
  const calc = MGS.computeRow(work, tempRowFromModal(), state.rates, state.coeffs,
    state.rates.machines || [], state.meta.resourcePriceBook);
  const geometry = el('row-by-geometry').checked;
  el('row-volume').readOnly = geometry;
  el('row-area').disabled = el('row-thickness').disabled = !geometry;
  el('row-passes').disabled = el('row-geometry').hidden;
  if (geometry) el('row-volume').value = calc.vol;
  const standardThickness = work.layerThicknessCm ?? 30;
  el('row-thickness-note').textContent = geometry && num(el('row-thickness').value) !== standardThickness
    ? 'Норма рассчитана на слой ' + standardThickness + ' см. Подберите норму для проектной толщины.' : '';
  el('row-preview').innerHTML =
    '<div><span>Чел.-ч</span><strong>' + fmt(calc.laborHours, 2) + '</strong></div>' +
    '<div><span>Маш.-ч</span><strong>' + fmt(calc.machineHours, 2) + '</strong></div>' +
    '<div><span>Стоимость</span><strong>' + (calc.incomplete ? 'Нужны цены' : money(calc.total, 2)) + '</strong></div>' +
    '<div><span>ФОТ</span><strong>' + money(calc.payroll, 2) + '</strong></div>';
}

function bindRowModal() {
  el('row-resource-note').addEventListener('input', updateRowPreview);
  ['row-volume', 'row-quote', 'row-norm', 'row-mnorm', 'row-custom-coeff', 'row-coeff', 'row-by-geometry', 'row-area', 'row-thickness'].forEach(function (id) {
    const node = el(id);
    if (!node) return;
    node.addEventListener('input', updateRowPreview);
    node.addEventListener('change', updateRowPreview);
  });

  el('btn-row-save').addEventListener('click', function () {
    const row = findRow(rowEditId);
    if (!row) return;
    const data = tempRowFromModal();
    const invalid = el('modal-row').querySelector('input:invalid');
    if (invalid) {
      invalid.reportValidity();
      return;
    }
    if (data.volumeMode === 'geometry' && !(data.area > 0 && data.thicknessCm > 0)) {
      showToast('Укажите положительную площадь и толщину слоя');
      return;
    }
    row.volumeMode = data.volumeMode;
    row.area = data.area;
    row.thicknessCm = data.thicknessCm;
    row.passes = el('row-geometry').hidden ? null : data.passes;
    row.volume = data.volume;
    if (!el('row-quote').disabled) row.quotePrice = data.quotePrice;
    row.resourcePrices = data.resourcePrices;
    row.coeffId = data.coeffId;
    row.customCoeff = data.customCoeff;
    row.manualNorm = data.manualNorm;
    row.manualMachineNorm = data.manualMachineNorm;
    persist();
    closeModal('modal-row');
    renderAll();
    showToast('Строка обновлена');
  });

  el('btn-row-delete').addEventListener('click', function () {
    const row = findRow(rowEditId);
    if (!row) return;
    if (!confirm('Удалить строку из сметы?')) return;
    state.rows = state.rows.filter(function (r) { return String(r.id) !== String(row.id); });
    persist();
    closeModal('modal-row');
    renderAll();
    showToast('Строка удалена');
  });
}

/* ============================================================
   ДОБАВЛЕНИЕ РАБОТ / СПРАВОЧНИК
   ============================================================ */

function fillCategorySelect(select, works = state.works) {
  if (!select) return;
  const cats = MGS.orderedCategories(categoryCounts(works));
  let html = '<option value="">Все сборники</option>';
  cats.forEach(function (cat) {
    html += '<option value="' + esc(cat) + '">' + esc(cat) + '</option>';
  });
  select.innerHTML = html;
}

function categoryCounts(works) {
  const map = {};
  works.forEach(function (w) {
    const cat = w.category || 'Без раздела';
    map[cat] = (map[cat] || 0) + 1;
  });
  return map;
}

function filterWorks(query, category, works = state.works) {
  const q = String(query || '').toLowerCase().trim();
  return works.filter(function (w) {
    if (category && (w.category || 'Без раздела') !== category) return false;
    if (!q) return true;
    return (w.code + ' ' + w.name + ' ' + w.category).toLowerCase().indexOf(q) !== -1;
  });
}

function renderAddList() {
  const body = el('add-body');
  if (!body) return;
  const list = filterWorks(el('add-search').value, el('add-category').value);
  if (!list.length) {
    body.innerHTML = '';
    el('add-empty').hidden = false;
    return;
  }
  el('add-empty').hidden = true;
  body.innerHTML = list.map(function (w) {
    return '<tr>' +
      '<td class="col-code">' + esc(w.code) + '</td>' +
      '<td class="col-name">' + esc(w.name) +
        '<span class="row-edition">' + esc(w.category) + '</span></td>' +
      '<td class="col-unit">' + esc(prettyUnit(w.unit)) + '</td>' +
      '<td>' + fmt(w.norm, 2) + '</td>' +
      '<td class="col-cost">' + catalogPrice(w) + '</td>' +
      '<td><button class="btn btn-small add-work" data-work-id="' + esc(w.id) + '">+ В смету</button></td>' +
    '</tr>';
  }).join('');
}

function renderDirectory() {
  const body = el('dir-body');
  if (!body) return;
  const list = filterWorks(el('dir-search').value, el('dir-category').value);
  el('dir-count').textContent = list.length + ' работ';
  if (!list.length) {
    body.innerHTML = '';
    el('dir-empty').hidden = false;
    return;
  }
  el('dir-empty').hidden = true;
  body.innerHTML = list.map(function (w) {
    return '<tr>' +
      '<td class="col-code">' + esc(w.code) + '</td>' +
      '<td class="col-name">' + esc(w.name) +
        '<span class="row-edition">' + esc(w.category) + ' · ' + esc(w.edition || '') + '</span></td>' +
      '<td class="col-unit">' + esc(prettyUnit(w.unit)) + '</td>' +
      '<td>' + fmt(w.norm, 2) + '</td>' +
      '<td class="col-cost">' + catalogPrice(w) + '</td>' +
      '<td class="col-cost">' + money(w.laborPay, 2) + '</td>' +
      '<td><button class="btn btn-small dir-add" data-work-id="' + esc(w.id) + '">+ В смету</button></td>' +
    '</tr>';
  }).join('');
}

function bindAddModal() {
  el('btn-add-work').addEventListener('click', function () {
    fillCategorySelect(el('add-category'));
    el('add-search').value = '';
    el('add-category').value = '';
    el('add-volume').value = '';
    renderAddList();
    openModal('modal-add');
    el('add-search').focus();
  });
  el('btn-empty-add').addEventListener('click', function () {
    el('btn-add-work').click();
  });
  el('add-search').addEventListener('input', renderAddList);
  el('add-category').addEventListener('change', renderAddList);

  el('add-body').addEventListener('click', function (e) {
    const btn = e.target.closest('.add-work');
    if (!btn) return;
    const volume = el('add-volume');
    if (volume.reportValidity() && addWorkRow(btn.getAttribute('data-work-id'), volume.value)) {
      closeModal('modal-add');
    }
  });
}

function bindDirectory() {
  el('btn-directory').addEventListener('click', function () {
    fillCategorySelect(el('dir-category'));
    el('dir-search').value = '';
    el('dir-category').value = '';
    el('dir-volume').value = '';
    renderDirectory();
    openModal('modal-directory');
    el('dir-search').focus();
  });
  el('dir-search').addEventListener('input', renderDirectory);
  el('dir-category').addEventListener('change', renderDirectory);

  el('dir-body').addEventListener('click', function (e) {
    const btn = e.target.closest('.dir-add');
    if (!btn) return;
    const volume = el('dir-volume');
    if (volume.reportValidity() && addWorkRow(btn.getAttribute('data-work-id'), volume.value)) {
      closeModal('modal-directory');
    }
  });
}

/* ============================================================
   ЦЕНЫ И РЕСУРСЫ
   ============================================================ */

function fillRatesForm() {
  const r = state.rates;
  const idx = r.indices || {};
  el('rate-worker').value = r.workerRate;
  el('rate-machinist').value = r.machinistRate;
  el('rate-foreman').value = r.foremanPercent;
  el('rate-insurance').value = r.insurancePercent;
  el('rate-base-machinist').value = r.baseMachinistRate;
  el('rate-min-hours').value = r.minMachineHours;
  el('rate-shift').value = r.shiftHours;
  el('rate-nr').value = r.nrPercent;
  el('rate-sp').value = r.spPercent;
  el('idx-labor').value = idx.labor;
  el('idx-machines').value = idx.machines;
  el('idx-materials').value = idx.materials;
  el('rate-use-rental').checked = !!r.useRentalInTotal;
}

function readRatesForm() {
  const r = state.rates;
  r.workerRate = num(el('rate-worker').value);
  r.machinistRate = num(el('rate-machinist').value);
  r.foremanPercent = num(el('rate-foreman').value);
  r.insurancePercent = num(el('rate-insurance').value);
  r.baseMachinistRate = Math.max(0.1, num(el('rate-base-machinist').value));
  r.minMachineHours = num(el('rate-min-hours').value);
  r.shiftHours = Math.max(1, num(el('rate-shift').value));
  r.nrPercent = num(el('rate-nr').value);
  r.spPercent = num(el('rate-sp').value);
  r.indices = {
    labor: num(el('idx-labor').value) || 1,
    machines: num(el('idx-machines').value) || 1,
    materials: num(el('idx-materials').value) || 1
  };
  r.useRentalInTotal = el('rate-use-rental').checked;
  state.settings.shift = r.shiftHours;
  el('sched-shift').value = r.shiftHours;
}

function ferWorks() {
  return state.works.filter(function (work) {
    return work.priceMode !== 'resource' && work.priceMode !== 'quote';
  });
}

function renderPrices() {
  const body = el('prices-body');
  if (!body) return;
  const list = filterWorks(el('prices-search').value, el('prices-category').value, ferWorks());
  el('prices-empty').hidden = list.length > 0;
  body.innerHTML = list.map(function (w) {
    return '<tr data-work-id="' + esc(w.id) + '">' +
      '<td class="col-code">' + esc(w.code) + '</td>' +
      '<td class="col-name">' + esc(w.name) + '</td>' +
      '<td class="col-unit">' + esc(prettyUnit(w.unit)) + '</td>' +
      '<td>' + money(w.basePrice, 2) + '</td>' +
      priceInput(w, 'laborPay') +
      priceInput(w, 'machinePay') +
      priceInput(w, 'machinistPay') +
      priceInput(w, 'materialPay') +
      priceInput(w, 'norm') +
    '</tr>';
  }).join('');
}

function priceInput(work, field) {
  return '<td><input class="cell-input price-input" type="number" min="0" step="any" ' +
    'data-work-id="' + esc(work.id) + '" data-work-field="' + field + '" ' +
    'value="' + esc(work[field] == null ? 0 : work[field]) + '"></td>';
}

function renderMachines() {
  const body = el('machines-body');
  if (!body) return;
  const machines = state.rates.machines || [];
  if (!machines.length) {
    body.innerHTML = '<tr><td colspan="5" class="muted-cell">Техника не добавлена.</td></tr>';
    return;
  }
  body.innerHTML = machines.map(function (m) {
    return '<tr data-machine-id="' + esc(m.id) + '">' +
      '<td><input class="cell-input text-input" data-machine-field="name" value="' + esc(m.name) + '"></td>' +
      '<td><input class="cell-input" type="number" min="0" step="1" data-machine-field="rate" value="' + esc(m.rate) + '"></td>' +
      '<td><input class="cell-input" type="number" min="0" step="1" data-machine-field="operatorRate" value="' + esc(m.operatorRate) + '"></td>' +
      '<td><input class="cell-input text-input" data-machine-field="note" value="' + esc(m.note || '') + '"></td>' +
      '<td><button class="icon-btn icon-btn-danger machine-del" data-machine-id="' + esc(m.id) + '" title="Удалить">✕</button></td>' +
    '</tr>';
  }).join('');
}

function renderCoeffs() {
  const body = el('coeffs-body');
  if (!body) return;
  if (!state.coeffs.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted-cell">Коэффициенты не добавлены.</td></tr>';
    return;
  }
  body.innerHTML = state.coeffs.map(function (c) {
    return '<tr data-coeff-id="' + esc(c.id) + '">' +
      '<td><input class="cell-input text-input" data-coeff-field="name" value="' + esc(c.name) + '"></td>' +
      '<td><input class="cell-input text-input" data-coeff-field="group" value="' + esc(c.group || '') + '"></td>' +
      '<td><input class="cell-input" type="number" min="0" step="0.01" data-coeff-field="value" value="' + esc(c.value) + '"></td>' +
      '<td><button class="icon-btn icon-btn-danger coeff-del" data-coeff-id="' + esc(c.id) + '" title="Удалить">✕</button></td>' +
    '</tr>';
  }).join('');
}

function bindResources() {
  el('btn-resources').addEventListener('click', function () {
    resourceSnapshot = {
      rates: clone(state.rates),
      works: clone(state.works),
      coeffs: clone(state.coeffs)
    };
    fillRatesForm();
    fillCategorySelect(el('prices-category'), ferWorks());
    el('prices-search').value = '';
    el('prices-category').value = '';
    renderPrices();
    renderMachines();
    renderCoeffs();
    switchTab('rates');
    openModal('modal-resources');
  });

  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchTab(btn.getAttribute('data-tab'));
    });
  });

  el('prices-search').addEventListener('input', renderPrices);
  el('prices-category').addEventListener('change', renderPrices);

  el('prices-body').addEventListener('change', function (e) {
    const input = e.target.closest('[data-work-field]');
    if (!input) return;
    const work = MGS.findWork(state.works, input.getAttribute('data-work-id'));
    if (!work) return;
    const field = input.getAttribute('data-work-field');
    work[field] = Math.max(0, num(input.value));
    input.value = work[field];
    if (['laborPay', 'machinePay', 'materialPay'].includes(field)) {
      work.basePrice = Number((num(work.laborPay) + num(work.machinePay) + num(work.materialPay)).toFixed(2));
      input.closest('tr').cells[3].textContent = money(work.basePrice, 2);
    }
  });

  el('machines-body').addEventListener('change', function (e) {
    const input = e.target.closest('[data-machine-field]');
    if (!input) return;
    const tr = input.closest('[data-machine-id]');
    if (!tr) return;
    const machine = (state.rates.machines || []).find(function (m) {
      return String(m.id) === tr.getAttribute('data-machine-id');
    });
    if (!machine) return;
    const field = input.getAttribute('data-machine-field');
    machine[field] = field === 'name' || field === 'note' ? input.value : num(input.value);
  });

  el('machines-body').addEventListener('click', function (e) {
    const btn = e.target.closest('.machine-del');
    if (!btn) return;
    const id = btn.getAttribute('data-machine-id');
    state.rates.machines = (state.rates.machines || []).filter(function (m) {
      return String(m.id) !== String(id);
    });
    renderMachines();
  });

  el('btn-add-machine').addEventListener('click', function () {
    if (!state.rates.machines) state.rates.machines = [];
    state.rates.machines.push({
      id: 'm' + Date.now(),
      name: 'Новая техника',
      rate: 0,
      operatorRate: 0,
      note: ''
    });
    renderMachines();
  });

  el('coeffs-body').addEventListener('change', function (e) {
    const input = e.target.closest('[data-coeff-field]');
    if (!input) return;
    const tr = input.closest('[data-coeff-id]');
    if (!tr) return;
    const coeff = state.coeffs.find(function (c) {
      return String(c.id) === tr.getAttribute('data-coeff-id');
    });
    if (!coeff) return;
    const field = input.getAttribute('data-coeff-field');
    coeff[field] = field === 'value' ? num(input.value) : input.value;
  });

  el('coeffs-body').addEventListener('click', function (e) {
    const btn = e.target.closest('.coeff-del');
    if (!btn) return;
    const id = btn.getAttribute('data-coeff-id');
    state.coeffs = state.coeffs.filter(function (c) { return String(c.id) !== String(id); });
    renderCoeffs();
  });

  el('btn-add-coeff').addEventListener('click', function () {
    state.coeffs.push({
      id: 'c' + Date.now(),
      name: 'Новый коэффициент',
      group: 'Прочее',
      value: 1
    });
    renderCoeffs();
  });

  el('btn-reset-resources').addEventListener('click', function () {
    if (!confirm('Сбросить ставки, расценки, технику и коэффициенты к исходным? Строки сметы сохранятся.')) return;
    state.rates = clone(EMB.rates || {});
    state.works = clone(EMB.works || []);
    state.coeffs = clone(EMB.coefficients || []);
    fillRatesForm();
    fillCategorySelect(el('prices-category'), ferWorks());
    renderPrices();
    renderMachines();
    renderCoeffs();
    showToast('Ресурсы сброшены (не забудьте сохранить)');
  });

  el('btn-save-resources').addEventListener('click', function () {
    const invalid = Array.from(el('modal-resources').querySelectorAll('input[type="number"]')).find(function (input) {
      return input.validity.badInput || input.validity.rangeUnderflow;
    });
    if (invalid) {
      switchTab(invalid.closest('.tab-panel').dataset.panel);
      invalid.reportValidity();
      return;
    }
    readRatesForm();
    resourceSnapshot = null;
    persist();
    closeModal('modal-resources');
    renderAll();
    showToast('Цены и ресурсы сохранены');
  });
}

function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === name);
  });
  document.querySelectorAll('.tab-panel').forEach(function (panel) {
    panel.classList.toggle('active', panel.getAttribute('data-panel') === name);
  });
}

/* ============================================================
   ОБНОВЛЕНИЕ ДАННЫХ
   ============================================================ */

function renderDataModal() {
  el('data-updated').textContent = formatDate(state.meta.updatedAt);
  el('data-works-count').textContent = state.works.length;
  const sources = state.meta.sources || [];
  el('data-sources-count').textContent = sources.length;
  el('data-sources').innerHTML = sources.map(function (s) {
    return '<li>' +
      '<a href="' + esc(/^https?:\/\//i.test(s.url) ? s.url : '#') + '" target="_blank" rel="noopener">' + esc(s.collection) + ' ↗</a>' +
      '<span class="source-edition">' + esc(s.edition || '') + '</span>' +
    '</li>';
  }).join('');
}

function bindDataModal() {
  el('btn-refresh').addEventListener('click', function () {
    renderDataModal();
    el('data-message').textContent = '';
    openModal('modal-data');
  });

  el('btn-fetch-data').addEventListener('click', fetchDataFiles);

  el('btn-import-data').addEventListener('click', function () {
    el('import-file').click();
  });

  el('import-file').addEventListener('change', function (e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const data = JSON.parse(reader.result);
        const catalog = Array.isArray(data) ? data : { works: data?.works, ...(data?.meta ? { meta: data.meta } : {}) };
        validateWorks(Array.isArray(catalog) ? catalog : catalog.works);
        applyImportedData(catalog);
        el('data-message').textContent = 'Импорт выполнен.';
        renderDataModal();
        showToast('Данные импортированы');
      } catch (err) {
        el('data-message').textContent = 'Ошибка чтения JSON: ' + err.message;
      }
      e.target.value = '';
    };
    reader.readAsText(file, 'utf-8');
  });
}

async function fetchDataFiles() {
  const message = el('data-message');
  message.textContent = 'Загружаю…';
  const bust = '?v=' + Date.now();
  try {
    const responses = await Promise.all(['works', 'meta'].map(function (name) {
      return fetch('data/' + name + '.json' + bust, { cache: 'no-store' });
    }));
    if (responses.some(function (r) { return !r.ok; })) {
      throw new Error('файлы не найдены (HTTP ' + responses.map(function (r) { return r.status; }).join(', ') + ')');
    }
    const data = await Promise.all(responses.map(function (r) { return r.json(); }));
    const incoming = data[0];
    validateWorks(incoming);
    if (!validMeta(data[1])) throw new Error('Некорректные сведения о справочнике');
    const baseline = lsGet('mgs_v3_catalog_baseline', EMB.works);
    const merged = incoming.map(function (work) {
      const current = MGS.findWork(state.works, work.id);
      if (!current) return work;
      const original = MGS.findWork(baseline, work.id);
      const result = Object.assign({}, work);
      ['laborPay', 'machinePay', 'machinistPay', 'materialPay', 'norm'].forEach(function (field) {
        if (!original || current[field] !== original[field]) result[field] = current[field];
      });
      result.basePrice = Number((result.laborPay + result.machinePay + result.materialPay).toFixed(2));
      return result;
    });
    const retained = state.works.filter(function (work) { return !MGS.findWork(incoming, work.id); });
    const added = incoming.filter(function (work) { return !MGS.findWork(state.works, work.id); }).length;
    const changed = merged.length - added - merged.filter(function (work) {
      const current = MGS.findWork(state.works, work.id);
      return current && JSON.stringify(work) === JSON.stringify(current);
    }).length;
    const summary = 'Версия ' + formatDate(data[1].updatedAt) + '. Новых: ' + added + ', изменённых: ' + changed
      + ', сохранённых из прежней версии: ' + retained.length + '. Применить и скачать резервную копию?';
    if (!confirm(summary)) {
      message.textContent = 'Обновление отменено.';
      return;
    }
    saveProject();
    state.works = merged.concat(retained);
    state.meta = data[1];
    lsSet('mgs_v3_catalog_baseline', incoming);
    persist();
    renderAll();
    renderDataModal();
    el('btn-refresh').textContent = '↻ Обновить данные';
    message.textContent = 'Данные обновлены: ' + state.works.length + ' работ.';
    showToast('Данные обновлены из data/*.json');
  } catch (err) {
    const reason = location.protocol === 'file:'
      ? 'при открытии через file:// браузер блокирует чтение JSON'
      : err.message;
    message.textContent = 'Не удалось обновить: ' + reason + '. Используйте импорт JSON.';
  }
}

function validMeta(meta) {
  return meta && typeof meta.updatedAt === 'string' && Array.isArray(meta.sources)
    && meta.sources.every(function (s) { return s && typeof s.url === 'string' && typeof s.collection === 'string'; });
}

function validateWorks(works) {
  const keys = new Set();
  if (!Array.isArray(works) || !works.length || !works.every(function (w) {
    if (!w || !['id', 'code', 'name', 'unit'].every(function (key) { return typeof w[key] === 'string' && w[key].trim(); })) return false;
    if ([w.id, w.code].some(function (key) { return keys.has(key); })) return false;
    keys.add(w.id);
    keys.add(w.code);
    if (w.priceMode === 'resource' && (!Array.isArray(w.resources) || !w.resources.length ||
      !w.resources.every(function (item) {
        return Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string'
          && Number.isFinite(item[2]) && item[2] > 0;
      }))) return false;
    return ['basePrice', 'laborPay', 'machinePay', 'machinistPay', 'materialPay', 'norm'].every(function (key) {
      return Number.isFinite(w[key]) && w[key] >= 0;
    });
  })) throw new Error('Некорректный справочник работ');
}

async function checkCatalogVersion() {
  if (location.protocol === 'file:') return;
  try {
    const response = await fetch('data/meta.json', { cache: 'no-cache' });
    if (!response.ok) return;
    const meta = await response.json();
    if (validMeta(meta) && (meta.updatedAt > state.meta.updatedAt ||
      (meta.updatedAt === state.meta.updatedAt && num(meta.revision) > num(state.meta.revision)))) {
      el('btn-refresh').textContent = 'Новые данные доступны';
    }
  } catch (error) {
    console.debug('Справочник недоступен', error);
  }
}

function applyImportedData(data) {
  if (Array.isArray(data)) {
    data = { works: data };
  }
  if (!data || typeof data !== 'object') throw new Error('ожидался объект или массив');
  if (data.works !== undefined) validateWorks(data.works);
  const works = data.works || state.works;
  const rows = data.rows === undefined ? state.rows : data.rows;
  const ids = new Set();
  if (!Array.isArray(rows) || !rows.every(function (row) {
    if (!row || !Number.isSafeInteger(row.id) || ids.has(row.id)
      || !Number.isFinite(row.volume) || row.volume < 0) return false;
    const work = MGS.findWork(works, row.workId);
    if (!work || (work.priceMode === 'quote' && (!Number.isFinite(row.quotePrice) || row.quotePrice <= 0))) return false;
    ids.add(row.id);
    return row.volumeMode !== 'geometry' || (Number.isFinite(row.area) && row.area > 0
      && Number.isFinite(row.thicknessCm) && row.thicknessCm > 0);
  })) throw new Error('Проверьте объёмы, положительные цены и коды работ в строках сметы');
  if (data.meta !== undefined && !validMeta(data.meta)) throw new Error('Некорректные сведения об источниках');
  const coeffs = data.coefficients ?? data.coeffs;
  if (coeffs !== undefined && (!Array.isArray(coeffs) || coeffs.some(function (c) {
    return !c || typeof c.id !== 'string' || typeof c.name !== 'string' || !Number.isFinite(c.value);
  }))) throw new Error('Некорректные коэффициенты');
  if (data.rates !== undefined && (!data.rates || typeof data.rates !== 'object' || Array.isArray(data.rates)
    || (data.rates.machines !== undefined && (!Array.isArray(data.rates.machines)
      || data.rates.machines.some(function (m) { return !m || typeof m.id !== 'string' || !Number.isFinite(m.rate); }))))) {
    throw new Error('Некорректные ставки или техника');
  }
  if (!['works', 'rates', 'coefficients', 'coeffs', 'meta', 'rows', 'settings'].some(function (key) {
    return Object.prototype.hasOwnProperty.call(data, key);
  })) throw new Error('В файле нет данных сметы');

  if (Array.isArray(data.works) && data.works.length) state.works = data.works;
  if (data.rates && typeof data.rates === 'object') {
    state.rates = data.rates;
    state.rates.indices = Object.assign({ labor: 1, machines: 1, materials: 1 }, state.rates.indices || {});
  }
  if (Array.isArray(data.coefficients)) state.coeffs = data.coefficients;
  else if (Array.isArray(data.coeffs)) state.coeffs = data.coeffs;
  if (data.meta && typeof data.meta === 'object') state.meta = data.meta;
  if (Array.isArray(data.rows)) state.rows = data.rows;
  if (data.settings && typeof data.settings === 'object') {
    state.settings = Object.assign(defaultSettings(), data.settings);
  }
  rowSeq = state.rows.reduce(function (max, r) { return Math.max(max, num(r.id)); }, 0) + 1;
  persist();
  renderAll();
}

/* ============================================================
   ЭКСПОРТ / ИМПОРТ ПРОЕКТА
   ============================================================ */

function estimateAoa() {
  const totals = currentTotals();
  const isExample = totals.rows.some(function (item) { return item.row.volumeBasis; });
  const aoa = [
    ['Мини-ГрандСмета — смета типовой КНС'],
    ['Данные от', formatDate(state.meta.updatedAt)],
    ['Цены ресурсных позиций', state.meta.resourcePriceBook?.label || 'Ручной ввод'],
    ...(isExample ? [[EMB.meta.example.description], [EMB.meta.example.pricing]] : []),
    [totals.rows.some(function (item) { return item.calc.incomplete; }) ? 'Предварительный итог: есть ресурсы без цены' : ''],
    [],
    ['№', 'Шифр', 'Наименование работ', 'Ед. изм.', 'Объём', 'Норма чел.-ч/ед.', 'Коэф.',
      'Чел.-ч', 'Маш.-ч', 'Стоимость, ₽', 'Плановый ФОТ, ₽']
  ];

  let n = 0;
  const groups = groupEstimate(totals);

  MGS.orderedCategories(groups).forEach(function (cat) {
    aoa.push([cat]);
    groups[cat].forEach(function (item) {
      n += 1;
      const c = item.calc;
      aoa.push([
        n, item.work.code, item.work.name, inputUnit(item.work), item.calc.vol,
        c.norm, c.coeff, c.laborHours, c.machineHours, c.incomplete ? 'Нужны цены' : c.total, c.payroll
      ]);
    });
  });

  aoa.push([]);
  aoa.push(['Прямые затраты', totals.direct]);
  if (hasCharge(totals.nr)) aoa.push(['Накладные расходы (НР)', totals.nr]);
  if (hasCharge(totals.sp)) aoa.push(['Сметная прибыль (СП)', totals.sp]);
  aoa.push(['Аренда техники (справочно)', totals.rental]);
  aoa.push(['ИТОГО по смете', totals.cost]);
  const sources = [
    ['Основания объёмов и цен'],
    ['№', 'Шифр', 'Наименование работ', 'Объём', 'Ед. изм.', 'Основание объёма', 'Основание цены', 'Источники']
  ];
  estimateSources(totals).forEach(function (item) {
    const sourceText = item.links.map(function (link) { return link.label + ' — ' + link.url; }).join('\n');
    sources.push([item.number, item.code, item.name, item.volume, item.unit, item.volumeBasis, item.priceBasis, sourceText]);
  });
  return { aoa: aoa, totals: totals, sources: sources };
}

function exportXlsx() {
  if (typeof XLSX === 'undefined') {
    alert('Библиотека Excel не загрузилась. Проверьте интернет или используйте CSV.');
    return;
  }
  const built = estimateAoa();
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(built.aoa);
  ws['!cols'] = [
    { wch: 5 }, { wch: 14 }, { wch: 70 }, { wch: 14 }, { wch: 10 }, { wch: 12 }, { wch: 8 },
    { wch: 10 }, { wch: 10 }, { wch: 16 }, { wch: 16 }
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Смета');

  const t = built.totals;
  const salary = [
    ['Зарплаты по ролям'],
    ['Роль', 'Часы', 'Ставка, ₽', 'Сумма, ₽'],
    ['Рабочий', t.laborHours, num(state.rates.workerRate), t.workerPay],
    ['Машинист', t.machineHours, num(state.rates.machinistRate), t.machinistPayroll],
    ['Прораб', '', num(state.rates.foremanPercent) + ' %', t.foremanPay],
    ['Страховые взносы', '', num(state.rates.insurancePercent) + ' %', t.insurance],
    ['Итого ФОТ', '', '', t.payroll],
    ['Итого ФОТ с взносами', '', '', t.payroll + t.insurance],
    ['Плановый ФОТ и взносы показаны справочно.']
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(salary);
  ws2['!cols'] = [{ wch: 28 }, { wch: 12 }, { wch: 14 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'Зарплаты');

  const ref = [
    ['Справочник работ'],
    ['Шифр', 'Наименование', 'Ед. изм.', 'Прямые, ₽', 'Оплата труда, ₽', 'Машины, ₽',
      'Машинист, ₽', 'Материалы, ₽', 'Норма чел.-ч', 'Сборник', 'Редакция', 'Источник']
  ];
  state.works.forEach(function (w) {
    ref.push([w.code, w.name, prettyUnit(w.unit), w.basePrice, w.laborPay, w.machinePay,
      w.machinistPay, w.materialPay, w.norm, w.category, w.edition, w.source]);
  });
  const ws3 = XLSX.utils.aoa_to_sheet(ref);
  ws3['!cols'] = [{ wch: 14 }, { wch: 70 }, { wch: 14 }, { wch: 12 }, { wch: 14 },
    { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 50 }, { wch: 40 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, ws3, 'Справочник');

  const resources = [
    ['Ресурсные позиции · прямые затраты', state.meta.resourcePriceBook?.label || 'Ручной ввод'],
    ['№ позиции', 'Норма', 'Код ресурса', 'Ресурс', 'Ед.', 'Расход на измеритель', 'Количество',
      'Базисная цена, ₽', 'ГОСР', 'Индекс', 'Цена, ₽', 'Затраты, ₽', 'Основание цены']
  ];
  t.rows.forEach(function (item) {
    item.calc.resourceLines.forEach(function (line) {
      resources.push([item.row.id, item.work.code, line.code, line.name, line.unit, line.consumption, line.quantity,
        line.base, line.group, line.index, line.price, line.cost, line.method]);
    });
  });
  if (resources.length > 2) {
    const sheet = XLSX.utils.aoa_to_sheet(resources);
    sheet['!cols'] = [12, 22, 18, 38, 12, 18, 14, 18, 10, 9, 14, 14, 30].map(function (wch) { return { wch }; });
    XLSX.utils.book_append_sheet(wb, sheet, 'Ресурсы');
  }
  if (t.rows.length) {
    const sheet = XLSX.utils.aoa_to_sheet(built.sources);
    sheet['!cols'] = [6, 24, 62, 12, 12, 64, 86, 54].map(function (wch) { return { wch }; });
    XLSX.utils.book_append_sheet(wb, sheet, 'Основания расчёта');
  }

  XLSX.writeFile(wb, 'smeta-kns.xlsx');
  showToast('Excel-файл сформирован');
}

function exportCsv() {
  const built = estimateAoa();
  const csv = built.aoa.concat([[]], built.sources).map(function (row) {
    return row.map(function (cell) {
      if (cell == null) return '';
      const s = String(cell);
      return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(';');
  }).join('\r\n');
  downloadBlob('\ufeff' + csv, 'smeta-kns.csv', 'text/csv;charset=utf-8');
  showToast('CSV-файл сформирован');
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type: type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
}

function saveProject() {
  const data = {
    version: 3,
    savedAt: new Date().toISOString(),
    works: state.works,
    rates: state.rates,
    coefficients: state.coeffs,
    meta: state.meta,
    rows: state.rows,
    settings: state.settings
  };
  downloadBlob(JSON.stringify(data, null, 2), 'smeta-kns-project.json', 'application/json');
  showToast('Проект сохранён в JSON');
}

function loadProjectFile(file) {
  const reader = new FileReader();
  reader.onload = function () {
    try {
      const data = JSON.parse(reader.result);
      applyImportedData(data);
      showToast('Проект загружен');
    } catch (err) {
      alert('Не удалось загрузить проект: ' + err.message);
    }
  };
  reader.readAsText(file, 'utf-8');
}

function bindExport() {
  el('btn-export-xlsx').addEventListener('click', exportXlsx);
  el('btn-export-csv').addEventListener('click', exportCsv);
  el('btn-save-json').addEventListener('click', saveProject);
  el('btn-load-json').addEventListener('click', function () {
    el('load-json-file').click();
  });
  el('load-json-file').addEventListener('change', function (e) {
    const file = e.target.files && e.target.files[0];
    if (file) loadProjectFile(file);
    e.target.value = '';
  });
  el('btn-print').addEventListener('click', function () {
    window.print();
  });
  el('btn-clear').addEventListener('click', function () {
    if (!state.rows.length) return;
    if (!confirm('Очистить смету? Справочник, ставки и ресурсы останутся.')) return;
    state.rows = [];
    persist();
    renderAll();
    showToast('Смета очищена');
  });
  el('btn-example').addEventListener('click', function () {
    const example = buildSeedRows();
    if (state.rows.length && !confirm('Скачать копию текущей сметы и открыть полную учебную смету КНС?')) return;
    if (state.rows.length) saveProject();
    const exampleIds = new Set(example.map(function (row) { return row.workId; }));
    state.works = state.works.filter(function (work) { return !exampleIds.has(work.id); })
      .concat(EMB.works.filter(function (work) { return exampleIds.has(work.id); }));
    state.meta = { ...state.meta, resourcePriceBook: clone(EMB.meta.resourcePriceBook) };
    state.rows = example;
    rowSeq = state.rows.length + 1;
    persist();
    renderAll();
  });
}

/* ============================================================
   СРОК И ЧИСЛЕННОСТЬ
   ============================================================ */

function bindSchedule() {
  document.querySelectorAll('input[name="sched-mode"]').forEach(function (radio) {
    radio.addEventListener('change', function () {
      state.settings.mode = radio.value;
      persist();
      renderSchedule(currentTotals());
    });
  });

  el('sched-people').addEventListener('change', function (e) {
    state.settings.people = Math.max(1, Math.round(num(e.target.value)));
    persist();
    renderSchedule(currentTotals());
  });

  el('sched-shift').addEventListener('change', function (e) {
    const shift = Math.max(1, num(e.target.value));
    state.settings.shift = shift;
    state.rates.shiftHours = shift;
    persist();
    renderAll();
  });

  el('sched-deadline').addEventListener('change', function (e) {
    state.settings.deadline = Math.max(1, Math.round(num(e.target.value)));
    persist();
    renderSchedule(currentTotals());
  });
}

/* ============================================================
   СТАРТ
   ============================================================ */

function init() {
  if (!MGS) {
    document.body.innerHTML = '<p style="padding:24px;font-family:sans-serif">Ошибка: не загрузился calc.js. Обновите страницу.</p>';
    return;
  }
  bindEstimateEvents();
  bindAddModal();
  bindDirectory();
  bindResources();
  bindRowModal();
  bindDataModal();
  bindExport();
  el('directory-help').appendChild(el('estimate-help').content.cloneNode(true));
  if (!lsHas('mgs_v3_catalog_baseline') && state.meta.updatedAt === EMB.meta?.updatedAt) {
    lsSet('mgs_v3_catalog_baseline', EMB.works);
  }
  checkCatalogVersion();
  bindSchedule();
  renderAll();
  renderDataModal();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
