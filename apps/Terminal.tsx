"use client";
import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { Plus } from "lucide-react";
import { useEffect, useRef } from "react";
import { baseName } from "@/lib/fs";
import { isRemote, openTerminal, type TermLink } from "@/lib/nas";
import { CLEAR, complete, EXIT, run, type Sh } from "@/lib/shell";
import { closeHooks, useFocused, useSettings, useWin, useWM } from "@/lib/store";
import { AppShell, TB } from "@/components/ui";

const KEYS: [string, string][] = [["tab", "\t"], ["ctrl C", "\x03"], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["~", "~"], ["/", "/"], ["-", "-"], [">", ">"]];

export default function Terminal() {
  const { id, mobile, close, setTitle } = useWin(), focused = useFocused(), host = useRef<HTMLDivElement>(null), term = useRef<XTerm | null>(null), input = useRef<(d: string) => void>(() => {});
  const openNew = useWM((s) => s.open);
  useEffect(() => {
    const t = new XTerm({ fontFamily: 'ui-monospace, "SF Mono", Menlo, "DejaVu Sans Mono", monospace', fontSize: 13, lineHeight: 1.25, cursorBlink: true, cursorStyle: "bar", allowTransparency: true, scrollback: 3000,
      theme: { background: "#00000000", foreground: "#e9ebf0", cursor: "#ffffff", selectionBackground: "#5b7cff66", black: "#2a2d35", red: "#ff7b72", green: "#6fe08b", yellow: "#f5cf6b", blue: "#79b8ff", magenta: "#d7a1ff", cyan: "#6fe0e6", white: "#e9ebf0" } });
    const fit = new FitAddon(); t.loadAddon(fit); t.open(host.current!); term.current = t;
    const doFit = () => { if (host.current?.offsetWidth) { fit.fit(); } };
    const ro = new ResizeObserver(doFit); ro.observe(host.current!);
    doFit();
    if (isRemote()) { // a real shell on the NAS
      let link: TermLink | null = null, dead = false;
      const send = (d: string) => link?.type(d);
      input.current = (d) => { send(d); t.focus(); };
      t.onData(send); t.onResize(({ cols, rows }) => link?.resize(cols, rows)); t.onTitleChange((x) => setTitle(x || "Terminal"));
      setTitle("Terminal");
      // A closed window ends its shell. A reload or a lost line does not: the next window goes on with it.
      closeHooks.set(id, () => { link?.leave(true); link = null; });
      openTerminal(() => ({ cols: t.cols, rows: t.rows }), { data: (d) => t.write(d), exit: () => { if (!dead) close(); }, reset: () => t.reset() })
        .then((l) => { if (dead) l.leave(true); else { link = l; if (t.cols !== 80 || t.rows !== 24) l.resize(t.cols, t.rows); } }).catch((e: Error) => t.write(`\x1b[31m${e.message}\x1b[0m\r\n`));
      return () => { dead = true; closeHooks.delete(id); link?.leave(true); ro.disconnect(); t.dispose(); term.current = null; };
    }
    const sh: Sh = { cwd: "/", history: [], started: Date.now() };
    let line = "", at = 0, h = 0;
    const prompt = () => { setTitle(`Terminal: ${sh.cwd === "/" ? "~" : baseName(sh.cwd)}`); return `\x1b[32m${useSettings.getState().user}@${useSettings.getState().serverName}\x1b[0m \x1b[34m${sh.cwd === "/" ? "~" : "~" + sh.cwd}\x1b[0m $ `; };
    let ps = prompt(), row = 0;
    // eslint-disable-next-line no-control-regex
    const width = (s: string) => [...s.replace(/\x1b\[\d+m/g, "")].reduce((n, ch) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\u{1f300}-\u{1faff}]/u.test(ch) ? 2 : 1), 0);
    const draw = () => {
      if (row) t.write(`\x1b[${row}A`);
      const total = width(ps + line), cur = width(ps) + width(line.slice(0, at)), endRow = Math.floor(total / t.cols), curRow = Math.floor(cur / t.cols);
      t.write("\r\x1b[J" + ps + line + (total % t.cols === 0 ? "\r\n" : ""));
      if (endRow > curRow) t.write(`\x1b[${endRow - curRow}A`);
      t.write("\r" + (cur % t.cols ? `\x1b[${cur % t.cols}C` : "")); row = curRow;
    };
    const set = (s: string) => { line = s; at = s.length; draw(); };
    const fresh = () => { line = ""; at = 0; row = 0; ps = prompt(); draw(); };
    const enter = async () => {
      at = line.length; draw(); t.write("\r\n"); const cmd = line; row = 0;
      if (cmd.trim()) { if (sh.history.at(-1) !== cmd) sh.history.push(cmd); h = sh.history.length; const out = await run(cmd, sh); if (out === EXIT) return close(); if (out === CLEAR) { t.reset(); } else if (out) t.write(out.replace(/\n/g, "\r\n") + "\r\n"); }
      fresh();
    };
    const queue: string[] = [];
    const key = async (d: string) => {
      switch (d) {
        case "\r": return enter();
        case "\x7f": if (at) { line = line.slice(0, at - 1) + line.slice(at); at--; draw(); } return;
        case "\x1b[3~": line = line.slice(0, at) + line.slice(at + 1); return draw();
        case "\x1b[A": if (h > 0) set(sh.history[--h]); return;
        case "\x1b[B": if (h < sh.history.length) set(sh.history[++h] ?? ""); return;
        case "\x1b[D": if (at) { at--; draw(); } return;
        case "\x1b[C": if (at < line.length) { at++; draw(); } return;
        case "\x01": case "\x1b[H": at = 0; return draw();
        case "\x05": case "\x1b[F": at = line.length; return draw();
        case "\x15": line = line.slice(at); at = 0; return draw();
        case "\x0c": t.reset(); row = 0; return draw();
        case "\x03": t.write("^C\r\n"); return fresh();
        case "\t": { const r = complete(line.slice(0, at), sh); if (r.options.length) { t.write("\r\n" + r.options.join("  ") + "\r\n"); row = 0; } line = line.slice(0, at) + r.add + line.slice(at); at += r.add.length; return draw(); }
      }
      if (d.charCodeAt(0) < 32) return;
      line = line.slice(0, at) + d + line.slice(at); at += d.length; draw();
    };
    const feed = async (d: string) => {
      if (d.startsWith("\x1b") || d.length === 1) queue.push(d); else queue.push(...d.replace(/\r?\n/g, "\r").split(/(\r)/).filter(Boolean));
      if (feeding) return; feeding = true; while (queue.length) await key(queue.shift()!); feeding = false;
    };
    let feeding = false;
    input.current = (d) => { void feed(d); t.focus(); };
    t.onData((d) => void feed(d));
    t.write("Welcome to yyfs. This terminal works on the files in this browser until the server is connected.\r\nType \x1b[36mhelp\x1b[0m to see the commands.\r\n\r\n");
    draw();
    return () => { ro.disconnect(); t.dispose(); term.current = null; };
  }, [close, setTitle, id]);
  useEffect(() => { if (focused && !mobile) term.current?.focus(); }, [focused, mobile]);
  return (
    <AppShell className="term" title="Terminal" tools={<TB label="New terminal" onClick={() => openNew("terminal", {}, true)}><Plus size={18} /></TB>}>
      <div className="term-host" ref={host} />
      {mobile && <div className="term-keys">{KEYS.map(([l, d]) => <button type="button" key={l} onPointerDown={(e) => e.preventDefault()} onClick={() => input.current(d)}>{l}</button>)}</div>}
    </AppShell>
  );
}
