// ==========================================
// 信用卡管家 — Apps Script v2.7
// 整份取代用：把 Code.gs 內容全部刪掉，貼上這份即可。
// 機密值（API_TOKEN、LINE_TOKEN、USER_ID、APP_URL）一律放在「專案設定 → 指令碼屬性」，不寫在這裡。
//
// 內容：
//   一、LINE 每日提醒（startCheck，沿用原本的每日觸發器）
//   二、網頁 App 的 API（只接受 POST，金鑰不放網址）
//   三、一次性搬家：migrateToV2()（把舊的寬表複製成一列一筆，舊分頁原封不動保留）
//   四、LINE 按鈕：每日報告的「已轉帳」「券已領」按鈕（LINE webhook 送回這支程式的 doPost）
// ==========================================

var SH = {
  BILLS: '帳單',
  BANKS: '銀行設定',
  CARDS: '卡片清單',
  LEDGER: '刷卡紀錄',
  SUBS: '固定扣款',
  MISSING: '待補通路',
  LOG: '異動紀錄',
  OLD: '帳務紀錄'
};
var BILL_HEADERS = ['月份', '銀行', '金額', '已轉帳', '轉帳時間', '更新時間'];
var LEDGER_HEADERS = ['ID', '日期', '卡片', '通路', '金額', '來源', '建立時間'];
var SUB_HEADERS = ['ID', '名稱', '卡片', '通路', '金額', '每月幾號', '啟用'];
var MISSING_HEADERS = ['搜尋文字', '次數', '最後搜尋'];
var KEEP_LEDGER_MONTHS = 3;     // 刷卡明細保留幾個月，更早的彙總成每月總額
var DEFAULT_PAY_DAYS = 10;
var DEFAULT_COLORS = {
  '國泰世華': '#3E5A82', '台新銀行': '#B08050', '台北富邦': '#4F7A78', '聯邦銀行': '#7C6A9C',
  '渣打銀行': '#6E8B4A', '星展銀行': '#A9603F', '永豐銀行': '#5B7EA6'
};
var DEFAULT_IDLE = { '渣打銀行': true };
var FAIL_ALERT_AT = 5;          // 一小時內金鑰錯誤達幾次就用 LINE 通知
var MAX_OPS_PER_CALL = 50;
var MAX_AMOUNT = 10000000;

