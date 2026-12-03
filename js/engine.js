// 回饋計算引擎：規則來自 rules.json，額度來自刷卡紀錄與固定扣款。只做計算，不碰畫面。

const norm = (t) => String(t || '')
  .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
  .toLowerCase().replace(/[\s\-_.·・'’]/g, '').replace(/臺/g, '台');

function lev(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) {
    d[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = i ? Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : j;
    }
  }
  return d[a.length][b.length];
}

const pad = (n) => (n < 10 ? '0' : '') + n;
const ymOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1);
const fmtMoney = (n) => '$' + Math.round(n).toLocaleString('en-US');
const md = (s) => { const p = s.split('-'); return (+p[1]) + '/' + (+p[2]); };

export function makeEngine(rules) {
  const chById = {};
  rules.channels.forEach((c) => { chById[c.id] = c; c._keys = [c.name].concat(c.alias || []).map(norm); });
  const cardByName = {};
  rules.cards.forEach((c) => { cardByName[c.name] = c; });
  const groupById = {};
  rules.groups.forEach((g) => { groupById[g.id] = g; });
  const fee = rules.fee || 1.5;
  const promos = rules.promos || [];
  const dstr = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

  // ---- 領券／登錄活動 ----
  function promoRate(p, channelId) {
    if (p.ch === '*') {
      const c = cardByName[p.card];
      const r = c && c.rules[channelId];
      return r && r.r === 0 ? 0 : p.x;          // 本來就沒回饋的通路不算
    }
    return (p.ch && p.ch[channelId]) || 0;
  }
  function periodOf(p, dateStr) {
    const ym = String(dateStr).slice(0, 7);
    if (p.per !== 'quarter') return ym;
    return ym.slice(0, 4) + '-Q' + (Math.floor((+ym.slice(5, 7) - 1) / 3) + 1);
  }
  function activePromos(today) {
    const t = dstr(today);
    return promos.filter((p) => (!p.from || p.from <= t) && p.until >= t);
  }
  // 本期已拿多少加碼回饋（依刷卡紀錄）
  function promoUsage(p, ledger, today) {
    const per = periodOf(p, dstr(today));
    let used = 0;
    (ledger || []).forEach((e) => {
      if (e.card !== p.card || periodOf(p, e.date) !== per) return;
      const a = Number(e.amount) || 0;
      if (p.min && a < p.min) return;
      used += a * promoRate(p, e.channel) / 100;
    });
    used = Math.round(used);
    return { promo: p, used, remaining: Math.max(0, p.cap - used) };
  }

  function groupOf(cardName, channelId) {
    const c = cardByName[cardName];
    const r = c && c.rules[channelId];
    return r && r.g ? r.g : null;
  }

  // 某個加碼群組本月已用多少（刷卡紀錄 + 固定扣款預留 + 手動校正）
  function usage(gid, ledger, subs, today) {
    const g = groupById[gid];
    const month = ymOf(today);
    let logged = 0, reserved = 0;
    (ledger || []).forEach((e) => {
      if (e.card !== g.card || String(e.date).slice(0, 7) !== month) return;
      if (e.channel === '#' + gid || groupOf(e.card, e.channel) === gid) logged += Number(e.amount) || 0;
    });
    (subs || []).forEach((s) => {
      if (s.active && s.card === g.card && groupOf(s.card, s.channel) === gid) reserved += Number(s.amount) || 0;
    });
    const used = logged + reserved;
    return { group: g, logged, reserved, used, remaining: Math.max(0, g.cap - used) };
  }

  function search(q) {
    const n = norm(q);
    if (!n) return [];
    return rules.channels.map((c) => {
      let sc = 0;
      c._keys.forEach((k) => {
        if (k === n) sc = Math.max(sc, 100);
        else if (k.indexOf(n) === 0) sc = Math.max(sc, 80);
        else if (k.indexOf(n) > -1) sc = Math.max(sc, 60);
        else if (n.length >= 4 && (lev(n, k) <= 1 || lev(n, k.slice(0, n.length)) <= 1)) sc = Math.max(sc, 40);
      });
      if (sc < 50 && norm(c.cat).indexOf(n) > -1) sc = Math.max(sc, 50);
      return { ch: c, score: sc, fuzzy: sc === 40 };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 6);
  }

  // 算出每張卡這筆的實拿回饋，由高到低
  function compute({ channelId, amount, cards, plans, ledger, subs, today, promoOn }) {
    const ch = chById[channelId];
    if (!ch || !(amount > 0)) return [];
    const usageCache = {};
    const dim = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const todayStr = today.getFullYear() + '-' + pad(today.getMonth() + 1) + '-' + pad(today.getDate());
    const in31 = new Date(today); in31.setDate(in31.getDate() + 31);
    const in31Str = in31.getFullYear() + '-' + pad(in31.getMonth() + 1) + '-' + pad(in31.getDate());
    const out = [];
    const live = activePromos(today);

    (cards || []).forEach((sheetCard) => {
      if (sheetCard.recommend === false) return;
      const c = cardByName[sheetCard.name];
      if (!c) return;
      const rule = c.rules[ch.id] || null;
      const base = ch.overseas && c.ob != null ? c.ob : c.base;
      const notes = [];
      const warn = (t) => notes.push({ t, w: true });
      const info = (t) => notes.push({ t, w: false });
      let reward, label;

      if (rule && rule.min && amount < rule.min) {
        const lo = rule.lo != null ? rule.lo : base;
        reward = amount * lo / 100;
        warn('單筆未滿 ' + fmtMoney(rule.min) + '，只有 ' + lo + '%');
      } else if (rule && rule.r != null) {
        reward = amount * rule.r / 100;
        label = rule.r + '%';
      } else if (rule && rule.x) {
        const b = rule.b != null ? rule.b : base;
        const u = usageCache[rule.g] || (usageCache[rule.g] = usage(rule.g, ledger, subs, today));
        const hi = Math.min(amount, u.remaining);
        reward = amount * b / 100 + hi * rule.x / 100;
        if (hi >= amount) info(u.group.label + '剩 ' + fmtMoney(u.remaining) + '，這筆全額 ' + (b + rule.x) + '%');
        else if (hi > 0) warn(u.group.label + '只剩 ' + fmtMoney(u.remaining) + '，超出的 ' + fmtMoney(amount - hi) + ' 只有 ' + b + '%');
        else warn(u.group.label + '本月已用完，只有 ' + b + '%');
        if (u.group.basis === 'posting' && today.getDate() >= dim - 2) warn('月底了：這張按入帳日算，這筆可能算進下個月的額度');
      } else {
        reward = amount * base / 100;
      }

      live.forEach((p) => {
        if (p.card !== c.name) return;
        const rate = promoRate(p, ch.id);
        if (!rate) return;
        const tag = p.c ? '（尚未查證）' : '';
        if (!(promoOn && promoOn(p))) {
          if (p.min && amount < p.min) return;   // 這筆本來就不夠格，不用提醒
          info('「' + p.label + '」領券／登錄後可再加 ' + rate + '%（到 ' + md(p.until) + '）' + tag);
          return;
        }
        if (p.min && amount < p.min) { warn('單筆未滿 ' + fmtMoney(p.min) + '，沒有「' + p.label + '」加碼'); return; }
        const u = promoUsage(p, ledger, today);
        const want = amount * rate / 100;
        const got = Math.min(want, u.remaining);
        reward += got;
        if (got >= want) info('含「' + p.label + '」加碼 ' + rate + '%' + tag);
        else if (got > 0) warn('「' + p.label + '」本期加碼只剩 ' + fmtMoney(u.remaining) + ' 回饋' + tag);
        else warn('「' + p.label + '」本期加碼已用完' + tag);
      });

      if (rule && rule.p) {
        const cur = plans && plans[c.name];
        if (cur === rule.p) info('今日方案「' + rule.p + '」已適用');
        else warn('要先切到「' + rule.p + '」' + (cur ? '（目前是「' + cur + '」）' : '') + '，沒切只有 ' + c.base + '%');
      }
      const f = ch.overseas ? amount * fee / 100 : 0;   // 手續費只提醒、不扣：同一商家每張卡都一樣，不影響排名
      if (f) info('另付海外手續費 ' + fee + '%（約 ' + fmtMoney(f) + '），每張卡都一樣');
      if (rule && rule.n) (rule.r === 0 || rule.c ? warn : info)(rule.n + (rule.c ? '（尚未查證）' : ''));
      if (rule && rule.until) {
        if (rule.until < todayStr) warn('這條規則 ' + md(rule.until) + ' 已到期，結果可能不準');
        else if (rule.until <= in31Str) info('這條規則 ' + md(rule.until) + ' 到期');
      }
      if (rule && rule.c && !rule.n) warn('這條規則還沒查證，僅供參考');
      else if (c.c && c.n && !(rule && rule.c)) warn(c.n + '（尚未查證）');

      const net = reward;
      out.push({ card: c.name, bank: c.bank, unit: c.unit, net, rate: net / amount * 100, notes, warns: notes.filter((x) => x.w).length });
    });
    return out.sort((a, b) => (b.net - a.net) || (a.warns - b.warns));
  }

  return { rules, channels: rules.channels, chById, cardByName, groups: rules.groups, groupOf, usage, search, compute, activePromos, promoUsage, promoRate };
}
