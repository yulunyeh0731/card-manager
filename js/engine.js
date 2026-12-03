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

  // 刷卡紀錄的通路可能寫成「通路@付款方式」，例如 shopee@linepay
  const PAY_NAME = { card: '刷卡', linepay: 'LINE Pay', jkopay: '街口支付', taishinpay: '台新Pay' };
  function splitCh(s) {
    const i = String(s).indexOf('@');
    return i < 0 ? { ch: String(s), pay: 'card' } : { ch: String(s).slice(0, i), pay: String(s).slice(i + 1) };
  }

  // 某張卡在「這個通路 + 這種付款方式」適用哪條規則
  function ruleFor(c, chId, pay) {
    const mr = c.rules[chId] || null;
    if (!pay || pay === 'card') return { rule: mr };
    const pr = (c.pay && c.pay[pay]) || null;
    if (pr && pr.ch && pr.ch[chId]) return { rule: pr.ch[chId] };
    if (mr && mr.any) return { rule: mr };            // 不限付款方式的加碼
    if (mr && mr.r === 0) return { rule: mr };        // 本來就沒回饋的通路（超商等）
    if (pr && (pr.r != null || pr.x || pr.n)) {
      const rest = Object.assign({}, pr); delete rest.ch;
      return { rule: rest };
    }
    return { rule: null, lost: !!(mr && (mr.r || mr.x)) };
  }

  // ---- 領券活動 ----
  function promoRate(p, chId, pay) {
    const ch = chById[chId];
    if (p.pay) return pay === p.pay && !(ch && ch.overseas) ? p.x : 0;   // 綁某種支付才有的券
    if (pay && pay !== 'card') return 0;
    if (p.ch === '*') {
      const c = cardByName[p.card];
      const r = c && c.rules[chId];
      return r && r.r === 0 ? 0 : p.x;
    }
    return (p.ch && p.ch[chId]) || 0;
  }
  function maxRate(p) { return p.x || Math.max.apply(null, Object.values(p.ch || { a: 0 })); }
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
      if (e.channel === '#p:' + p.id) { used += a * (p.x || maxRate(p)) / 100; return; }   // 手動校正
      if (p.min && a < p.min) return;
      const sp = splitCh(e.channel);
      used += a * promoRate(p, sp.ch, sp.pay) / 100;
    });
    const spend = used / (p.x || maxRate(p)) * 100;   // 換算成已刷金額（校正用，不四捨五入）
    used = Math.round(used);
    return { promo: p, used, spend, remaining: Math.max(0, p.cap - used) };
  }

  function groupOf(cardName, channel) {
    const c = cardByName[cardName];
    if (!c) return null;
    const sp = splitCh(channel);
    const r = ruleFor(c, sp.ch, sp.pay).rule;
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
  function compute({ channelId, amount, cards, plans, ledger, subs, today, promoOn, pay }) {
    const ch = chById[channelId];
    if (!ch || !(amount > 0)) return [];
    pay = pay || 'card';
    const usageCache = {};
    const dim = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const todayStr = dstr(today);
    const in31 = new Date(today); in31.setDate(in31.getDate() + 31);
    const in31Str = dstr(in31);
    const out = [];
    const live = activePromos(today);

    (cards || []).forEach((sheetCard) => {
      if (sheetCard.recommend === false) return;
      const c = cardByName[sheetCard.name];
      if (!c) return;
      if (pay === 'taishinpay' && c.bank !== '台新銀行') return;   // 台新Pay 只能綁台新的卡
      const rf = ruleFor(c, ch.id, pay);
      const rule = rf.rule;
      const viaWallet = pay !== 'card' && ch.overseas;   // 在國外用台灣的電子支付付款：卡片是被台灣的支付業者扣台幣，算國內交易
      const base = ch.overseas && c.ob != null && !viaWallet ? c.ob : c.base;
      const notes = [];
      const warn = (t) => notes.push({ t, w: true });
      const info = (t) => notes.push({ t, w: false });
      const cond = (t, w) => notes.push({ t, w: !!w, k: 'cond' });   // 使用條件：每張卡都要顯示，不只第一名
      // 逐筆捨去：floor＝無條件捨去、round＝四捨五入；沒設定的銀行是整期合計，不用處理
      const rnd = (v) => (c.round === 'floor' ? Math.floor(v + 1e-9) : c.round === 'round' ? Math.round(v) : v);
      let raw = 0, reward = 0, capLeft = null, mainRate = base;

      if (rule && rule.min && amount < rule.min) {
        const lo = rule.lo != null ? rule.lo : base;
        mainRate = lo; raw = amount * lo / 100; reward = rnd(raw);
        warn('未滿 ' + fmtMoney(rule.min) + '，只有 ' + lo + '%');
      } else if (rule && rule.r != null) {
        mainRate = rule.r; raw = amount * rule.r / 100; reward = rnd(raw);
        if (rule.add) { mainRate += rule.add; raw += amount * rule.add / 100; reward += amount * rule.add / 100; }  // 整期合計的加碼，不逐筆捨去
      } else if (rule && rule.x) {
        const b = rule.b != null ? rule.b : base;
        const u = usageCache[rule.g] || (usageCache[rule.g] = usage(rule.g, ledger, subs, today));
        const hi = Math.min(amount, u.remaining);
        mainRate = b + rule.x;
        raw = amount * b / 100 + hi * rule.x / 100;
        reward = rnd(amount * b / 100) + rnd(hi * rule.x / 100);
        const gs = u.group.short || u.group.label;
        if (hi >= amount) info(gs + '剩 ' + fmtMoney(u.remaining));
        else if (hi > 0) { capLeft = hi; warn(gs + '只剩 ' + fmtMoney(u.remaining) + '，超過的部分 ' + b + '%'); }
        else warn(gs + '本月用完了，只有 ' + b + '%');
        if (u.group.basis === 'posting' && today.getDate() >= dim - 2) warn('月底：按入帳日算，可能算進下個月');
      } else {
        raw = amount * base / 100; reward = rnd(raw);
        if (rf.lost) warn('用' + PAY_NAME[pay] + '付，加碼通常不算');
      }

      live.forEach((p) => {
        if (p.card !== c.name) return;
        const rate = promoRate(p, ch.id, pay);
        if (!rate) return;
        const tag = p.c ? '（尚未查證）' : '';
        if (!(promoOn && promoOn(p))) {
          if (p.min && amount < p.min) return;
          cond('領券可再 +' + rate + '%（到 ' + md(p.until) + '）' + tag);
          return;
        }
        if (p.min && amount < p.min) { warn('未滿 ' + fmtMoney(p.min) + '，沒有券的加碼'); return; }
        const u = promoUsage(p, ledger, today);
        const want = amount * rate / 100;
        const got = Math.min(want, u.remaining);
        raw += got; reward += rnd(got);
        if (got >= want) info('含領券 +' + rate + '%' + tag);
        else if (got > 0) warn('券額度只剩 ' + fmtMoney(u.remaining) + ' 回饋' + tag);
        else warn('券額度用完了' + tag);
      });

      // 小額被捨去的提醒
      // 小額被捨去：只有拿到 0 點、或少一成以上才提醒
      if (c.round && raw > 0 && raw - reward >= 0.5) {
        if (reward <= 0) warn('金額太小拿不到點（要刷 ' + fmtMoney(Math.ceil(100 / mainRate)) + ' 以上）');
        else if ((raw - reward) / raw > 0.1) warn('逐筆捨去，實拿 ' + reward + ' 點');
      }

      // 要切方案：不放進提示文字，交給畫面用標籤顯示（不管有沒有設定都一直提醒）
      const plan = rule && rule.p ? rule.p : null;
      const planOn = !!(plan && plans && plans[c.name] === plan);
      const f = ch.overseas && !viaWallet && !(rule && rule.nofee) ? amount * fee / 100 : 0;   // 手續費不扣、不逐張提醒，由畫面統一提醒一次
      if (rule && rule.n) cond(rule.n + (rule.c ? '（待查證）' : ''), rule.r === 0 || rule.c);
      if (rule && rule.until) {
        if (rule.until < todayStr) warn('規則 ' + md(rule.until) + ' 已過期，可能不準');
        else if (rule.until <= in31Str) info(md(rule.until) + ' 到期');
      }
      if (rule && rule.c && !rule.n) warn('規則待查證');
      else if (c.c && c.n && !(rule && rule.c)) cond(c.n + '（待查證）', true);

      out.push({ card: c.name, bank: c.bank, unit: c.unit, net: reward, rate: reward / amount * 100, capLeft, fee: f, plan, planOn, planBase: c.base, notes, warns: notes.filter((x) => x.w).length });
    });
    return out.sort((a, b) => (b.net - a.net) || (a.warns - b.warns));
  }

  // 有卡的加碼額度只剩一部分時（不一定是第一名），看拆兩筆刷會不會比較多：
  // 先用那張卡刷到額度用完，剩下的再找最划算的卡
  function suggestSplit(args) {
    const res = compute(args);
    const top = res[0];
    if (!top) return null;
    const payTag = args.pay && args.pay !== 'card' ? '@' + args.pay : '';
    let best = null;
    res.forEach((r) => {
      if (!r.capLeft || r.capLeft < 100 || args.amount - r.capLeft < 100) return;
      const first = compute(Object.assign({}, args, { amount: r.capLeft })).find((x) => x.card === r.card);
      const fake = { card: r.card, channel: args.channelId + payTag, amount: r.capLeft, date: dstr(args.today) };
      const rest = args.amount - r.capLeft;
      const second = compute(Object.assign({}, args, { amount: rest, ledger: (args.ledger || []).concat([fake]) }))[0];
      if (!first || !second) return;
      const total = first.net + second.net;
      if (!best || total > best.total) best = { a: { card: r.card, amount: r.capLeft, net: first.net, rate: first.rate }, b: { card: second.card, amount: rest, net: second.net, rate: second.rate }, total, single: top.net };
    });
    if (!best || best.total < top.net + 5) return null;   // 多不到 $5 就不建議，免得麻煩
    return best;
  }

  return { rules, channels: rules.channels, chById, cardByName, groups: rules.groups, fee, groupOf, usage, search, compute, suggestSplit, activePromos, promoUsage, promoRate, maxRate, splitCh, PAY_NAME };
}