function prop_(key) { return PropertiesService.getScriptProperties().getProperty(key); }
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function tz_() { return Session.getScriptTimeZone(); }
function fmt_(d, f) { return Utilities.formatDate(d, tz_(), f); }
function nowStr_() { return fmt_(new Date(), 'yyyy-MM-dd HH:mm:ss'); }
function thisMonth_() { return fmt_(new Date(), 'yyyy-MM'); }
function truthy_(v) {
  if (v === true) return true;
  var s = String(v == null ? '' : v).trim().toUpperCase();
  return s === 'TRUE' || s === 'Y' || s === 'YES' || s === 'V' || s === '是';
}
function headerIndex_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var h = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var m = {};
  for (var i = 0; i < h.length; i++) { var k = String(h[i]).trim(); if (k) m[k] = i; }
  return m;
}
function daysIn_(y, m) { return new Date(y, m + 1, 0).getDate(); }   // m: 0-11
// 某個月的結帳日（遇到小月自動改成月底）
function billDate_(month, billDay) {
  var y = parseInt(month.split('-')[0], 10), m = parseInt(month.split('-')[1], 10) - 1;
  return new Date(y, m, Math.min(billDay, daysIn_(y, m)));
}
function addDays_(d, n) { var x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
function midnight_(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function money_(n) {
  var v = Math.round(Number(n));
  if (isNaN(v)) return String(n);
  return (v < 0 ? '-$' : '$') + Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// ==========================================
// 讀取資料
// ==========================================
function readBanks_() {
  var sh = ss_().getSheetByName(SH.BANKS);
  if (!sh) throw new Error('找不到分頁：' + SH.BANKS);
  var h = headerIndex_(sh);
  var v = sh.getDataRange().getValues();
  var out = [];
  for (var i = 1; i < v.length; i++) {
    var name = String(v[i][h['銀行名稱']] || '').trim();
    var day = parseInt(v[i][h['結帳日']], 10);
    if (!name || isNaN(day)) continue;
    var buf = parseInt(v[i][h['緩衝天數']], 10);
    var pay = h['轉帳天數'] != null ? parseInt(v[i][h['轉帳天數']], 10) : NaN;
    out.push({
      name: name,
      billDay: day,
      buffer: isNaN(buf) ? 0 : buf,
      payDays: isNaN(pay) ? DEFAULT_PAY_DAYS : pay,
      idle: h['閒置'] != null ? truthy_(v[i][h['閒置']]) : false,
      color: (h['顏色'] != null && String(v[i][h['顏色']]).trim()) || DEFAULT_COLORS[name] || '#8A7F70',
      row: i + 1
    });
  }
  return out;
}

function billsSheet_() {
  var sh = ss_().getSheetByName(SH.BILLS);
  if (!sh) throw new Error('還沒搬家：請先執行 migrateToV2');
  return sh;
}

// 「繳款截止日」欄 → 'yyyy-MM-dd'（空白或看不懂就回傳空字串）
function dueStr_(raw, disp) {
  if (raw instanceof Date && !isNaN(raw)) return fmt_(raw, 'yyyy-MM-dd');
  var m = String(disp || raw || '').trim().match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
}
// 轉帳期限：有扣款日就用「扣款日前一天」，沒有就用「結帳日＋轉帳天數」估算
function deadlineOf_(b, c) {
  if (b.due) {
    var p = b.due.split('-');
    var debit = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
    return { deadline: addDays_(debit, -1), debit: debit };
  }
  return { deadline: addDays_(billDate_(b.month, c.billDay), c.payDays), debit: null };
}

function readBills_() {
  var sh = billsSheet_();
  var h = headerIndex_(sh);
  var range = sh.getDataRange();
  var v = range.getValues(), d = range.getDisplayValues();
  var out = [];
  for (var i = 1; i < v.length; i++) {
    var month = String(d[i][h['月份']] || '').trim();
    var bank = String(v[i][h['銀行']] || '').trim();
    if (!month || !bank) continue;
    var raw = v[i][h['金額']];
    var amount = (raw === '' || raw == null) ? null : Number(raw);
    if (amount != null && isNaN(amount)) amount = null;
    out.push({
      row: i + 1, month: month, bank: bank, amount: amount,
      paid: truthy_(v[i][h['已轉帳']]),
      paidAt: String(d[i][h['轉帳時間']] || ''),
      updatedAt: String(d[i][h['更新時間']] || ''),
      due: h['繳款截止日'] != null ? dueStr_(v[i][h['繳款截止日']], d[i][h['繳款截止日']]) : ''   // 自動讀帳單填的扣款日
    });
  }
  return out;
}

function readCards_() {
  var sh = ss_().getSheetByName(SH.CARDS);
  if (!sh) return [];
  var h = headerIndex_(sh);
  var v = sh.getDataRange().getDisplayValues();
  var out = [];
  for (var i = 1; i < v.length; i++) {
    var name = String(v[i][h['卡別名稱']] || '').trim();
    if (!name) continue;
    out.push({
      name: name,
      bank: String(v[i][h['所屬銀行']] || '').trim(),
      reward: String(v[i][h['主要回饋']] || '').trim(),
      note: String(v[i][h['條件與備註']] || '').trim(),
      checked: String(v[i][h['最後查證']] || '').trim(),
      recommend: h['推薦'] != null ? truthy_(v[i][h['推薦']]) : true
    });
  }
  return out;
}

// 確保某個月每家銀行都有一列（只建當月，不預先建未來月份）
function ensureMonthRows_(month, banks, bills) {
  var have = {};
  bills.forEach(function (b) { if (b.month === month) have[b.bank] = true; });
  var add = [];
  banks.forEach(function (b) { if (!have[b.name]) add.push([month, b.name, '', false, '', '']); });
  if (!add.length) return false;
  var sh = billsSheet_();
  var start = sh.getLastRow() + 1;
  sh.getRange(start, 1, add.length, 1).setNumberFormat('@');
  sh.getRange(start, 1, add.length, BILL_HEADERS.length).setValues(add);
  sh.getRange(start, 4, add.length, 1).insertCheckboxes();
  return true;
}

function addLog_(action, detail) {
  var sh = ss_().getSheetByName(SH.LOG);
  if (!sh) return;
  sh.appendRow([nowStr_(), action, detail]);
}

// ==========================================
// 一、每日檢查 + LINE 推播（沿用原本的每日觸發器 startCheck）
// ==========================================
function startCheck() {
  var banks = readBanks_();
  var bills = readBills_();
  var cur = thisMonth_();
  if (ensureMonthRows_(cur, banks, bills)) bills = readBills_();
  try { pruneLedger_(); } catch (e) { Logger.log('彙總刷卡紀錄失敗：' + e); }

  var today = midnight_(new Date());
  var last = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  var lastMonth = fmt_(last, 'yyyy-MM');
  var cfg = {};
  banks.forEach(function (b) { cfg[b.name] = b; });
  var appUrl = prop_('APP_URL') || '';
  var items = [];

  bills.forEach(function (b) {
    if (b.month !== cur && b.month !== lastMonth) return;
    var c = cfg[b.bank];
    if (!c) return;
    var bd = billDate_(b.month, c.billDay);
    var notify = addDays_(bd, c.buffer);
    var dlx = deadlineOf_(b, c), deadline = dlx.deadline;
    if (today < notify) return;                    // 帳單還沒寄到
    var mLabel = parseInt(b.month.split('-')[1], 10) + '月';
    var link = '';   // 連結改成訊息下方的「打開 App」按鈕

    if (b.amount === null) {
      if (c.idle) {
        if (today.getTime() === notify.getTime()) {
          items.push({ due: deadline, text: '🤔【' + mLabel + ' ' + b.bank + '】本期有帳單嗎？有的話請填金額，沒有可以不用理' + link });
        }
      } else {
        items.push({ due: deadline, text: '⚠️【' + mLabel + ' ' + b.bank + '】帳單到了，請填金額' + link });
      }
      return;
    }
    if (b.amount <= 0 || b.paid) return;           // 沒消費、退款或已轉帳
    var left = Math.round((deadline - today) / 86400000);
    var when = left > 0 ? '剩 ' + left + ' 天' : (left === 0 ? '今天到期' : '已過期限 ' + (-left) + ' 天 ‼️');
    items.push({
      due: deadline, pay: { month: b.month, bank: b.bank },
      text: '💸【' + mLabel + ' ' + b.bank + '】還沒轉帳 ' + money_(b.amount) + '\n轉帳期限 ' + fmt_(deadline, 'M/d') + '（' + when + '）' +
        (dlx.debit ? '・扣款日 ' + fmt_(dlx.debit, 'M/d') : '・估算')
    });
  });

  // 每月要重領的券（照 rules.json，還有效的才提醒；按「已領」或「這個月不領」就不再提醒）
  var promos = [];
  try { promos = promoReminders_(today); } catch (e) { Logger.log('讀券資料失敗：' + e); }

  if (!items.length && !promos.length) { Logger.log('檢查完畢，沒有待處理帳單。'); return; }
  items.sort(function (a, b) { return a.due - b.due; });
  var msg = reportMessage_('📅 ' + fmt_(today, 'MM/dd') + ' 帳單報告', items, promos, appUrl);
  if (!sendLineMessages_([msg])) {   // Flex 送不出去就退回純文字
    sendLinePush(msg.altText);
  }
}

function sendLinePush(msg) {
  var token = prop_('LINE_TOKEN');
  var userId = prop_('USER_ID');
  if (!token || !userId) { Logger.log('❌ 尚未設定 LINE_TOKEN 或 USER_ID（專案設定 → 指令碼屬性）'); return; }
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    payload: JSON.stringify({ to: userId, messages: [{ type: 'text', text: msg }] }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    Logger.log('LINE 推播失敗：' + res.getResponseCode() + ' ' + res.getContentText());
    try {
      MailApp.sendEmail(Session.getActiveUser().getEmail(), '信用卡管家：LINE 推播失敗',
        res.getResponseCode() + '\n\n' + res.getContentText());
    } catch (e) { /* 寄信也失敗就算了，Logger 有紀錄 */ }
  }
}

// 送一則或多則 LINE 訊息（文字或 Flex）。成功回傳 true
function sendLineMessages_(messages) {
  var token = prop_('LINE_TOKEN'), userId = prop_('USER_ID');
  if (!token || !userId) { Logger.log('❌ 尚未設定 LINE_TOKEN 或 USER_ID'); return false; }
  var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
    method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ to: userId, messages: messages }), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) { Logger.log('LINE 推播失敗：' + res.getResponseCode() + ' ' + res.getContentText()); return false; }
  return true;
}

