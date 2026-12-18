// ==========================================
// 信用卡管家 — 自動讀帳單 AutoBill.gs  v1.5
// 放在「信用卡管家」同一個 Apps Script 專案裡，當成新的檔案（跟 Code.gs 並排）。
// 會用到 Code.gs 裡的函式（readBanks_、readBills_、addLog_、sendLinePush…），所以 Code.gs 不用改。
//
// 做什麼：
//   每天早上看 Gmail 有沒有新的信用卡帳單 → 打開加密的 PDF（或直接讀信件內容）→
//   找出「本期應繳總金額」和「繳款截止日」→ 填進「帳單」分頁的金額欄 → LINE 告訴你填了什麼。
//   順便檢查帳單裡有沒有年費、利息、手續費，或金額比平常高很多，有的話一起告訴你。
//
// 密碼怎麼來：
//   銀行的帳單密碼都是用「身分證字號」和「生日」組出來的。你只要在「專案設定 → 指令碼屬性」填一次：
//     MY_ID        你的身分證字號（1 個英文字母加 9 碼）
//     MY_BIRTHDAY  你的生日，西元 8 碼（例如 19900131）
//   每家銀行的組法寫在下面 AB_BANKS 的 rule（密碼規則）。程式執行時才在你的帳號裡組出密碼去開 PDF，
//   不會把身分證、生日或密碼寄出去、寫進試算表或執行紀錄。
//
//   銀行改規則時，不用改程式：在指令碼屬性新增 RULE_銀行代號（例如 RULE_TAISHIN），值寫新規則，
//   就會蓋過下面的預設。規則可以用的代號：
//     {身分證}       完整身分證字號（大寫）
//     {身分證後4}    身分證最後 4 碼（數字可以換：{身分證後2}、{身分證後6}…）
//     {身分證前4}    身分證前 4 碼（同上可換數字）
//     {月日}         生日月日 4 碼，例如 0131
//     {西元生日}     西元生日 8 碼，例如 19900131
//     {民國生日}     民國生日 7 碼，例如 0790131
//     {民國年}       民國年 3 碼，例如 079
//   例：台新現在是「身分證後 2 碼＋生日月日」，規則寫 {身分證後2}{月日}。
//   特殊情況也可以直接填 PW_銀行代號（例如 PW_TAISHIN）＝整個密碼，會優先使用。
//
//   國泰世華的金額寫在信件內文，不用密碼。台北富邦 2026/12 起改成夾寄 PDF（密碼＝身分證字號）。
//
// 你會用到的函式（在編輯器上方選函式 → 執行）：
//   autoBillTest()   試跑：讀每家最近一期帳單，只把結果寫在「執行紀錄」，不填表、不貼標籤。第一次一定先跑這個。
//   autoBillRun()    正式跑一次（每天的觸發器也是跑這個）。
//   autoBillRetry()  改好密碼後跑這個：把「讀取失敗」的帳單重新讀一次。
//   setupAutoBill()  建立每天早上 7 點自動執行的觸發器（只要跑一次）。
//   autoBillRescan() 重讀最近 45 天的帳單：只補空白的金額和繳款截止日，不覆蓋、不通知。
//   autoBillDump()   診斷：最近 45 天每封 PDF 帳單都讀一次並印出結果，讀不到的印出 PDF 內容。
// ==========================================

var AB_VERSION = '1.5';

