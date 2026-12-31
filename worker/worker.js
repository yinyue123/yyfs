// The server of yyfs as a Cloudflare Worker, in place of yyfs-hub: login, pairing, family, and it introduces
// clients to the NAS. It speaks the same protocol (see hub/hub.c). Files never pass through it; when no direct
// path is found, Cloudflare's TURN carries them, still encrypted end to end.
//
//   OWNER, PASSWORD           the account that is always there
//   TOTP                      optional: the key of an authenticator app for it (base32)
//   TURN_KEY, TURN_SECRET     optional: a TURN key from dash.cloudflare.com > Realtime; without it there is only STUN
import { DurableObject } from "cloudflare:workers";

const COOKIE = "yyfs_session", DAY = 86400e3, LOGIN_MS = 30 * DAY, CODE_MS = 600e3, INVITE_MS = 7 * DAY, KEEP_MS = 90e3;
const MAX_FAILED = 10, LOCK_MS = 60e3, MAX_SESSIONS = 8, MAX_TURN = 20, MAX_MEMBERS = 20, MAX_BODY = 65536, TURN_TTL = 36 * 3600;
const ABC = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
const TURNS = ["stun:stun.cloudflare.com:3478", "turn:turn.cloudflare.com:3478?transport=udp", "turn:turn.cloudflare.com:80?transport=tcp", "turns:turn.cloudflare.com:443?transport=tcp"];

const bytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const enc = (s) => new TextEncoder().encode(s);
const sha = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc(s)));
const same = (a, b) => { let d = a.length ^ b.length; for (let i = 0; i < a.length && i < b.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const str = (o, k, def = "") => (typeof o?.[k] === "string" ? o[k] : def);
const nameOk = (n) => /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,39}$/.test(n);
const label = (n) => (/[\r\n;#[\]="]/.test(n) ? "" : n.slice(0, 63));
const json = (o, status = 200, headers = {}) => Response.json(o, { status, headers: { "cache-control": "no-store", ...headers } });
const fail = (status, error, msg) => json({ error, msg }, status);

/** PBKDF2 at the most rounds Workers allow. */
async function derive(password, salt) {
  const k = await crypto.subtle.importKey("raw", enc(password), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, k, 256));
}
const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const hashPassword = async (p) => { const salt = bytes(16); return hex(salt) + ":" + hex(await derive(p, salt)); };

async function totp(key, step) {
  let bits = "";
  for (const c of key.toUpperCase().replace(/[\s=]/g, "")) { const v = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c); if (v < 0) return null; bits += v.toString(2).padStart(5, "0"); }
  const k = await crypto.subtle.importKey("raw", Uint8Array.from(bits.match(/.{8}/g) ?? [], (b) => parseInt(b, 2)), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const m = new DataView(new ArrayBuffer(8)); m.setBigUint64(0, BigInt(step));
  const h = new DataView(await crypto.subtle.sign("HMAC", k, m.buffer));
  return String((h.getUint32(h.getUint8(19) & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}

export default {
  fetch(req, env) {
    const u = new URL(req.url);
    if (!/^\/(api|ws)\//.test(u.pathname)) return env.WEB.fetch(req); // the web client
    return env.HUB.get(env.HUB.idFromName("hub")).fetch(req); // one for all: they have to meet there
  },
};

export class Hub extends DurableObject {
  /* All that is kept, by key:  user:NAME {hash}   dev:ID {name, owner, hash}   mem:ID [names]   inv:HASH {user, device, expires}
   * turn:NAME [{url, username, credential}]   code:CODE {name, owner, expires, device}   login:ID {user, created}
   * sess:SID {user, dev, tag, choice, client, away}   fail:IP {n, until, last}   cf {servers, until}   step (last code used) */
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new Map();
    ctx.blockConcurrencyWhile(async () => { for (const [k, v] of await ctx.storage.list()) this.db.set(k, v); });
  }
  get(k) { return this.db.get(k); }
  put(k, v) { this.db.set(k, v); void this.ctx.storage.put(k, v); }
  del(k) { if (this.db.delete(k)) void this.ctx.storage.delete(k); }
  *all(prefix) { for (const [k, v] of [...this.db]) if (k.startsWith(prefix)) yield [k.slice(prefix.length), v]; }

  // ---------------- connections; what is known of each travels with its socket, as this object sleeps in between

  sockets(tag) { return this.ctx.getWebSockets(tag).filter((w) => w.readyState === 1 && !w.deserializeAttachment()?.gone); }
  nasOf(dev) { return this.sockets("nas:" + dev).sort((a, b) => b.deserializeAttachment().at - a.deserializeAttachment().at)[0]; }
  clientOf(s) { return s.client ? this.sockets("conn:" + s.client)[0] : undefined; }
  send(ws, t, d = {}, { id, sid } = {}) { try { ws?.send(JSON.stringify({ t, ...(id > 0 ? { id } : {}), ...(sid ? { sid } : {}), d })); } catch { /* it is going away: webSocketClose comes */ } }
  accept(info, tags, protocol) {
    const [mine, theirs] = Object.values(new WebSocketPair()).reverse(), conn = hex(bytes(8));
    this.ctx.acceptWebSocket(mine, [...tags, "conn:" + conn]);
    mine.serializeAttachment({ ...info, conn, at: Date.now() });
    return [mine, new Response(null, { status: 101, webSocket: theirs, headers: protocol ? { "sec-websocket-protocol": protocol } : {} })];
  }
  drop(ws, why) { this.closed(ws); try { ws.close(1000, why); } catch { /* closed already */ } }

  // ---------------- login

  userExists(n) { return n === this.env.OWNER || !!this.get("user:" + n); }
  async passwordOk(name, pass) {
    if (name === this.env.OWNER) return !!this.env.PASSWORD && same(await sha(pass), await sha(this.env.PASSWORD));
    const [salt, want] = (this.get("user:" + name)?.hash ?? "00:00").split(":"), got = await derive(pass, unhex(salt)); // an unknown name takes as long
    return same(got, unhex(want));
  }
  async codeOk(code) {
    const now = Math.floor(Date.now() / 30000);
    for (const s of [now - 1, now, now + 1]) if (s > (this.get("step") ?? 0) && code === await totp(this.env.TOTP, s)) { this.put("step", s); return true; } // each works once
    return false;
  }
  live(id) { const l = id && this.get("login:" + id); return l && Date.now() < l.created + LOGIN_MS && this.userExists(l.user) ? l : null; }
  loginOf(req) { for (const c of (req.headers.get("cookie") ?? "").split(";")) { const [k, v] = c.trim().split("="); if (k === COOKIE && this.live(v)) return v; } return null; }
  cookie(req, id) { return { "set-cookie": `${COOKIE}=${id ?? ""}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${id ? LOGIN_MS / 1000 : 0}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}` }; }
  logIn(req, user) { const id = hex(bytes(16)); this.del("fail:" + this.ip(req)); this.put("login:" + id, { user, created: Date.now() }); this.wake(DAY); return json({ user }, 200, this.cookie(req, id)); }
  ip(req) { return req.headers.get("cf-connecting-ip") ?? "?"; }
  locked(req) { const f = this.get("fail:" + this.ip(req)); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; }
  failed(req) { const k = "fail:" + this.ip(req), f = { n: 0, until: 0, ...this.get(k), last: Date.now() }; if (++f.n >= MAX_FAILED) { f.n = 0; f.until = Date.now() + LOCK_MS; } this.put(k, f); this.wake(3600e3); }

  async fetch(req) {
    const u = new URL(req.url), p = u.pathname, is = (m, path) => req.method === m && p === path, origin = req.headers.get("origin");
    if (origin && origin !== u.origin && !(URL.canParse(origin) && new URL(origin).host === u.host)) return fail(403, "forbidden", "origin not allowed");
    if (is("GET", "/ws/nas")) return this.nasOpen(req);
    let body = {};
    if (req.method === "POST" || req.method === "PUT") {
      if (+(req.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, "too_large", "too much");
      const t = await req.text();
      try { body = t.length > MAX_BODY ? {} : JSON.parse(t) ?? {}; } catch { /* as an empty one */ }
    }
    if (is("POST", "/api/v1/enroll")) return this.enroll(req, body);
    if (is("POST", "/api/v1/join")) return this.join(req, body);
    if (is("POST", "/api/v1/login")) return this.login(req, body);
    const id = this.loginOf(req), user = id && this.live(id).user;
    if (!user) return fail(401, "unauthorized", "log in first");
    if (is("GET", "/ws/client")) {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail(426, "bad_request", "a WebSocket is expected");
      const [ws, r] = this.accept({ role: "client", user, login: id }, ["client"]);
      this.sendDevices(ws, user);
      return r;
    }
    if (is("GET", "/api/v1/me")) return json({ user });
    if (is("POST", "/api/v1/logout")) {
      this.del("login:" + id);
      for (const ws of this.sockets("client")) if (ws.deserializeAttachment().login === id) this.drop(ws, "logged out");
      return json({}, 200, this.cookie(req, null));
    }
    if (p === "/api/v1/turn" && (req.method === "GET" || req.method === "PUT")) return this.turnList(req, body, user);
    return this.family(req, p, body, user) ?? await this.codes(req, u, body, user) ?? fail(404, "not_found", "no such endpoint");
  }

  async login(req, b) {
    const name = str(b, "user"), pass = str(b, "password"), code = str(b, "code"), wait = this.locked(req);
    if (wait) return fail(429, "rate_limited", `Too many wrong logins. Try again in ${wait} seconds.`);
    if (!this.env.OWNER || !this.env.PASSWORD) return fail(503, "not_set_up", "Set OWNER and the secret PASSWORD of this Worker first.");
    if (!nameOk(name) || !pass || pass.length > 200) return fail(400, "bad_request", "user and password required");
    let ok = await this.passwordOk(name, pass);
    const two = name === this.env.OWNER && this.env.TOTP;
    if (ok && two && !code) return fail(401, "code_needed", "Enter the code from your authenticator app.");
    if (ok && two) ok = await this.codeOk(code);
    if (ok) return this.logIn(req, name);
    this.failed(req);
    return fail(401, "unauthorized", code ? "wrong user name, password or code" : "wrong user name or password");
  }

  // ---------------- the NAS

  async nasOpen(req) {
    if (this.locked(req)) return fail(429, "rate_limited", "too many wrong logins");
    if (!req.headers.get("authorization")) return new Response("log in first", { status: 401, headers: { "www-authenticate": "Basic" } }); // the NAS asks first how to log in
    let id = "", secret = "";
    try { [, id, secret] = /^([^:]*):([\s\S]*)$/.exec(atob((req.headers.get("authorization") ?? "").replace(/^Basic\s+/i, ""))) ?? ["", "", ""]; } catch { /* no login */ }
    const d = this.get("dev:" + id);
    if (!d || !same(await sha(secret), unhex(d.hash))) { this.failed(req); return new Response("log in first", { status: 401, headers: { "www-authenticate": "Basic" } }); }
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail(426, "bad_request", "a WebSocket is expected");
    const old = this.sockets("nas:" + id), [, r] = this.accept({ role: "nas", dev: id }, ["nas:" + id], req.headers.get("sec-websocket-protocol")?.split(",")[0].trim());
    for (const ws of old) { ws.serializeAttachment({ ...ws.deserializeAttachment(), gone: true }); try { ws.close(1000, "connected again"); } catch { /* gone */ } }
    return r;
  }
  hello(dev) { return this.nasOf(dev)?.deserializeAttachment().hello; }
  allowed(id, user) { const d = this.get("dev:" + id); return !!d && (d.owner === user || (this.get("mem:" + id) ?? []).includes(user)); }
  device(id, user) {
    const d = this.get("dev:" + id), h = this.hello(id), mine = d.owner === user, now = Date.now();
    return { id, name: d.name, online: !!h, owner: mine, ...(mine ? { members: this.get("mem:" + id) ?? [], invited: [...this.all("inv:")].filter(([, v]) => v.device === id && v.expires > now).map(([, v]) => v.user) } : {}),
      ...(h ? { version: str(h, "version"), fingerprint: str(h, "fingerprint") } : {}) };
  }
  sendDevices(ws, user) { this.send(ws, "devices", { devices: [...this.all("dev:")].filter(([id]) => this.allowed(id, user)).map(([id]) => this.device(id, user)) }); }
  changed(id) { for (const ws of this.sockets("client")) { const { user } = ws.deserializeAttachment(); if (this.allowed(id, user)) this.send(ws, "device", this.device(id, user)); } }

  // ---------------- messages

  async webSocketMessage(ws, data) {
    const a = ws.deserializeAttachment();
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!a || a.gone || typeof m !== "object" || !m) return;
    m.d = m.d && typeof m.d === "object" && !Array.isArray(m.d) ? m.d : {};
    if (a.role === "nas") return this.fromNas(ws, a, m);
    if (!this.live(a.login)) return this.drop(ws, "logged out");
    return this.fromClient(ws, a, m);
  }
  async fromNas(ws, a, m) {
    if (m.t === "hello") {
      ws.serializeAttachment({ ...a, hello: { version: str(m.d, "version").slice(0, 60), fingerprint: str(m.d, "fingerprint").slice(0, 200) } });
      this.send(ws, "welcome", { proto: 1, ping_s: 20, timeout_s: 60 });
      return this.changed(a.dev);
    }
    let s = this.get("sess:" + m.sid);
    if (s?.dev !== a.dev) s = undefined;
    if (m.t === "session.resume") return this.resume(ws, a, s, m);
    if (!s) return;
    if (m.t === "signal") this.send(this.clientOf(s), "signal", m.d, { sid: m.sid });
    else if (m.t === "session.refresh") await this.servers(m.sid, "session.servers");
    else if (m.t === "session.end") this.end(m.sid, str(m.d, "reason", "the NAS ended it"), true, false);
  }
  async fromClient(ws, a, m) {
    const err = (code, msg) => this.send(ws, "error", { code, msg }, { id: m.id });
    if (m.t === "ping") return this.send(ws, "pong", {}, { id: m.id });
    if (m.t === "session.request") {
      const dev = str(m.d, "device");
      if (!this.allowed(dev, a.user)) return err("not_found", "unknown NAS");
      if (!this.hello(dev)) return err("offline", "the NAS is offline");
      if ([...this.all("sess:")].filter(([, s]) => s.client === a.conn).length >= MAX_SESSIONS) return err("busy", "too many sessions");
      const sid = "s_" + hex(bytes(10));
      this.put("sess:" + sid, { user: a.user, dev, choice: this.choice(m.d), client: a.conn, away: 0 });
      this.send(ws, "ack", { sid }, { id: m.id });
      return this.servers(sid, "session.start");
    }
    const s = this.get("sess:" + m.sid);
    if (m.t === "session.resume") return this.resume(ws, a, s?.user === a.user ? s : undefined, m);
    if (!s || s.client !== a.conn) return err("not_found", "no such session");
    if (m.t === "signal") this.send(this.nasOf(s.dev), "signal", m.d, { sid: m.sid });
    else if (m.t === "session.turn") { this.put("sess:" + m.sid, { ...s, choice: this.choice(m.d) }); await this.servers(m.sid, "session.turn"); }
    else if (m.t === "session.end") this.end(m.sid, "the client left", false, true);
    else err("unsupported", String(m.t));
  }
  choice(d) { return { turn: Array.isArray(d.turn) ? d.turn.filter((x) => typeof x === "string").slice(0, 50) : [], relay_only: d.relay_only === true }; }
  resume(ws, a, s, m) {
    if (!s) return this.send(ws, "session.unknown", {}, { id: m.id, sid: m.sid });
    const n = { ...s, ...(a.role === "client" ? { client: a.conn } : {}) };
    if (this.clientOf(n) && this.nasOf(n.dev)) n.away = 0;
    this.put("sess:" + m.sid, n);
    return this.servers(m.sid, "session.servers");
  }
  end(sid, reason, tellClient, tellNas) {
    const s = this.get("sess:" + sid);
    if (!s) return;
    this.del("sess:" + sid);
    if (tellClient) this.send(this.clientOf(s), "session.end", { reason }, { sid });
    if (tellNas) this.send(this.nasOf(s.dev), "session.end", { reason }, { sid });
  }

  webSocketClose(ws) { this.closed(ws); try { ws.close(); } catch { /* closed on both sides */ } }
  webSocketError(ws) { this.closed(ws); }
  /** A session outlives its connections for a while: the two sides may still be talking directly. */
  closed(ws) {
    const a = ws.deserializeAttachment();
    if (!a || a.gone) return;
    ws.serializeAttachment({ ...a, gone: true });
    const out = a.role === "client" && !this.live(a.login);
    for (const [sid, s] of this.all("sess:")) {
      if (a.role === "client" ? s.client !== a.conn : s.dev !== a.dev) continue;
      if (out) this.end(sid, "logged out", false, true);
      else { this.put("sess:" + sid, { ...s, ...(a.role === "client" ? { client: null } : {}), away: s.away || Date.now() }); this.wake(KEEP_MS + 1000); }
    }
    if (a.role === "nas" && this.get("dev:" + a.dev)) this.changed(a.dev);
  }
  wake(ms) { const at = Date.now() + ms; if (!this.next || this.next > at || this.next < Date.now()) { this.next = at; void this.ctx.storage.getAlarm().then((t) => { if (!t || t > at) return this.ctx.storage.setAlarm(at); }); } }
  alarm() {
    const now = Date.now();
    let next = 0;
    this.next = 0;
    const later = (t) => { next = next ? Math.min(next, t) : t; };
    for (const [sid, s] of this.all("sess:")) if (s.away) { if (now - s.away >= KEEP_MS) this.end(sid, this.clientOf(s) ? "the NAS went offline" : "the client left", true, true); else later(s.away + KEEP_MS + 1000); }
    for (const [k, c] of this.all("code:")) { const t = c.expires + (c.device ? CODE_MS : 0); if (now > t) this.del("code:" + k); else later(t + 1000); }
    for (const [k] of this.all("login:")) if (!this.live(k)) this.del("login:" + k); else later(now + DAY);
    for (const [k, v] of this.all("inv:")) if (now > v.expires) this.del("inv:" + k);
    for (const [k, f] of this.all("fail:")) if (f.until < now && now - f.last > 3600e3) this.del("fail:" + k); else later(now + 3600e3);
    if (next) this.wake(Math.max(1000, next - now));
  }

  // ---------------- STUN and TURN

  /** Cloudflare's, with a name and password that work for 36 hours; whoever connects gets at least a day. */
  async cloudflare() {
    const { TURN_KEY: key, TURN_SECRET: secret } = this.env, plain = [{ url: TURNS[0], username: "", credential: "" }];
    if (!key || !secret) return plain;
    const c = this.get("cf"), now = Date.now(), fresh = c?.key === key;
    if (fresh && now < c.until - DAY) return c.servers;
    try {
      const r = await fetch(`${this.env.TURN_API ?? "https://rtc.live.cloudflare.com"}/v1/turn/keys/${encodeURIComponent(key)}/credentials/generate-ice-servers`, { method: "POST", headers: { authorization: "Bearer " + secret, "content-type": "application/json" }, body: JSON.stringify({ ttl: TURN_TTL }), signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}${[401, 403, 404].includes(r.status) ? ": check TURN_KEY and TURN_SECRET" : ""}`);
      const servers = (await r.json()).iceServers.flatMap((s) => [s.urls].flat().filter((u) => TURNS.includes(u)).map((url) => ({ url, username: s.username ?? "", credential: s.credential ?? "" })));
      if (!servers.some((s) => s.url.startsWith("turn"))) throw new Error("no TURN server in the answer");
      this.put("cf", { key, servers, until: now + TURN_TTL * 1000 });
      return servers;
    } catch (e) { console.warn("Cloudflare TURN:", String(e)); return fresh && now < c.until ? c.servers : plain; }
  }
  /** Tells both sides which servers to use. */
  async servers(sid, type) {
    const cf = await this.cloudflare(), s = this.get("sess:" + sid);
    if (!s) return;
    const stun = (x) => x.url.startsWith("stun:"), all = [...cf, ...(this.get("turn:" + s.user) ?? [])], want = s.choice.turn;
    const use = all.filter((x) => !want.length || stun(x) || want.includes(x.url)).map((x) => ({ urls: [x.url], ...(stun(x) ? {} : { username: x.username, credential: x.credential }) }));
    const relay_only = s.choice.relay_only;
    this.send(this.clientOf(s), "session.ice", { ice_servers: use, relay_only, fingerprint: this.hello(s.dev)?.fingerprint ?? "", choices: all.filter((x) => !stun(x)).map((x) => x.url) }, { sid }); // first: it needs them before the offer comes
    this.send(this.nasOf(s.dev), type, { ice_servers: use, relay_only, user: s.user, owner: this.get("dev:" + s.dev)?.owner === s.user }, { sid });
  }
  turnList(req, b, user) {
    let own = this.get("turn:" + user) ?? [];
    if (req.method === "PUT") {
      if (!Array.isArray(b.servers) || b.servers.length > MAX_TURN) return fail(400, "bad_request", "expected up to 20 servers");
      const out = [];
      for (const e of b.servers) {
        const url = str(e, "url"), username = str(e, "username"), k = str(e, "credential", null);
        if (!/^(stun|turns?):[^\s,"\\]{3,}$/.test(url) || url.length > 250) return fail(400, "bad_request", "a server address looks like turn:turn.example.com:3478?transport=udp");
        if (username.length > 200 || (k?.length ?? 0) > 200 || (!url.startsWith("stun:") && !username)) return fail(400, "bad_request", "a TURN server needs a user name and a password");
        out.push({ url, username, credential: k ?? own.find((o) => o.url === url && o.username === username)?.credential ?? "" }); // the list goes out without passwords: absent = unchanged
      }
      this.put("turn:" + user, own = out);
    }
    return json({ servers: own.map(({ url, username }) => ({ url, username })) });
  }

  // ---------------- adding a NAS with a one-time code

  code(s) { const c = String(s).toUpperCase().replace(/[- ]/g, ""); return c.length === 8 && [...c].every((x) => ABC.includes(x)) ? c.slice(0, 4) + "-" + c.slice(4) : null; }
  async enroll(req, b) {
    if (this.locked(req)) return fail(429, "rate_limited", "too many wrong codes, try again later");
    const code = this.code(str(b, "code")), k = code && this.get("code:" + code);
    if (!k || k.device || Date.now() > k.expires) { this.failed(req); return fail(404, "bad_code", "this code is wrong, used or expired; make a new one in Settings"); }
    const name = k.name || label(str(b, "name")) || "NAS", base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28) || "nas";
    let id = base;
    for (let i = 2; this.get("dev:" + id); i++) id = `${base}-${i}`;
    this.put("code:" + code, { ...k, device: id }); // before anything waits: it works once
    const secret = btoa(String.fromCharCode(...bytes(24))).replace(/\+/g, "-").replace(/\//g, "_");
    this.put("dev:" + id, { name, owner: k.owner, hash: hex(await sha(secret)) }); // random, so it needs no slow hash
    this.changed(id);
    return json({ device_id: id, device_secret: secret, name, ws_path: "/ws/nas" });
  }
  async codes(req, u, b, user) {
    const p = u.pathname, nas = /^\/api\/v1\/nas\/([^/]+)$/.exec(p), one = /^\/api\/v1\/enroll\/codes\/(.+)$/.exec(p);
    if (nas && req.method === "DELETE") {
      const id = nas[1];
      if (this.get("dev:" + id)?.owner !== user) return fail(404, "not_found", "unknown NAS");
      for (const [sid, s] of this.all("sess:")) if (s.dev === id) this.end(sid, "the NAS was removed", true, false);
      const conns = this.sockets("nas:" + id);
      this.del("dev:" + id); this.del("mem:" + id);
      for (const [k, v] of this.all("inv:")) if (v.device === id) this.del("inv:" + k);
      for (const ws of conns) this.drop(ws, "removed");
      return json({});
    }
    if (p === "/api/v1/enroll/codes" && req.method === "POST") {
      const now = Date.now(), open = [...this.all("code:")];
      for (const [k, c] of open) if (now > c.expires + (c.device ? CODE_MS : 0)) this.del("code:" + k);
      if ([...this.all("code:")].length >= 32) return fail(429, "rate_limited", "too many open codes; wait a few minutes");
      const code = this.code([...bytes(8)].map((x) => ABC[x % ABC.length]).join(""));
      this.put("code:" + code, { name: label(str(b, "name")), owner: user, expires: now + CODE_MS, device: "" });
      this.wake(2 * CODE_MS);
      return json({ code, expires_in: CODE_MS / 1000, panel: u.origin + "/" });
    }
    if (one && req.method === "GET") {
      const c = this.code(decodeURIComponent(one[1])), k = c && this.get("code:" + c);
      if (!k || k.owner !== user || (!k.device && Date.now() > k.expires)) return json({ state: "expired" });
      return json(k.device ? { state: "used", device: k.device, online: !!this.hello(k.device) } : { state: "pending", expires_in: (k.expires - Date.now()) / 1000 });
    }
    return null;
  }

  // ---------------- other people on a NAS

  dropInvites(device, user) { for (const [k, v] of this.all("inv:")) if (v.device === device && v.user === user) this.del("inv:" + k); }
  addMember(device, user) { const l = (this.get("mem:" + device) ?? []).filter((x) => x !== user); if (l.length >= MAX_MEMBERS) return false; this.put("mem:" + device, [...l, user]); return true; }
  async inviteKey(code) { return hex((await sha(code)).slice(0, 16)); }
  family(req, p, b, user) {
    const m = /^\/api\/v1\/nas\/([^/]+)\/members(?:\/([^/]+))?$/.exec(p);
    if (!m || !(req.method === "DELETE" ? m[2] : req.method === "POST" && !m[2])) return null;
    const dev = m[1], who = m[2] ? decodeURIComponent(m[2]) : str(b, "user");
    if (this.get("dev:" + dev)?.owner !== user) return fail(404, "not_found", "unknown NAS");
    if (req.method === "DELETE") {
      if (who === user) return fail(400, "bad_request", "You are the owner.");
      this.dropInvites(dev, who);
      this.put("mem:" + dev, (this.get("mem:" + dev) ?? []).filter((x) => x !== who));
      for (const [sid, s] of this.all("sess:")) if (s.dev === dev && s.user === who) this.end(sid, "you no longer have access to this NAS", true, true);
      for (const ws of this.sockets("client")) if (ws.deserializeAttachment().user === who) this.sendDevices(ws, who);
      this.changed(dev);
      return json({});
    }
    if (!nameOk(who) || who === user) return fail(400, "bad_request", "Use up to 40 letters, digits, dots, dashes and underscores for the user name.");
    this.dropInvites(dev, who); // a new link replaces the old one
    if (this.userExists(who)) {
      if (!this.addMember(dev, who)) return fail(500, "io_error", "could not add this person");
      this.changed(dev);
      return json({ added: true });
    }
    const code = hex(bytes(16));
    return this.inviteKey(code).then((k) => { this.put("inv:" + k, { user: who, device: dev, expires: Date.now() + INVITE_MS }); this.changed(dev); return json({ code, expires_in: INVITE_MS / 1000 }); }); // only a hash of the code is kept
  }
  async join(req, b) {
    const pass = str(b, "password", null), key = await this.inviteKey(str(b, "code")), v = this.get("inv:" + key);
    if (this.locked(req)) return fail(429, "rate_limited", "Too many tries. Wait a few minutes.");
    if (!v || v.expires < Date.now() || !this.get("dev:" + v.device)) { this.failed(req); return fail(404, "not_found", "This invitation was used already or has run out. Ask for a new one."); }
    if (this.userExists(v.user)) return fail(409, "exists", "This user name was taken meanwhile. Ask for a new invitation.");
    if (pass === null) return json({ user: v.user });
    if (pass.length < 6 || pass.length > 200) return fail(400, "bad_request", "The password needs at least 6 characters.");
    const hash = await hashPassword(pass);
    if (!this.get("inv:" + key) || this.userExists(v.user)) return fail(404, "not_found", "This invitation was used already or has run out. Ask for a new one."); // twice at once
    if (!this.addMember(v.device, v.user)) return fail(500, "io_error", "The account could not be saved.");
    this.put("user:" + v.user, { hash });
    this.dropInvites(v.device, v.user);
    this.changed(v.device);
    return this.logIn(req, v.user);
  }
}