function testLine() {
  sendLinePush('✅ 測試訊息：LINE 推播正常運作\n' + fmt_(new Date(), 'yyyy/MM/dd HH:mm'));
}

// ==========================================
// 二、網頁 App 的 API（只接受 POST）
// ==========================================
function doGet() {
  return json_({ status: 'error', message: '請用信用卡管家 App 開啟' });
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { body = {}; }
  // LINE 的 webhook（按了訊息裡的按鈕）
  if (body && Array.isArray(body.events) && body.destination !== undefined) {
    try { lineWebhook_(body.events); } catch (err) { Logger.log('LINE webhook 錯誤：' + err); }
    return json_({ status: 'ok' });
  }
  var out;
  try { out = handle_(body); } catch (err) { out = { status: 'error', message: String(err && err.message || err) }; }
  return json_(out);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function checkToken_(token) {
  var valid = prop_('API_TOKEN');
  if (!valid) throw new Error('尚未設定 API_TOKEN');
  if (token === valid) return true;
  var cache = CacheService.getScriptCache();
  var key = 'fail_' + fmt_(new Date(), 'yyyyMMddHH');
  var n = parseInt(cache.get(key) || '0', 10) + 1;
  cache.put(key, String(n), 3600);
  if (n === FAIL_ALERT_AT) {
    try { sendLinePush('🔐 信用卡管家：這一小時內有人用錯誤的金鑰連線 ' + n + ' 次。如果不是你，請換一組新金鑰。'); } catch (e) {}
  }
  return false;
}

function handle_(p) {
  if (!checkToken_(p.token)) return { status: 'error', code: 'token', message: '金鑰不正確' };
  switch (p.action) {
    case 'list': return listPayload_();
    case 'save': return saveOps_(p.ops);
    case 'setIdle': return setIdle_(p.bank, p.idle);
    case 'log': return { status: 'ok', log: readLog_(40) };
    default: return { status: 'error', message: '未知的動作' };
  }
}

function listPayload_() {
  var banks = readBanks_();
  var bills = readBills_();
  var cur = thisMonth_();
  if (ensureMonthRows_(cur, banks, bills)) bills = readBills_();
  return {
    status: 'ok',
    version: 2,
    now: nowStr_(),
    currentMonth: cur,
    banks: banks.map(function (b) {
      return { name: b.name, billDay: b.billDay, buffer: b.buffer, payDays: b.payDays, idle: b.idle, color: b.color };
    }),
    bills: bills.filter(function (b) { return b.month <= cur; }).map(function (b) {
      return { month: b.month, bank: b.bank, amount: b.amount, paid: b.paid, paidAt: b.paidAt, due: b.due };
    }),
    cards: readCards_(),
    ledger: readLedger_(fmt_(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1), 'yyyy-MM-dd')),
    subs: readSubs_()
  };
}

function sheetRows_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return { sh: sh, h: sh ? headerIndex_(sh) : {}, rows: [] };
  var h = headerIndex_(sh);
  var rg = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn());
  var d = rg.getDisplayValues(), v = rg.getValues();
  var rows = [];
  for (var i = 1; i < d.length; i++) rows.push({ row: i + 1, d: d[i], v: v[i] });
  return { sh: sh, h: h, rows: rows };
}

function readLedger_(fromDate) {
  var t = sheetRows_(SH.LEDGER), h = t.h;
  return t.rows.filter(function (r) { return String(r.d[h['日期']]) >= fromDate && r.d[h['來源']] !== '彙總'; }).map(function (r) {
    return { id: String(r.d[h['ID']]), date: String(r.d[h['日期']]), card: String(r.d[h['卡片']]), channel: String(r.d[h['通路']]), amount: Number(r.v[h['金額']]) || 0, source: String(r.d[h['來源']]) };
  });
}

