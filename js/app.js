import { api, queue, token, TokenError, ServerError } from './api.js';
import { makeEngine } from './engine.js';

const VERSION = '2.8';
const CACHE_KEY = 'cm_cache_v2';
const RULES_KEY = 'cm_rules_v1';
let E = null;   // 回饋計算引擎
const $app = document.getElementById('app');
const $toast = document.getElementById('toast');

const S = {
  data: null,
  syncedAt: null,
  refreshing: false,
  tab: 'home',
  view: { name: 'home' },
  idleOpen: false,
  years: new Set(),
  logs: null,
  setupError: '',
  needSetup: false,
  q: '', ch: '', pay: 'card', amt: '', showAll: false, rec: {}, fixOpen: ''
};
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

// ---------- 小工具 ----------
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US');
const pad = (n) => (n < 10 ? '0' : '') + n;
const ym = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1);
const md = (d) => (d.getMonth() + 1) + '/' + d.getDate();
const mon = (m) => parseInt(m.split('-')[1], 10);
const yr = (m) => m.split('-')[0];
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayDiff = (a, b) => Math.round((a - b) / 86400000);
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return ym(new Date(y, mo - 2, 1)); };
function today() {
  const t = window.CM_MOCK && window.CM_MOCK.today ? new Date(window.CM_MOCK.today) : new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}
function billDate(month, day) {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, Math.min(day, new Date(y, m, 0).getDate()));
}
function rel(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return '剛剛';
  if (s < 3600) return Math.floor(s / 60) + ' 分鐘前';
  if (s < 86400) return Math.floor(s / 3600) + ' 小時前';
  return Math.floor(s / 86400) + ' 天前';
}
const ICON = {
  gear: '<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>',
  bill: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8.5h8M8 12.5h8M8 16.5h5"/></svg>',
  search: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  list: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  cal: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg>'
};

// ---------- 資料 ----------
const banks = () => (S.data ? S.data.banks : []);
const bankOf = (name) => banks().find((b) => b.name === name);
const byDay = (a, b) => a.billDay - b.billDay;
const curMonth = () => ym(today());
const billOf = (month, bank) => S.data.bills.find((x) => x.month === month && x.bank === bank);
function months() {
  const cur = curMonth();
  return [...new Set(S.data.bills.map((b) => b.month))].filter((m) => m <= cur).sort();
}
function monthTotal(m) {
  return S.data.bills.filter((b) => b.month === m && b.amount != null).reduce((s, b) => s + b.amount, 0);
}
function applyOp(data, op) {
  data.ledger = data.ledger || []; data.subs = data.subs || [];
  if (op.t === 'txn') { if (!data.ledger.some((x) => x.id === op.id)) data.ledger.push({ id: op.id, date: op.date, card: op.card, channel: op.channel, amount: op.amount, source: op.source }); return; }
  if (op.t === 'deltxn') { data.ledger = data.ledger.filter((x) => x.id !== op.id); return; }
  if (op.t === 'sub') { data.subs = data.subs.filter((x) => x.id !== op.id).concat([{ id: op.id, name: op.name, card: op.card, channel: op.channel, amount: op.amount, day: op.day, active: op.active }]); return; }
  if (op.t === 'delsub') { data.subs = data.subs.filter((x) => x.id !== op.id); return; }
  if (op.t === 'cardrec') { (data.cards || []).forEach((c) => { if (c.name === op.name) c.recommend = op.v; }); return; }
  if (op.t === 'missing') return;
  let b = data.bills.find((x) => x.month === op.month && x.bank === op.bank);
  if (!b) { b = { month: op.month, bank: op.bank, amount: null, paid: false }; data.bills.push(b); }
  if (op.t === 'amount') b.amount = (op.v === '' || op.v === null) ? null : Number(op.v);   // 扣款日（due）由伺服器讀帳單填，App 不改
  else b.paid = op.v;
}
function saveCache() {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ data: S.data, syncedAt: S.syncedAt })); } catch (e) {}
}

// 轉帳期限：帳單上讀到扣款日（繳款截止日）就用「扣款日前一天」；沒有就用「結帳日＋轉帳天數」估算
function parseYmd(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || '').trim());
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
function deadlineOf(month, bk, bl) {
  const debit = bl ? parseYmd(bl.due) : null;
  if (debit) return { dl: addDays(debit, -1), debit };
  return { dl: addDays(billDate(month, bk.billDay), bk.payDays), debit: null };
}
// 說明文字：「轉帳期限 12/24（扣款日 12/25）」或「轉帳期限約 12/20（估算）」
function deadlineText(x) {
  return x.debit ? '轉帳期限 ' + md(x.dl) + '（扣款日 ' + md(x.debit) + '）' : '轉帳期限約 ' + md(x.dl) + '（估算）';
}

// 一家銀行某個月的狀態
function status(month, bk, t) {
  const bl = billOf(month, bk.name);
  const bd = billDate(month, bk.billDay);
  const notify = addDays(bd, bk.buffer);
  const { dl, debit } = deadlineOf(month, bk, bl);
  const amount = bl ? bl.amount : null;
  if (amount === null) {
    if (t < bd) {
      const n = dayDiff(bd, t);
      return { k: 'future', bd, dl, debit, text: n === 1 ? '明天結帳' : (n <= 7 ? n + ' 天後結帳' : bk.billDay + ' 號結帳') };
    }
    if (t < notify) return { k: 'waiting', bd, dl, debit, text: '等帳單 ' + md(notify) };
    return { k: 'fill', bd, dl, debit, text: '帳單到了，填金額' };
  }
  if (amount === 0) return { k: 'zero', bd, dl, debit, amount, text: '本期無消費' };
  if (amount < 0) return { k: 'credit', bd, dl, debit, amount, text: '退款／溢繳' };
  if (bl.paid) return { k: 'paid', bd, dl, debit, amount, text: '已轉帳' };
  const left = dayDiff(dl, t);
  return {
    k: 'unpaid', bd, dl, debit, amount, left,
    text: left > 0 ? md(dl) + ' 前轉' : (left === 0 ? '今天到期' : '逾期 ' + (-left) + ' 天'),
    cls: left < 0 ? 'late' : 'due'
  };
}

// 本月和上月還要處理的事
function pending() {
  const t = today(), cur = curMonth(), out = [];
  [prevMonth(cur), cur].forEach((m) => banks().forEach((bk) => {
    const st = status(m, bk, t);
    if (st.k === 'unpaid' || (st.k === 'fill' && !bk.idle)) out.push(Object.assign({ month: m, bank: bk }, st));
  }));
  return out.sort((a, b) => a.dl - b.dl);
}

// 閒置但這個月有帳單的銀行，自動回到正常列表
function isShownActive(bk) {
  if (!bk.idle) return true;
  const cur = curMonth();
  const a = billOf(cur, bk.name);
  const p = billOf(prevMonth(cur), bk.name);
  return (a && a.amount > 0) || (p && p.amount > 0 && !p.paid);
}

// ---------- 載入與同步 ----------
async function load() {
  if (!window.CM_MOCK && !token.get()) { S.needSetup = true; render(); return; }
  S.refreshing = true;
  if (S.data) renderHeaderOnly(); else render();
  try {
    const data = await api.list();
    queue.items.forEach((op) => applyOp(data, op));   // 還沒送出的修改疊在最新資料上
    S.data = data;
    S.syncedAt = Date.now();
    saveCache();
  } catch (e) {
    if (e instanceof TokenError) { token.clear(); S.needSetup = true; S.setupError = '金鑰不正確或已更換，請重新輸入'; }
    else if (S.data) toast('無法更新，先顯示上次的資料');
    else S.loadError = e.message;
  } finally {
    S.refreshing = false;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'SELECT') && !S.needSetup && S.data) {
      renderHeaderOnly();                                   // 正在輸入：不打斷，只更新時間
      if (S.view.name === 'query') patch('results', resultsHtml());
    } else render();
  }
  flush();
}

async function flush() {
  if (!queue.items.length) return;
  const r = await queue.flush();
  if (r.busy) return;   // 已經有一次在送出，不要重複呼叫（以前這裡會無限循環，整個 App 卡死）
  if (r.error) {
    if (r.error instanceof TokenError) { token.clear(); S.needSetup = true; render(); return; }
    if (r.error instanceof ServerError) { toast('有一筆修改被拒絕：' + r.error.message); load(); return; }
    renderHeaderOnly();                       // 網路不通：顯示「待同步」
    return;
  }
  if (queue.items.length) flush(); else renderHeaderOnly();
}

// 套用一個修改：先改畫面，再排入佇列送出；可復原
function doOp(op, label, withUndo = true, inverseOverride) {
  let inverse = inverseOverride || null;
  if (!inverse && (op.t === 'amount' || op.t === 'paid')) {
    const prev = billOf(op.month, op.bank);
    inverse = op.t === 'amount'
      ? { t: 'amount', month: op.month, bank: op.bank, v: prev && prev.amount != null ? prev.amount : '' }
      : { t: 'paid', month: op.month, bank: op.bank, v: !!(prev && prev.paid) };
  }
  if (!inverse) withUndo = false;
  applyOp(S.data, op);
  saveCache();
  queue.add(op);
  refreshAfterOp(op.bank);
  flush();
  if (label) toast(label, withUndo ? () => doOp(inverse, '已復原', false) : null);
}
function refreshAfterOp(bank) {
  if (S.view.name === 'month' && bank) patchMonth(); else render();
}

