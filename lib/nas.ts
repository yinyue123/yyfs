"use client";
/**
 * The connection to the NAS. The hub introduces the two sides over a WebSocket; everything after
 * that goes over WebRTC data channels, directly where possible. Without a hub (next dev, or the
 * plain web build) the page works on sample files in the browser: "demo".
 */
import { create } from "zustand";

export type Phase = "probing" | "demo" | "login" | "pair" | "offline" | "connecting" | "online" | "lost";
export type NasNode = [path: string, size: number, mtime: number, from?: string];
type Json = Record<string, unknown>;
type Msg = { t: string; id?: number; sid?: string; d: Json };
export type Transfer = { id: number; name: string; up: boolean; done: number; total: number; since: number };

type State = {
  phase: Phase; user: string; nas: string; version: string;
  /** How the data travels: direct, relay/udp, relay/tcp or relay/tls. */
  path: string; relay: string; rtt: number;
  /** Bytes per second between this page and the NAS now. */
  down: number; upward: number;
  /** Where the data goes to: the NAS, or the server that passes it on. "" if the browser does not tell. */
  address: string;
  /** TURN servers to choose from, and the one chosen ("" = automatic). */
  choices: string[]; turn: string; relayOnly: boolean;
  /** Only the owner gets the terminal and can invite others. */
  owner: boolean; device: string; members: string[]; invited: string[];
  total: number; free: number; transfers: Transfer[];
};
const CHOICE = "yyfs-connection";
const stored = (): { turn: string; relayOnly: boolean } => { try { return { turn: "", relayOnly: false, ...JSON.parse(localStorage.getItem(CHOICE) ?? "{}") }; } catch { return { turn: "", relayOnly: false }; } };
export const useNas = create<State>(() => ({ phase: "probing", user: "", nas: "", version: "", path: "", relay: "", rtt: 0, down: 0, upward: 0, address: "", choices: [], turn: "", relayOnly: false, owner: false, device: "", members: [], invited: [], total: 0, free: 0, transfers: [] }));
const set = useNas.setState, get = useNas.getState;
export const isRemote = () => !["probing", "demo"].includes(get().phase);

export class NasError extends Error { constructor(message: string, public code = "failed") { super(message); } }
/** The connection went away; the request may be sent again on the next one. */
class Lost extends NasError { constructor() { super("The connection to the NAS was lost.", "lost"); } }

/* ---------- connection ---------- */
let ws: WebSocket | null = null, pc: RTCPeerConnection | null = null, sid = "", device = "", up = false;
let ctrl: RTCDataChannel | null = null, files: RTCDataChannel | null = null, term: RTCDataChannel | null = null;
let nextId = 1, retry = 0, wsTimer: ReturnType<typeof setTimeout> | undefined, again: ReturnType<typeof setTimeout> | undefined;
let chain = Promise.resolve();
type Call = { ok: (d: Json) => void; no: (e: Error) => void };
const calls = new Map<number, Call>();
/** Contents on their way here. They may start before the answer that announces them. */
const incoming = new Map<number, { parts: Uint8Array<ArrayBuffer>[]; got: number; want: number; ok: () => void; no: (e: Error) => void; tick?: (n: number) => void; raw?: (b: Uint8Array<ArrayBuffer>) => void }>();
const saving = new Map<number, { ok: (n: NasNode) => void; no: (e: Error) => void }>();
let waiting: (() => void)[] = [];
/** Runs after every (re)connection, and for every change on the NAS. */
export const nasEvents: { online: () => void; changed: (set: NasNode[], del: string[], all: boolean) => void } = { online: () => {}, changed: () => {} };

const hub = (t: string, d: Json = {}, s?: string, id?: number) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t, id, sid: s, d })); };
const choice = (): Json => { const { turn, relayOnly } = get(); return { ...(turn ? { turn: [turn] } : {}), relay_only: relayOnly }; };