function readSubs_() {
  var t = sheetRows_(SH.SUBS), h = t.h;
  return t.rows.filter(function (r) { return String(r.d[h['ID']] || '').trim(); }).map(function (r) {
    return { id: String(r.d[h['ID']]), name: String(r.d[h['名稱']]), card: String(r.d[h['卡片']]), channel: String(r.d[h['通路']]), amount: Number(r.v[h['金額']]) || 0, day: parseInt(r.v[h['每月幾號']], 10) || 1, active: truthy_(r.v[h['啟用']]) };
  });
}

// 批次寫入：App 離線時累積的修改會一次送來。每個動作都是「設成某個值」，重送也不會出錯。
function saveOps_(ops) {
  if (!Array.isArray(ops) || !ops.length) throw new Error('沒有要儲存的內容');
  if (ops.length > MAX_OPS_PER_CALL) throw new Error('一次最多 ' + MAX_OPS_PER_CALL + ' 筆');
  var banks = readBanks_();
  var bankSet = {};
  banks.forEach(function (b) { bankSet[b.name] = true; });
  var cur = thisMonth_();

  // 先全部檢查，有任何一筆不合格就整批拒絕
  var cardSet = {};
  readCards_().forEach(function (c) { cardSet[c.name] = true; });
  var idOk = function (x) { return /^[A-Za-z0-9_-]{4,40}$/.test(String(x || '')); };
  var amtOk = function (x) { var n = Number(x); return x !== '' && x !== null && typeof x !== 'boolean' && isFinite(n) && Math.abs(n) <= MAX_AMOUNT; };
  var strOk = function (x, max) { return typeof x === 'string' && x.trim().length > 0 && x.length <= max; };
  ops.forEach(function (op, i) {
    var at = '第 ' + (i + 1) + ' 筆：';
    if (!op) throw new Error(at + '動作不正確');
    if (op.t === 'txn') {
      if (!idOk(op.id) || !/^\d{4}-\d{2}-\d{2}$/.test(String(op.date)) || !cardSet[op.card] || !strOk(op.channel, 40) || !amtOk(op.amount) || ['查卡', '手動', '校正'].indexOf(op.source) < 0) throw new Error(at + '刷卡紀錄格式不正確');
      return;
    }
    if (op.t === 'deltxn' || op.t === 'delsub') { if (!idOk(op.id)) throw new Error(at + 'ID 不正確'); return; }
    if (op.t === 'sub') {
      if (!idOk(op.id) || !strOk(op.name, 30) || !cardSet[op.card] || !strOk(op.channel, 40) || !amtOk(op.amount) || !(op.day >= 1 && op.day <= 31) || typeof op.active !== 'boolean') throw new Error(at + '固定扣款格式不正確');
      return;
    }
    if (op.t === 'missing') { if (!strOk(op.v, 40)) throw new Error(at + '搜尋文字不正確'); return; }
    if (op.t === 'cardrec') { if (!cardSet[op.name] || typeof op.v !== 'boolean') throw new Error(at + '卡片設定不正確'); return; }
    if (op.t !== 'amount' && op.t !== 'paid') throw new Error(at + '動作不正確');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(op.month))) throw new Error('第 ' + (i + 1) + ' 筆：月份格式不正確');
    if (op.month > cur) throw new Error('第 ' + (i + 1) + ' 筆：不能修改未來月份');
    if (!bankSet[op.bank]) throw new Error('第 ' + (i + 1) + ' 筆：沒有這家銀行');
    if (op.t === 'amount' && op.v !== '' && op.v !== null) {
      var n = Number(op.v);
      if (!isFinite(n) || Math.abs(n) > MAX_AMOUNT) throw new Error('第 ' + (i + 1) + ' 筆：金額不正確');
    }
    if (op.t === 'paid' && typeof op.v !== 'boolean') throw new Error('第 ' + (i + 1) + ' 筆：狀態不正確');
  });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = billsSheet_();
    var h = headerIndex_(sh);
    var bills = readBills_();
    var index = {};
    bills.forEach(function (b) { index[b.month + '|' + b.bank] = b.row; });
    var now = nowStr_();
    ops.forEach(function (op) {
      if (op.t !== 'amount' && op.t !== 'paid') { applyOther_(op, now); return; }
      var key = op.month + '|' + op.bank;
      var row = index[key];
      if (!row) {
        row = sh.getLastRow() + 1;
        sh.getRange(row, 1).setNumberFormat('@');
        sh.getRange(row, 1, 1, BILL_HEADERS.length).setValues([[op.month, op.bank, '', false, '', '']]);
        sh.getRange(row, h['已轉帳'] + 1).insertCheckboxes();
        index[key] = row;
      }
      if (op.t === 'amount') {
        var val = (op.v === '' || op.v === null) ? '' : Number(op.v);
        sh.getRange(row, h['金額'] + 1).setValue(val);
        addLog_('金額', op.month + ' ' + op.bank + ' → ' + (val === '' ? '（清空）' : money_(val)));
      } else {
        sh.getRange(row, h['已轉帳'] + 1).setValue(op.v);
        sh.getRange(row, h['轉帳時間'] + 1).setValue(op.v ? now : '');
        addLog_('轉帳狀態', op.month + ' ' + op.bank + ' → ' + (op.v ? '已轉帳' : '未轉帳'));
      }
      sh.getRange(row, h['更新時間'] + 1).setValue(now);
    });
  } finally {
    lock.releaseLock();
  }
  return { status: 'ok', applied: ops.length };
}