// ---------- 提示 ----------
let toastTimer;
function toast(msg, undo) {
  $toast.innerHTML = '<span>' + esc(msg) + '</span><button type="button">復原</button>';
  $toast.classList.toggle('has-undo', !!undo);
  $toast.classList.add('show');
  $toast.querySelector('button').onclick = () => { $toast.classList.remove('show'); if (undo) undo(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove('show'), undo ? 5000 : 2200);
}

// ---------- 畫面 ----------
function go(view) { S.view = view; render(); window.scrollTo(0, 0); }

function render() {
  if (S.needSetup) { $app.innerHTML = setupHtml(); return; }
  if (!S.data) {
    $app.innerHTML = S.loadError
      ? '<div class="state"><b>讀取資料時發生問題</b>' + esc(S.loadError) + '<br><button class="btn" data-act="refresh" style="margin-top:16px">再試一次</button></div>'
      : '<header class="hd"><div class="hd-bar"><span class="hd-label">讀取中…</span></div><div class="hd-total" style="opacity:.35">$—</div></header><main><div class="skel" style="height:60px;margin-bottom:12px"></div><div class="skel" style="height:220px"></div></main>';
    return;
  }
  const v = S.view.name;
  let html = '';
  if (v === 'home') html = homeHtml();
  else if (v === 'query') html = queryHtml();
  else if (v === 'month') html = monthHtml();
  else if (v === 'calendar') html = calendarHtml();
  else if (v === 'stats') html = statsHtml();
  else if (v === 'settings') html = settingsHtml();
  else if (v === 'records') html = recordsHtml();
  if (v === 'home' || v === 'query' || v === 'records') html += tabsHtml();
  $app.innerHTML = html;
  if (v === 'month' && S.view.hl) {
    S.view.hl = false;
    const el = document.querySelector('#mlist .acc-open');
    if (el) {
      el.scrollIntoView({ block: 'center' });
      const inp = el.querySelector('input');
      if (inp && inp.value === '') inp.focus();
      setTimeout(() => { S.view.flash = ''; el.classList.remove('flash'); }, 1600);
    }
  }
}
function renderHeaderOnly() {
  const el = document.getElementById('sync');
  if (el) { el.outerHTML = syncHtml(); return; }
  const a = document.activeElement;
  if (!(a && (a.tagName === 'INPUT' || a.tagName === 'SELECT'))) render();   // 正在輸入時不重畫
}
const cssId = (s) => encodeURIComponent(s).replace(/%/g, '_');

function tabsHtml() {
  return '<nav class="tabs">' +
    '<button class="tab" data-act="tab" data-tab="home"' + (S.view.name === 'home' ? ' aria-current="page"' : '') + '>' + ICON.bill + '帳單</button>' +
    '<button class="tab" data-act="tab" data-tab="query"' + (S.view.name === 'query' ? ' aria-current="page"' : '') + '>' + ICON.search + '選卡</button>' +
    '<button class="tab" data-act="tab" data-tab="records"' + (S.view.name === 'records' ? ' aria-current="page"' : '') + '>' + ICON.list + '紀錄</button>' +
    '</nav>';
}
function syncHtml() {
  const n = queue.items.length;
  const t = S.refreshing ? '更新中…' : (S.syncedAt ? rel(S.syncedAt) + '更新' : '尚未更新');
  return '<button id="sync" class="hd-sync" data-act="refresh">' + t + (n ? '・待同步 ' + n + ' 筆' : '') + '・點此重新整理</button>';
}
function backBar(title, right, backAct) {
  return '<div class="hd-bar"><button class="hd-back" data-act="' + (backAct || 'back') + '">‹ 返回</button><span class="hd-title">' + title + '</span>' + (right || '') + '</div>';
}

// ===== 帳單（首頁）=====
function homeHtml() {
  const t = today(), cur = curMonth();
  const pend = pending();
  const unpaid = pend.filter((x) => x.k === 'unpaid');
  const fills = pend.filter((x) => x.k === 'fill');
  const total = unpaid.reduce((s, x) => s + x.amount, 0);
  const curBills = S.data.bills.filter((b) => b.month === cur && b.amount != null);
  const curSum = curBills.reduce((s, b) => s + b.amount, 0);

  const chips = unpaid.length
    ? unpaid.map((x) => '<button class="chip" data-act="pay" data-month="' + x.month + '" data-bank="' + esc(x.bank.name) + '"><span class="dot" style="background:' + esc(x.bank.color) + '"></span>' + esc(x.bank.name.replace('銀行', '')) + ' ' + (x.left > 0 ? '剩 ' + x.left + ' 天' : esc(x.text)) + '<span class="tick">✓</span></button>').join('')
    : '<span style="font-size:13px;opacity:.85">' + (fills.length ? '有 ' + fills.length + ' 家帳單等你填金額' : '目前沒有要轉帳的') + '</span>';

  // 下一個結帳日（不含閒置）
  let next = null;
  banks().filter((b) => !b.idle).forEach((b) => {
    let d = billDate(cur, b.billDay);
    if (d < t) d = billDate(ym(new Date(t.getFullYear(), t.getMonth() + 1, 1)), b.billDay);
    if (!next || d < next.d) next = { d, b };
  });
  const nextHtml = next
    ? '<button class="hd-next" data-act="calendar"><span class="dot" style="background:' + esc(next.b.color) + '"></span><span>下一個結帳日・' + esc(next.b.name) + ' ' + md(next.d) + '</span><span class="r">' + (dayDiff(next.d, t) === 0 ? '今天' : dayDiff(next.d, t) === 1 ? '明天' : dayDiff(next.d, t) + ' 天後') + ' ›</span></button>'
    : '';

  let h = '<header class="hd">' +
    '<div class="hd-bar"><span class="hd-label">待轉帳</span><button class="hd-link" data-act="month" data-month="' + cur + '">' + mon(cur) + ' 月明細 ›</button><button class="hd-gear" data-act="settings" aria-label="卡片與設定">' + ICON.gear + '</button></div>' +
    '<div class="hd-total num">' + money(total) + '</div>' +
    '<div class="hd-sub">本月帳單合計 ' + money(curSum) + '（已填 ' + curBills.length + ' 家）</div>' +
    '<div class="chips">' + chips + '</div>' + nextHtml + syncHtml() +
    '</header><div class="ptr" id="ptr"></div><main>';

  // 本月各家
  const active = banks().filter(isShownActive).sort(byDay);
  const idle = banks().filter((b) => !isShownActive(b)).sort(byDay);
  const rowHtml = (b) => {
    const st = status(cur, b, t);
    const bl = billOf(cur, b.name);
    const amt = bl && bl.amount != null ? money(bl.amount) : '—';
    const cls = st.k === 'unpaid' ? st.cls : (st.k === 'paid' ? 'done' : '');
    const muted = st.k === 'zero' ? ' muted' : '';
    return '<button class="row' + muted + '" data-act="month" data-month="' + cur + '" data-bank="' + esc(b.name) + '"><span class="dot" style="background:' + esc(b.color) + '"></span><span class="name">' + esc(b.name) + '</span><span class="amt num">' + amt + '</span><span class="st ' + cls + '">' + esc(st.text) + '</span></button>';
  };
  // 帳單到了、還沒填金額的那家：直接在清單這一行展開輸入框
  const fillRow = (x) => '<div class="row-fill"><div class="fill-top"><span class="dot" style="background:' + esc(x.bank.color) + '"></span><span class="name">' + esc(x.bank.name) + (x.month !== cur ? ' <span class="fm">' + mon(x.month) + ' 月帳單</span>' : '') + '</span><span class="hint">帳單到了，填金額</span></div>' +
    '<div class="fill-in"><label class="sr" for="fill-' + x.month + '-' + cssId(x.bank.name) + '">' + esc(x.bank.name) + ' 金額</label><input class="inp" id="fill-' + x.month + '-' + cssId(x.bank.name) + '" type="number" inputmode="numeric" placeholder="輸入金額" data-enter="save-fill" data-month="' + x.month + '" data-bank="' + esc(x.bank.name) + '">' +
    '<button class="btn" data-act="save-fill" data-input="fill-' + x.month + '-' + cssId(x.bank.name) + '" data-month="' + x.month + '" data-bank="' + esc(x.bank.name) + '">儲存</button></div>' +
    '<div class="fill-note">' + x.bank.billDay + ' 號結帳・' + esc(deadlineText(x)) + '</div></div>';
  const fillKey = new Set(fills.map((x) => x.month + '|' + x.bank.name));
  const prevFills = fills.filter((x) => x.month !== cur);
  h += '<div class="sec">本月各家・點一家可以看明細</div><div class="box">' +
    prevFills.map(fillRow).join('') +
    active.map((b) => fillKey.has(cur + '|' + b.name) ? fillRow(fills.find((x) => x.month === cur && x.bank.name === b.name)) : rowHtml(b)).join('') + '</div>';
  if (idle.length) {
    const any = idle.some((b) => { const x = billOf(cur, b.name); return x && x.amount != null && x.amount !== 0; });
    h += '<button class="fold" data-act="idle-fold" aria-expanded="' + S.idleOpen + '"><span class="l">閒置 ' + idle.length + ' 家：' + idle.map((b) => esc(b.name.replace('銀行', ''))).join('、') + (any ? '' : '（本期沒帳單）') + '</span><span>' + (S.idleOpen ? '收起' : '展開 ›') + '</span></button>';
    if (S.idleOpen) h += '<div class="box" style="margin-top:8px">' + idle.map(rowHtml).join('') + '</div>';
  }
  h += '<button class="wide" data-act="calendar">' + ICON.cal + '結帳日曆</button>';

  h += '</main>';
  return h;
}

function chartHtml() {
  const ms = months().slice(-6);
  if (ms.length < 3) return '';
  const cur = curMonth();
  const vals = ms.map(monthTotal);
  const hasCur = ms[ms.length - 1] === cur;
  const li = hasCur ? ms.length - 2 : ms.length - 1;        // 最近一個完整月份
  const lastV = vals[li], prevV = vals[li - 1];
  const pct = prevV ? Math.round((lastV - prevV) / prevV * 100) : 0;
  const delta = !prevV ? '' : pct === 0 ? '與上月持平' : '較 ' + mon(ms[li - 1]) + ' 月' + (pct > 0 ? '增加 ' : '減少 ') + Math.abs(pct) + '%';
  const W = Math.max(260, Math.min(window.innerWidth || 390, 520) - 32), H = 96, P = 8;   // 用實際寬度畫，圓點才不會被拉成橢圓
  const mx = Math.max(...vals), mn = Math.min(...vals), span = Math.max(mx - mn, 1);
  const pts = vals.map((v, i) => [P + i * (W - 2 * P) / (vals.length - 1), H - P - (v - mn) / span * (H - 2 * P)]);
  const f = (p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1);
  const solidPts = pts.slice(0, li + 1);
  const solid = solidPts.map((p, i) => (i ? 'L' : 'M') + f(p)).join(' ');
  const area = solid + ' L' + solidPts[solidPts.length - 1][0].toFixed(1) + ' ' + H + ' L' + pts[0][0].toFixed(1) + ' ' + H + ' Z';
  const dash = hasCur ? '<path d="M' + f(pts[li]) + ' L' + f(pts[li + 1]) + '" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-dasharray="3 4" stroke-linecap="round" opacity="0.8"/>' +
    '<circle cx="' + pts[li + 1][0].toFixed(1) + '" cy="' + pts[li + 1][1].toFixed(1) + '" r="3.5" fill="var(--bg)" stroke="var(--accent)" stroke-width="1.5"/>' : '';
  const labels = ms.map((m, i) => {
    const last = i === ms.length - 1;
    const pos = last ? 'right:0;transform:none' : (i === 0 ? 'left:0;transform:none' : 'left:' + pts[i][0].toFixed(1) + 'px');
    return '<span class="' + (hasCur && last ? 'now' : i === li ? 'last' : '') + '" style="' + pos + '">' + mon(m) + ' 月</span>';
  }).join('');
  return '<div class="sec" style="margin-top:22px">歷史・近六個月刷卡</div>' +
    '<div class="chart-head"><span class="v num">' + mon(ms[li]) + ' 月 ' + money(lastV) + '</span><span class="d' + (pct > 0 ? ' up' : '') + '">' + delta + '</span></div>' +
    '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="display:block;overflow:visible" role="img" aria-label="近六個月刷卡金額">' +
    '<defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#B08050" stop-opacity="0.22"/><stop offset="1" stop-color="#B08050" stop-opacity="0"/></linearGradient></defs>' +
    '<line x1="0" y1="' + (H - 0.5) + '" x2="' + W + '" y2="' + (H - 0.5) + '" stroke="var(--line)" stroke-width="1"/>' +
    '<path d="' + area + '" fill="url(#cg)"/>' +
    '<path d="' + solid + '" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>' + dash +
    pts.slice(0, li).map((p) => '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="2.5" fill="var(--accent)"/>').join('') +
    '<circle cx="' + pts[li][0].toFixed(1) + '" cy="' + pts[li][1].toFixed(1) + '" r="4.5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>' +
    '</svg><div class="chart-labels" style="width:' + W + 'px">' + labels + '</div>' +
    (hasCur ? '<div class="chart-note">虛線和空心點：本月還沒結算完</div>' : '');
}

function historyHtml() {
  const ms = months();
  const years = [...new Set(ms.map(yr))].sort().reverse();
  if (!S.yearsInit && years.length) { S.years.add(years[0]); S.yearsInit = true; }   // 當年預設展開
  let h = '<div class="sec" style="margin-top:22px">歷史帳單</div><div class="box acc">';
  years.forEach((y) => {
    const open = S.years.has(y);
    const yms = ms.filter((m) => yr(m) === y).reverse();
    const row = '<button class="row" data-act="year" data-year="' + y + '" aria-expanded="' + open + '"><span class="name">' + y + ' 年</span><span class="st num">' + money(yms.reduce((x, m) => x + monthTotal(m), 0)) + '</span><span class="chev' + (open ? ' up' : '') + '">›</span></button>';
    if (!open) { h += row; return; }
    let body = '<div class="box">' + yms.map((m) => {
      const dots = banks().slice().sort(byDay).map((b) => {
        const x = billOf(m, b.name);
        if (!x || x.amount == null) return '<i style="border-color:var(--line)"></i>';
        if (x.amount === 0) return '';
        return '<i style="border-color:' + esc(b.color) + ';background:' + (x.paid ? esc(b.color) : 'transparent') + '"></i>';
      }).join('');
      return '<button class="month" data-act="month" data-month="' + m + '"><span class="m">' + mon(m) + ' 月</span><span class="dots">' + dots + '</span><span class="v num">' + money(monthTotal(m)) + '</span><span class="chev">›</span></button>';
    }).join('') + '</div>';
    body += '<button class="wide" data-act="stats" data-year="' + y + '">' + y + ' 年度統計 ›</button>';
    h += '<div class="acc-open">' + row + '<div class="acc-body">' + body + '</div></div>';
  });
  return h + '</div><div class="foot">圓點：實心＝已轉帳、空心＝還沒轉、灰框＝還沒填。點月份可以修改金額。</div>';
}

// ===== 紀錄 =====
// 可收合的一列：收起時只顯示標題和摘要，點開在原地展開（跟設定頁同一種操作）
function foldRow(key, title, sub, bodyFn) {
  const on = !!S.rec[key];
  const row = '<button class="row" data-act="rec" data-key="' + key + '" aria-expanded="' + on + '"><span class="name">' + title + '</span><span class="st">' + esc(sub) + '</span><span class="chev' + (on ? ' up' : '') + '">›</span></button>';
  return on ? '<div class="acc-open">' + row + '<div class="acc-body">' + bodyFn() + '</div></div>' : row;
}
// 券的校正說明：依券的綁定方式產生，不寫死某一張券
function promoFixNote(p) {
  const per = p.per === 'quarter' ? '這一季' : '這個月';
  const card = p.card.replace('聯名卡', '').replace(/ ?卡$/, '');
  const how = p.pay ? '用 ' + E.PAY_NAME[p.pay] + ' 綁 ' + card + ' 刷了多少（看 ' + E.PAY_NAME[p.pay] + ' App 的交易紀錄）' : '用 ' + card + ' 在活動通路刷了多少';
  return '輸入' + per + how + '，App 會換算已拿的加碼。';
}
const tagsHtml = (tags) => '<div class="qtags">' + (tags || []).map((x) => '<span class="qtag' + (x.w ? ' w' : '') + '"' + (x.tip ? ' title="' + esc(x.tip) + '"' : '') + '>' + esc(x.t) + (x.tip && x.w ? '・' + esc(x.tip) : '') + '</span>').join('') + '</div>';
function recordsHtml() {
  const t = today(), cur = curMonth();
  let h = '<header class="hd"><div class="hd-bar"><span class="hd-title">紀錄</span><button class="hd-gear" style="margin-left:auto" data-act="settings" aria-label="卡片與設定">' + ICON.gear + '</button></div></header><main>';
  if (E) {
    const chName = (id) => {
      if (id.charAt(0) === '#') return '額度校正';
      const sp = E.splitCh(id);
      return (E.chById[sp.ch] ? E.chById[sp.ch].name : sp.ch) + (sp.pay !== 'card' ? '（' + (E.PAY_NAME[sp.pay] || sp.pay) + '）' : '');
    };
    const short = (n) => n.replace('聯名卡', '').replace(/ ?卡$/, '');
    const cards = S.data.cards || [];
    const subs = S.data.subs || [];

    // 1. 本月額度
    const owned = new Set(cards.filter((c) => c.recommend !== false).map((c) => c.name));
    h += '<div class="sec">' + (t.getMonth() + 1) + ' 月額度</div><div class="box acc">' + E.groups.filter((g) => owned.has(g.card)).map((g) => {
      const u = E.usage(g.id, S.data.ledger, S.data.subs, t);
      const open = S.fixOpen === g.id;
      return '<div class="quota"><div class="qh"><span class="l">' + esc(g.label) + '</span><span class="v num">剩 ' + money(u.remaining) + '</span></div>' +
        '<div class="qbar"><i style="width:' + Math.min(100, Math.round(u.used / g.cap * 100)) + '%"></i></div>' +
        '<div class="qs"><span>已用 ' + money(u.used) + ' / ' + money(g.cap) + (u.reserved ? '（含固定扣款 ' + money(u.reserved) + '）' : '') + '</span><button class="r" data-act="fix-open" data-g="' + g.id + '">' + (open ? '取消' : '校正') + '</button></div>' +
        tagsHtml(g.tags) +
        (open ? '<div class="fill-in"><label class="sr" for="fix-' + g.id + '">' + esc(g.label) + ' 實際已累積</label><input class="inp" id="fix-' + g.id + '" type="number" inputmode="numeric" placeholder="銀行 App 顯示的本月累積"><button class="btn" data-act="fix" data-g="' + g.id + '">校正</button></div><div class="fill-note">' + esc(g.note) + '</div>' : '') +
        '</div>';
    }).join('') +
      myPromos().filter(promoOn).map((p) => {
        const u = E.promoUsage(p, S.data.ledger, t);
        const fid = 'p:' + p.id, open = S.fixOpen === fid;
        return '<div class="quota"><div class="qh"><span class="l">' + esc(p.label) + '</span><span class="v num">剩 ' + money(u.remaining) + ' 回饋</span></div>' +
          '<div class="qbar"><i style="width:' + Math.min(100, Math.round(u.used / p.cap * 100)) + '%"></i></div>' +
          '<div class="qs"><span>' + (p.per === 'quarter' ? '本季' : '本月') + '已拿 ' + money(u.used) + ' / ' + money(p.cap) + '</span><button class="r" data-act="fix-open" data-g="' + fid + '">' + (open ? '取消' : '校正') + '</button></div>' +
          tagsHtml(p.tags) +
          (open ? '<div class="fill-in"><label class="sr" for="fix-' + fid + '">' + esc(p.label) + ' 已刷</label><input class="inp" id="fix-' + fid + '" type="number" inputmode="numeric" placeholder="' + (p.per === 'quarter' ? '這一季' : '這個月') + '已刷多少"><button class="btn" data-act="fix" data-g="' + fid + '">校正</button></div><div class="fill-note">' + esc(promoFixNote(p)) + '</div>' : '') +
          '</div>';
      }).join('') +
      foldRow('subs', '固定扣款', subs.length ? subs.length + ' 筆・每月 ' + money(subs.reduce((x, y) => x + y.amount, 0)) : '還沒有', () => {
        const cardOpts = cards.filter((c) => E.cardByName[c.name]).map((c) => '<option>' + esc(c.name) + '</option>').join('');
        const chOpts = E.channels.filter((c) => c.cat !== '海外實體' && !c.pay).map((c) => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join('');
        return '<div class="box">' + (subs.length ? subs.map((x) => '<div class="set-row"><div class="t"><div>' + esc(x.name) + ' <span class="num">' + money(x.amount) + '</span></div><div>' + esc(short(x.card)) + '・每月 ' + x.day + ' 號・' + esc(chName(x.channel)) + (E.groupOf(x.card, x.channel) ? '・佔加碼額度' : '') + '</div></div><button class="btn ghost" data-act="sub-del" data-id="' + esc(x.id) + '">刪除</button></div>').join('') : '<div class="log">還沒有固定扣款</div>') + '</div>' +
          '<details class="box add"><summary>＋ 新增固定扣款</summary>' +
          '<label class="field" for="subName">名稱</label><input class="txt" id="subName" placeholder="例如 AI 訂閱">' +
          '<label class="field" for="subCard">用哪張卡</label><select class="txt" id="subCard">' + cardOpts + '</select>' +
          '<label class="field" for="subCh">通路</label><select class="txt" id="subCh">' + chOpts + '</select>' +
          '<div style="display:flex;gap:8px"><div style="flex:1"><label class="field" for="subAmt">金額</label><input class="txt num" id="subAmt" type="number" inputmode="numeric"></div><div style="width:110px"><label class="field" for="subDay">每月幾號</label><input class="txt num" id="subDay" type="number" inputmode="numeric" min="1" max="31"></div></div>' +
          '<button class="btn" style="width:100%;margin-top:12px" data-act="sub-add">新增</button></details>';
      }) + '</div>';

    // 2. 本月刷卡（預設收合）
    const list = (S.data.ledger || []).filter((e) => String(e.date).slice(0, 7) === cur).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const sum = list.filter((e) => e.source !== '校正').reduce((x, e) => x + e.amount, 0);
    h += '<div class="box acc" style="margin-top:12px">' + foldRow('led', '選卡記下的', list.length ? list.filter((e) => e.source !== '校正').length + ' 筆・' + money(sum) : '這個月還沒有', () =>
      '<div class="foot" style="margin:0 0 8px">只含選卡記下的</div><div class="box">' + (list.length ? list.map((e) => '<div class="led"><span class="d num">' + mon(e.date.slice(0, 7)) + '/' + parseInt(e.date.slice(8), 10) + '</span><span class="m"><span class="c">' + esc(chName(e.channel)) + (e.source !== '查卡' ? ' <i>' + esc(e.source) + '</i>' : '') + '</span><span class="k">' + esc(short(e.card)) + '</span></span><span class="a num">' + money(e.amount) + '</span>' +
        '<button class="x" data-act="led-del" data-id="' + esc(e.id) + '" aria-label="刪除這筆">×</button></div>').join('')
        : '<div class="log">這個月還沒有記錄</div>') + '</div>') + '</div>';
  }
  // 3. 歷史：折線圖 + 歷年帳單 + 年度統計
  h += chartHtml() + historyHtml() + '</main>';
  return h;
}

// ===== 月份明細（一行一家，點開編輯）=====
function monthHead(m) {
  const t = today();
  const rows = banks().map((b) => status(m, b, t));
  const unpaid = rows.filter((x) => x.k === 'unpaid').length;
  const filled = S.data.bills.some((b) => b.month === m && b.amount != null);
  const st = unpaid ? unpaid + ' 筆未轉帳' : (filled ? '已結清' : '尚未填寫');
  return '<header class="hd" id="mhd">' + backBar(yr(m) + ' 年 ' + mon(m) + ' 月', '<span class="hd-link" style="opacity:.75">' + st + '</span>') +
    '<div class="hd-total num">' + money(monthTotal(m)) + '</div></header>';
}
function monthRows(m) { return banks().slice().sort((a, b) => (a.idle - b.idle) || byDay(a, b)); }
function monthRowHtml(m, b) {
  const t = today();
  const bl = billOf(m, b.name);
  const st = status(m, b, t);
  const amount = bl ? bl.amount : null;
  const on = S.view.open === b.name;
  const cls = st.k === 'unpaid' ? st.cls : (st.k === 'paid' ? 'done' : (st.k === 'fill' && !b.idle ? 'due' : ''));
  const stText = st.k === 'fill' ? (b.idle ? '有帳單再填' : '待填金額') : st.text;
  const row = '<button class="row' + (st.k === 'zero' && !on ? ' muted' : '') + '" data-act="mrow" data-bank="' + esc(b.name) + '" aria-expanded="' + on + '"><span class="dot" style="background:' + esc(b.color) + '"></span>' +
    '<span class="name">' + esc(b.name) + '</span><span class="amt num">' + (amount == null ? '—' : money(amount)) + '</span><span class="st ' + cls + '">' + esc(stText) + '</span></button>';
  if (!on) return row;
  const canPay = amount != null && amount > 0;
  const paid = !!(bl && bl.paid) && canPay;
  const id = 'medit-' + cssId(b.name);
  const info = b.billDay + ' 號結帳' + (st.dl ? '・' + deadlineText(st) : '');
  return '<div class="acc-open' + (S.view.flash === b.name ? ' flash' : '') + '">' + row + '<div class="acc-body">' +
    '<div class="medit"><button class="btn ghost pm" data-act="neg" data-input="' + id + '" aria-label="切換正負號（退款用）">±</button>' +
    '<label class="sr" for="' + id + '">' + esc(b.name) + ' 金額</label><input class="inp" id="' + id + '" type="text" inputmode="numeric" autocomplete="off" placeholder="輸入金額" value="' + (amount == null ? '' : amount) + '" data-enter="msave" data-bank="' + esc(b.name) + '">' +
    '<button class="btn" data-act="msave" data-bank="' + esc(b.name) + '">儲存</button></div>' +
    '<div class="fill-note">' + esc(info) + '</div>' +
    '<div class="set-row"><div class="t"><div>已轉帳到扣款帳戶</div><div>' + (paid ? (bl.paidAt ? '標記於 ' + esc(String(bl.paidAt).slice(5, 16)) : '已標記') : '') + '</div></div>' +
    '<button class="switch" role="switch" aria-checked="' + paid + '" aria-label="' + esc(b.name) + ' 已轉帳" data-act="toggle-paid" data-month="' + m + '" data-bank="' + esc(b.name) + '"' + (canPay ? '' : ' disabled') + '></button></div>' +
    '</div></div>';
}
function monthListHtml(m) {
  let seenIdle = false;
  return monthRows(m).map((b) => {
    const div = b.idle && !seenIdle ? '<div class="mdiv">閒置</div>' : '';
    if (b.idle) seenIdle = true;
    return div + monthRowHtml(m, b);
  }).join('');
}
function monthHtml() {
  const m = S.view.month;
  return monthHead(m) + '<main><div class="box acc mlist" id="mlist">' + monthListHtml(m) + '</div>' +
    '</main>';
}
function patchMonth() {
  const m = S.view.month;
  const hd = document.getElementById('mhd');
  if (hd) hd.outerHTML = monthHead(m);
  const list = document.getElementById('mlist');
  if (list) list.innerHTML = monthListHtml(m);
}
function saveMonth(bank) {
  const m = S.view.month;
  const input = document.getElementById('medit-' + cssId(bank));
  if (!input) return;
  const raw = input.value.trim().replace(/[,\s$]/g, '');
  if (raw !== '' && !/^-?\d+(\.\d+)?$/.test(raw)) { toast('金額格式不正確'); input.focus(); return; }
  const bl = billOf(m, bank);
  const old = bl && bl.amount != null ? String(bl.amount) : '';
  // 下一家：同月、還沒填、帳單已經到了的
  const t = today();
  const order = monthRows(m);
  const idx = order.findIndex((b) => b.name === bank);
  const next = order.slice(idx + 1).concat(order.slice(0, idx)).find((b) => b.name !== bank && !b.idle && status(m, b, t).k === 'fill');
  S.view.open = next ? next.name : '';
  S.view.flash = '';
  if (raw === old) { patchMonth(); focusOpen(); return; }
  doOp({ t: 'amount', month: m, bank, v: raw === '' ? '' : Number(raw) }, bank + (raw === '' ? ' 金額已清空' : ' 已存 ' + money(Number(raw))));
  focusOpen();
}
function focusOpen() {
  if (!S.view.open) return;
  const el = document.getElementById('medit-' + cssId(S.view.open));
  if (el) { el.focus(); el.closest('.acc-open').scrollIntoView({ block: 'nearest' }); }
}

// ===== 結帳日曆 =====
function calendarHtml() {
  const t = today(), cur = curMonth();
  const y = t.getFullYear(), mo = t.getMonth();
  const days = new Date(y, mo + 1, 0).getDate();
  const first = new Date(y, mo, 1).getDay();
  const list = banks().filter((b) => !b.idle);
  const bill = {}, due = {};
  list.forEach((b) => {
    const bd = billDate(cur, b.billDay).getDate();
    (bill[bd] = bill[bd] || []).push(b);
    const { dl } = deadlineOf(cur, b, billOf(cur, b.name));
    if (dl.getMonth() === mo && dl.getFullYear() === y) (due[dl.getDate()] = due[dl.getDate()] || []).push(b);
  });
  let cells = ['日', '一', '二', '三', '四', '五', '六'].map((x) => '<div class="h">' + x + '</div>').join('');
  for (let i = 0; i < first; i++) cells += '<div class="c"></div>';
  for (let d = 1; d <= days; d++) {
    const b = bill[d], u = due[d];
    const cls = 'n' + (b ? ' bill' : '') + (d === t.getDate() ? ' today' : '') + (!b && d < t.getDate() ? ' past' : '');
    cells += '<div class="c"><span class="' + cls + '"' + (b ? ' style="background:' + esc(b[0].color) + '"' : '') + '>' + d + '</span><span class="p"' + (u ? ' style="background:' + esc(u[0].color) + '"' : '') + '></span></div>';
  }
  const ev = [];
  list.forEach((b) => {
    const bd = billDate(cur, b.billDay);
    ev.push({ d: bd, b, tag: '結帳' });
    const x = deadlineOf(cur, b, billOf(cur, b.name));
    ev.push({ d: x.dl, b, tag: x.debit ? '轉帳期限' : '轉帳期限（估）' });
    if (x.debit) ev.push({ d: x.debit, b, tag: '扣款日' });
  });
  ev.sort((a, b) => a.d - b.d || (a.tag === '結帳' ? -1 : 1));
  const rows = ev.map((e) => '<div class="row' + (e.d < t ? ' muted' : '') + '"><span class="num" style="width:44px;font-size:14px">' + md(e.d) + '</span><span class="dot" style="background:' + esc(e.b.color) + '"></span><span class="name">' + esc(e.b.name) + '</span><span class="st' + (e.tag.indexOf('轉帳期限') === 0 ? ' due' : '') + '">' + e.tag + '</span></div>').join('');
  return '<header class="hd">' + backBar(y + ' 年 ' + (mo + 1) + ' 月') +
    '<div class="legend"><span><span class="dot" style="width:12px;height:12px;background:var(--accent)"></span>結帳日</span><span><span class="dot" style="width:6px;height:6px;background:#fff"></span>轉帳期限</span></div></header>' +
    '<main><div class="cal">' + cells + '</div><div class="sec">依日期</div><div class="box">' + rows + '</div>' +
    '</main>';
}

// ===== 年度統計 =====
function statsHtml() {
  const y = S.view.year;
  const per = {};
  S.data.bills.filter((b) => yr(b.month) === y && b.amount != null && b.amount !== 0).forEach((b) => {
    per[b.bank] = per[b.bank] || { total: 0, times: 0 };
    per[b.bank].total += b.amount; per[b.bank].times += 1;
  });
  const rows = Object.keys(per).map((n) => Object.assign({ name: n }, per[n])).sort((a, b) => b.total - a.total);
  const total = rows.reduce((s, r) => s + r.total, 0);
  const max = Math.max(...rows.map((r) => r.total), 1);
  const counted = new Set(S.data.bills.filter((b) => yr(b.month) === y && b.amount).map((b) => b.month)).size;
  let h = '<header class="hd">' + backBar(y + ' 年累計刷卡') + '<div class="hd-total num">' + money(total) + '</div></header><main>';
  if (!rows.length) return h + '<div class="state"><b>' + y + ' 年還沒有消費紀錄</b></div></main>';
  h += '<div class="sec">各家累計</div>' + rows.map((r) => {
    const b = bankOf(r.name);
    return '<div class="yb"><span class="n">' + esc(r.name) + '</span><span class="t"><span class="f" style="display:block;width:' + Math.max(2, Math.round(r.total / max * 100)) + '%;background:' + esc(b ? b.color : '#8A7F70') + '"></span></span><span class="v num">' + money(r.total) + '</span></div>';
  }).join('');
  const top = rows[0];
  h += '<div class="foot" style="margin-top:14px">已統計 ' + counted + ' 個月，平均每月 ' + money(counted ? total / counted : 0) + '。<br>刷最多的是 ' + esc(top.name) + '，占今年總額的 ' + Math.round(top.total / total * 100) + '%（' + top.times + ' 個月有消費）。</div></main>';
  return h;
}

// ===== 卡片與設定（選單 + 子頁）=====
const SETTINGS = [
  { id: 'banks', title: '銀行與閒置' },
  { id: 'cards', title: '我的卡片與推薦' },
  { id: 'promos', title: '我領的券' },
  { id: 'rules', title: '回饋規則' },
  { id: 'token', title: '連線金鑰' },
  { id: 'log', title: '修改紀錄' }
];
function settingsMenuSub(id) {
  const cards = S.data.cards || [];
  if (id === 'banks') { const n = banks().filter((b) => b.idle).length; return banks().length + ' 家' + (n ? '・' + n + ' 家閒置' : ''); }
  if (id === 'cards') { const off = cards.filter((c) => c.recommend === false).length; return cards.length + ' 張' + (off ? '・' + off + ' 張不推薦' : ''); }
  if (id === 'promos') { const ps = myPromos(); const n = ps.filter(promoOn).length; return ps.length ? (n ? n + ' 張已打開' : ps.length + ' 個活動可領') : '目前沒有'; }
  if (id === 'rules') return E ? checkCount() + ' 條待查證・' + E.rules.version : '讀取中';
  if (id === 'token') return window.CM_MOCK ? '預覽模式' : '已設定';
  if (id === 'log') return '最近 40 筆修改';
  return '';
}
function checkList() {
  const list = [];
  E.rules.cards.forEach((c) => {
    if (c.c) list.push(c.name + '：' + (c.n || '待查證'));
    const byNote = {};
    Object.keys(c.rules).forEach((k) => { const r = c.rules[k]; if (r.c) { const key = r.n || '待查證'; (byNote[key] = byNote[key] || []).push(E.chById[k] ? E.chById[k].name : k); } });
    Object.keys(byNote).forEach((n) => list.push(c.name + '（' + byNote[n].join('、') + '）：' + n));
    Object.keys(c.pay || {}).forEach((k) => { const r = c.pay[k]; if (r.c) list.push(c.name + '（用' + (E.PAY_NAME[k] || k) + '付）：' + (r.n || '待查證')); });
  });
  (E.rules.promos || []).forEach((p) => { if (p.c) list.push(p.label + '：' + (p.n || '待查證')); });
  return list;
}
function checkCount() { return checkList().length; }
function settingsHtml() {
  const open = S.view.sec;
  return '<header class="hd">' + backBar('卡片與設定') + '</header><main><div class="box acc">' +
    SETTINGS.map((x) => {
      const on = x.id === open;
      const row = '<button class="row" data-act="sec" data-sec="' + x.id + '" aria-expanded="' + on + '"><span class="name">' + x.title + '</span><span class="st">' + esc(settingsMenuSub(x.id)) + '</span><span class="chev' + (on ? ' up' : '') + '">›</span></button>';
      return on ? '<div class="acc-open">' + row + '<div class="acc-body">' + sectionBody(x.id) + '</div></div>' : row;
    }).join('') +
    '</div><div class="foot" style="text-align:center;margin-top:20px">信用卡管家 v' + VERSION + '</div></main>';
}
function sectionBody(sec) {
  let h = '';
  const cards = S.data.cards || [];
  const t = today();
  if (sec === 'banks') {
    h += '<div class="box">' + banks().slice().sort(byDay).map((b) => '<div class="set-row"><div class="t"><div><span class="dot" style="background:' + esc(b.color) + ';margin-right:6px"></span>' + esc(b.name) + '</div><div>' + b.billDay + ' 號結帳・帳單約 ' + b.buffer + ' 天後到・結帳後 ' + b.payDays + ' 天內轉帳</div></div>' +
      '<button class="switch" role="switch" aria-checked="' + b.idle + '" aria-label="' + esc(b.name) + ' 閒置" data-act="idle" data-bank="' + esc(b.name) + '"></button></div>').join('') + '</div>' +
      '<div class="foot">打開＝閒置，收在下面；讀到帳單有金額會自動移出</div>';
  } else if (sec === 'cards') {
    h += '<div class="box">' + cards.map((c) => '<div class="set-row"><div class="t"><div>' + esc(c.name) + '</div><div>' + esc(c.reward) + '</div></div>' +
      '<button class="switch" role="switch" aria-checked="' + (c.recommend !== false) + '" aria-label="推薦 ' + esc(c.name) + '" data-act="cardrec" data-card="' + esc(c.name) + '"></button></div>').join('') + '</div>';
  } else if (sec === 'promos' && E) {
    const ps = myPromos();
    h += ps.length ? '<div class="box">' + ps.map((p) => {
      const on = promoOn(p);
      return '<div class="set-row"><div class="t"><div>' + esc(p.label) + (p.c ? ' <span class="tag">待查證</span>' : '') + '</div><div>' + esc(p.need) + '<br>' + esc(p.how) + '<br>到 ' + esc(p.until.slice(5).replace('-', '/')) + (p.monthly ? '・每月要重領，這個開關下個月會自動關掉' : '') + '</div></div>' +
        '<button class="switch" role="switch" aria-checked="' + on + '" aria-label="' + esc(p.label) + ' 已領券" data-act="promo" data-id="' + esc(p.id) + '"></button></div>';
    }).join('') + '</div>' : '<div class="box"><div class="log">你的卡目前沒有要領券或登錄的活動</div></div>';
    h += '<div class="foot">只存在這支手機</div>';
  } else if (sec === 'rules' && E) {
    const list = checkList();
    h += '<div class="box"><div class="set-row"><div class="t"><div>規則版本 ' + esc(E.rules.version) + '</div><div>' + E.rules.cards.length + ' 張卡、' + E.channels.length + ' 個通路</div></div></div></div>' +
      '<div class="sec">待查證（' + checkCount() + ' 條）</div><div class="box">' + list.map((x) => '<div class="log">' + esc(x) + '</div>').join('') + '</div>';
  } else if (sec === 'token') {
    h += '<div class="box"><div class="set-row"><div class="t"><div>連線金鑰</div><div>' + (window.CM_MOCK ? '預覽模式' : '已設定，只存在這支手機') + '</div></div><button class="btn ghost" data-act="token-reset">更換</button></div></div>';
  } else if (sec === 'log') {
    h += '<div class="box">' + (!S.logs ? '<div class="log">讀取中…</div>' : !S.logs.length ? '<div class="log">還沒有紀錄</div>' : S.logs.map((l) => '<div class="log"><b>' + esc(l.action) + '</b>・' + esc(l.detail) + '<br>' + esc(l.time) + '</div>').join('')) + '</div>';
  }
  return h;
}

// ===== 查卡 =====
const DEFAULT_RECENT = ['coupang', 'shopee', 'taobao', 'momo', 'ubereats', 'jp'];
const DEFAULT_PLANS = { '國泰世華 CUBE 卡': '集精選', '台新 Richart 卡': 'Pay著刷' };
function plans() { return ls.get('cm_plans', DEFAULT_PLANS); }
// 領券活動開關：每月要重領的券只在「打開的那個月」有效
function promoOn(p) {
  const v = ls.get('cm_promos', {})[p.id];
  return p.monthly ? v === curMonth() : v === true;
}
function myPromos() {
  const owned = new Set((S.data.cards || []).filter((c) => c.recommend !== false).map((c) => c.name));
  return E ? E.activePromos(today()).filter((p) => owned.has(p.card)) : [];
}
function recentIds() { return ls.get('cm_recent', DEFAULT_RECENT).filter((id) => E && E.chById[id]); }
function pushRecent(id) {
  const r = [id].concat(ls.get('cm_recent', DEFAULT_RECENT).filter((x) => x !== id)).slice(0, 8);
  ls.set('cm_recent', r);
}
function ownedCards() { return (S.data.cards || []).filter((c) => E && E.cardByName[c.name]); }

function planSelectsHtml() {
  const pl = plans();
  return ownedCards().map((c) => E.cardByName[c.name]).filter((c) => c.plans).map((c) =>
    '<label class="q-plan"><span>' + esc((c.name.match(/[A-Za-z]{3,}/) || [c.name])[0]) + ' 今日</span><select data-change="plan" data-card="' + esc(c.name) + '" aria-label="' + esc(c.name) + ' 今日方案"><option value="">未設定</option>' +
    c.plans.map((p) => '<option' + (pl[c.name] === p ? ' selected' : '') + '>' + esc(p) + '</option>').join('') + '</select></label>').join('');
}
function sugHtml() {
  if (!S.q.trim() || (S.ch && E.chById[S.ch] && S.q === E.chById[S.ch].name)) return '';
  let list = E.search(S.q).map((x) => ({ id: x.ch.id, name: x.ch.name, cat: x.ch.cat + (x.fuzzy ? '・你是不是要找' : '') }));
  let miss = false;
  if (!list.length) {
    miss = true;
    list = [['domestic', '找不到「' + S.q.trim() + '」，先用類別估算'], ['ovs', '用類別估算'], ['ovsonline', '用類別估算']]
      .map(([id, cat]) => ({ id, name: E.chById[id].name, cat }));
  }
  return '<div class="sug">' + list.map((x) => '<button class="sug-i" data-act="pick-ch" data-ch="' + x.id + '"' + (miss ? ' data-miss="1"' : '') + '><span>' + esc(x.name) + '</span><span class="c">' + esc(x.cat) + '</span></button>').join('') + '</div>';
}
function resultsHtml() {
  const amt = Number(S.amt);
  if (!S.ch) return '<div class="q-empty">選一個通路、輸入金額，就會算出該刷哪張。</div>';
  if (!(amt > 0)) return '<div class="q-empty">輸入金額就會開始算。</div>';
  const args = { channelId: S.ch, amount: amt, cards: S.data.cards, plans: plans(), ledger: S.data.ledger, subs: S.data.subs, today: today(), promoOn, pay: S.pay };
  const res = E.compute(args);
  const split = E.suggestSplit(args);
  if (!res.length) return '<div class="q-empty">沒有可以推薦的卡片。</div>';
  const shown = S.showAll ? res : res.slice(0, 3);
  const bankColor = (n) => { const b = bankOf(n); return b ? b.color : '#8A7F70'; };
  const short = (n) => n.replace('聯名卡', '').replace(/ ?卡$/, '');
  let h = '<div class="sec" style="margin-top:16px">' + esc(E.chById[S.ch].name) + (S.pay !== 'card' ? '（' + esc(E.PAY_NAME[S.pay]) + '）' : '') + ' ' + money(amt) + '：各卡回饋由高到低</div>';
  // 海外：只在標題下統一提醒一次
  const ch = E.chById[S.ch];
  if (ch.overseas) {
    const top = res[0];
    let tip = '';
    if (top.fee) tip = '海外交易：刷卡另付 ' + E.fee + '% 手續費（約 ' + money(top.fee) + '，每張卡都一樣），第一名扣掉後實拿約 ' + ((top.net - top.fee) / amt * 100).toFixed(1) + '%。';
    else if (S.pay !== 'card') tip = '用' + E.PAY_NAME[S.pay] + '付款，算國內台幣交易，不用付海外手續費。';
    if (ch.tip && S.pay === 'card') tip += ch.tip;
    if (tip) h += '<div class="q-tip">' + esc(tip) + '</div>';
  } else if (ch.tip && S.pay === 'card') {
    // 國內：換個付款方式回饋差很多的通路，刷卡時提醒一次（那張卡可能排不進前面）
    h += '<div class="q-tip">' + esc(ch.tip) + '</div>';
  }
  if (split) h += '<div class="split"><div class="sp-t">可以分兩次結帳的話，這樣刷比較多</div>' +
    [['①', split.a], ['②', split.b]].map(([n, x]) => '<div class="sp-r"><span>' + n + ' ' + esc(short(x.card)) + '</span><span class="num">' + money(x.amount) + '・' + x.rate.toFixed(1) + '%</span><button class="btn ghost sp-b" data-act="use-split" data-card="' + esc(x.card) + '" data-amt="' + x.amount + '">記這筆</button></div>').join('') +
    '<div class="sp-s">合計約 ' + money(split.total) + '，比全刷第一名多 ' + money(split.total - split.single) + '</div></div>';
  h += shown.map((r, i) => '<div class="res' + (i === 0 ? ' top' : '') + '"><div class="res-h"><span class="rk" style="background:' + esc(bankColor(r.bank)) + '">' + (i + 1) + '</span><span class="nm">' + esc(r.card) + '</span><span class="rt num">' + r.rate.toFixed(1) + '%</span></div>' +
    '<div class="res-s"><span class="res-u">' +
      (r.plan ? '<button class="plan-pill' + (r.planOn ? ' on' : '') + '" data-act="plan-pill" data-card="' + esc(r.card) + '" data-plan="' + esc(r.plan) + '">⇄ ' + (r.planOn ? esc(r.plan) : '要切 ' + esc(r.plan) + '（沒切 ' + r.planBase + '%）') + '</button>' : esc(r.unit)) +
      '</span><span class="num">約 ' + money(r.net) + '</span></div>' +
    r.notes.filter((n) => i === 0 || n.w || n.k === 'cond').map((n) => '<div class="' + (n.w ? 'nw' : 'ni') + '">' + esc(n.t) + '</div>').join('') +
    '<button class="btn ' + (i === 0 ? '' : 'ghost ') + 'res-b" data-act="use" data-card="' + esc(r.card) + '">就刷這張（記一筆）</button></div>').join('');
  if (res.length > 3) h += '<button class="fold" data-act="show-all"><span class="l">' + (S.showAll ? '收起' : '看其他 ' + (res.length - 3) + ' 張') + '</span><span>' + (S.showAll ? '⌃' : '›') + '</span></button>';
  return h;
}
function queryHtml() {
  if (!E) return '<header class="hd"><div class="hd-bar"><span class="hd-title">該刷哪張</span></div></header><main><div class="state"><b>回饋規則讀取中…</b>第一次使用需要網路</div></main>';
  const t = today();
  const recent = recentIds().map((id) => '<button class="rc' + (id === S.ch ? ' on' : '') + '" data-act="pick-ch" data-ch="' + id + '">' + esc(E.chById[id].name) + '</button>').join('');
  return '<header class="hd"><div class="hd-bar"><span class="hd-title">該刷哪張</span><span class="hd-label" style="margin-left:auto">' + (t.getMonth() + 1) + '/' + t.getDate() + '</span><button class="hd-gear" data-act="settings" aria-label="卡片與設定">' + ICON.gear + '</button></div>' +
    '<div class="q-plans">' + planSelectsHtml() + '</div></header><main>' +
    '<label class="field" for="qSearch">在哪裡刷</label><div class="q-search q-field"><input class="txt" id="qSearch" type="search" autocomplete="off" placeholder="搜尋通路，例如 酷澎、全聯、Agoda" value="' + esc(S.q) + '" data-input="q"><button class="x-clear" data-act="clear" data-field="q" aria-label="清除通路">×</button><div id="sug">' + sugHtml() + '</div></div>' +
    '<div class="field" style="margin-top:10px">最近用過</div><div class="rcs">' + recent + '</div>' +
    '<div class="field" style="margin-top:10px">怎麼付</div><div class="rcs">' + [['card', '刷卡'], ['linepay', 'LINE Pay'], ['jkopay', '街口'], ['taishinpay', '台新Pay']].map(([k, n]) => '<button class="rc' + (S.pay === k ? ' on' : '') + '" data-act="paym" data-pay="' + k + '" aria-pressed="' + (S.pay === k) + '">' + n + '</button>').join('') + '</div>' +
    '<label class="field" for="qAmt">金額</label><div class="q-field"><input class="txt num" id="qAmt" type="number" inputmode="numeric" placeholder="輸入金額" value="' + esc(S.amt) + '" data-input="amt"><button class="x-clear" data-act="clear" data-field="amt" aria-label="清除金額">×</button></div>' +
    '<div id="results">' + resultsHtml() + '</div>' +
    '<div class="foot" style="margin-top:14px">規則更新於 ' + esc(E.rules.version) + '。標「待查證」的規則還沒跟官網確認過，僅供參考。</div></main>';
}
function useCard(cardName, part) {
  const amt = part || Number(S.amt);
  const op = { t: 'txn', id: uid(), date: ymd(today()), card: cardName, channel: S.ch + (S.pay !== 'card' ? '@' + S.pay : ''), amount: amt, source: '查卡' };
  pushRecent(S.ch);
  S.amt = part ? String(Math.max(0, Number(S.amt) - part) || '') : ''; S.showAll = false;   // 拆單記完第一筆，金額自動換成剩下的
  doOp(op, '已記一筆：' + cardName.replace(/聯名卡$|卡$/, '') + ' ' + money(amt), true, { t: 'deltxn', id: op.id });
}

// ===== 首次設定（輸入金鑰）=====
function setupHtml() {
  return '<div class="setup"><h1>信用卡管家</h1><p>第一次在這支手機使用，請輸入連線金鑰。金鑰只會存在這支手機上，不會出現在網址或程式碼裡。</p>' +
    '<label class="field" for="tok">連線金鑰</label><input class="txt" id="tok" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-enter="save-token">' +
    '<button class="btn" style="width:100%;margin-top:14px" data-act="save-token">連線</button><div class="err" id="tokErr">' + esc(S.setupError) + '</div></div>';
}

// ---------- 事件 ----------
// 點搜尋或金額欄就全選，直接打字就會蓋掉
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (el.id === 'qSearch' || el.id === 'qAmt') setTimeout(() => { try { el.select(); } catch (err) {} }, 0);
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const a = el.dataset.act, month = el.dataset.month, bank = el.dataset.bank;
  if (a === 'tab') { S.tab = el.dataset.tab; go({ name: S.tab }); }
  else if (a === 'back') go({ name: S.tab });
  else if (a === 'month') go({ name: 'month', month, bank, open: bank || '', flash: bank || '', hl: !!bank });
  else if (a === 'mrow') { S.view.open = S.view.open === bank ? '' : bank; S.view.flash = ''; patchMonth(); if (S.view.open) focusOpen(); }
  else if (a === 'msave') saveMonth(bank);
  else if (a === 'neg') { const i = document.getElementById(el.dataset.input); if (i) { i.value = i.value.charAt(0) === '-' ? i.value.slice(1) : '-' + i.value; i.focus(); } }
  else if (a === 'calendar') go({ name: 'calendar' });
  else if (a === 'stats') go({ name: 'stats', year: el.dataset.year });
  else if (a === 'settings') go({ name: 'settings', sec: '' });
  else if (a === 'sec') {
    const sec = el.dataset.sec;
    S.view.sec = S.view.sec === sec ? '' : sec;
    render();
    const row = document.querySelector('[data-sec="' + sec + '"]');
    if (row && S.view.sec) row.scrollIntoView({ block: 'nearest' });
    if (S.view.sec === 'log') { S.logs = null; render(); try { S.logs = (await api.log()).log; } catch (err) { S.logs = []; toast('讀不到紀錄：' + err.message); } render(); }
  }
  else if (a === 'refresh') load();
  else if (a === 'promo') {
    const id = el.dataset.id;
    const p = E.activePromos(today()).find((x) => x.id === id);
    if (!p) return;
    const m = ls.get('cm_promos', {});
    if (promoOn(p)) delete m[id]; else m[id] = p.monthly ? curMonth() : true;
    ls.set('cm_promos', m);
    render();
  }
  else if (a === 'idle-fold') { S.idleOpen = !S.idleOpen; render(); }
  else if (a === 'year') { const y = el.dataset.year; S.years.has(y) ? S.years.delete(y) : S.years.add(y); render(); }
  else if (a === 'pay') doOp({ t: 'paid', month, bank, v: true }, bank + ' 已標記轉帳');
  else if (a === 'toggle-paid') {
    const bl = billOf(month, bank);
    const v = !(bl && bl.paid);
    doOp({ t: 'paid', month, bank, v }, v ? bank + ' 已標記轉帳' : bank + ' 已取消標記');
  }
  else if (a === 'save-fill') saveFill(document.getElementById(el.dataset.input), month, bank);
  else if (a === 'idle') {
    const b = bankOf(bank);
    const v = !b.idle;
    b.idle = v; saveCache(); render();
    try { await api.setIdle(bank, v); toast(bank + (v ? ' 已設為閒置' : ' 已恢復正常')); }
    catch (err) { b.idle = !v; saveCache(); render(); toast('需要網路才能修改：' + err.message); }
  }

  else if (a === 'token-reset') { token.clear(); S.needSetup = true; S.setupError = ''; render(); }
  else if (a === 'save-token') saveToken();
  else if (a === 'pick-ch') {
    if (el.dataset.miss && S.q.trim()) queue.add({ t: 'missing', v: S.q.trim().slice(0, 40) });
    const picked = E.chById[el.dataset.ch];
    if (picked.pay) { S.pay = picked.pay; S.ch = 'domestic'; } else S.ch = picked.id;   // 搜尋「LINE Pay」＝一般店家用 LINE Pay 付
    S.q = E.chById[S.ch].name; S.showAll = false;
    render();
    const amt = document.getElementById('qAmt');
    if (amt && !S.amt) amt.focus();
  }
  else if (a === 'use') useCard(el.dataset.card);
  else if (a === 'use-split') useCard(el.dataset.card, Number(el.dataset.amt));
  else if (a === 'clear') {
    if (el.dataset.field === 'q') { S.q = ''; S.ch = ''; S.showAll = false; render(); const i = document.getElementById('qSearch'); if (i) i.focus(); }
    else { S.amt = ''; S.showAll = false; const i = document.getElementById('qAmt'); if (i) { i.value = ''; i.focus(); } patch('results', resultsHtml()); }
  }
  else if (a === 'plan-pill') {   // 點標籤＝把今日方案設成這個（只是 App 裡的紀錄，銀行 App 還是要自己切）
    const pl = plans(); pl[el.dataset.card] = el.dataset.plan; ls.set('cm_plans', pl); render();
  }
  else if (a === 'paym') { S.pay = el.dataset.pay; S.showAll = false; render(); }
  else if (a === 'rec') { S.rec[el.dataset.key] = !S.rec[el.dataset.key]; render(); }
  else if (a === 'fix-open') { S.fixOpen = S.fixOpen === el.dataset.g ? '' : el.dataset.g; render(); const i = document.getElementById('fix-' + S.fixOpen); if (i) i.focus(); }
  else if (a === 'led-del') {
    const e = (S.data.ledger || []).find((x) => x.id === el.dataset.id);
    if (e) doOp({ t: 'deltxn', id: e.id }, '已刪除一筆 ' + money(e.amount), true, Object.assign({ t: 'txn' }, e));
  }
  else if (a === 'show-all') { S.showAll = !S.showAll; patch('results', resultsHtml()); }
  else if (a === 'sub-del') {
    const sub = (S.data.subs || []).find((x) => x.id === el.dataset.id);
    if (sub) doOp({ t: 'delsub', id: sub.id }, '已刪除 ' + sub.name, true, Object.assign({ t: 'sub' }, sub));
  }
  else if (a === 'sub-add') saveSub();
  else if (a === 'fix') saveFix(el.dataset.g);
  else if (a === 'cardrec') {
    const c = (S.data.cards || []).find((x) => x.name === el.dataset.card);
    const v = c.recommend === false;
    doOp({ t: 'cardrec', name: c.name, v }, c.name + (v ? ' 會出現在推薦' : ' 不再推薦'), true, { t: 'cardrec', name: c.name, v: !v });
  }
});