export async function probe() {
  set(stored());
  try {
    const r = await fetch("/api/v1/me", { cache: "no-store" });
    if (!r.headers.get("content-type")?.includes("json")) throw new Error("no hub");
    if (r.status === 401) return set({ phase: "login" });
    if (!r.ok) throw new Error("no hub");
    set({ phase: "connecting", user: ((await r.json()) as { user: string }).user });
    openHub();
  } catch { set({ phase: "demo" }); }
}
/** Null when it worked. `code`: this account also wants a code from an authenticator app. */
export async function login(user: string, password: string, code: string): Promise<{ error: string; code?: boolean } | null> {
  try {
    const r = await fetch("/api/v1/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user, password, code }) });
    if (!r.ok) {
      const j = (await r.json().catch(() => null)) as { error?: string; msg?: string } | null;
      return { error: j?.msg ?? "The server could not check your login.", code: j?.error === "code_needed" };
    }
    set({ phase: "connecting", user });
    openHub();
    return null;
  } catch { return { error: "The server cannot be reached." }; }
}
/** On a NAS that belongs to someone else there is no terminal; without a NAS nothing can download. */
const own = () => true, sample = (app: string) => app !== "downloads", noTerminal = (app: string) => app !== "terminal";
export const useCanUse = () => useNas((s) => (s.phase === "demo" ? sample : s.owner ? own : noTerminal));
/** Someone who opened an invitation. Without a password: who it is for. */
export async function join(code: string, password?: string): Promise<{ user?: string; error?: string }> {
  try {
    const r = await fetch("/api/v1/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, password }) });
    const j = (await r.json().catch(() => null)) as { user?: string; msg?: string } | null;
    if (!r.ok || !j) return { error: j?.msg ?? "The server could not check this invitation." };
    if (password) { set({ phase: "connecting", user: j.user }); openHub(); }
    return j;
  } catch { return { error: "The server cannot be reached." }; }
}
/** Returns the link to send, "" if the person had an account already, or an error. */
export async function invite(user: string): Promise<{ link?: string; error?: string }> {
  const r = await fetch(`/api/v1/nas/${encodeURIComponent(get().device)}/members`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user }) }).catch(() => null);
  const j = (await r?.json().catch(() => null)) as { code?: string; msg?: string } | null;
  if (!r?.ok || !j) return { error: j?.msg ?? "The server cannot be reached." };
  return { link: j.code ? `${location.origin}/#join=${j.code}` : "" };
}
export async function removeMember(user: string): Promise<boolean> {
  const r = await fetch(`/api/v1/nas/${encodeURIComponent(get().device)}/members/${encodeURIComponent(user)}`, { method: "DELETE" }).catch(() => null);
  return !!r?.ok;
}
export async function logout() {
  await fetch("/api/v1/logout", { method: "POST" }).catch(() => {});
  location.reload();
}

function openHub() {
  clearTimeout(wsTimer);
  ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws/client");
  const me = ws;
  ws.onopen = () => { retry = 0; if (sid) hub("session.resume", {}, sid); };
  ws.onmessage = (e) => { chain = chain.then(() => onHub(JSON.parse(e.data as string) as Msg)).catch((x) => console.warn("hub message:", x)); };
  ws.onclose = async () => {
    if (ws !== me) return;
    ws = null;
    // The direct link goes on without the hub. Logged out is different from a bad line.
    const r = await fetch("/api/v1/me", { cache: "no-store" }).catch(() => null);
    if (r?.status === 401) { drop(); return set({ phase: "login" }); }
    wsTimer = setTimeout(openHub, Math.min(15000, 500 * 2 ** retry++));
  };
}

/** Phones stop a page in the background, and laptops sleep. The lines may be dead afterwards, but nobody says so. */
function wake() {
  if (["probing", "demo", "login", "pair"].includes(get().phase)) return;
  const old = ws, p = pc;
  if (old) old.onmessage = null;
  clearTimeout(wsTimer);
  retry = 0;
  openHub(); // continues the session, or gets the list of devices, which starts one
  old?.close();
  if (!p || get().phase === "connecting") return;
  const dead = () => { if (pc === p) { set({ phase: "lost" }); start(); } };
  void Promise.race([send("info").then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 1500))]).then((ok) => { if (!ok) dead(); });
}
if (typeof window !== "undefined") {
  let last = Date.now();
  const look = () => { if (document.visibilityState !== "visible") return; const gone = Date.now() - last; last = Date.now(); if (gone > 5000) wake(); };
  setInterval(look, 1000);
  document.addEventListener("visibilitychange", look);
  window.addEventListener("online", wake);
}