// 每家銀行怎麼讀。bank 要跟「銀行設定」分頁的銀行名稱一模一樣。
//   from     寄件人（Gmail 搜尋用）
//   domain   寄件網域（檢查信件是不是真的從銀行寄來）
//   subject  帳單信的主旨要長這樣才算
//   source   'body' = 金額在信件內文；'pdf' = 要打開附件 PDF
//   files    附件檔名的偏好順序（先試第一個，讀不到再試下一個）
//   key      銀行代號（指令碼屬性 RULE_代號、PW_代號 用的）
//   rule     預設密碼規則（依各銀行帳單信上寫的規則）
var AB_BANKS = [
  { bank: '國泰世華', from: 'service@pxbillrc01.cathaybk.com.tw', domain: 'cathaybk.com.tw',
    subject: /信用卡\s*\d{4}\s*年\s*\d{1,2}\s*月\s*電子帳單/, source: 'body' },
  { bank: '台新銀行', from: 'webmaster@bhurecv.taishinbank.com.tw', domain: 'taishinbank.com.tw',
    subject: /信用卡電子帳單\s*\d{4}\s*年\s*\d{1,2}\s*月/, source: 'pdf', key: 'TAISHIN', rule: '{身分證後2}{月日}',
    files: [/Estatement/i, /PaymentSlip/i] },
  { bank: '星展銀行', from: 'eservicetw@dbs.com', domain: 'dbs.com',
    subject: /信用卡電子對帳單.*\d{4}\s*年\s*\d{1,2}\s*月/, source: 'pdf', key: 'DBS', rule: '{身分證後4}{月日}',
    files: [/\.pdf$/i] },
  { bank: '聯邦銀行', from: 'estatement@ebillv2.card.ubot.com.tw', domain: 'ubot.com.tw',
    subject: /電子帳單\s*[（(]\s*\d{4}\s*年\s*\d{1,2}\s*月/, source: 'pdf', key: 'UBOT', rule: '{身分證}',
    files: [/Estatement/i, /\.pdf$/i], layout: 'ubot',   // 聯邦 PDF 的欄位名稱是圖片，改用位置找
    // 聯邦約 10 天後會再寄「繳款通知」，內文有應繳總金額：PDF 讀不到時當備援
    backup: { subject: /繳款通知/, source: 'body' } },
  { bank: '永豐銀行', from: 'ebillservice@newebill.banksinopac.com.tw', domain: 'banksinopac.com.tw',
    subject: /信用卡\s*\d{4}\s*年\s*\d{1,2}\s*月份?\s*電子帳單/, source: 'pdf', key: 'SINOPAC', rule: '{身分證}',
    files: [/信用卡帳單/, /繳款聯/] },
  { bank: '渣打銀行', from: 'scbebill@tw-standardchartered.com.tw', domain: 'standardchartered.com.tw',
    subject: /信用卡\s*\d{4}\s*年\s*\d{1,2}\s*月\s*電子月結單/, source: 'pdf', key: 'SCB', rule: '{身分證}',
    files: [/\.pdf$/i], layout: 'scb' },  // 渣打 PDF 的文字是 EBCDIC 編碼，要先解碼
  { bank: '台北富邦', from: 'rs@cf.taipeifubon.com.tw', domain: 'taipeifubon.com.tw',
    subject: /台北富邦銀行\s*\d{4}\s*年\s*\d{1,2}\s*月\s*信用卡帳單/, source: 'pdf', key: 'FUBON', rule: '{身分證}',
    files: [/\.pdf$/i],
    // 富邦同一個月會另外寄一封只有網頁連結的帳單（同主旨、同一串對話），沒附 PDF 的直接略過，不算讀不到
    skipNoPdf: true }
];

var AB_LABEL_DONE = '信用卡管家/已讀取';
var AB_LABEL_FAIL = '信用卡管家/讀取失敗';
var AB_LOOKBACK = '45d';           // 只看最近幾天的信
var AB_TIME_LIMIT_MS = 4.5 * 60 * 1000;

var AB_AMOUNT_LABELS = ['本期應繳總金額', '本期應繳總額', '本期累計應繳金額', '本期應繳金額', '本期應繳款項', '本期應付總金額',
  '本期應付帳款', '本期帳單金額', '應繳總金額', '應繳總額', '本期應繳', 'NewBalance', 'TotalAmountDue'];
var AB_DUE_LABELS = ['繳款截止日', '繳款截止日期', '最後繳款日', '繳款期限', '預定扣款日', 'PaymentDueDate'];
var AB_CLOSE_LABELS = ['帳單結帳日', '本期結帳日', '結帳日', 'StatementDate'];

// pdf.js 3.11.174（Mozilla 的 PDF 程式庫）。每次執行從 CDN 下載，下載後比對指紋，對不上就不執行。
var AB_PDFJS = {
  main: { path: 'build/pdf.min.js', sha256: '5b5799e6f8c680663207ac5b42ee14eed2a406fa7af48f50c154f0c0b1566946' },
  worker: { path: 'build/pdf.worker.min.js', sha256: 'feabdf309770ed24bba31a5467836cdc8cf639c705af27d52b585b041bb8527b' },
  cdns: ['https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/', 'https://unpkg.com/pdfjs-dist@3.11.174/']
};

// ==========================================
// 你會執行的函式
// ==========================================
async function autoBillRun() { return abMain_({ dryRun: false }); }

async function autoBillTest() { return abMain_({ dryRun: true }); }

async function autoBillRetry() {
  var fail = GmailApp.getUserLabelByName(AB_LABEL_FAIL);
  if (fail) {
    var threads = fail.getThreads(0, 100);
    if (threads.length) fail.removeFromThreads(threads);
    Logger.log('已把 ' + threads.length + ' 封讀取失敗的帳單放回待讀。');
  }
  return abMain_({ dryRun: false });
}

// 診斷用：把最近 45 天每封 PDF 帳單都讀一次，印出讀到的結果（不填表、不貼標籤、不通知）。
// 讀不到金額的，把 PDF 每一行印出來，方便調整。只寫在你自己的執行紀錄。
async function autoBillDump() {
  var cfg = {}; readBanks_().forEach(function (b) { cfg[b.name] = b; });
  var props = PropertiesService.getScriptProperties();
  for (var i = 0; i < AB_BANKS.length; i++) {
    var c = AB_BANKS[i];
    if (c.source !== 'pdf' || !cfg[c.bank]) continue;   // 閒置的也檢查
    var msgs = [];
    GmailApp.search('from:' + c.from + ' newer_than:' + AB_LOOKBACK, 0, 30).forEach(function (t) {
      t.getMessages().forEach(function (m) { if (c.subject.test(m.getSubject() || '') && !(c.skipNoPdf && !abHasPdf_(m))) msgs.push(m); });
    });
    for (var k = 0; k < msgs.length; k++) {
      var m = msgs[k], tag = c.bank + '（' + fmt_(m.getDate(), 'M/d') + ' 的信）';
      try {
        var r = await abReadPdfAttachments_(m, c, abPasswords_(c, props));
        Logger.log('🔎 ' + tag + ' → ' + money_(r.amount) + '，截止 ' + (r.due || '—') + '，結帳 ' + (r.closing || '—') + '，依據：' + r.how);
        if (!r.due && k === 0) throw abErr_('noDue', '找到金額但沒找到繳款截止日（下面印出內容）');
      } catch (e) {
        Logger.log('❌ ' + tag + '：' + abMsg_(e));
        var att = m.getAttachments({ includeInlineImages: false }).filter(function (a) { return /\.pdf$/i.test(a.getName()); })[0];
        if (!att) continue;
        try {
          var lines = await abPdfLines_(new Uint8Array(att.getBytes()), abPasswords_(c, props));
          Logger.log('==== ' + att.getName() + '（共 ' + lines.length + ' 行）====\n' + lines.slice(0, 150).map(function (L) {
            return 'p' + L.page + '｜' + L.segs.map(function (sg) { return Math.round(sg.x) + ':' + (c.layout === 'scb' ? abEbcdic_(sg.s) : sg.s); }).join(' ¦ ');
          }).join('\n'));
        } catch (e2) { Logger.log('  （PDF 打不開：' + abMsg_(e2) + '）'); }
      }
    }
  }
}

function setupAutoBill() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'autoBillRun') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('autoBillRun').timeBased().everyDays(1).atHour(7).create();
  abLabel_(AB_LABEL_DONE); abLabel_(AB_LABEL_FAIL);
  var props = PropertiesService.getScriptProperties();
  Logger.log('✅ 已設定每天早上 7 點自動讀帳單。');
  var id = props.getProperty('MY_ID'), bd = props.getProperty('MY_BIRTHDAY');
  if (!id || !bd) Logger.log('⚠️ 還沒填 ' + [!id ? 'MY_ID' : '', !bd ? 'MY_BIRTHDAY' : ''].filter(String).join('、') + '，需要密碼的銀行會跳過，並寄信提醒你。');
  else {
    try { abIdentity_(props); Logger.log('✅ 身分證和生日格式看起來沒問題（不會顯示內容）。'); }
    catch (e) { Logger.log('⚠️ ' + abMsg_(e)); }
  }
  AB_BANKS.forEach(function (c) {
    if (!c.key) return;
    var own = props.getProperty('RULE_' + c.key), pw = props.getProperty('PW_' + c.key);
    Logger.log('・' + c.bank + '：' + (pw ? '用 PW_' + c.key + ' 直接指定的密碼' : '規則 ' + (own || c.rule) + (own ? '（你在 RULE_' + c.key + ' 設定的）' : '（預設）')));
  });
}

// ==========================================
// 主流程
// ==========================================
async function abMain_(opt) {
  var started = Date.now();
  var dry = !!opt.dryRun;
  var banks = readBanks_();
  var cfgByName = {};
  banks.forEach(function (b) { cfgByName[b.name] = b; });
  var props = PropertiesService.getScriptProperties();
  var filled = [], notes = [], failures = [];
  var doneLabel = dry ? null : abLabel_(AB_LABEL_DONE);
  var failLabel = dry ? null : abLabel_(AB_LABEL_FAIL);

  for (var i = 0; i < AB_BANKS.length; i++) {
    var c = AB_BANKS[i];
    if (!cfgByName[c.bank]) { Logger.log('略過 ' + c.bank + '：「銀行設定」裡沒有這家'); continue; }
    var idle = cfgByName[c.bank].idle;   // 閒置的也檢查：有帳單就自動移出閒置
    var msgs = abFindMessages_(c, dry);
    if (!msgs.length) { Logger.log(c.bank + '：沒有新的帳單信'); continue; }

    for (var j = 0; j < msgs.length; j++) {
      if (Date.now() - started > AB_TIME_LIMIT_MS) { Logger.log('時間快到了，剩下的明天再讀。'); break; }
      var m = msgs[j].msg, kind = msgs[j].kind;
      var label = c.bank + '（' + fmt_(m.getDate(), 'M/d') + ' 的信）' + (idle ? '［閒置］' : '');
      var r;
      try {
        r = await abReadOne_(m, kind, c, cfgByName[c.bank], props);
      } catch (e) {
        var code = e && e.abCode ? e.abCode : 'error';
        // 聯邦：帳單 PDF 讀不到時，等之後的繳款通知信補
        if (kind === 'main' && c.backup && code !== 'notBank') {
          notes.push(label + '：' + abMsg_(e) + '。之後的繳款通知信會再試一次。');
          if (!dry) m.getThread().addLabel(doneLabel);
          Logger.log('⚠️ ' + label + '：' + abMsg_(e));
          continue;
        }
        failures.push({ bank: c.bank, label: label, code: code, msg: abMsg_(e), rule: abPasswordHint_(m), url: abUrl_(m), key: c.key, ruleNow: abRuleOf_(c, props) });
        Logger.log('❌ ' + label + '：' + abMsg_(e) + (e && e.stack && code === 'error' ? '\n' + e.stack : ''));
        if (!dry) m.getThread().addLabel(failLabel);
        continue;
      }

      var line = r.month + ' ' + c.bank + ' ' + money_(r.amount) + (r.due ? '（繳款截止 ' + r.due + '）' : '');
      var wake = idle && r.amount > 0;
      if (dry) {
        Logger.log('🔎 試跑 ' + label + ' → ' + line + (r.closing ? '，結帳日 ' + r.closing : '') + '，依據：' + r.how + (wake ? '（正式跑會移出閒置）' : ''));
        if (kind === 'main') abOddities_(c, r, true).forEach(function (x) { Logger.log('   ' + x); });
        continue;
      }
      var odd = kind === 'main' ? abOddities_(c, r) : [];
      var w = abWriteAmount_(r.month, c.bank, r.amount, r.due);
      odd.forEach(function (x) { notes.push(x); });
      if (wake) {
        try {
          setIdle_(c.bank, false);
          idle = false; cfgByName[c.bank].idle = false;
          notes.push('🔔 ' + c.bank + ' 本期有帳單 ' + money_(r.amount) + '，已移出閒置' + (c.layout === 'scb' ? '（渣打的金額是照版面位置讀的，這次請對一下帳單）' : '') + '。');
        } catch (e) { Logger.log('移出閒置失敗：' + abMsg_(e)); }
      }
      if (w === 'filled' && (idle && !wake)) Logger.log('（閒置銀行，本期 ' + money_(r.amount) + '，安靜填入，不通知）');
      else if (w === 'filled') filled.push(line);
      else if (w.indexOf('conflict:') === 0) notes.push(r.month + ' ' + c.bank + '：帳單是 ' + money_(r.amount) + '，但表上已經填了 ' + w.slice(9) + '，我沒有改，請你確認。');
      Logger.log((w === 'filled' ? '✅ 已填入 ' : w === 'same' ? 'ℹ️ 表上已經是這個金額：' : 'ℹ️ 表上已有不同金額，沒改：') + line);
      m.getThread().addLabel(doneLabel);
    }
  }

  if (dry) { Logger.log('試跑結束：沒有填表、沒有貼標籤、沒有發通知。'); return; }
  abNotify_(filled, notes, failures);
}