function applyOther_(op, now) {
  if (op.t === 'txn') {
    var L = sheetRows_(SH.LEDGER);
    if (L.rows.some(function (r) { return String(r.d[L.h['ID']]) === op.id; })) return;   // 重送不重複
    var row = L.sh.getLastRow() + 1;
    L.sh.getRange(row, 1, 1, 2).setNumberFormat('@');
    L.sh.getRange(row, 1, 1, LEDGER_HEADERS.length).setValues([[op.id, op.date, op.card, op.channel, Number(op.amount), op.source, now]]);
    addLog_('刷卡紀錄', op.date + ' ' + op.card + ' ' + op.channel + ' ' + money_(op.amount) + '（' + op.source + '）');
  } else if (op.t === 'deltxn') {
    var D = sheetRows_(SH.LEDGER);
    for (var i = D.rows.length - 1; i >= 0; i--) {
      if (String(D.rows[i].d[D.h['ID']]) === op.id) { D.sh.deleteRow(D.rows[i].row); addLog_('刪除刷卡紀錄', op.id); break; }
    }
  } else if (op.t === 'sub') {
    var S = sheetRows_(SH.SUBS);
    var vals = [op.id, op.name, op.card, op.channel, Number(op.amount), op.day, op.active];
    var found = null;
    S.rows.forEach(function (r) { if (String(r.d[S.h['ID']]) === op.id) found = r.row; });
    var target = found || S.sh.getLastRow() + 1;
    S.sh.getRange(target, 1).setNumberFormat('@');
    S.sh.getRange(target, 1, 1, SUB_HEADERS.length).setValues([vals]);
    addLog_('固定扣款', op.name + ' ' + money_(op.amount) + '・' + op.card + '・每月 ' + op.day + ' 號');
  } else if (op.t === 'delsub') {
    var X = sheetRows_(SH.SUBS);
    for (var j = X.rows.length - 1; j >= 0; j--) {
      if (String(X.rows[j].d[X.h['ID']]) === op.id) { addLog_('刪除固定扣款', X.rows[j].d[X.h['名稱']]); X.sh.deleteRow(X.rows[j].row); break; }
    }
  } else if (op.t === 'missing') {
    var M = sheetRows_(SH.MISSING);
    var text = op.v.trim(), hit = null;
    M.rows.forEach(function (r) { if (String(r.d[0]) === text) hit = r; });
    if (hit) M.sh.getRange(hit.row, 2, 1, 2).setValues([[(Number(hit.v[1]) || 0) + 1, now]]);
    else M.sh.appendRow([text, 1, now]);
  } else if (op.t === 'cardrec') {
    var csh = ss_().getSheetByName(SH.CARDS);
    var ch = headerIndex_(csh);
    if (ch['推薦'] == null) throw new Error('卡片清單缺少「推薦」欄，請先執行 migrateToV2');
    var names = csh.getRange(1, ch['卡別名稱'] + 1, csh.getLastRow(), 1).getDisplayValues();
    for (var k = 1; k < names.length; k++) {
      if (String(names[k][0]).trim() === op.name) { csh.getRange(k + 1, ch['推薦'] + 1).setValue(op.v); break; }
    }
    addLog_('推薦設定', op.name + ' → ' + (op.v ? '推薦' : '不推薦'));
  }
}

// 刷卡明細只保留最近幾個月，更早的每月每卡彙總成一筆（每天 startCheck 時順便做）
function pruneLedger_() {
  var L = sheetRows_(SH.LEDGER);
  if (!L.sh || !L.rows.length) return;
  var t = new Date();
  var cutoff = fmt_(new Date(t.getFullYear(), t.getMonth() - KEEP_LEDGER_MONTHS + 1, 1), 'yyyy-MM-dd');
  var old = L.rows.filter(function (r) { return String(r.d[L.h['日期']]) < cutoff && r.d[L.h['來源']] !== '彙總'; });
  if (!old.length) return;
  var sums = {};
  old.forEach(function (r) {
    var k = String(r.d[L.h['日期']]).slice(0, 7) + '|' + r.d[L.h['卡片']];
    sums[k] = (sums[k] || 0) + (Number(r.v[L.h['金額']]) || 0);
  });
  for (var i = old.length - 1; i >= 0; i--) L.sh.deleteRow(old[i].row);
  var now = nowStr_();
  Object.keys(sums).forEach(function (k) {
    var p = k.split('|');
    L.sh.appendRow(['sum-' + p[0], p[0], p[1], '（彙總）', sums[k], '彙總', now]);
  });
  addLog_('彙總刷卡紀錄', '把 ' + cutoff + ' 以前的 ' + old.length + ' 筆明細彙總成每月總額');
}

function setIdle_(bank, idle) {
  if (typeof idle !== 'boolean') throw new Error('狀態不正確');
  var banks = readBanks_();
  var target = null;
  banks.forEach(function (b) { if (b.name === bank) target = b; });
  if (!target) throw new Error('沒有這家銀行');
  var sh = ss_().getSheetByName(SH.BANKS);
  var h = headerIndex_(sh);
  if (h['閒置'] == null) throw new Error('銀行設定缺少「閒置」欄，請先執行 migrateToV2');
  sh.getRange(target.row, h['閒置'] + 1).setValue(idle);
  addLog_('閒置設定', bank + ' → ' + (idle ? '閒置' : '正常'));
  return { status: 'ok' };
}

function readLog_(n) {
  var sh = ss_().getSheetByName(SH.LOG);
  if (!sh || sh.getLastRow() < 2) return [];
  var start = Math.max(2, sh.getLastRow() - n + 1);
  var v = sh.getRange(start, 1, sh.getLastRow() - start + 1, 3).getDisplayValues();
  return v.reverse().map(function (r) { return { time: r[0], action: r[1], detail: r[2] }; });
}

