// English Hřiště – Cloudflare Worker: stránka (složka public) + sdílené úpravy na adrese /api/eh-data.
// Úpravy se ukládají do Workers KV (vazba EH_KV v souboru wrangler.jsonc).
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
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/eh-data") {
      if (!env.EH_KV) return json({ error: "KV binding EH_KV is missing" }, 503);
      return handle(request, kvStore(env.EH_KV), { EH_PASSWORD: env.EH_PASSWORD });
    }
    return env.ASSETS.fetch(request);
  },
};