// 讀一封帳單信 → { amount, due, closing, month, how }；讀不到就丟出錯誤
async function abReadOne_(m, kind, c, bankCfg, props) {
  var src = kind === 'backup' ? c.backup.source : c.source;
  if (!abAuthOk_(m, c.domain)) throw abErr_('notBank', '這封信沒通過寄件驗證，可能不是銀行寄的，我沒有讀它');
  var month = abMonthFor_(m, bankCfg);
  var r = src === 'body' ? abParseText_(m.getPlainBody(), m.getDate()) : await abReadPdfAttachments_(m, c, abPasswords_(c, props));
  // 結帳日要在收信日之前、40 天內才採用（避免讀到帳單上別的日期）
  var cd = r.closing ? new Date(r.closing + 'T00:00:00+08:00') : null;
  r.month = (cd && cd <= m.getDate() && m.getDate() - cd < 40 * 86400000) ? r.closing.slice(0, 7) : month;
  if (r.closing && r.month !== r.closing.slice(0, 7)) r.closing = null;
  // 截止日要在收信日之後、60 天內
  if (r.due) { var dd = new Date(r.due + 'T23:59:59+08:00'); if (dd < m.getDate() || dd - m.getDate() > 60 * 86400000) r.due = null; }
  if (r.amount == null) throw abErr_('notFound', '帳單打開了，但找不到「本期應繳總金額」');
  if (r.amount <= 0) r.due = null;   // 不用繳款就沒有截止日（富邦會寫「無需繳款」，別處的日期不能當截止日）
  return r;
}

// 重讀最近 45 天的帳單（不管標籤）：只補空白的金額和繳款截止日，不覆蓋、不通知、不改閒置
async function autoBillRescan() {
  var cfg = {}; readBanks_().forEach(function (b) { cfg[b.name] = b; });
  var props = PropertiesService.getScriptProperties();
  for (var i = 0; i < AB_BANKS.length; i++) {
    var c = AB_BANKS[i];
    if (!cfg[c.bank]) continue;
    var msgs = [];
    GmailApp.search('from:' + c.from + ' newer_than:' + AB_LOOKBACK, 0, 30).forEach(function (t) {
      t.getMessages().forEach(function (m) {
        var sj = m.getSubject() || '';
        if (c.subject.test(sj) && c.skipNoPdf && !abHasPdf_(m)) return;
        if (c.subject.test(sj)) msgs.push({ msg: m, kind: 'main' });
        else if (c.backup && c.backup.subject.test(sj)) msgs.push({ msg: m, kind: 'backup' });
      });
    });
    msgs.sort(function (a, b) { return a.msg.getDate() - b.msg.getDate(); });
    for (var k = 0; k < msgs.length; k++) {
      var m = msgs[k].msg, tag = c.bank + '（' + fmt_(m.getDate(), 'M/d') + ' 的信）';
      try {
        var r = await abReadOne_(m, msgs[k].kind, c, cfg[c.bank], props);
        var w = abWriteAmount_(r.month, c.bank, r.amount, r.due);
        Logger.log('🔁 ' + tag + ' → ' + r.month + ' ' + money_(r.amount) + '，截止 ' + (r.due || '—') + '：' + (w === 'filled' ? '已補金額' : w === 'same' ? '金額相同' : '表上金額不同（' + w.slice(9) + '），沒改金額'));
      } catch (e) { Logger.log('⚠️ ' + tag + '：' + abMsg_(e)); }
    }
  }
}

// 找出還沒讀過的帳單信（舊的先處理）
function abFindMessages_(c, dry) {
  var q = 'from:' + c.from + ' newer_than:' + AB_LOOKBACK;
  if (!dry) q += ' -label:' + abQ_(AB_LABEL_DONE) + ' -label:' + abQ_(AB_LABEL_FAIL);
  var out = [];
  GmailApp.search(q, 0, 30).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      var s = m.getSubject() || '';
      if (c.subject.test(s) && c.skipNoPdf && !abHasPdf_(m)) return;
      if (c.subject.test(s)) out.push({ msg: m, kind: 'main' });
      else if (c.backup && c.backup.subject.test(s)) out.push({ msg: m, kind: 'backup' });
    });
  });
  out.sort(function (a, b) { return a.msg.getDate() - b.msg.getDate(); });
  if (dry) {
    // 試跑只看每種信最近的一封
    var last = {};
    out.forEach(function (x) { last[x.kind] = x; });
    out = Object.keys(last).map(function (k) { return last[k]; });
  }
  return out;
}

function abHasPdf_(m) {
  return m.getAttachments({ includeInlineImages: false }).some(function (a) { return /\.pdf$/i.test(a.getName()); });
}