type Device = { id: string; name: string; online: boolean; owner: boolean; members?: string[]; invited?: string[]; version?: string };
function onDevice(d: Device) {
  if (device && d.id !== device) return;
  device = d.id; up = d.online;
  set({ nas: d.name, device: d.id, owner: d.owner, members: d.members ?? [], invited: d.invited ?? [], ...(d.version ? { version: d.version } : {}) });
  if (pc) return;
  if (!d.online) return set({ phase: "offline" });
  start();
}
/** A new connection from scratch. */
function start() {
  clearTimeout(again);
  drop();
  if (!up) return set({ phase: "offline" });
  if (get().phase !== "lost") set({ phase: "connecting" });
  hub("session.request", { device, ...choice() }, undefined, 1);
  again = setTimeout(() => { if (get().phase !== "online") start(); }, 25000);
}
function drop() {
  const old = pc;
  pc = null; sid = ""; ctrl = files = term = null; far = near = NO_WAY; told = [];
  if (old) { old.onconnectionstatechange = null; old.close(); }
  const all = [...calls.values(), ...incoming.values(), ...saving.values()];
  calls.clear(); incoming.clear(); saving.clear();
  all.forEach((c) => c.no(new Lost()));
}
function broken() {
  if (get().phase === "online") set({ phase: "lost" });
  drop();
  clearTimeout(again);
  again = setTimeout(start, 1000);
}

const config = (d: Json): RTCConfiguration => ({ iceServers: d.ice_servers as RTCIceServer[], iceTransportPolicy: d.relay_only ? "relay" : "all" });
async function onHub(m: Msg) {
  switch (m.t) {
    case "devices": {
      const list = m.d.devices as Device[], d = list.find((x) => x.id === device) ?? list.find((x) => x.owner && x.online) ?? list.find((x) => x.online) ?? list[0];
      if (d) onDevice(d); else { clearTimeout(again); drop(); device = ""; set({ phase: "pair" }); }
      return;
    }
    case "device": return onDevice(m.d as Device);
    case "ack": if (m.d.sid) sid = m.d.sid as string; return;
    case "error": if (!pc) { clearTimeout(again); again = setTimeout(start, 3000); } return;
    case "session.end": if (m.sid === sid) broken(); return;
    case "session.unknown": if (m.sid === sid && pc?.connectionState !== "connected") broken(); return;
    case "session.ice":
      if (m.sid !== sid) return;
      set({ choices: m.d.choices as string[] });
      if (pc) return pc.setConfiguration(config(m.d));
      return open(config(m.d));
    case "signal":
      if (m.sid !== sid || !pc) return;
      if (m.d.type === "offer") {
        await pc.setRemoteDescription(m.d as unknown as RTCSessionDescriptionInit);
        await pc.setLocalDescription();
        hub("signal", { type: "answer", sdp: pc.localDescription!.sdp }, sid);
      } else if (m.d.type === "candidate") {
        const { type: _, ...c } = m.d, public_ = / (\S+) \d+ typ srflx/.exec(String(c.candidate))?.[1];
        if (public_ && !told.includes(public_)) told.push(public_);
        await pc.addIceCandidate(c as RTCIceCandidateInit).catch(() => {}); // of a path that was given up meanwhile
      }
  }
}
function open(c: RTCConfiguration) {
  const p = (pc = new RTCPeerConnection(c));
  p.onicecandidate = (e) => { if (e.candidate && pc === p) hub("signal", { type: "candidate", ...e.candidate.toJSON() }, sid); };
  p.onconnectionstatechange = () => {
    if (pc !== p) return;
    if (p.connectionState === "failed") broken();
    // The NAS looks for another path by itself; nothing is lost yet.
    else if (p.connectionState === "disconnected" && get().phase === "online") set({ phase: "lost" });
    else if (p.connectionState === "connected" && get().phase === "lost" && term?.readyState === "open") ready();
  };
  p.ondatachannel = (e) => {
    if (e.channel.label !== "ctrl") return;
    ctrl = e.channel;
    ctrl.onmessage = (x) => onCtrl(JSON.parse(x.data as string) as Msg);
    files = p.createDataChannel("files");
    term = p.createDataChannel("term");
    files.binaryType = term.binaryType = "arraybuffer";
    files.bufferedAmountLowThreshold = 512 * 1024;
    files.onmessage = (x) => onData(x.data as ArrayBuffer);
    term.onmessage = (x) => { const b = x.data as ArrayBuffer, id = new DataView(b).getUint32(0), d = new Uint8Array(b, 4), t = terminals.get(id); if (t) t.data(d); else if (early.length < 256) early.push([id, d]); };
    const both = () => { if (pc === p && files?.readyState === "open" && term?.readyState === "open") { clearTimeout(again); ready(); nasEvents.online(); terminals.forEach((t) => t.back()); } };
    files.onopen = term.onopen = both;
    ctrl.onclose = () => { if (pc === p) broken(); };
  };
}
function ready() {
  set({ phase: "online" });
  void refreshPath();
  waiting.splice(0).forEach((f) => f());
}
const online = () => (get().phase === "online" ? Promise.resolve() : new Promise<void>((r) => waiting.push(r)));