function patch(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html; }

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.input === 'q') {
    S.q = el.value;
    if (S.ch && E.chById[S.ch] && S.q !== E.chById[S.ch].name) { S.ch = ''; patch('results', resultsHtml()); }
    patch('sug', sugHtml());
  } else if (el.dataset.input === 'amt') {
    S.amt = el.value; S.showAll = false;
    patch('results', resultsHtml());
  }
});

function saveSub() {
  const name = document.getElementById('subName').value.trim();
  const card = document.getElementById('subCard').value;
  const channel = document.getElementById('subCh').value;
  const amount = Number(document.getElementById('subAmt').value);
  const day = parseInt(document.getElementById('subDay').value, 10);
  if (!name || !card || !channel || !(amount > 0) || !(day >= 1 && day <= 31)) { toast('請把名稱、卡片、通路、金額、扣款日都填好'); return; }
  const op = { t: 'sub', id: uid(), name: name.slice(0, 30), card, channel, amount, day, active: true };
  doOp(op, '已新增固定扣款：' + op.name, true, { t: 'delsub', id: op.id });
}
function saveFix(gid) {
  if (gid.indexOf('p:') === 0) return savePromoFix(gid.slice(2));
  const input = document.getElementById('fix-' + gid);
  const actual = Number(input && input.value);
  if (!input || input.value === '' || !(actual >= 0)) { toast('請輸入銀行 App 顯示的本月累積金額'); return; }
  const u = E.usage(gid, S.data.ledger, S.data.subs, today());
  const delta = Math.round(actual - u.used);
  if (!delta) { toast('跟目前記錄一樣，不用校正'); return; }
  const g = u.group;
  const op = { t: 'txn', id: uid(), date: ymd(today()), card: g.card, channel: '#' + gid, amount: delta, source: '校正' };
  S.fixOpen = '';
  doOp(op, g.label + '已校正為 ' + money(actual), true, { t: 'deltxn', id: op.id });
}