function abQ_(name) { return '"' + name.replace(/\//g, '-') + '"'; }

function abLabel_(name) { return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); }

// 帳單月份 = 結帳的那個月（跟 App 一樣）。先看主旨的「YYYY年M月」，沒有就用結帳日推算。
function abMonthFor_(m, bankCfg) {
  var s = (m.getSubject() || '').normalize('NFKC');
  var x = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
  if (x) return x[1] + '-' + ('0' + x[2]).slice(-2);
  var d = m.getDate();
  var cur = new Date(d.getFullYear(), d.getMonth(), 1);
  var month = fmt_(cur, 'yyyy-MM');
  if (billDate_(month, bankCfg.billDay) > d) month = fmt_(new Date(d.getFullYear(), d.getMonth() - 1, 1), 'yyyy-MM');
  return month;
}

// 寄件驗證：Gmail 有標示驗證失敗就不讀（防止有人冒充銀行寄假帳單）
function abAuthOk_(m, domain) {
  var h = '';
  try { h = String(m.getHeader('Authentication-Results') || ''); } catch (e) { return true; }
  if (!h) return true;
  var low = h.toLowerCase(), d = domain.toLowerCase();
  var dkimOk = new RegExp('dkim=pass[^;]*header\\.(d|i)=@?[^;\\s]*' + d.replace(/\./g, '\\.')).test(low);
  var spfOk = new RegExp('spf=pass[^;]*' + d.replace(/\./g, '\\.')).test(low);
  if (dkimOk || spfOk) return true;
  return !/dmarc=fail|spf=fail|dkim=fail/.test(low);
}

// ==========================================
// 寫進「帳單」分頁：只填空白的金額，已經有數字就不覆蓋
// ==========================================
function abWriteAmount_(month, bank, amount, due) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = billsSheet_();
    var h = headerIndex_(sh);
    var dueCol = abDueCol_(sh, h);
    var bills = readBills_();
    var row = null, cur = null;
    bills.forEach(function (b) { if (b.month === month && b.bank === bank) { row = b.row; cur = b.amount; } });
    if (cur != null) {
      if (due) abSetDue_(sh, row, dueCol, due);   // 金額不動，截止日空白就補上
      if (Math.round(cur) === Math.round(amount)) return 'same';
      return 'conflict:' + money_(cur);
    }
    var now = nowStr_();
    if (!row) {
      row = sh.getLastRow() + 1;
      sh.getRange(row, 1).setNumberFormat('@');
      sh.getRange(row, 1, 1, BILL_HEADERS.length).setValues([[month, bank, '', false, '', '']]);
      sh.getRange(row, h['已轉帳'] + 1).insertCheckboxes();
    }
    sh.getRange(row, h['金額'] + 1).setValue(amount);
    sh.getRange(row, h['更新時間'] + 1).setValue(now);
    if (due) abSetDue_(sh, row, dueCol, due);
    addLog_('自動填入', month + ' ' + bank + ' → ' + money_(amount) + (due ? '（繳款截止 ' + due + '）' : ''));
    return 'filled';
  } finally {
    lock.releaseLock();
  }
}

// 「帳單」分頁的「繳款截止日」欄（沒有就在最右邊加一欄）
function abDueCol_(sh, h) {
  if (h['繳款截止日'] != null) return h['繳款截止日'] + 1;
  var col = Math.max(sh.getLastColumn(), 1) + 1;
  sh.getRange(1, col).setValue('繳款截止日').setFontWeight('bold');
  return col;
}
// 截止日空白才寫（存成文字 yyyy-MM-dd）
function abSetDue_(sh, row, col, due) {
  var cell = sh.getRange(row, col);
  if (String(cell.getDisplayValue() || '').trim()) return;
  cell.setNumberFormat('@').setValue(due);
}

// ==========================================
// 通知：填好的發 LINE；讀不到的發 LINE＋寄信給自己
// ==========================================
function abNotify_(filled, notes, failures) {
  if (!filled.length && !notes.length && !failures.length) { Logger.log('沒有新帳單。'); return; }
  var parts = [];
  if (filled.length) parts.push('🤖 已自動填入帳單金額：\n' + filled.map(function (s) { return '・' + s; }).join('\n'));
  if (notes.length) parts.push(notes.map(function (n) { return /^(⚠️|‼️|📈|🔔)/.test(n) ? n : 'ℹ️ ' + n; }).join('\n'));
  if (failures.length) parts.push('❌ 讀不到（請手動填，詳情寄到你的 Gmail）：\n' + failures.map(function (f) { return '・' + f.label + '：' + f.msg; }).join('\n'));
  try { sendLinePush(parts.join('\n\n')); } catch (e) { Logger.log('LINE 通知失敗：' + e); }

  if (!failures.length) return;
  var body = ['信用卡管家這次有帳單讀不到，這幾家請先在 App 手動填金額。', ''];
  failures.forEach(function (f) {
    body.push('■ ' + f.label);
    body.push('原因：' + f.msg);
    if (f.code === 'badPassword' || f.code === 'noPassword' || f.code === 'badRule') {
      if (f.code === 'noPassword') body.push('怎麼修：到 Apps Script「專案設定 → 指令碼屬性」填好 MY_ID 和 MY_BIRTHDAY，再執行 autoBillRetry。');
      else {
        body.push('目前用的規則：' + f.ruleNow);
        if (f.rule) body.push('這封銀行信裡寫的密碼說明：「' + f.rule + '」');
        body.push('怎麼修：照銀行的新說明，到 Apps Script「專案設定 → 指令碼屬性」新增或修改 RULE_' + f.key + '，');
        body.push('　　值用 {身分證}、{身分證後4}、{月日}、{西元生日}、{民國生日} 這些代號組合（例如 {身分證後2}{月日}），再執行 autoBillRetry。');
      }
    }
    if (f.code === 'notFound') body.push('可能是銀行改了帳單版面。可以先執行 autoBillTest，執行紀錄會列出找到的文字。');
    body.push('原信：' + f.url);
    body.push('');
  });
  body.push('（這封信由你自己的 Apps Script 寄出，裡面沒有任何密碼。）');
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), '信用卡管家：有 ' + failures.length + ' 張帳單讀不到', body.join('\n'));
}

function abPasswordHint_(m) {
  try {
    var t = String(m.getPlainBody() || '').replace(/\s+/g, ' ');
    var i = t.indexOf('密碼');
    if (i < 0) return '';
    return t.slice(Math.max(0, i - 40), i + 80).replace(/[\[\]()*|]/g, '').trim();
  } catch (e) { return ''; }
}

function abUrl_(m) { return 'https://mail.google.com/mail/u/0/#all/' + m.getId(); }
function abErr_(code, msg) { var e = new Error(msg); e.abCode = code; return e; }
function abMsg_(e) { return e && e.message ? e.message : String(e); }

// ==========================================
// 密碼：用你填的身分證和生日，照每家的規則組出來（只在執行當下用，不存、不印）
// ==========================================
function abIdentity_(props) {
  var id = String(props.getProperty('MY_ID') || '').replace(/\s/g, '').toUpperCase();
  var bd = String(props.getProperty('MY_BIRTHDAY') || '').replace(/[^\d]/g, '');
  if (!id || !bd) throw abErr_('noPassword', '還沒在指令碼屬性填 MY_ID 和 MY_BIRTHDAY');
  if (!/^[A-Z][A-Z0-9]\d{8}$/.test(id)) throw abErr_('noPassword', 'MY_ID 的格式不像身分證字號（應該是 1 個英文字母加 9 碼），請檢查');
  if (bd.length === 7) bd = String(parseInt(bd.slice(0, 3), 10) + 1911) + bd.slice(3);   // 填成民國 7 碼也接受
  if (!/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(bd)) throw abErr_('noPassword', 'MY_BIRTHDAY 請填西元 8 碼，例如 19900131');
  return { id: id, bd: bd };
}

function abRuleOf_(c, props) { return (props.getProperty('RULE_' + c.key) || c.rule || '').trim(); }