function onCtrl(m: Msg) {
  const id = m.id ?? 0, c = calls.get(id);
  switch (m.t) {
    case "ack": calls.delete(id); c?.ok(m.d); return;
    case "error": {
      const e = new NasError(m.d.msg as string, m.d.code as string);
      calls.delete(id); c?.no(e);
      incoming.get(id)?.no(e);
      return;
    }
    case "path": return fromNas(m.d);
    case "fs.changed": return nasEvents.changed(m.d.set as NasNode[], m.d.del as string[], !!m.d.all);
    case "media.end": { const s = incoming.get(m.d.id as number); if (s) { s.want = m.d.bytes as number; if (s.got === s.want) s.ok(); } return; }
    case "fs.saved": saving.get(m.d.id as number)?.ok(m.d.node as NasNode); return;
    case "fs.failed": { const e = new NasError(m.d.msg as string), i = m.d.id as number; saving.get(i)?.no(e); incoming.get(i)?.no(e); return; }
    case "term.exit": { const t = terminals.get(m.d.id as number); terminals.delete(m.d.id as number); t?.exit(); }
  }
}
function onData(b: ArrayBuffer) {
  const s = incoming.get(new DataView(b).getUint32(0));
  if (!s) return; // cancelled
  if (s.raw) return s.raw(new Uint8Array(b, 4));
  s.parts.push(new Uint8Array(b, 4));
  s.got += b.byteLength - 4;
  s.tick?.(s.got);
  if (s.got === s.want) s.ok();
}

function send(t: string, d: Json = {}, id = nextId++): Promise<Json> {
  return new Promise((ok, no) => {
    if (ctrl?.readyState !== "open") return no(new Lost());
    calls.set(id, { ok, no });
    ctrl.send(JSON.stringify({ t, id, d }));
  });
}
/** Waits for a connection if there is none, and starts again on the next one if it breaks. */
async function sure<T>(f: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (;;) {
    await online();
    signal?.throwIfAborted();
    try { return await f(); } catch (e) { if (!(e instanceof Lost)) throw e; if (get().phase === "online") broken(); }
  }
}
export const call = (t: string, d: Json = {}) => sure(() => send(t, d));

