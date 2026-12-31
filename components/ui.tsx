"use client";
import { ChevronLeft, Eye, EyeOff, FolderOpen, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { baseName, fmtDate, kindOf, useFs, visible, type Kind } from "@/lib/fs";
import { useWin } from "@/lib/store";
import { FileIcon } from "./icons";

export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(" ");

/** Toolbar icon button. */
export function TB({ label, active, children, ...p }: { label: string; active?: boolean; children: ReactNode } & React.ComponentProps<"button">) {
  return <button type="button" aria-label={label} title={label} aria-pressed={active} className={cx("tb", active && "on")} {...p}>{children}</button>;
}
export function Btn({ primary, danger, className, ...p }: { primary?: boolean; danger?: boolean } & React.ComponentProps<"button">) {
  return <button type="button" className={cx("btn", primary && "primary", danger && "danger", className)} {...p} />;
}
/** A labelled password field with an eye to show what was typed. */
export function PasswordField({ label, ...p }: { label: string } & Omit<React.ComponentProps<"input">, "type" | "id">) {
  const id = useId(), [seen, setSeen] = useState(false), what = seen ? "Hide password" : "Show password";
  return (
    <div className="su-lab"><label htmlFor={id}>{label}</label>
      <span className="pwf"><input {...p} id={id} className="field" type={seen ? "text" : "password"} autoCapitalize="off" spellCheck={false} />
        <button type="button" aria-label={what} title={what} onClick={() => setSeen(!seen)}>{seen ? <EyeOff size={17} /> : <Eye size={17} />}</button></span>
    </div>
  );
}
export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch" onClick={() => onChange(!on)}><i /></button>;
}
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, ReactNode, string?])[]; onChange: (v: T) => void; label: string }) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([v, l, t]) => <button type="button" key={v} aria-pressed={v === value} aria-label={t} title={t} onClick={() => onChange(v)}>{l}</button>)}</div>;
}
export function SearchField({ value, onChange, placeholder = "Search" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="searchf"><Search size={14} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
      {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")}><X size={13} /></button>}
    </label>
  );
}
export function Row({ icon, active, onClick, children, end }: { icon?: ReactNode; active?: boolean; onClick?: () => void; children: ReactNode; end?: ReactNode }) {
  return <button type="button" className={cx("side-row", active && "on")} aria-current={active || undefined} onClick={onClick}>{icon}<span className="truncate">{children}</span>{end !== undefined && <em>{end}</em>}</button>;
}

/**
 * Window layout. On a wide window: translucent sidebar plus a toolbar that drags the window.
 * On a phone or narrow window: a navigation stack with a back button.
 */
export function AppShell({ sidebar, sideTitle, sideTools, sideWidth = 210, title, subtitle, tools, wideTools, detail = true, onBack, children, className }: {
  sidebar?: ReactNode; sideTitle?: string; sideTools?: ReactNode; sideWidth?: number; title: ReactNode; subtitle?: ReactNode; tools?: ReactNode;
  /** Tools need their own scrolling row when space is tight. */
  wideTools?: boolean; detail?: boolean; onBack?: () => void; children: ReactNode; className?: string;
}) {
  const { compact, mobile } = useWin();
  const main = !sidebar || !compact || detail;
  return (
    <div className={cx("shell", compact && "compact", className)}>
      {sidebar && (
        <aside className={cx("side", compact && main && "off")} style={compact ? undefined : { width: sideWidth }} inert={compact && main}>
          <div className="side-head" data-drag>{sideTools && <div className="tools">{sideTools}</div>}</div>
          {compact && sideTitle && <h1 className="big-title">{sideTitle}</h1>}
          <div className="side-body">{sidebar}</div>
        </aside>
      )}
      <main className={cx("main", !main && "off")} inert={!main}>
        <header className={cx("bar", (!sidebar || compact) && !mobile && "lights-pad")} data-drag>
          {compact && onBack && <button type="button" className="back" onClick={onBack}><ChevronLeft size={24} strokeWidth={2.4} /><span>{sideTitle ?? "Back"}</span></button>}
          <div className="bar-title"><strong className="truncate">{title}</strong>{subtitle && <small className="truncate">{subtitle}</small>}</div>
          {tools && !(wideTools && compact) && <div className="tools">{tools}</div>}
        </header>
        {tools && wideTools && compact && <div className="tools tools-row">{tools}</div>}
        <div className="content">{children}</div>
      </main>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return <div className="empty">{icon}<h2>{title}</h2>{children}</div>;
}
export const Spinner = ({ label = "Loading" }: { label?: string }) => <div className="empty" role="status"><span className="spin" /><span className="sr-only">{label}</span></div>;

/** Start screen shared by the document apps. */
export function StartScreen({ kinds, onOpen, onNew, newLabel, heading }: { kinds: Kind[]; onOpen: (p: string) => void; onNew?: () => void; newLabel?: string; heading: string }) {
  const nodes = useFs((s) => s.nodes);
  const files = Object.values(nodes).filter((n) => visible(n) && kinds.includes(kindOf(n))).sort((a, b) => b.mtime - a.mtime).slice(0, 24);
  return (
    <div className="start">
      <h2>{heading}</h2>
      <div className="start-grid">
        {onNew && <button type="button" onClick={onNew}><span className="blank">+</span><b>{newLabel}</b></button>}
        {files.map((f) => <button type="button" key={f.path} onClick={() => onOpen(f.path)}><FileIcon node={f} size={72} /><b className="truncate">{baseName(f.path)}</b><small>{fmtDate(f.mtime)}</small></button>)}
      </div>
      {!files.length && !onNew && <p className="muted"><FolderOpen size={16} className="inline mr-1" />Nothing to open yet. Upload a file in Files first.</p>}
    </div>
  );
}

/** Small modal inside a window. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLElement>("input,textarea,button")?.focus(); }, []);
  return (
    <div className="sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="sheet" role="dialog" aria-label={title} ref={ref}><h3>{title}</h3>{children}</div>
    </div>
  );
}
/** Long-press for touch, right-click for mouse. */
export function useLongPress(fn: (e: { clientX: number; clientY: number }) => void) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), fired = useRef(false), at = useRef([0, 0]);
  const stop = () => clearTimeout(t.current);
  return {
    onTouchStart: (e: React.TouchEvent) => { const { clientX, clientY } = e.touches[0]; at.current = [clientX, clientY]; fired.current = false; t.current = setTimeout(() => { fired.current = true; fn({ clientX, clientY }); }, 480); },
    onTouchMove: (e: React.TouchEvent) => { if (Math.hypot(e.touches[0].clientX - at.current[0], e.touches[0].clientY - at.current[1]) > 8) stop(); },
    onTouchEnd: (e: React.TouchEvent) => { stop(); if (fired.current) e.preventDefault(); },
    onTouchCancel: stop,
  };
}