// 券的校正：輸入本月已刷金額，換算成已拿的加碼
function savePromoFix(pid) {
  const input = document.getElementById('fix-p:' + pid);
  const spent = Number(input && input.value);
  if (!input || input.value === '' || !(spent >= 0)) { toast('請輸入這個月已刷的金額'); return; }
  const p = E.activePromos(today()).find((x) => x.id === pid);
  if (!p) return;
  const u = E.promoUsage(p, S.data.ledger, today());
  const deltaSpend = Math.round(spent - u.spend);
  if (!deltaSpend) { toast('跟目前記錄一樣，不用校正'); return; }
  const op = { t: 'txn', id: uid(), date: ymd(today()), card: p.card, channel: '#p:' + pid, amount: deltaSpend, source: '校正' };
  S.fixOpen = '';
  doOp(op, p.label + '已校正：' + (p.per === 'quarter' ? '本季' : '本月') + '已刷 ' + money(spent), true, { t: 'deltxn', id: op.id });
}

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.change === 'plan') {
    const pl = plans();
    if (el.value) pl[el.dataset.card] = el.value; else delete pl[el.dataset.card];
    ls.set('cm_plans', pl);
    patch('results', resultsHtml());
    return;
  }
  return;
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const el = e.target;
  if (el.dataset.enter === 'save-fill') saveFill(el, el.dataset.month, el.dataset.bank);
  else if (el.dataset.enter === 'msave') saveMonth(el.dataset.bank);
  else if (el.dataset.enter === 'save-token') saveToken();
  else if (el.dataset.change === 'amt' || el.dataset.input === 'amt') el.blur();
});