/* ---------- path ---------- */
export async function refreshPath() {
  if (get().phase !== "online") return;
  const d = await send("info", {}).catch(() => null);
  if (d) fromNas(d);
}
type Side = { address?: string; ip?: string; port?: number; candidateType?: string; relayProtocol?: string; url?: string };
/** What the NAS says about the route, and what this browser knows: each side sees only its own relay. */
type Way = { path: string; relay: string; address: string };
const NO_WAY: Way = { path: "", relay: "", address: "" };
let far = NO_WAY, near = NO_WAY, told: string[] = [];
function showWay() {
  const path = near.path || far.path, relayed = path.startsWith("relay"), same = far.path.startsWith("relay") === relayed;
  // Browsers hide an address that nobody announced, as behind most home routers. Older NAS do not say it either, but where they can be found.
  const address = near.address || (same ? far.address : "") || (!relayed && told.length ? told.join(" or ") : "");
  const s = get(), relay = near.relay || far.relay;
  if (s.path !== path || s.relay !== relay || s.address !== address) set({ path, relay, address });
}
function fromNas(d: Json) {
  far = { path: d.path === "direct" && d.remote_type === "relay" ? "relay" : d.path as string, relay: d.relay as string, address: (d.address as string | undefined) ?? "" };
  set({ rtt: d.rtt_ms as number });
  showWay();
}
/** After a change of route the "selected" one is the old one for a while, so what received something last counts. */
function wayOf(stats: RTCStatsReport): Way {
  let id = "", best: (RTCIceCandidatePairStats & { selected?: boolean }) | undefined, at = 0;
  stats.forEach((s) => {
    if (s.type === "transport" && s.selectedCandidatePairId) id = s.selectedCandidatePairId;
    if (s.type === "candidate-pair" && s.lastPacketReceivedTimestamp > at) { at = s.lastPacketReceivedTimestamp; best = s; }
  });
  if (!best && id) best = stats.get(id);
  if (!best) stats.forEach((s) => { if (s.type === "candidate-pair" && (s.selected || (s.nominated && s.state === "succeeded"))) best = s; });
  if (!best) return NO_WAY;
  const here = stats.get(best.localCandidateId) as Side | undefined, there = stats.get(best.remoteCandidateId) as Side | undefined;
  // Chrome calls its own relay "prflx" when the NAS was faster than its server's answer, and hides the address then.
  const mine = !!here && (here.candidateType === "relay" || !!here.relayProtocol || !!here.url?.startsWith("turn"));
  let c = mine ? here : there;
  if (mine && !c?.address) stats.forEach((s) => { if (s.type === "local-candidate" && s.candidateType === "relay" && s.port === here.port && s.address) c = s as Side; });
  const a = c?.address || c?.ip || "";
  const address = /^[\d.]+$/.test(a) ? `${a}:${c!.port}` : /^[\da-f:.]+$/i.test(a) ? `[${a}]:${c!.port}` : "";
  if (mine) return { path: here.relayProtocol ? "relay/" + here.relayProtocol : "relay", relay: here.url ?? "", address };
  return { path: there?.candidateType === "relay" && !far.path.startsWith("relay") ? "relay" : "", relay: "", address: (there?.candidateType === "relay") === far.path.startsWith("relay") ? address : "" };
}
/** Measures the speed while someone looks at it. */
export function watchSpeed() {
  let last: { p: RTCPeerConnection; at: number; down: number; up: number } | null = null;
  const t = setInterval(async () => {
    const p = pc, now = { down: 0, up: 0 };
    if (!p || get().phase !== "online" || document.visibilityState !== "visible") { last = null; if (get().down || get().upward) set({ down: 0, upward: 0 }); return; }
    const stats = await p.getStats().catch(() => null), at = performance.now();
    if (!stats || p !== pc) return;
    stats.forEach((s) => { if (s.type === "candidate-pair") { now.down += s.bytesReceived ?? 0; now.up += s.bytesSent ?? 0; } });
    near = wayOf(stats);
    showWay();
    if (last?.p === p && at > last.at) { const s = (at - last.at) / 1000; set({ down: Math.max(0, (now.down - last.down) / s), upward: Math.max(0, (now.up - last.up) / s) }); }
    last = { p, at, ...now };
  }, 1000);
  return () => clearInterval(t);
}
/** Another TURN server, or none in particular; without interrupting anything. */
export function setTurn(turn: string, relayOnly: boolean) {
  set({ turn, relayOnly });
  localStorage.setItem(CHOICE, JSON.stringify({ turn, relayOnly }));
  if (sid) hub("session.turn", choice(), sid);
}