function abPasswords_(c, props) {
  var direct = props.getProperty('PW_' + c.key);
  if (direct) return [direct];
  var rule = abRuleOf_(c, props);
  var me = abIdentity_(props);
  var roc = String(parseInt(me.bd.slice(0, 4), 10) - 1911);
  var rocY = ('00' + roc).slice(-3);
  var bad = null;
  var pw = rule.replace(/\{([^{}]+)\}/g, function (all, name) {
    var n = name.replace(/\s/g, ''), x;
    if (n === '身分證') return me.id;
    if ((x = n.match(/^身分證後(\d+)$/))) return me.id.slice(-parseInt(x[1], 10));
    if ((x = n.match(/^身分證前(\d+)$/))) return me.id.slice(0, parseInt(x[1], 10));
    if (n === '月日') return me.bd.slice(4);
    if (n === '西元生日') return me.bd;
    if (n === '西元年') return me.bd.slice(0, 4);
    if (n === '民國生日') return rocY + me.bd.slice(4);
    if (n === '民國年') return rocY;
    bad = all; return '';
  });
  if (bad) throw abErr_('badRule', '密碼規則裡的 ' + bad + ' 看不懂');
  if (!pw) throw abErr_('badRule', '密碼規則是空的');
  var out = [pw];
  if (/[A-Z]/.test(pw)) out.push(pw.toLowerCase());   // 有些銀行英文字母要小寫，兩種都試
  return out;
}

// ==========================================
// PDF：用 pdf.js 打開加密帳單、取出文字（含位置）
// ==========================================
async function abReadPdfAttachments_(m, c, pws) {
  var atts = m.getAttachments({ includeInlineImages: false }).filter(function (a) { return /\.pdf$/i.test(a.getName()); });
  if (!atts.length) throw abErr_('noPdf', '信裡沒有 PDF 附件');
  var ordered = [];
  (c.files || [/\.pdf$/i]).forEach(function (re) {
    atts.forEach(function (a) { if (re.test(a.getName()) && ordered.indexOf(a) < 0) ordered.push(a); });
  });
  if (!ordered.length) ordered = atts;
  var lastErr = null;
  for (var i = 0; i < ordered.length; i++) {
    try {
      var bytes = new Uint8Array(ordered[i].getBytes());
      var lines = await abPdfLines_(bytes, pws);
      var r = c.layout === 'scb' ? abScbLayout_(lines, m.getDate()) : abParseLines_(lines, m.getDate());
      if (r.amount == null && c.layout === 'ubot') r = abUbotLayout_(lines, m.getDate());
      // 截止日的欄位名稱是圖片時（星展）：找「結帳日、截止日」並排的那一行
      if (r.amount != null && !r.due) { var pr = abDatePair_(lines, m.getDate()); if (pr) { r.due = pr.due; r.closing = pr.closing; } }
      if (r.amount != null) {
        r.how = ordered[i].getName() + '：' + r.how;
        if (c.layout !== 'scb') { r.fees = abFees_(lines); r.yearFees = abYearFees_(lines); }   // 渣打的中文是圖片，讀不到
        return r;
      }
      lastErr = abErr_('notFound', '帳單打開了，但找不到「本期應繳總金額」');
      Logger.log('（' + ordered[i].getName() + ' 找不到金額。找到的前幾行：\n' + abPreview_(lines) + '）');
    } catch (e) { lastErr = e; if (e.abCode === 'badPassword' || e.abCode === 'notEncrypted') break; }
  }
  throw lastErr;
}

async function abPdfLines_(bytes, pws) {
  var lib = abLoadPdfjs_();
  var base = { isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0, stopAtErrors: false };
  // 先不給密碼開一次：真的銀行帳單一定有加密，打得開代表這不是銀行寄的帳單
  try {
    var probe = await lib.getDocument(Object.assign({ data: bytes.slice(0) }, base)).promise;
    await probe.destroy();
    throw abErr_('notEncrypted', '這個 PDF 沒有加密，跟銀行平常寄的不一樣，我沒有採用');
  } catch (e) {
    if (e.abCode) throw e;
    if (!(e && e.name === 'PasswordException')) throw abErr_('badPdf', 'PDF 檔案打不開（' + abMsg_(e) + '）');
  }
  var doc = null;
  for (var i = 0; i < pws.length && !doc; i++) {
    try {
      doc = await lib.getDocument(Object.assign({ data: bytes.slice(0), password: pws[i] }, base)).promise;
    } catch (e) {
      if (!(e && e.name === 'PasswordException')) throw abErr_('badPdf', 'PDF 檔案打不開（' + abMsg_(e) + '）');
    }
  }
  if (!doc) throw abErr_('badPassword', '用目前的密碼規則打不開，銀行可能改了密碼規則');
  try {
    var lines = [];
    for (var p = 1; p <= doc.numPages; p++) {
      var page = await doc.getPage(p);
      var tc = await page.getTextContent();
      abToLines_(tc.items, p).forEach(function (l) { lines.push(l); });
    }
    return lines;
  } finally {
    await doc.destroy();
  }
}

// pdf.js 的文字片段 → 一行一行（保留每段文字的左右位置）
function abToLines_(items, page) {
  var segs = [];
  items.forEach(function (it) {
    if (!it || typeof it.str !== 'string' || !it.str.trim()) return;
    var t = it.transform || [1, 0, 0, 1, 0, 0];
    var hgt = Math.abs(it.height || t[3] || 10) || 10;
    segs.push({ s: it.str.normalize('NFKC'), x: t[4], y: t[5], w: Math.abs(it.width || 0), h: hgt });
  });
  segs.sort(function (a, b) { return (b.y - a.y) || (a.x - b.x); });
  var lines = [];
  segs.forEach(function (sg) {
    var L = null;
    for (var i = lines.length - 1; i >= 0 && i >= lines.length - 4; i--) {
      if (Math.abs(lines[i].y - sg.y) <= Math.max(2, Math.min(lines[i].h, sg.h) * 0.45)) { L = lines[i]; break; }
    }
    if (!L) { L = { page: page, y: sg.y, h: sg.h, segs: [] }; lines.push(L); }
    L.segs.push(sg);
  });
  lines.forEach(function (L) {
    L.segs.sort(function (a, b) { return a.x - b.x; });
    L.text = L.segs.map(function (s) { return s.s; }).join(' ');
  });
  return lines;
}

function abLoadPdfjs_() {
  if (globalThis.pdfjsLib) return globalThis.pdfjsLib;
  var code = {};
  ['worker', 'main'].forEach(function (k) {
    var f = AB_PDFJS[k], errs = [];
    for (var i = 0; i < AB_PDFJS.cdns.length && !code[k]; i++) {
      try {
        var res = UrlFetchApp.fetch(AB_PDFJS.cdns[i] + f.path, { muteHttpExceptions: true });
        if (res.getResponseCode() !== 200) { errs.push(res.getResponseCode()); continue; }
        var hex = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, res.getContent())
          .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
        if (hex !== f.sha256) { errs.push('指紋不符'); continue; }
        code[k] = res.getContentText('UTF-8');
      } catch (e) { errs.push(abMsg_(e)); }
    }
    if (!code[k]) throw abErr_('error', '下載 PDF 程式庫失敗（' + errs.join('、') + '）');
  });
  abShims_();
  (0, eval)(code.worker);
  globalThis.pdfjsWorker = globalThis['pdfjs-dist/build/pdf.worker'];
  (0, eval)(code.main);
  var lib = globalThis.pdfjsLib || globalThis['pdfjs-dist/build/pdf'];
  if (!lib || !lib.getDocument) throw abErr_('error', 'PDF 程式庫載入失敗');
  globalThis.pdfjsLib = lib;
  return lib;
}