function saveFill(input, month, bank) {
  if (!input) return;
  const raw = input.value.trim();
  if (raw === '' || !isFinite(Number(raw))) { toast('請輸入金額'); input.focus(); return; }
  doOp({ t: 'amount', month, bank, v: Number(raw) }, bank + ' 已存 ' + money(Number(raw)));
}

async function saveToken() {
  const input = document.getElementById('tok');
  const t = input ? input.value.trim() : '';
  if (!t) return;
  const err = document.getElementById('tokErr');
  err.textContent = '連線中…';
  try {
    const data = await api.list(t);
    token.set(t);
    S.needSetup = false; S.setupError = '';
    S.data = data; S.syncedAt = Date.now(); saveCache();
    render();
    flush();
  } catch (e) {
    err.textContent = e instanceof TokenError ? '金鑰不正確，請再確認一次' : '連線失敗：' + e.message;
  }
}

// 下拉重新整理（只在首頁頂端）
let ptrStart = null;
window.addEventListener('touchstart', (e) => { ptrStart = (S.view.name === 'home' && window.scrollY <= 0) ? e.touches[0].clientY : null; }, { passive: true });
window.addEventListener('touchmove', (e) => {
  if (ptrStart == null) return;
  const dy = e.touches[0].clientY - ptrStart;
  const el = document.getElementById('ptr');
  if (el) { el.style.height = Math.min(Math.max(dy - 10, 0), 44) + 'px'; el.textContent = dy > 80 ? '放開重新整理' : '下拉重新整理'; el.style.lineHeight = '44px'; }
}, { passive: true });
window.addEventListener('touchend', (e) => {
  if (ptrStart == null) return;
  const dy = e.changedTouches[0].clientY - ptrStart;
  ptrStart = null;
  const el = document.getElementById('ptr');
  if (el) el.style.height = '0';
  if (dy > 80) load();
});
window.addEventListener('online', () => { flush(); load(); });
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (S.view.name === 'records') render(); }, 200); });