// ==========================================
// 三、一次性搬家（只需要手動執行一次）
// 把「帳務紀錄」（一個月一列）複製成「帳單」（一家一列）。
// 舊分頁不會被修改或刪除，搬錯了隨時可以退回舊版。
// ==========================================
function migrateToV2() {
  var ss = ss_();
  var existing = ss.getSheetByName(SH.BILLS);
  if (existing && existing.getLastRow() > 1) throw new Error('「帳單」分頁已經有資料，看起來已經搬過了，這次不動作。');

  var old = ss.getSheetByName(SH.OLD);
  if (!old) throw new Error('找不到舊分頁：' + SH.OLD);

  // 1. 銀行設定補欄位
  var bsh = ss.getSheetByName(SH.BANKS);
  var bh = headerIndex_(bsh);
  var lastRow = bsh.getLastRow();
  var names = bsh.getRange(2, 1, lastRow - 1, 1).getDisplayValues().map(function (r) { return String(r[0]).trim(); });
  function addBankCol(title, fn) {
    if (bh[title] != null) return;
    var col = bsh.getLastColumn() + 1;
    bsh.getRange(1, col).setValue(title);
    bsh.getRange(2, col, names.length, 1).setValues(names.map(function (n) { return [fn(n)]; }));
    bh[title] = col - 1;
    return col;
  }
  addBankCol('轉帳天數', function () { return DEFAULT_PAY_DAYS; });
  var idleCol = addBankCol('閒置', function (n) { return !!DEFAULT_IDLE[n]; });
  if (idleCol) bsh.getRange(2, idleCol, names.length, 1).insertCheckboxes();
  addBankCol('顏色', function (n) { return DEFAULT_COLORS[n] || ''; });

  // 2. 舊寬表 → 一列一筆
  var cur = thisMonth_();
  var bankSet = {};
  names.forEach(function (n) { if (n) bankSet[n] = true; });
  var d = old.getDataRange().getDisplayValues();
  var headers = d[0];
  var rows = [];
  for (var j = 1; j < d.length; j++) {
    var month = String(d[j][0]).trim();
    if (!/^\d{4}-\d{2}$/.test(month) || month > cur) continue;
    for (var k = 1; k < headers.length; k++) {
      var bank = String(headers[k]).trim();
      if (!bankSet[bank]) continue;
      var a = String(d[j][k]).trim();
      var amount = a === '' ? '' : Number(a.replace(/[^0-9.\-]/g, ''));
      if (amount !== '' && isNaN(amount)) amount = '';
      rows.push([month, bank, amount, truthy_(d[j][k + 1]), '', '']);
    }
  }

  // 3. 建立「帳單」分頁
  var sh = existing || ss.insertSheet(SH.BILLS);
  sh.getRange(1, 1, 1, BILL_HEADERS.length).setValues([BILL_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) {
    sh.getRange(2, 1, rows.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, rows.length, BILL_HEADERS.length).setValues(rows);
    sh.getRange(2, 4, rows.length, 1).insertCheckboxes();
  }

  // 4. 卡片清單補「推薦」欄
  var csh = ss.getSheetByName(SH.CARDS);
  if (csh) {
    var ch = headerIndex_(csh);
    if (ch['推薦'] == null && csh.getLastRow() > 1) {
      var c = csh.getLastColumn() + 1;
      csh.getRange(1, c).setValue('推薦');
      csh.getRange(2, c, csh.getLastRow() - 1, 1).insertCheckboxes().check();
    }
  }

  // 5. 之後幾輪會用到的分頁先建好標題
  function ensureSheet(name, head) {
    var s = ss.getSheetByName(name) || ss.insertSheet(name);
    if (s.getLastRow() === 0) s.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
    s.setFrozenRows(1);
  }
  ensureSheet(SH.LEDGER, LEDGER_HEADERS);
  ensureSheet(SH.SUBS, SUB_HEADERS);
  ensureSheet(SH.MISSING, MISSING_HEADERS);
  ensureSheet(SH.LOG, ['時間', '動作', '內容']);

  addLog_('搬家', '從「' + SH.OLD + '」複製 ' + rows.length + ' 筆到「' + SH.BILLS + '」');
  Logger.log('✅ 搬家完成：共 ' + rows.length + ' 筆。舊的「' + SH.OLD + '」分頁沒有被修改。');
}


// ==========================================
// 四、LINE 按鈕（已轉帳、券已領）
//   按鈕的資料有簽章（LINE_PB_SECRET，第一次用時自動產生，只存在指令碼屬性），
//   而且只接受你自己的 LINE（USER_ID）按的，別人拿到網址也偽造不了。
// ==========================================
var RULES_URL = 'https://yulunyeh0731.github.io/card-manager/rules.json';

function pbSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('LINE_PB_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('LINE_PB_SECRET', s); }
  return s;
}
function pbSign_(payload) {
  var raw = Utilities.computeHmacSha256Signature(payload, pbSecret_());
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 16);
}
function pbData_(parts) { var p = parts.join('|'); return p + '|' + pbSign_(p); }
function pbParse_(data) {
  var a = String(data || '').split('|');
  if (a.length < 2) return null;   // 至少「動作｜簽章」
  var sig = a.pop(), payload = a.join('|');
  if (pbSign_(payload) !== sig) return null;
  return a;
}
function shortBank_(name) { return String(name).replace('銀行', ''); }
function monthLabel_(m) { return parseInt(m.split('-')[1], 10) + ' 月'; }