// Apps Script 沒有瀏覽器的這幾樣東西，pdf.js 需要，補上最小可用的版本
function abShims_() {
  var g = globalThis;
  if (typeof g.setTimeout !== 'function') {
    g.setTimeout = function (fn) { var a = [].slice.call(arguments, 2); Promise.resolve().then(function () { fn.apply(null, a); }); return 0; };
    g.clearTimeout = function () {};
  }
  if (typeof g.URL !== 'function') g.URL = function URL(u) { this.href = String(u); };
  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = function clone(v, seen) {
      seen = seen instanceof Map ? seen : new Map();
      if (v === null || typeof v !== 'object') return v;
      if (seen.has(v)) return seen.get(v);
      var out;
      if (ArrayBuffer.isView(v)) out = new v.constructor(v);
      else if (v instanceof ArrayBuffer) out = v.slice(0);
      else if (v instanceof Date) out = new Date(v.getTime());
      else if (v instanceof Map) { out = new Map(); seen.set(v, out); v.forEach(function (val, k) { out.set(clone(k, seen), clone(val, seen)); }); return out; }
      else if (v instanceof Set) { out = new Set(); seen.set(v, out); v.forEach(function (val) { out.add(clone(val, seen)); }); return out; }
      else if (Array.isArray(v)) { out = []; seen.set(v, out); for (var i = 0; i < v.length; i++) out[i] = clone(v[i], seen); return out; }
      else { out = {}; seen.set(v, out); Object.keys(v).forEach(function (k) { out[k] = clone(v[k], seen); }); return out; }
      seen.set(v, out);
      return out;
    };
  }
  if (typeof g.ReadableStream !== 'function') {
    g.ReadableStream = function (source, strategy) {
      source = source || {}; strategy = strategy || {};
      var hwm = strategy.highWaterMark != null ? strategy.highWaterMark : 1;
      var sizeOf = typeof strategy.size === 'function' ? strategy.size : function () { return 1; };
      var queue = [], waiters = [], closed = false, failed = null, pulling = false;
      var queued = function () { return queue.reduce(function (n, e) { return n + e.size; }, 0); };
      var ctrl = {
        get desiredSize() { return hwm - queued(); },
        enqueue: function (chunk) {
          if (waiters.length) waiters.shift().resolve({ value: chunk, done: false });
          else queue.push({ chunk: chunk, size: sizeOf(chunk) || 0 });
        },
        close: function () { closed = true; while (waiters.length) waiters.shift().resolve({ value: undefined, done: true }); },
        error: function (e) { failed = e || new Error('stream error'); while (waiters.length) waiters.shift().reject(failed); }
      };
      var started = Promise.resolve().then(function () { return source.start ? source.start(ctrl) : null; });
      var pull = function () {
        if (pulling || closed || failed || !source.pull) return;
        pulling = true;
        started.then(function () { return source.pull(ctrl); }).then(function () { pulling = false; if (waiters.length) pull(); }, function (e) { pulling = false; ctrl.error(e); });
      };
      this.getReader = function () {
        return {
          read: function () {
            if (queue.length) return Promise.resolve({ value: queue.shift().chunk, done: false });
            if (failed) return Promise.reject(failed);
            if (closed) return Promise.resolve({ value: undefined, done: true });
            var p = new Promise(function (res, rej) { waiters.push({ resolve: res, reject: rej }); });
            pull();
            return p;
          },
          cancel: function (r) { closed = true; return Promise.resolve(source.cancel ? source.cancel(r) : null); },
          releaseLock: function () {}
        };
      };
    };
  }
  if (typeof g.URLSearchParams !== 'function') {
    g.URLSearchParams = function (q) {
      this._l = []; var self = this;
      String(q || '').replace(/^\?/, '').split('&').forEach(function (kv) { if (kv) { var i = kv.indexOf('='); self._l.push([i < 0 ? kv : kv.slice(0, i), i < 0 ? '' : kv.slice(i + 1)]); } });
    };
    var P = g.URLSearchParams.prototype;
    P.append = function (k, v) { this._l.push([String(k), String(v)]); };
    P['delete'] = function (k) { this._l = this._l.filter(function (e) { return e[0] !== String(k); }); };
    P.forEach = function (cb, t) { var s = this; this._l.slice().forEach(function (e) { cb.call(t, e[1], e[0], s); }); };
    P.get = function (k) { for (var i = 0; i < this._l.length; i++) if (this._l[i][0] === String(k)) return this._l[i][1]; return null; };
    P.getAll = function (k) { return this._l.filter(function (e) { return e[0] === String(k); }).map(function (e) { return e[1]; }); };
    P.has = function (k) { return this.get(k) !== null; };
    P.set = function (k, v) { this['delete'](k); this.append(k, v); };
    P.toString = function () { return this._l.map(function (e) { return e[0] + '=' + e[1]; }).join('&'); };
  }
}

// ==========================================
// 找金額和日期
// ==========================================
var AB_MONEY_RE = /^[-−]?(?:NT\$|NTD|TWD|\$)?[-−]?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?(?:元)?$|^[-−]?(?:NT\$|NTD|TWD|\$)?[-−]?\d{1,9}(?:\.\d{1,2})?(?:元)?$/;
var AB_DATE_RE = /(\d{2,4})\s*[\/.\-年]\s*(\d{1,2})\s*[\/.\-月]\s*(\d{1,2})\s*日?/;

function abMoney_(tok) {
  var t = tok.replace(/[：:]/g, '').trim();
  if (!AB_MONEY_RE.test(t)) return null;
  var neg = /[-−]/.test(t);
  var n = Number(t.replace(/[^\d.]/g, ''));
  if (!isFinite(n) || n > MAX_AMOUNT) return null;
  return neg ? -n : n;
}

function abDate_(s, ref) {
  var x = String(s).match(AB_DATE_RE);
  if (!x) return null;
  var y = parseInt(x[1], 10), mo = parseInt(x[2], 10), d = parseInt(x[3], 10);
  if (y < 1000) y += 1911;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  var dt = new Date(y, mo - 1, d);
  if (ref && Math.abs(dt - ref) > 100 * 86400000) return null;
  return fmt_(dt, 'yyyy-MM-dd');
}

// 文字裡找標籤：去掉空白比對，「最低應繳」不算
function abFindLabel_(text, labels) {
  var compact = '', map = [];
  for (var i = 0; i < text.length; i++) { if (!/\s/.test(text[i])) { compact += text[i]; map.push(i); } }
  var low = compact.toLowerCase();
  for (var k = 0; k < labels.length; k++) {
    var lab = labels[k].toLowerCase(), from = 0, hits = [];
    while (true) {
      var at = low.indexOf(lab, from);
      if (at < 0) break;
      from = at + 1;
      var before = compact.slice(Math.max(0, at - 2), at);
      if (/最低|最少|前期|上期/.test(before)) continue;
      hits.push({ start: map[at], end: map[at + lab.length - 1] + 1, label: labels[k] });
    }
    if (hits.length) return hits;
  }
  return [];
}

// 信件內文（國泰、聯邦繳款通知）：標籤後面第一個金額／日期
function abParseText_(body, ref) {
  var t = String(body || '').normalize('NFKC').replace(/[*|]/g, ' ');
  var r = { amount: null, due: null, closing: null, how: '信件內文' };
  var hits = abFindLabel_(t, AB_AMOUNT_LABELS);
  for (var i = 0; i < hits.length && r.amount == null; i++) {
    var after = t.slice(hits[i].end, hits[i].end + 80);
    // 逗號是千分位，不能拿來切；改成用正規式抓第一個數字
    var mm = after.match(/[-−]?(?:NT\$|\$)?\s*\d[\d,]*(?:\.\d+)?\s*元?/g) || [];
    for (var j = 0; j < mm.length; j++) {
      var seg = mm[j].replace(/\s+/g, '');
      var idx = after.indexOf(mm[j]);
      var next = after.charAt(idx + mm[j].length);
      if (/[\/年月\-]/.test(next)) continue;          // 是日期的一部分
      var v = abMoney_(seg);
      if (v != null) { r.amount = v; r.how += '「' + hits[i].label + '」'; break; }
    }
  }
  var dh = abFindLabel_(t, AB_DUE_LABELS);
  for (var k = 0; k < dh.length && !r.due; k++) r.due = abDate_(t.slice(dh[k].end, dh[k].end + 60), ref);
  var ch = abFindLabel_(t, AB_CLOSE_LABELS);
  for (var q = 0; q < ch.length && !r.closing; q++) r.closing = abDate_(t.slice(ch[q].end, ch[q].end + 60), ref);
  return r;
}

