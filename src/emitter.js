// Minimal EventEmitter for the browser.
export class EventEmitter {
  constructor() { this._ev = new Map(); }
  on(n, f) { (this._ev.get(n) || this._ev.set(n, []).get(n)).push(f); return this; }
  off(n, f) { const a = this._ev.get(n); if (a) this._ev.set(n, a.filter(x => x !== f)); return this; }
  emit(n, ...args) { for (const f of this._ev.get(n) || []) { try { f(...args); } catch (e) { console.error(e); } } return true; }
}