// 每日報告的 Flex 訊息：上面是各項文字，下面是按鈕
function reportMessage_(title, items, promos, appUrl) {
  var body = [{ type: 'text', text: title, weight: 'bold', size: 'md' }];
  items.forEach(function (x) { body.push({ type: 'separator', margin: 'md' }); body.push({ type: 'text', text: x.text, wrap: true, size: 'sm', margin: 'md' }); });
  promos.forEach(function (p) { body.push({ type: 'separator', margin: 'md' }); body.push({ type: 'text', text: p.text, wrap: true, size: 'sm', margin: 'md' }); });

  var btns = [];
  var pays = items.filter(function (x) { return x.pay; }).map(function (x) { return x.pay; });
  pays.forEach(function (p) {
    btns.push(btn_('✅ ' + shortBank_(p.bank) + ' 已轉帳', pbData_(['paid', p.month, p.bank]), shortBank_(p.bank) + ' 已轉帳', true));
  });
  if (pays.length >= 2) {
    btns.push(btn_('✅ 全部已轉（' + pays.length + ' 家）', pbData_(['paidall', pays.map(function (p) { return p.month + ':' + p.bank; }).join(',')]), '全部已轉帳', true));
  }
  promos.forEach(function (p) {
    btns.push(btn_('🎟️ ' + p.short + ' 已領', pbData_(['promo', p.id, p.month, 'done']), p.label + ' 已領', false));
    btns.push(btn_('這個月不領', pbData_(['promo', p.id, p.month, 'skip']), p.label + ' 這個月不領', false));
    if (p.url) btns.push({ type: 'button', style: 'link', height: 'sm', action: { type: 'uri', label: '看活動官網', uri: p.url } });
  });
  if (appUrl) btns.push({ type: 'button', style: 'link', height: 'sm', action: { type: 'uri', label: '打開 App', uri: appUrl + (appUrl.indexOf('?') > -1 ? '&' : '?') + 'openExternalBrowser=1' } });

  var alt = title + '\n' + items.concat(promos).map(function (x) { return x.text; }).join('\n');
  var bubble = { type: 'bubble', body: { type: 'box', layout: 'vertical', contents: body } };
  if (btns.length) bubble.footer = { type: 'box', layout: 'vertical', spacing: 'sm', contents: btns };
  return { type: 'flex', altText: alt.slice(0, 390), contents: bubble };
}
function btn_(label, data, display, primary) {
  return { type: 'button', style: primary ? 'primary' : 'secondary', height: 'sm', color: primary ? '#223A5E' : undefined,
    action: { type: 'postback', label: label.slice(0, 40), data: data, displayText: display } };
}

// 這個月要提醒的券：rules.json 裡每月重領、這個月有效的券，開放日（open）到 10 號之間，還沒按「已領／不領」
function promoReminders_(today) {
  var rules = rulesJson_();
  var cards = {};
  readCards_().forEach(function (c) { if (c.recommend !== false) cards[c.name] = true; });
  var t = fmt_(today, 'yyyy-MM-dd');
  var props = PropertiesService.getScriptProperties();
  var out = [];
  (rules.promos || []).forEach(function (p) {
    if (!p.monthly || !cards[p.card]) return;
    // 哪個月的券：開放日已到的最晚那個月（例如 11/30 起就提醒 12 月券）
    var cur = fmt_(today, 'yyyy-MM');
    var next = fmt_(new Date(today.getFullYear(), today.getMonth() + 1, 1), 'yyyy-MM');
    var month = (p.open && p.open[next] && t >= p.open[next].slice(0, 10)) ? next : cur;
    var first = month + '-01', last = fmt_(new Date(parseInt(month.slice(0, 4), 10), parseInt(month.slice(5), 10), 0), 'yyyy-MM-dd');
    if ((p.from && p.from > last) || p.until < first) return;          // 這個月沒有這個活動
    var start = (p.open && p.open[month]) ? p.open[month].slice(0, 10) : first;
    var stop = month + '-10';
    if (t < start || t > stop) return;
    if (props.getProperty('PROMO_' + p.id + '_' + month)) return;       // 已領或這個月不領
    out.push({
      id: p.id, month: month, label: p.label, short: p.short2 || p.label.replace(/券$/, '').trim().slice(0, 12),
      text: '🎟️【' + monthLabel_(month) + ' 要重領的券】' + p.label + (p.c ? '（待查證）' : '') + '\n' + p.need +
        '\n' + p.how + '\n活動到 ' + p.until.slice(5).replace('-', '/'),
      url: p.url || ''
    });
  });
  return out;
}
function rulesJson_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('rules_json');
  if (hit) return JSON.parse(hit);
  var res = UrlFetchApp.fetch(RULES_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('rules.json ' + res.getResponseCode());
  var txt = res.getContentText('UTF-8');
  try { cache.put('rules_json', txt, 3600); } catch (e) { /* 太大就不快取 */ }
  return JSON.parse(txt);
}

// LINE webhook：處理按鈕
function lineWebhook_(events) {
  var me = prop_('USER_ID');
  events.forEach(function (ev) {
    if (!ev || ev.type !== 'postback' || !ev.source || ev.source.userId !== me) return;
    var a = pbParse_(ev.postback && ev.postback.data);
    var reply;
    try { reply = a ? lineAction_(a) : { text: '這個按鈕看不懂，請到 App 裡操作。' }; }
    catch (e) { reply = { text: '沒有成功：' + (e && e.message || e) }; }
    if (reply) lineReply_(ev.replyToken, reply);
  });
}