// PDF：先找標籤，再看同一行右邊、或正下方同一欄的數字（帳單常是表格）
function abParseLines_(lines, ref) {
  var r = { amount: null, due: null, closing: null, how: '' };
  var a = abNearValue_(lines, AB_AMOUNT_LABELS, function (tok) { return abMoney_(tok); });
  if (a) { r.amount = a.value; r.how = '「' + a.label + '」' + a.where; }
  var d = abNearValue_(lines, AB_DUE_LABELS, function (tok) { return abDate_(tok, ref); });
  if (d) r.due = d.value;
  var c = abNearValue_(lines, AB_CLOSE_LABELS, function (tok) { return abDate_(tok, ref); });
  if (c) r.closing = c.value;
  return r;
}

// 聯邦：欄位名稱是圖片，只有數字是文字。版面固定：
//   「以下為您 M 月份之信用卡消費帳單」下一行第一個數字＝本期應繳總金額（後面是最低應繳、信用額度），
//   再下一行第一個是繳款截止日，再下一行第一個是結帳日。
function abUbotLayout_(lines, ref) {
  var r = { amount: null, due: null, closing: null, how: '' };
  for (var i = 0; i < lines.length; i++) {
    if (!/以下為您\d{1,2}月份之信用卡消費帳單/.test(lines[i].text.replace(/\s/g, ''))) continue;
    var dates = [];
    for (var j = i + 1; j < lines.length && j <= i + 6 && lines[j].page === lines[i].page; j++) {
      var first = (lines[j].segs[0] && lines[j].segs[0].s || '').trim();
      if (r.amount == null) {
        var v = abMoney_(first);
        if (v != null) { r.amount = v; r.how = '聯邦版面（帳單抬頭下第一個金額）'; }
        continue;
      }
      var d = abDate_(first, ref);
      if (d) { dates.push(d); if (dates.length >= 2) break; }
    }
    if (r.amount != null) {
      r.due = dates[0] || null; r.closing = dates[1] || null;
      if (r.due && r.closing && r.due < r.closing) { var x = r.due; r.due = r.closing; r.closing = x; }
    }
    break;
  }
  return r;
}

// 同一行有兩個日期：前一個在收信日之前（結帳日）、後一個在收信日之後（截止日），相差 10～35 天
// ==========================================
// 帳單異常：費用、利息、金額暴增
// ==========================================
// 消費明細裡的費用行：開頭是日期、含「年費／手續費／服務費／利息／違約金／滯納金」、最後一個是正的金額
var AB_FEE_RE = /年費|手續費|服務費|利息|違約金|滯納金/;
function abFees_(lines) {
  var out = [];
  lines.forEach(function (L) {
    var t = String(L.text || '').trim();
    if (!AB_FEE_RE.test(t)) return;
    var toks = t.split(/\s+/);
    if (!/^\d{2,4}\/\d{1,2}(\/\d{1,2})?$/.test(toks[0])) return;
    var v = abMoney_(toks[toks.length - 1]);
    if (v == null || v <= 0) return;
    var m = t.match(/[^\s\d\/.,\-]*(年費|手續費|服務費|利息|違約金|滯納金)/);
    out.push({ name: m ? m[0] : '費用', amount: v });
  });
  return out;
}
// 法定揭露：「本年度截至本期…利息及費用累計金額分別為 X 元及 Y 元」
function abYearFees_(lines) {
  var t = lines.map(function (L) { return L.text; }).join('').replace(/\s+/g, '');
  var m = t.match(/利息及費用累計金額分別為[^\d]{0,6}([\d,]+(?:\.\d+)?)[^\d]{0,4}及[^\d]{0,6}([\d,]+(?:\.\d+)?)/);
  if (!m) return null;
  return { interest: Number(m[1].replace(/,/g, '')), fees: Number(m[2].replace(/,/g, '')) };
}
// 整理成 LINE 要說的話（dry＝試跑，不存狀態）
function abOddities_(c, r, dry) {
  var out = [], mLabel = parseInt(r.month.split('-')[1], 10) + ' 月';
  // 1) 費用明細
  if (r.fees && r.fees.length) {
    var g = {}, order = [], total = 0;
    r.fees.forEach(function (f) { if (!g[f.name]) { g[f.name] = { n: 0, sum: 0 }; order.push(f.name); } g[f.name].n++; g[f.name].sum += f.amount; total += f.amount; });
    var hasInterest = order.some(function (n) { return /利息|違約金|滯納金/.test(n); });
    out.push((hasInterest ? '‼️ ' : '⚠️ ') + c.bank + ' ' + mLabel + '帳單有費用 ' + money_(total) + '：' +
      order.map(function (n) { return n + (g[n].n > 1 ? ' ×' + g[n].n : '') + ' ' + money_(g[n].sum); }).join('、') +
      (r.yearFees ? '（今年累計費用 ' + money_(r.yearFees.fees) + (r.yearFees.interest ? '、利息 ' + money_(r.yearFees.interest) : '') + '）' : ''));
  }
  // 2) 今年累計利息變多了（明細沒抓到時的保險）
  if (r.yearFees) {
    var key = 'AB_YF_' + (c.key || c.bank), props = PropertiesService.getScriptProperties();
    var prev = null; try { prev = JSON.parse(props.getProperty(key) || 'null'); } catch (e) {}
    var year = r.month.slice(0, 4);
    if (prev && prev.year === year && r.yearFees.interest > prev.interest && !(r.fees || []).some(function (f) { return /利息/.test(f.name); })) {
      out.push('‼️ ' + c.bank + ' ' + mLabel + '帳單：今年累計利息從 ' + money_(prev.interest) + ' 變成 ' + money_(r.yearFees.interest) + '，可能有循環利息，請看一下帳單。');
    }
    if (!dry && (!prev || prev.month <= r.month)) props.setProperty(key, JSON.stringify({ year: year, month: r.month, interest: r.yearFees.interest, fees: r.yearFees.fees }));
  }
  // 3) 金額比平常高很多：超過近 6 個月中位數的 2 倍，而且多 1 萬以上
  if (r.amount > 0) {
    var hist = readBills_().filter(function (b) { return b.bank === c.bank && b.month < r.month && b.amount > 0; })
      .sort(function (a, b) { return a.month < b.month ? 1 : -1; }).slice(0, 6).map(function (b) { return b.amount; }).sort(function (a, b) { return a - b; });
    if (hist.length >= 3) {
      var mid = hist.length % 2 ? hist[(hist.length - 1) / 2] : (hist[hist.length / 2 - 1] + hist[hist.length / 2]) / 2;
      if (r.amount > mid * 2 && r.amount - mid > 10000) out.push('📈 ' + c.bank + ' ' + mLabel + ' ' + money_(r.amount) + '，比近 6 個月一般的金額（約 ' + money_(mid) + '）高很多。');
    }
  }
  return out;
}

function abDatePair_(lines, ref) {
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].page !== 1) continue;
    var ds = [];
    abTokens_(lines[i]).forEach(function (t) { var d = abDate_(t.s, ref); if (d && ds.indexOf(d) < 0) ds.push(d); });
    if (ds.length < 2) continue;
    var a = new Date(ds[0] + 'T00:00:00+08:00'), b = new Date(ds[1] + 'T23:59:59+08:00'), gap = (b - a) / 86400000;
    if (a <= ref && b >= ref && gap >= 10 && gap <= 36) return { closing: ds[0], due: ds[1] };
  }
  return null;
}