/* ---------- files ---------- */
/** Shows long transfers. */
function track(name: string, up: boolean, total: number) {
  const id = nextId++;
  let last = 0;
  return {
    tick(done: number) {
      const now = Date.now();
      if (now - last < 150 && done < total) return;
      last = now;
      set((s) => ({ transfers: s.transfers.some((t) => t.id === id) ? s.transfers.map((t) => (t.id === id ? { ...t, done } : t)) : [...s.transfers, { id, name, up, done, total, since: now }] }));
    },
    end() { set((s) => ({ transfers: s.transfers.filter((t) => t.id !== id) })); },
  };
}
type ReadOpts = { preview?: number; offset?: number; length?: number; signal?: AbortSignal; quiet?: boolean };
function readOnce(d: Json, o: ReadOpts): Promise<{ parts: Uint8Array<ArrayBuffer>[]; d: Json }> {
  const id = nextId++, path = (d.path as string | undefined) ?? "";
  return new Promise((yes, fail) => {
    let bar: ReturnType<typeof track> | undefined, info: Json = {};
    const finish = (f: () => void) => { incoming.delete(id); o.signal?.removeEventListener("abort", stop); bar?.end(); f(); };
    const stop = () => { if (!incoming.has(id)) return; send("fs.cancel", { id }).catch(() => {}); finish(() => fail(new DOMException("Cancelled", "AbortError"))); };
    const s = { parts: [] as Uint8Array<ArrayBuffer>[], got: 0, want: -1, ok: () => finish(() => yes({ parts: s.parts, d: info })), no: (e: Error) => finish(() => fail(e)), tick: undefined as ((n: number) => void) | undefined };
    incoming.set(id, s);
    o.signal?.addEventListener("abort", stop);
    send(d.path ? "fs.read" : "fs.tree", d, id).then((a) => {
      info = a; s.want = a.bytes as number;
      if (d.path && !o.quiet && s.want > 1e6) { bar = track(path.slice(path.lastIndexOf("/") + 1), false, s.want); s.tick = bar.tick; }
      if (s.got === s.want) s.ok();
    }).catch(s.no);
  });
}
/** Previews wait in line, so that a page of photos does not hold up a file someone opened. */
let previews = 0;
const line: (() => void)[] = [];
export async function readNas(path: string, o: ReadOpts = {}): Promise<{ parts: Uint8Array<ArrayBuffer>[]; size: number; mtime: number }> {
  if (o.preview) {
    if (previews >= 6) await new Promise<void>((r) => line.push(r));
    else previews++;
  }
  try {
    const { parts, d } = await sure(() => readOnce({ path, preview: o.preview, offset: o.offset, length: o.length }, { ...o, quiet: o.quiet || !!o.preview }), o.signal);
    return { parts, size: d.size as number, mtime: d.mtime as number };
  } finally {
    if (o.preview) { const next = line.pop(); if (next) next(); else previews--; } // the newest first: that is what is on screen
  }
}
export async function readTree(): Promise<NasNode[]> {
  const { parts, d } = await sure(() => readOnce({}, {}));
  set({ total: d.total as number, free: d.free as number });
  return JSON.parse(await new Blob(parts).text()) as NasNode[];
}

const CHUNK = 16380;
/** base: mtime of the version that was edited; 0 for a new file. The answer has another path if both versions were kept. */
export function writeNas(path: string, blob: Blob, mtime: number, base: number | undefined): Promise<NasNode> {
  return sure(async () => {
    const id = nextId++, ch = files!;
    const bar = blob.size > 1e6 ? track(path.slice(path.lastIndexOf("/") + 1), true, blob.size) : null;
    const saved = new Promise<NasNode>((ok, no) => saving.set(id, { ok, no }));
    let gone: Error | undefined;
    saved.catch((e: Error) => { gone = e; });
    try {
      await send("fs.write", { path, bytes: blob.size, mtime, ...(base === undefined ? {} : { base }) }, id);
      for (let at = 0; at < blob.size && !gone; ) {
        const part = new Uint8Array(await blob.slice(at, at + 1024 * 1024).arrayBuffer());
        for (let i = 0; i < part.length && !gone; i += CHUNK) {
          if (ch.bufferedAmount > 2 * 1024 * 1024) await Promise.race([new Promise((r) => ch.addEventListener("bufferedamountlow", r, { once: true })), saved]);
          if (ch.readyState !== "open") throw new Lost();
          const p = part.subarray(i, i + CHUNK), f = new Uint8Array(p.length + 4);
          new DataView(f.buffer).setUint32(0, id);
          f.set(p, 4);
          ch.send(f);
        }
        at += part.length;
        bar?.tick(Math.max(0, at - ch.bufferedAmount));
      }
      return await saved;
    } finally { saving.delete(id); bar?.end(); }
  });
}

/* ---------- movies ---------- */
/** public/sw.js turns /nas/file/… into requests to this page, so a player can start at once and seek. */
let worker = false;
export async function startWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (e) => {
    const { path, offset, length } = e.data as { path: string; offset: number; length: number }, port = e.ports[0];
    readNas(path, { offset, length, quiet: true }).then(async (r) => { const b = await new Blob(r.parts).arrayBuffer(); port.postMessage({ body: b, size: r.size }, [b]); })
      .catch((x: Error) => port.postMessage({ error: x.message }));
  });
  try {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await Promise.race([new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })), new Promise((r) => setTimeout(r, 2000))]);
    worker = !!navigator.serviceWorker.controller;
  } catch { /* private windows: movies are loaded whole */ }
}
export const streamUrl = (path: string, mtime: number, type: string) => (worker ? `/nas/file${path.split("/").map(encodeURIComponent).join("/")}?v=${mtime}&type=${encodeURIComponent(type)}` : undefined);