function lineAction_(a) {
  var act = a[0];
  if (act === 'ping') return { text: '✅ 按鈕連線正常！之後帳單報告裡的按鈕都可以直接按。' };
  if (act === 'paid' || act === 'unpaid') {
    var month = a[1], bank = a[2], v = act === 'paid';
    var b = readBills_().filter(function (x) { return x.month === month && x.bank === bank; })[0];
    if (!b) return { text: '找不到 ' + monthLabel_(month) + ' ' + bank + ' 的帳單。' };
    if (b.paid === v) return { text: monthLabel_(month) + ' ' + bank + (v ? ' 已經標記過已轉帳了。' : ' 本來就是未轉帳。') };
    saveOps_([{ t: 'paid', month: month, bank: bank, v: v }]);
    return v
      ? { text: '✅ ' + monthLabel_(month) + ' ' + bank + ' ' + money_(b.amount) + ' 已標記已轉帳', undo: pbData_(['unpaid', month, bank]) }
      : { text: '↩️ ' + monthLabel_(month) + ' ' + bank + ' 已改回未轉帳' };
  }
  if (act === 'paidall' || act === 'unpaidall') {
    var v2 = act === 'paidall';
    var list = String(a[1] || '').split(',').map(function (x) { var i = x.indexOf(':'); return { month: x.slice(0, i), bank: x.slice(i + 1) }; });
    var bills = readBills_();
    var todo = list.filter(function (p) { var b = bills.filter(function (x) { return x.month === p.month && x.bank === p.bank; })[0]; return b && b.paid !== v2; });
    if (!todo.length) return { text: v2 ? '這幾家都已經標記過已轉帳了。' : '這幾家本來就是未轉帳。' };
    saveOps_(todo.map(function (p) { return { t: 'paid', month: p.month, bank: p.bank, v: v2 }; }));
    var names = todo.map(function (p) { return shortBank_(p.bank); }).join('、');
    return v2
      ? { text: '✅ 已標記已轉帳：' + names, undo: pbData_(['unpaidall', todo.map(function (p) { return p.month + ':' + p.bank; }).join(',')]) }
      : { text: '↩️ 已改回未轉帳：' + names };
  }
  if (act === 'promo' || act === 'promoundo') {
    var id = a[1], m = a[2], key = 'PROMO_' + id + '_' + m, props = PropertiesService.getScriptProperties();
    if (act === 'promoundo') { props.deleteProperty(key); addLog_('領券', m + ' ' + id + ' → 復原'); return { text: '↩️ 已復原，明天的報告會再提醒。' }; }
    var how = a[3] === 'skip' ? 'skip' : 'done';
    props.setProperty(key, how);
    addLog_('領券', m + ' ' + id + ' → ' + (how === 'done' ? '已領' : '這個月不領'));
    return { text: how === 'done' ? '🎟️ 記下了：' + monthLabel_(m) + '的券已領。記得在 App「我領的券」也打開，選卡才會算進去。' : '好，' + monthLabel_(m) + '這張券不再提醒。', undo: pbData_(['promoundo', id, m]) };
  }
  return { text: '這個按鈕看不懂，請到 App 裡操作。' };
}

function lineReply_(replyToken, r) {
  var msg = { type: 'text', text: r.text };
  if (r.undo) msg.quickReply = { items: [{ type: 'action', action: { type: 'postback', label: '復原', data: r.undo, displayText: '復原' } }] };
  UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') },
    payload: JSON.stringify({ replyToken: replyToken, messages: [msg] }), muteHttpExceptions: true
  });
}

// 設定 LINE webhook 網址（只要跑一次）：把這支程式的網頁 App 網址設給 LINE，並測試
function setupLineWebhook() {
  var url = prop_('WEBHOOK_URL') || 'https://script.google.com/macros/s/AKfycby0g9KnyTNWDtEq3jjSK4LnmS9G3W5_PDfHUoPPd-e1JRdywbiXJckztFnj9PPxym_3qA/exec';
  var h = { Authorization: 'Bearer ' + prop_('LINE_TOKEN') };
  var r1 = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', { method: 'put', contentType: 'application/json', headers: h, payload: JSON.stringify({ endpoint: url }), muteHttpExceptions: true });
  Logger.log('設定網址：' + r1.getResponseCode() + ' ' + r1.getContentText());
  var r2 = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', { method: 'get', headers: h, muteHttpExceptions: true });
  Logger.log('目前設定：' + r2.getContentText());
  var r3 = UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/test', { method: 'post', contentType: 'application/json', headers: h, payload: JSON.stringify({ endpoint: url }), muteHttpExceptions: true });
  Logger.log('測試：' + r3.getContentText());
  pbSecret_();
}

// 不等明天，現在就送一次帳單報告
function testReport() { startCheck(); }

// 查 LINE 機器人是哪個官方帳號、webhook 有沒有開（不會顯示金鑰）
function lineBotInfo() {
  var h = { Authorization: 'Bearer ' + prop_('LINE_TOKEN') };
  var info = JSON.parse(UrlFetchApp.fetch('https://api.line.me/v2/bot/info', { headers: h, muteHttpExceptions: true }).getContentText() || '{}');
  Logger.log('名稱：' + info.displayName + '｜ID：' + info.basicId + (info.premiumId ? '｜專屬ID：' + info.premiumId : '') + '｜回應模式：' + info.chatMode + '｜已讀：' + info.markAsReadMode);
  var wh = JSON.parse(UrlFetchApp.fetch('https://api.line.me/v2/bot/channel/webhook/endpoint', { headers: h, muteHttpExceptions: true }).getContentText() || '{}');
  Logger.log('Webhook：' + (wh.active ? '已開啟' : '關閉'));
}

// 送一則只有測試按鈕的訊息（按了不會改任何資料），確認 LINE 按鈕有接通
function testLineButtons() {
  var msg = reportMessage_('🔧 LINE 按鈕測試', [{ text: '按下面的按鈕，如果收到「按鈕連線正常」就代表設定好了。這個按鈕不會改任何資料。' }], [], '');
  msg.contents.footer = { type: 'box', layout: 'vertical', contents: [btn_('測試按鈕', pbData_(['ping']), '測試按鈕', true)] };
  Logger.log(sendLineMessages_([msg]) ? '已送出測試訊息，請到 LINE 按按鈕。' : '送出失敗，看上面的錯誤。');
}