// 渣打：PDF 文字用 EBCDIC 編碼（大型主機的字碼），先換回一般字元
var AB_EBCDIC = (function () {
  var m = {}, put = function (code, ch) { m[String.fromCharCode(code)] = ch; };
  put(0x40, ' '); put(0x4B, '.'); put(0x4D, '('); put(0x4E, '+'); put(0x5B, '$'); put(0x5D, ')'); put(0x5E, ';');
  put(0x60, '-'); put(0x61, '/'); put(0x6B, ','); put(0x6C, '%'); put(0x7A, ':'); put(0x7E, '='); put(0xA1, '~');
  var A = 'ABCDEFGHI', J = 'JKLMNOPQR', S = 'STUVWXYZ', i;
  for (i = 0; i < 10; i++) put(0xF0 + i, String(i));
  for (i = 0; i < 9; i++) { put(0xC1 + i, A[i]); put(0xD1 + i, J[i]); put(0x81 + i, A[i].toLowerCase()); put(0x91 + i, J[i].toLowerCase()); }
  for (i = 0; i < 8; i++) { put(0xE2 + i, S[i]); put(0xA2 + i, S[i].toLowerCase()); }
  return m;
})();
function abEbcdic_(s) { return String(s).split('').map(function (ch) { return AB_EBCDIC[ch] != null ? AB_EBCDIC[ch] : ch; }).join(''); }

// 渣打版面（解碼後）：第 1 頁有兩行「年 月 日 … $金額」：收信日之前的是結帳日，之後的是繳款截止日，
// 截止日那一行的金額＝本期應繳總金額（欄位名稱是圖片，這是照位置推測的）
function abScbLayout_(lines, ref) {
  var r = { amount: null, due: null, closing: null, how: '' }, rows = [];
  lines.forEach(function (L) {
    if (L.page !== 1) return;
    var t = L.segs.map(function (sg) { return abEbcdic_(sg.s).trim(); });
    if (!(/^\d{4}$/.test(t[0]) && /^\d{1,2}$/.test(t[1]) && /^\d{1,2}$/.test(t[2]))) return;
    var d = abDate_(t[0] + '/' + t[1] + '/' + t[2], ref);
    if (!d) return;
    var money = null;
    for (var k = 3; k < t.length && money == null; k++) money = abMoney_(t[k].replace(/\s+/g, ''));
    rows.push({ d: d, money: money });
  });
  var dueRow = null, closeRow = null;
  rows.forEach(function (x) {
    var dt = new Date(x.d + 'T12:00:00+08:00');
    if (dt > ref) { if (!dueRow) dueRow = x; } else if (!closeRow || x.d > closeRow.d) closeRow = x;
  });
  if (dueRow && dueRow.money != null) { r.amount = dueRow.money; r.due = dueRow.d; r.how = '渣打版面（解碼後，截止日那行的金額）'; }
  if (closeRow) r.closing = closeRow.d;
  return r;
}

function abTokens_(L) {
  // 每一段文字再切成 token，估算每個 token 的左右位置
  var out = [];
  L.segs.forEach(function (sg) {
    var re = /\S+/g, mt, len = Math.max(sg.s.length, 1);
    while ((mt = re.exec(sg.s))) {
      var x0 = sg.x + sg.w * (mt.index / len), x1 = sg.x + sg.w * ((mt.index + mt[0].length) / len);
      out.push({ s: mt[0], x0: x0, x1: x1 });
    }
  });
  // 日期常被切成「115/12/」「07」：相鄰又很近的合併一份備用
  var merged = [];
  for (var i = 0; i < out.length; i++) {
    merged.push(out[i]);
    if (i + 1 < out.length && out[i + 1].x0 - out[i].x1 < 3) merged.push({ s: out[i].s + out[i + 1].s, x0: out[i].x0, x1: out[i + 1].x1 });
  }
  return merged;
}

function abNearValue_(lines, labels, conv) {
  var votes = {}, order = [];
  for (var k = 0; k < labels.length && !order.length; k++) {
    lines.forEach(function (L, li) {
      var hits = abFindLabel_(L.text, [labels[k]]);
      hits.forEach(function (hit) {
        // 標籤在這一行的左右位置
        var pos = 0, lx0 = null, lx1 = null;
        L.segs.forEach(function (sg, si) {
          var s0 = pos, s1 = pos + sg.s.length;
          if (hit.end > s0 && hit.start < s1) {
            var len = Math.max(sg.s.length, 1);
            var a0 = sg.x + sg.w * (Math.max(hit.start, s0) - s0) / len;
            var a1 = sg.x + sg.w * (Math.min(hit.end, s1) - s0) / len;
            lx0 = lx0 == null ? a0 : Math.min(lx0, a0);
            lx1 = lx1 == null ? a1 : Math.max(lx1, a1);
          }
          pos = s1 + 1;
        });
        if (lx0 == null) return;
        var found = null;
        // 0) 標籤後面緊接著的文字（例如「繳款截止日：115年11月25日」黏在一起）
        var rest = L.text.slice(hit.end).replace(/^[\s：:]+/, '');
        rest.split(/\s+/).slice(0, 4).some(function (t) {
          var v = conv(t.replace(/^[：:]+/, ''));
          if (v != null) { found = { value: v, where: '（同一行）' }; return true; }
          return false;
        });
        if (!found && rest) { var vv = conv(rest.slice(0, 16)); if (vv != null && typeof vv === 'string') found = { value: vv, where: '（同一行）' }; }
        // 1) 同一行、標籤右邊最近的值
        abTokens_(L).filter(function (t) { return t.x0 >= lx1 - 1; }).sort(function (a, b) { return a.x0 - b.x0; })
          .some(function (t) { var v = conv(t.s); if (v != null) { found = { value: v, where: '（同一行）' }; return true; } return false; });
        // 2) 下面幾行、跟標籤同一欄的值
        if (!found) {
          var tol = Math.max(12, (lx1 - lx0) * 0.6), cx = (lx0 + lx1) / 2;
          for (var j = li + 1; j < lines.length && j <= li + 6 && !found; j++) {
            var M = lines[j];
            if (M.page !== L.page || L.y - M.y > 6 * Math.max(L.h, 8)) break;
            abTokens_(M).filter(function (t) { var c = (t.x0 + t.x1) / 2; return c >= lx0 - tol && c <= lx1 + tol; })
              .sort(function (a, b) { return Math.abs((a.x0 + a.x1) / 2 - cx) - Math.abs((b.x0 + b.x1) / 2 - cx); })
              .some(function (t) { var v = conv(t.s); if (v != null) { found = { value: v, where: '（下方同一欄）' }; return true; } return false; });
          }
        }
        if (found) {
          var key = String(found.value);
          if (!votes[key]) { votes[key] = { n: 0, value: found.value, label: labels[k], where: found.where }; order.push(key); }
          votes[key].n++;
        }
      });
    });
  }
  if (!order.length) return null;
  // 帳單裡同一個金額通常出現好幾次（摘要、繳款聯），取出現最多次的；一樣多就取最先出現的
  order.sort(function (a, b) { return votes[b].n - votes[a].n || order.indexOf(a) - order.indexOf(b); });
  return votes[order[0]];
}

function abPreview_(lines) {
  return lines.filter(function (L) { return /應繳|金額|截止|結帳|Balance|Due/i.test(L.text); })
    .slice(0, 12).map(function (L) { return '  p' + L.page + '｜' + L.text.slice(0, 120); }).join('\n') || '  （PDF 裡讀不到可用的文字）';
}