// 從螢幕左邊緣往右滑＝返回（子頁面才有效）
let edge = null;
window.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  edge = (t.clientX < 28 && S.view.name !== 'home' && S.view.name !== 'query' && S.view.name !== 'records') ? { x: t.clientX, y: t.clientY } : null;
}, { passive: true });
window.addEventListener('touchend', (e) => {
  if (!edge) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - edge.x, dy = Math.abs(t.clientY - edge.y);
  edge = null;
  if (dx > 70 && dy < 60) go({ name: S.tab });
});

async function loadRules() {
  try {
    const res = await fetch('rules.json', { cache: 'no-cache' });
    const r = await res.json();
    E = makeEngine(r);
    ls.set(RULES_KEY, r);
    if (S.view.name === 'query' || S.view.name === 'settings') render();
  } catch (e) { /* 沒網路就用上次的規則 */ }
}

// ---------- 啟動 ----------
(function start() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && c.data) { S.data = c.data; S.syncedAt = c.syncedAt; queue.items.forEach((op) => applyOp(S.data, op)); }
  } catch (e) {}
  // LINE 提醒連結：?go=month&m=2026-12&bank=台北富邦
  const q = new URLSearchParams(location.search);
  if (q.get('go') === 'month' && /^\d{4}-\d{2}$/.test(q.get('m') || '')) {
    S.view = { name: 'month', month: q.get('m'), bank: q.get('bank') || '', open: q.get('bank') || '', flash: q.get('bank') || '', hl: !!q.get('bank') };
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }
  const cachedRules = ls.get(RULES_KEY, null);
  if (cachedRules) { try { E = makeEngine(cachedRules); } catch (e) { E = null; } }
  render();
  load();
  loadRules();
  if ('serviceWorker' in navigator && !window.CM_MOCK && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
