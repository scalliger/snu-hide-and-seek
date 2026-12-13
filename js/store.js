// One small path-based API, two backends:
//  - FirebaseStore: real multiplayer through Firebase Realtime Database.
//  - LocalStore: everything stays on this device (practice with bots, or
//    several tabs on one laptop). Works with no setup at all.
import { FIREBASE_CONFIG, FIREBASE_SDK, AUTH_MODE, ALLOWED_EMAIL_DOMAIN } from './config.js';

const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const split = (p) => p.split('/').filter(Boolean);

export class LocalStore {
  constructor() {
    this.kind = 'local';
    this.key = 'snuhs-local-db';
    this.tree = this._load();
    this.listeners = new Set();
    this.pending = false;
    this.disconnects = [];
    try {
      this.bc = new BroadcastChannel('snuhs-local');
      this.bc.onmessage = () => {
        this.tree = this._load();
        this._emit();
      };
    } catch { /* old browsers: single tab only */ }
    window.addEventListener('pagehide', () => {
      if (this.disconnects.length) this._mutate(() => { for (const [p, v] of this.disconnects) this._write(p, v); });
    });
  }
  _load() {
    try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return {}; }
  }
  async init() {
    let uid = sessionStorage.getItem('snuhs-uid');
    if (!uid) {
      uid = 'u' + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem('snuhs-uid', uid);
    }
    this.uid = uid;
    this._gc();
    return uid;
  }
  // Drop local games older than a day so localStorage stays small.
  _gc() {
    const games = this.tree.games || {};
    const cutoff = Date.now() - 864e5;
    const old = Object.entries(games).filter(([, g]) => !g.meta || g.meta.createdAt < cutoff).map(([c]) => c);
    if (old.length) this._mutate(() => old.forEach((c) => this._write('games/' + c, null)));
  }
  now() { return Date.now(); }
  _getRaw(path) {
    let n = this.tree;
    for (const s of split(path)) {
      if (n == null || typeof n !== 'object') return null;
      n = n[s];
    }
    return n === undefined ? null : n;
  }
  _write(path, value) {
    const segs = split(path);
    if (value === null || value === undefined) {
      const stack = [];
      let n = this.tree;
      for (const s of segs.slice(0, -1)) {
        if (n[s] == null) return;
        stack.push([n, s]);
        n = n[s];
      }
      delete n[segs[segs.length - 1]];
      for (let i = stack.length - 1; i >= 0; i--) {
        const [parent, s] = stack[i];
        if (Object.keys(parent[s]).length === 0) delete parent[s];
      }
      return;
    }
    let n = this.tree;
    for (const s of segs.slice(0, -1)) {
      if (n[s] == null || typeof n[s] !== 'object') n[s] = {};
      n = n[s];
    }
    n[segs[segs.length - 1]] = clone(value);
  }
  // Read-modify-write against localStorage so tabs never overwrite each
  // other's changes with a stale copy.
  _mutate(fn) {
    this.tree = this._load();
    fn();
    this._flush();
    try { this.bc?.postMessage(1); } catch { /* ignore */ }
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      this._emit();
    });
  }
  _flush() {
    try { localStorage.setItem(this.key, JSON.stringify(this.tree)); } catch { /* full */ }
  }
  _emit() {
    for (const l of this.listeners) {
      const v = this._getRaw(l.path);
      const s = JSON.stringify(v);
      if (s !== l.last) {
        l.last = s;
        l.cb(clone(v));
      }
    }
  }
  on(path, cb) {
    const l = { path, cb, last: undefined };
    this.listeners.add(l);
    queueMicrotask(() => {
      if (!this.listeners.has(l)) return;
      const v = this._getRaw(path);
      l.last = JSON.stringify(v);
      cb(clone(v));
    });
    return () => this.listeners.delete(l);
  }
  async get(path) { return clone(this._getRaw(path)); }
  async set(path, value) { this._mutate(() => this._write(path, value)); }
  async update(path, obj) {
    this._mutate(() => { for (const [k, v] of Object.entries(obj)) this._write(path + '/' + k, v); });
  }
  async remove(path) { this._mutate(() => this._write(path, null)); }
  // Add one to a counter and return the new value (used for card serial numbers).
  async next(path) {
    let n = 0;
    this._mutate(() => { n = (+this._getRaw(path) || 0) + 1; this._write(path, n); });
    return n;
  }
  async push(path, value) {
    const key = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    await this.set(path + '/' + key, value);
    return key;
  }
  // Mimic Firebase rules for things the client must not do in local play.
  async catchHider(game, hid, by, code) {
    this.tree = this._load();
    const secret = this._getRaw(`games/${game}/secrets/${hid}`);
    if (secret !== code) throw new Error('wrong-code');
    if (this._getRaw(`games/${game}/catches/${hid}`)) throw new Error('already-caught');
    await this.set(`games/${game}/catches/${hid}`, { by, code, at: this.now() });
  }
  onDisconnect(path, value) { this.disconnects.push([path, value]); }
  needsSignIn() { return false; }
}