/* ---------- movies the NAS converts ---------- */
export type MovieInfo = { duration: number; width: number; height: number; video: string; audio: string; deep: boolean };
export const movieInfo = async (path: string) => (await call("media.info", { path })) as MovieInfo;
/** A converted movie from `start` on. It sends only as much as `more` allows. */
export function playMovie(path: string, start: number, height: number, on: { data: (b: Uint8Array<ArrayBuffer>) => void; end: () => void; fail: (e: NasError) => void }) {
  const id = nextId++;
  let dead = false, asked = false, early = 0;
  const done = (f: () => void) => { incoming.delete(id); if (!dead) { dead = true; f(); } };
  const no = (e: Error) => done(() => on.fail(e instanceof NasError ? e : new NasError(e.message)));
  const more = (bytes: number) => { if (dead) return; if (asked) send("media.more", { id, bytes }).catch(() => {}); else early += bytes; };
  void online().then(() => {
    if (dead) return;
    const s = { parts: [], got: 0, want: -1, ok: () => done(on.end), no, raw: (b: Uint8Array<ArrayBuffer>) => { s.got += b.byteLength; on.data(b); if (s.got === s.want) s.ok(); } };
    incoming.set(id, s);
    send("media.play", { path, start, height }, id).catch(no);
    asked = true; more(early);
  });
  return { more, stop: () => { if (dead) return; dead = true; if (incoming.delete(id)) send("media.stop", { id }).catch(() => {}); } };
}

/* ---------- BitTorrent ---------- */
export type Torrent = { id: string; name: string; state: "paused" | "checking" | "waiting" | "looking" | "loading"; size: number; done: number; down: number; up: number; peers: number; eta: number; error: string };
export const torrents = async () => (await call("bt.list")).items as Torrent[];
/** A magnet link, a .torrent file from here, or the path of one on the NAS. Returns its name. */
export async function addTorrent(from: string | Blob): Promise<string> {
  if (typeof from === "string") return (await call("bt.add", from.startsWith("/") ? { path: from } : { magnet: from.trim() })).name as string;
  if (from.size > 10 * 1024 * 1024) throw new NasError("This is not a torrent file.");
  const path = `/Downloads/yyfs-${crypto.getRandomValues(new Uint32Array(2)).join("")}.torrent`;
  await writeNas(path, from, Date.now(), 0);
  try { return (await call("bt.add", { path })).name as string; } finally { await call("fs.remove", { path }).catch(() => {}); }
}

/* ---------- terminal ---------- */
type Terminal = { data: (d: Uint8Array) => void; exit: () => void; back: () => void };
const terminals = new Map<number, Terminal>();
/** A new shell's first output can arrive before its number does. */
let early: [number, Uint8Array][] = [];
export type TermLink = { id: number; type: (s: string) => void; resize: (cols: number, rows: number) => void; leave: (end: boolean) => void };
/** Takes over a shell nobody is looking at (after a reload), or starts one. */
export async function openTerminal(size: () => { cols: number; rows: number }, on: { data: (d: Uint8Array) => void; exit: () => void; reset: () => void }): Promise<TermLink> {
  const { terms } = (await call("term.list")) as { terms: { id: number; attached: boolean }[] };
  const free = terms.find((t) => !t.attached && !terminals.has(t.id));
  let id = free?.id ?? 0;
  const entry: Terminal = {
    data: on.data, exit: on.exit,
    back: () => { on.reset(); send("term.open", { id, ...size() }).catch((e: Error) => { if (!(e instanceof Lost)) { terminals.delete(id); on.exit(); } }); },
  };
  if (id) terminals.set(id, entry);
  const a = (await call("term.open", { ...(id ? { id } : {}), ...size() })) as { id: number };
  id = a.id;
  terminals.set(id, entry);
  early.forEach(([i, d]) => { if (i === id) on.data(d); });
  early = early.filter(([i]) => i !== id && !terminals.has(i));
  const enc = new TextEncoder();
  return {
    id,
    type(s) {
      const b = enc.encode(s);
      for (let i = 0; i < b.length && term?.readyState === "open"; i += CHUNK) {
        const p = b.subarray(i, i + CHUNK), f = new Uint8Array(p.length + 4);
        new DataView(f.buffer).setUint32(0, id); f.set(p, 4); term.send(f);
      }
    },
    resize: (cols, rows) => void send("term.resize", { id, cols, rows }).catch(() => {}),
    leave(end) { if (!terminals.delete(id) || !end) return; void send("term.close", { id }).catch(() => {}); },
  };
}
