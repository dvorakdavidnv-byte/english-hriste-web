// English Hřiště – Cloudflare Worker
//  • stránka (složka public)
//  • /api/eh-data  – sdílené úpravy učitelů (Workers KV, vazba EH_KV)
//  • /api/live/ws  – živá hra na mobilech (Durable Object LiveGame, vazba LIVE)
// Heslo: tajná proměnná EH_PASSWORD (pokud není nastavená, platí společné heslo aplikace).

const DEFAULT_HASH = "68986bb30e9526ef956e01e5c865f02c5bfeb0648215e0254431461bb21474ff";
const KINDS = ["whide", "wadd", "gedit"];

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const isEmpty = (v) => v == null || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);

async function handle(req, store, env = {}) {
  if (req.method === "GET") {
    const data = (await store.get("edits", { type: "json" })) || {};
    return json(data);
  }
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  let body;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const pw = String(body.password || "");
  const ok = env.EH_PASSWORD ? pw === env.EH_PASSWORD : (await sha256(pw)) === DEFAULT_HASH;
  if (!ok) return json({ error: "bad password" }, 401);
  if (body.action === "verify") return json({ ok: true });
  // hlášení chyb – jen učitelé (heslo), aby nevznikal spam
  if (body.action === "report") {
    const r = body.report || {};
    const clean = (x, n) => String(x || "").slice(0, n);
    const rep = { id: clean(r.id, 40), at: new Date().toISOString(), who: clean(r.who || body.who, 40), kind: clean(r.kind, 60), item: clean(r.item, 300), note: clean(r.note, 300), where: clean(r.where, 120), topics: (Array.isArray(r.topics) ? r.topics : []).slice(0, 12).map((t) => clean(t, 60)) };
    const list = (await store.get("reports", { type: "json" })) || [];
    list.push(rep);
    await store.setJSON("reports", list.slice(-300));
    return json({ ok: true });
  }
  // přehledy z únikových misí (jen učitelé; jen přezdívky žáků; automatické mazání po 12 měsících)
  if (String(body.action || "").startsWith("mrep-")) {
    const KEEP_MS = 365 * 24 * 3600 * 1000, del = async (k) => (store.delete ? store.delete(k) : store.setJSON(k, null));
    let index = (await store.get("mrep-index", { type: "json" })) || [];
    const old = index.filter((r) => Date.now() - Date.parse(r.at) > KEEP_MS);
    if (old.length) { for (const r of old) await del(`mrep-${r.id}`); index = index.filter((r) => !old.includes(r)); await store.setJSON("mrep-index", index); }
    const c = (x, n) => String(x ?? "").slice(0, n);
    if (body.action === "mrep-list") return json({ index });
    if (body.action === "mrep-get") { const r = await store.get(`mrep-${c(body.id, 30)}`, { type: "json" }); return r ? json({ report: r }) : json({ error: "not found" }, 404); }
    if (body.action === "mrep-del") { const id = c(body.id, 30); await del(`mrep-${id}`); await store.setJSON("mrep-index", index.filter((r) => r.id !== id)); return json({ ok: true }); }
    if (body.action === "mrep-save") {
      const r = body.report || {}, id = c(r.id, 30).replace(/[^0-9a-z]/gi, "");
      if (!id) return json({ error: "bad report" }, 400);
      const players = (Array.isArray(r.players) ? r.players : []).slice(0, 60).map((p) => ({
        name: c(p.name, 20), av: c(p.av, 8), st: +p.st || 0, score: +p.score || 0, acc: p.acc == null ? null : +p.acc, secs: +p.secs || 0, done: !!p.done, hints: +p.hints || 0,
        sk: Object.fromEntries(Object.entries(p.sk || {}).slice(0, 8).map(([k, v]) => [c(k, 12), [+(v || [])[0] || 0, +(v || [])[1] || 0]])),
        errs: (Array.isArray(p.errs) ? p.errs : []).slice(0, 300).map((e) => ({ k: c(e.k, 10), skill: c(e.skill, 10), room: c(e.room, 40), item: c(e.item, 160), ans: c(e.ans, 120), given: c(e.given, 120), kind: c(e.kind, 6) })),
      }));
      const rep = { id, at: new Date().toISOString(), date: c(r.date, 30), book: c(r.book, 4), unit: +r.unit || 0, variant: c(r.variant, 10), title: c(r.title, 80), theme: c(r.theme, 40), of: +r.of || 0, teacher: c(body.who, 40), players };
      if (JSON.stringify(rep).length > 1500000) return json({ error: "too large" }, 413);
      await store.setJSON(`mrep-${id}`, rep);
      index = [{ id, at: rep.at, date: rep.date, book: rep.book, unit: rep.unit, variant: rep.variant, title: rep.title, theme: rep.theme, n: players.length, teacher: rep.teacher }, ...index.filter((x) => x.id !== id)].slice(0, 500);
      await store.setJSON("mrep-index", index);
      return json({ ok: true, id });
    }
    return json({ error: "bad request" }, 400);
  }
  const who = String(body.who || "").slice(0, 40);
  const log = async (entry) => {
    const l = (await store.get("log", { type: "json" })) || [];
    l.push({ at: new Date().toISOString(), who, ...entry });
    await store.setJSON("log", l.slice(-300));
  };
  if (body.action === "log") return json({ log: (await store.get("log", { type: "json" })) || [] });
  if (body.action === "reports") return json({ reports: (await store.get("reports", { type: "json" })) || [] });
  if (body.action === "resolve") {
    const list = (await store.get("reports", { type: "json" })) || [];
    await store.setJSON("reports", list.filter((r) => r.id !== body.id));
    return json({ ok: true });
  }
  const data = (await store.get("edits", { type: "json" })) || {};
  if (body.action === "restore") {
    const d = body.data || {};
    if (!KINDS.every((k) => d[k] && typeof d[k] === "object" && !Array.isArray(d[k]))) return json({ error: "bad backup" }, 400);
    if (JSON.stringify(d).length > 2000000) return json({ error: "too large" }, 413);
    await store.setJSON(`backup-restore-${new Date().toISOString()}`, data);
    const next = { whide: d.whide, wadd: d.wadd, gedit: d.gedit, updated: new Date().toISOString() };
    await store.setJSON("edits", next);
    await log({ kind: "restore", id: "*", prev: null, value: null });
    return json({ ok: true, updated: next.updated });
  }
  if (!KINDS.includes(body.kind) || typeof body.id !== "string" || !body.id || body.id.length > 80) return json({ error: "bad request" }, 400);
  if (JSON.stringify(body.value ?? null).length > 300000) return json({ error: "too large" }, 413);
  // jednou denně záloha předchozího stavu
  const day = new Date().toISOString().slice(0, 10);
  if (data.updated && data.updated.slice(0, 10) !== day) await store.setJSON(`backup-${data.updated.slice(0, 10)}`, data);
  data[body.kind] = data[body.kind] || {};
  const prev = data[body.kind][body.id] ?? null;
  if (isEmpty(body.value)) delete data[body.kind][body.id];
  else data[body.kind][body.id] = body.value;
  data.updated = new Date().toISOString();
  await store.setJSON("edits", data);
  await log({ kind: body.kind, id: body.id, prev, value: isEmpty(body.value) ? null : body.value });
  return json({ ok: true, updated: data.updated });
}