export class FirebaseStore {
  constructor() {
    this.kind = 'firebase';
    this.offset = 0;
  }
  async init() {
    const base = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK}`;
    const [appM, authM, dbM] = await Promise.all([
      import(`${base}/firebase-app.js`),
      import(`${base}/firebase-auth.js`),
      import(`${base}/firebase-database.js`),
    ]);
    this.m = { ...authM, ...dbM };
    this.app = appM.initializeApp(FIREBASE_CONFIG);
    this.auth = authM.getAuth(this.app);
    this.db = dbM.getDatabase(this.app);
    dbM.onValue(dbM.ref(this.db, '.info/serverTimeOffset'), (s) => { this.offset = s.val() || 0; });
    const user = await new Promise((res) => {
      const off = authM.onAuthStateChanged(this.auth, (u) => { off(); res(u); });
    });
    if (user && this._allowed(user)) this.uid = user.uid;
    else if (AUTH_MODE === 'anonymous') this.uid = (await authM.signInAnonymously(this.auth)).user.uid;
    else this.uid = null;
    this.user = this.auth.currentUser;
    return this.uid;
  }
  _allowed(user) {
    if (AUTH_MODE !== 'google') return true;
    return !!user.email && user.email.toLowerCase().endsWith('@' + ALLOWED_EMAIL_DOMAIN);
  }
  needsSignIn() { return !this.uid; }
  async signInWithGoogle() {
    const { GoogleAuthProvider, signInWithPopup, signOut } = this.m;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ hd: ALLOWED_EMAIL_DOMAIN, prompt: 'select_account' });
    const res = await signInWithPopup(this.auth, provider);
    if (!this._allowed(res.user)) {
      await signOut(this.auth);
      throw new Error(`Use your @${ALLOWED_EMAIL_DOMAIN} account to play.`);
    }
    this.uid = res.user.uid;
    this.user = res.user;
    return this.uid;
  }
  now() { return Date.now() + this.offset; }
  _ref(path) { return this.m.ref(this.db, path); }
  on(path, cb, onError) {
    return this.m.onValue(this._ref(path), (s) => cb(s.val()), (err) => {
      console.warn('[read]', path, err.message);
      onError?.(err);
    });
  }
  async get(path) { return (await this.m.get(this._ref(path))).val(); }
  async set(path, value) { return this.m.set(this._ref(path), value); }
  async update(path, obj) { return this.m.update(this._ref(path), obj); }
  async remove(path) { return this.m.remove(this._ref(path)); }
  // Add one to a counter and return the new value (used for card serial numbers).
  async next(path) {
    const r = await this.m.runTransaction(this._ref(path), (cur) => (+cur || 0) + 1);
    if (!r.committed) throw new Error('not-committed');
    return r.snapshot.val();
  }
  async push(path, value) {
    const r = this.m.push(this._ref(path));
    await this.m.set(r, value);
    return r.key;
  }
  // The security rules check the code against the hider's secret.
  async catchHider(game, hid, by, code) {
    try {
      await this.set(`games/${game}/catches/${hid}`, { by, code, at: this.now() });
    } catch (e) {
      throw new Error(/permission/i.test(e.message) ? 'wrong-code' : e.message);
    }
  }
  onDisconnect(path, value) { this.m.onDisconnect(this._ref(path)).set(value); }
}

export const onlineReady = () => !!(FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.databaseURL);
