import { playMovie, type MovieInfo } from "./nas";

/** Whether the file itself will do. Browsers often play a film without its sound, or only the sound, and report no error. */
export function browserPlays(i: MovieInfo) {
  const v = document.createElement("video"), can = (t: string) => v.canPlayType(t) !== "";
  const picture = i.video === "h264" ? !i.deep : i.video === "hevc" ? can('video/mp4; codecs="hvc1.1.6.L120.B0"') : i.video === "av1" ? can('video/mp4; codecs="av01.0.08M.08"') : ["vp8", "vp9", "theora"].includes(i.video);
  const sound = !i.audio || ["aac", "mp3", "opus", "vorbis", "flac"].includes(i.audio) || i.audio.startsWith("pcm_") || (/^e?ac3$/.test(i.audio) && can('audio/mp4; codecs="ac-3"'));
  return picture && sound;
}

const AHEAD = 40, GRANT = 2 * 1024 * 1024; // seconds kept ready; bytes asked for at a time
type Source = MediaSource;
/** iPhones only have the "managed" kind. */
const kind = () => { const w = window as unknown as { MediaSource?: typeof MediaSource; ManagedMediaSource?: typeof MediaSource }; return w.ManagedMediaSource ?? w.MediaSource; };

/** Plays a film the NAS converts, from `at` on. Jumping to a place that is not here yet starts there anew. Returns how to end it. */
export function convert(v: HTMLVideoElement, o: { path: string; info: MovieInfo; height: number; at: number; fail: (m: string) => void }): () => void {
  const Media = kind();
  if (!Media) { o.fail("This browser cannot play converted films."); return () => {}; }
  const ms: Source = new Media(), src = URL.createObjectURL(ms), type = `video/mp4; codecs="avc1.640033${o.info.audio ? ",mp4a.40.2" : ""}"`;
  let sb: SourceBuffer | null = null, queue: Uint8Array<ArrayBuffer>[] = [], stream: ReturnType<typeof playMovie> | null = null;
  let from = 0, left = 0, ended = false, dead = false, clear: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined;
  /** How far it goes on from here without a hole. */
  const end = () => { const b = v.buffered, t = v.currentTime; for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.5 && b.end(i) >= t) return b.end(i); return null; };
  const last = () => { const b = v.buffered; return b.length ? b.end(b.length - 1) : from; };
  const ask = () => { if (stream && left < GRANT / 2 && (end() ?? v.currentTime) - v.currentTime < AHEAD) { left += GRANT; stream.more(GRANT); } };
  const feed = () => {
    if (dead || !sb || sb.updating) return;
    if (clear) { const f = clear; clear = null; f(); if (sb.updating) return; }
    const t = v.currentTime, b = v.buffered;
    if (queue.length) {
      const all = new Uint8Array(queue.reduce((n, x) => n + x.byteLength, 0));
      queue.reduce((n, x) => { all.set(x, n); return n + x.byteLength; }, 0);
      try { sb.appendBuffer(all); queue = []; } catch (e) {
        if ((e as Error).name !== "QuotaExceededError") return o.fail("The browser cannot play the converted film.");
        queue = [all];
        if (b.length && b.start(0) < t - 10) sb.remove(0, t - 5); // else it goes on when more has been watched
      }
    } else if (ended && ms.readyState === "open") ms.endOfStream();
    else if (!ended && b.length && b.start(0) < t - 120) sb.remove(0, t - 60);
    ask();
  };
  const go = (at: number, keep = false) => {
    stream?.stop();
    queue = []; ended = false; left = 0; from = at;
    clear = () => {
      if (!sb) return;
      if (ms.readyState === "open") sb.abort();
      sb.timestampOffset = at;
      if (!keep && v.buffered.length) sb.remove(0, Infinity);
    };
    const mine = playMovie(o.path, at, o.height, {
      data: (b) => { if (stream === mine) { left -= b.byteLength; queue.push(b); feed(); } },
      end: () => { if (stream === mine) { stream = null; ended = true; feed(); } },
      fail: (e) => { if (stream !== mine) return; stream = null; if (e.code !== "lost") return o.fail(e.message); const x = end(); go(Math.max(0, (x ?? v.currentTime) - 1), x !== null); },
    });
    stream = mine;
    feed(); ask();
  };
  const seeking = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { // not for every step of a dragged slider
      const t = v.currentTime;
      if (end() !== null || (stream && t >= from && t <= last() + 6)) return ask();
      go(Math.max(0, t - 1));
    }, 200);
  };
  const tick = () => { feed(); ask(); };
  ms.addEventListener("sourceopen", () => {
    if (dead || sb) return;
    try { sb = ms.addSourceBuffer(type); } catch { return o.fail("The browser cannot play the converted film."); }
    ms.duration = o.info.duration;
    sb.addEventListener("updateend", feed);
    go(Math.max(0, (o.at < o.info.duration - 1 ? o.at : 0) - 1));
  });
  v.addEventListener("seeking", seeking); v.addEventListener("timeupdate", tick); v.addEventListener("waiting", tick);
  v.disableRemotePlayback = true; // asked for by the managed kind
  v.src = src;
  return () => {
    dead = true; clearTimeout(timer); stream?.stop(); stream = null;
    v.removeEventListener("seeking", seeking); v.removeEventListener("timeupdate", tick); v.removeEventListener("waiting", tick);
    URL.revokeObjectURL(src);
  };
}