function kvStore(kv){
  return {
    async get(key){ return await kv.get(key, "json"); },
    async setJSON(key, value){ await kv.put(key, JSON.stringify(value)); },
    async delete(key){ await kv.delete(key); },
  };
}

// ---------- Živá hra na mobilech: jedna „místnost“ (Durable Object) pro každý PIN ----------
// Místnost jen přeposílá zprávy mezi tabulí učitele (host) a žáky (p). Herní logika běží na tabuli.
const MAX_PLAYERS = 80;
const cleanName = s => String(s || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 16);

export class LiveGame {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    const p = new URL(request.url).searchParams;
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    await this.open(server, Object.fromEntries(p));
    return new Response(null, { status: 101, webSocket: client });
  }

  hosts() { return this.ctx.getWebSockets('host'); }
  players() { return this.ctx.getWebSockets('p'); }
  sendTo(list, obj) { const s = JSON.stringify(obj); for (const ws of list) { try { ws.send(s); } catch (e) {} } }
  reject(ws, code) { this.ctx.acceptWebSocket(ws, ['x']); try { ws.send(JSON.stringify({ type: 'error', code })); ws.close(4000, code); } catch (e) {} }

  async open(ws, q) {
    if (q.role === 'host') {
      const ok = this.env.EH_PASSWORD ? q.pw === this.env.EH_PASSWORD : (await sha256(q.pw || '')) === DEFAULT_HASH;
      if (!ok) return this.reject(ws, 'password');
      const old = this.hosts();
      if (q.new === '1' && old.length) return this.reject(ws, 'taken');
      for (const h of old) { try { h.close(4001, 'replaced'); } catch (e) {} }
      if (q.new === '1') { await this.ctx.storage.deleteAll(); await this.ctx.storage.put('open', true); }
      this.ctx.acceptWebSocket(ws, ['host']);
      ws.serializeAttachment({ role: 'host' });
      ws.send(JSON.stringify({ type: 'hello', players: this.players().map(s => s.deserializeAttachment()) }));
      return;
    }
    const pid = String(q.pid || '').replace(/[^a-z0-9]/gi, '').slice(0, 16), name = cleanName(q.name);
    if (!pid || !name) return this.reject(ws, 'name');
    if (!this.hosts().length) return this.reject(ws, 'nogame');
    const again = this.ctx.getWebSockets('p:' + pid);
    // žák, který už ve hře byl (jen se mu odpojil mobil), se může vrátit i po uzavření přihlašování
    const known = !!(await this.ctx.storage.get('k:' + pid));
    if (!again.length && !known) {
      if (!(await this.ctx.storage.get('open'))) return this.reject(ws, 'locked');
      if (this.players().length >= MAX_PLAYERS) return this.reject(ws, 'full');
    }
    if (!known) await this.ctx.storage.put('k:' + pid, 1);
    this.ctx.acceptWebSocket(ws, ['p', 'p:' + pid]);
    ws.serializeAttachment({ role: 'p', pid, name });
    for (const s of again) { try { s.close(4001, 'replaced'); } catch (e) {} }
    this.sendTo(this.hosts(), { type: 'join', pid, name, again: again.length > 0 || known });
  }

  async webSocketMessage(ws, message) {
    const a = ws.deserializeAttachment() || {};
    let m; try { m = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)); } catch (e) { return; }
    if (a.role === 'host') {
      if (m.kick) { await this.ctx.storage.delete('k:' + String(m.kick)); for (const s of this.ctx.getWebSockets('p:' + m.kick)) { try { s.send(JSON.stringify({ type: 'kicked' })); s.close(4002, 'kicked'); } catch (e) {} } return; }
      if (typeof m.open === 'boolean') { await this.ctx.storage.put('open', m.open); return; }
      if (m.ping) { ws.send(JSON.stringify({ type: 'pong' })); return; }
      if (!m.m) return;
      const to = m.to === '*' ? this.players() : (Array.isArray(m.to) ? m.to : [m.to]).flatMap(pid => this.ctx.getWebSockets('p:' + pid));
      this.sendTo(to, m.m);
      return;
    }
    if (a.role === 'p') {
      if (m.ping) { ws.send(JSON.stringify({ type: 'pong' })); return; }
      this.sendTo(this.hosts(), { type: 'msg', pid: a.pid, m });
    }
  }

  async webSocketClose(ws) {
    const a = ws.deserializeAttachment() || {};
    if (a.role === 'p') {
      const still = this.ctx.getWebSockets('p:' + a.pid).filter(s => s !== ws && s.readyState !== 3);
      if (!still.length) this.sendTo(this.hosts(), { type: 'leave', pid: a.pid });
    } else if (a.role === 'host') {
      const others = this.hosts().filter(s => s !== ws && s.readyState !== 3);
      if (!others.length) this.sendTo(this.players(), { type: 'hostgone' });
    }
    try { ws.close(1000, 'bye'); } catch (e) {}
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/eh-data") {
      if (!env.EH_KV) return json({ error: "KV binding EH_KV is missing" }, 503);
      return handle(request, kvStore(env.EH_KV), { EH_PASSWORD: env.EH_PASSWORD });
    }
    if (url.pathname === "/api/live/ws") {
      if (!env.LIVE) return json({ error: "Durable Object binding LIVE is missing" }, 503);
      const pin = url.searchParams.get("pin") || "";
      if (!/^\d{6}$/.test(pin)) return json({ error: "bad pin" }, 400);
      return env.LIVE.get(env.LIVE.idFromName(pin)).fetch(request);
    }
    if (url.pathname === "/api/live/check") return json({ live: !!env.LIVE });
    return env.ASSETS.fetch(request);
  },
};
