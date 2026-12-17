// 與 Apps Script 溝通。金鑰只存在這支手機上，不寫進程式碼，也不放進網址。
export const API_URL = 'https://script.google.com/macros/s/AKfycby0g9KnyTNWDtEq3jjSK4LnmS9G3W5_PDfHUoPPd-e1JRdywbiXJckztFnj9PPxym_3qA/exec';

const TOKEN_KEY = 'cm_token';
const QUEUE_KEY = 'cm_queue_v2';

export class TokenError extends Error {}
export class ServerError extends Error {}   // 伺服器明確拒絕（資料不合格），重送也沒用

function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} }
function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}

export const token = {
  get() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } },
  set(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch (e) {} },
  clear() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
};

async function call(action, extra, tok) {
  let data;
  if (window.CM_MOCK) {
    data = await window.CM_MOCK.handle(Object.assign({ action }, extra));
  } else {
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(Object.assign({ token: tok || token.get(), action }, extra))
      });
    } catch (e) {
      throw new Error('連不上網路');
    }
    try { data = await res.json(); } catch (e) { throw new Error('伺服器回應格式不正確'); }
  }
  if (data.status !== 'ok') {
    if (data.code === 'token') throw new TokenError(data.message || '金鑰不正確');
    throw new ServerError(data.message || '伺服器拒絕');
  }
  return data;
}

export const api = {
  list: (tok) => call('list', {}, tok),
  setIdle: (bank, idle) => call('setIdle', { bank, idle }),
  log: () => call('log', {})
};

// 離線暫存佇列：修改先記在手機，有網路再送出。每個動作都是「設成某值」，重送無害。
export const queue = {
  items: load(QUEUE_KEY, []),
  flushing: false,
  add(op) {
    // 同一個對象的舊動作被新動作取代，只送最後狀態
    const key = (x) => {
      if (x.t === 'amount' || x.t === 'paid') return x.t + '|' + x.month + '|' + x.bank;
      if (x.t === 'sub' || x.t === 'delsub') return 'sub|' + x.id;
      if (x.t === 'cardrec') return 'cardrec|' + x.name;
      if (x.t === 'txn') return 'txn|' + x.id;
      return null;
    };
    if (op.t === 'deltxn' && this.items.some((x) => x.t === 'txn' && x.id === op.id)) {
      this.items = this.items.filter((x) => !(x.t === 'txn' && x.id === op.id));   // 還沒送出就取消：兩筆都不用送
    } else {
      const k = key(op);
      if (k) this.items = this.items.filter((x) => key(x) !== k);
      this.items.push(op);
    }
    store(QUEUE_KEY, this.items);
  },
  // 回傳 { sent, error, busy }
  async flush() {
    if (this.flushing) return { sent: 0, busy: true };   // 上一批還在送：它送完會接著送剩下的
    if (!this.items.length) return { sent: 0 };
    this.flushing = true;
    try {
      const batch = this.items.slice(0, 50);
      await call('save', { ops: batch });
      // 只移除剛送出的那幾筆；送出途中新加的修改（可能取代了同一家的舊修改）要留著下次送
      this.items = this.items.filter((x) => !batch.includes(x));
      store(QUEUE_KEY, this.items);
      return { sent: batch.length };
    } catch (e) {
      if (e instanceof ServerError) {
        // 資料被拒絕：丟掉這批，避免永遠卡住，並讓畫面重新讀取伺服器資料
        this.items = this.items.filter((x) => !batch.includes(x));
        store(QUEUE_KEY, this.items);
      }
      return { sent: 0, error: e };
    } finally {
      this.flushing = false;
    }
  }
};
