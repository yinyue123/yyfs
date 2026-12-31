"use client";
import { ArrowLeft, ArrowRight, Clock, Clapperboard, Download, Ellipsis, FileText, FolderCode, FolderPlus, HardDrive, Image as Img, LayoutGrid, List, Trash2, Upload, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { baseName, chooseUpload, dirName, download, duplicate, emptyTrash, ext, fmtDate, fmtSize, importFiles, join, kindOf, KIND_LABEL, listDir, mkdir, move, PROTECTED, removeForever, restore, trash, TRASH, uniquePath, useFileUrl, useNear, useFs, visible, type FNode } from "@/lib/fs";
import { openPath } from "@/lib/open";
import { showMenu, toast, usePool, useWin, useWM, type MenuItem } from "@/lib/store";
import { FileIcon } from "@/components/icons";
import { AppShell, Btn, cx, Empty, Row, SearchField, Segmented, Sheet, TB, useLongPress } from "@/components/ui";

const PLACES = [["/", "All Files", HardDrive], ["recents", "Recents", Clock], ["/Documents", "Documents", FileText], ["/Photos", "Photos", Img], ["/Movies", "Movies", Clapperboard], ["/Family", "Family", Users], ["/Downloads", "Downloads", Download], ["/Projects", "Projects", FolderCode], [TRASH, "Trash", Trash2]] as const;
const labelOf = (p: string) => PLACES.find((x) => x[0] === p)?.[1] ?? baseName(p);
const say = (err: string | null) => { if (err) toast(err); };

function Item({ n, grid, selected, renaming, onSelect, onOpen, onMenu, onRename, touch, showDir, dropOk }: { n: FNode; grid: boolean; selected: boolean; renaming: boolean; onSelect: (add: boolean) => void; onOpen: () => void; onMenu: (e: { clientX: number; clientY: number }) => void; onRename: (v: string | null) => void; touch: boolean; showDir: boolean; dropOk: boolean }) {
  const box = useRef<HTMLDivElement>(null), near = useNear(box), url = useFileUrl(near && kindOf(n) === "image" ? n.path : null, 400), press = useLongPress(onMenu), [over, setOver] = useState(false), done = useRef(false);
  const name = baseName(n.path), kids = useFs((s) => (n.dir ? listDir(s.nodes, n.path).length : 0));
  const label = renaming ? (
    <input className="rename" autoFocus defaultValue={name} aria-label="New name" onFocus={(e) => { done.current = false; const x = ext(name); e.target.setSelectionRange(0, name.length - (x && !n.dir ? x.length + 1 : 0)); }} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { done.current = true; onRename(null); } }} onBlur={(e) => !done.current && onRename(e.target.value)} />
  ) : <span className="fname">{name}</span>;
  return (
    <div ref={box} role="option" aria-selected={selected} aria-label={name} tabIndex={0} data-item className={cx(grid ? "f-tile" : "f-row", selected && "on", over && "over")} draggable={!renaming && !touch}
      onClick={(e) => (touch ? onOpen() : onSelect(e.metaKey || e.ctrlKey || e.shiftKey))} onDoubleClick={() => !touch && !renaming && onOpen()} onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(); }} onFocus={(e) => e.target === e.currentTarget && e.target.matches(":focus-visible") && !selected && onSelect(false)}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onMenu(e); }} {...press}
      onDragStart={(e) => { if (!selected) onSelect(false); e.dataTransfer.setData("yyfs/path", n.path); }}
      onDragOver={(e) => { if (n.dir && dropOk) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (!n.dir) return; e.preventDefault(); e.stopPropagation(); setOver(false); if (e.dataTransfer.files.length) return void importFiles(e.dataTransfer.files, n.path); useWM.getState().wins.length && window.dispatchEvent(new CustomEvent("yyfs-drop", { detail: { to: n.path, from: e.dataTransfer.getData("yyfs/path") } })); }}>
      <FileIcon node={n} size={grid ? 68 : 30} thumb={url} />
      {grid ? <>{label}<small>{n.dir ? `${kids} ${kids === 1 ? "item" : "items"}` : fmtSize(n.size)}</small></> : (
        <><span className="f-main">{label}<small>{showDir ? dirName(n.path).slice(1) || "All Files" : `${fmtDate(n.mtime)}${n.dir ? "" : ", " + fmtSize(n.size)}`}</small></span><span className="f-col">{fmtDate(n.mtime)}</span><span className="f-col">{n.dir ? "" : fmtSize(n.size)}</span><span className="f-col">{KIND_LABEL[kindOf(n)]}</span></>
      )}
    </div>
  );
}

export default function Files() {
  const POOL = usePool();
  const { args, setTitle, compact, mobile, id } = useWin();
  const nodes = useFs((s) => s.nodes);
  const [hist, setHist] = useState<{ list: string[]; i: number }>({ list: [args.path ?? "/"], i: 0 });
  const [detail, setDetail] = useState(true), [grid, setGrid] = useState(true), [q, setQ] = useState(""), [sel, setSel] = useState<string[]>([]), [renaming, setRenaming] = useState<string | null>(null), [info, setInfo] = useState<string | null>(null), [confirm, setConfirm] = useState<string[] | null>(null);
  let cwd = hist.list[hist.i];
  if (cwd !== "recents" && cwd !== "/" && !nodes[cwd]) cwd = "/";
  const real = cwd !== "recents", inTrash = cwd === TRASH || cwd.startsWith(TRASH + "/"), dir = real ? cwd : "/Documents";
  const go = (p: string) => { if (p !== "/" && p !== "recents" && !nodes[p]) return void toast(`“${labelOf(p)}” is missing on the NAS.`); if (p !== cwd) setHist((h) => ({ list: [...h.list.slice(0, h.i + 1), p], i: h.i + 1 })); setSel([]); setQ(""); setDetail(true); };
  const step = (d: number) => { setHist((h) => ({ ...h, i: Math.max(0, Math.min(h.list.length - 1, h.i + d)) })); setSel([]); };
  useEffect(() => { if (args.path) go(args.path); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [args]);
  useEffect(() => setTitle(labelOf(cwd)), [cwd, setTitle]);

  const items = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t) return Object.values(nodes).filter((n) => (inTrash ? n.path.startsWith(TRASH + "/") : visible(n)) && baseName(n.path).toLowerCase().includes(t));
    if (!real) return Object.values(nodes).filter((n) => visible(n) && !n.dir).sort((a, b) => b.mtime - a.mtime).slice(0, 30);
    return listDir(nodes, cwd).filter((n) => inTrash || visible(n));
  }, [nodes, cwd, q, real, inTrash]);

  const open = (n: FNode) => (inTrash ? toast("Put this item back before opening it.") : n.dir ? go(n.path) : openPath(n.path));
  const del = (ps: string[]) => { if (inTrash) return setConfirm(ps); ps.forEach((p) => say(trash(p))); setSel([]); };
  const newFolder = () => { const p = uniquePath(dir, "New Folder"); mkdir(p); setSel([p]); setRenaming(p); };
  const newText = async () => { const { writeFile } = await import("@/lib/fs"); const p = uniquePath(dir, "Untitled.txt"); await writeFile(p, ""); setSel([p]); setRenaming(p); };
  const upload = async () => { const r = await chooseUpload(dir); if (r.length) { setSel(r); toast(`${r.length} ${r.length === 1 ? "file" : "files"} added to ${labelOf(dir)}`); } };
  const rename = (p: string, v: string | null) => { setRenaming(null); const name = v?.trim(); if (!name || name === baseName(p)) return; if (name.includes("/") || name.startsWith(".")) return toast("A name can’t contain “/” or start with a dot."); const to = join(dirName(p), name), err = move(p, to); say(err); if (!err) setSel([to]); };
  useEffect(() => {
    const f = (e: Event) => { const { to, from } = (e as CustomEvent<{ to: string; from: string }>).detail; if (useWM.getState().focused !== id) return; const all = sel.includes(from) ? sel : [from]; all.filter((p) => p && p !== to).forEach((p) => say(move(p, uniquePath(to, baseName(p))))); setSel([]); };
    window.addEventListener("yyfs-drop", f); return () => window.removeEventListener("yyfs-drop", f);
  }, [sel, id]);
  const menuFor = (n: FNode): MenuItem[] => {
    const many = sel.includes(n.path) && sel.length > 1 ? sel : [n.path], locked = PROTECTED.includes(n.path);
    if (inTrash) return [{ label: "Put Back", onClick: () => { many.forEach((p) => say(restore(p))); setSel([]); } }, { label: "Delete Permanently…", danger: true, onClick: () => setConfirm(many) }];
    return [{ label: "Open", onClick: () => open(n) }, ...(n.dir ? [{ label: "Open in New Window", onClick: () => useWM.getState().open("files", { path: n.path }, true) }] : [{ label: "Edit as Text", disabled: !["text", "code"].includes(kindOf(n)), onClick: () => useWM.getState().open("text", { path: n.path }) }]), "-",
      { label: "Get Info", onClick: () => setInfo(n.path) }, { label: "Rename", disabled: locked || many.length > 1, onClick: () => { setSel([n.path]); setRenaming(n.path); } },
      ...(n.dir ? [] : [{ label: "Duplicate", onClick: () => many.forEach((p) => void duplicate(p)) }, { label: "Download", onClick: () => many.forEach((p) => void download(p)) }] as MenuItem[]), "-", { label: "Move to Trash", danger: true, disabled: locked, onClick: () => del(many) }];
  };
  const bgMenu: MenuItem[] = inTrash ? [{ label: "Empty Trash", danger: true, disabled: !items.length, onClick: () => setConfirm(items.map((i) => i.path)) }] : [{ label: "New Folder", onClick: newFolder }, { label: "New Text File", onClick: () => void newText() }, { label: "Upload Files…", onClick: () => void upload() }, "-", { label: grid ? "View as List" : "View as Icons", onClick: () => setGrid(!grid) }];
  const inf = info ? nodes[info] : null;
  const up = cwd !== "/" && real && !PLACES.some((p) => p[0] === cwd) ? dirName(cwd) : null;

  return (
    <AppShell sideTitle={up ? labelOf(up) : "Files"} title={q ? "Search results" : labelOf(cwd)} detail={detail} onBack={() => (up ? go(up) : setDetail(false))}
      sidebar={<>{PLACES.filter(([p]) => p !== "/Family" || nodes[p]).map(([p, l, I]) => <Row key={p} icon={<I size={17} />} active={!compact && cwd === p} onClick={() => go(p)}>{l}</Row>)}
        <button type="button" className="side-sto" onClick={() => useWM.getState().open("settings", { section: "storage" })}><i className="meter"><i style={{ width: (POOL.used / (POOL.total || 1)) * 100 + "%" }} /></i><small>{fmtSize(POOL.total - POOL.used)} available</small></button></>}
      tools={<>
        {!compact && <><TB label="Back" disabled={hist.i === 0} onClick={() => step(-1)}><ArrowLeft size={18} /></TB><TB label="Forward" disabled={hist.i >= hist.list.length - 1} onClick={() => step(1)}><ArrowRight size={18} /></TB>
          <Segmented label="View" value={grid ? "g" : "l"} onChange={(v) => setGrid(v === "g")} options={[["g", <LayoutGrid key="g" size={15} />, "Icons"], ["l", <List key="l" size={15} />, "List"]]} /></>}
        {!inTrash ? <>{!compact && <TB label="New folder" onClick={newFolder}><FolderPlus size={18} /></TB>}<TB label="Upload" onClick={() => void upload()}><Upload size={18} /></TB></> : <Btn danger disabled={!items.length} onClick={() => setConfirm(listDir(nodes, TRASH).map((i) => i.path))}>Empty</Btn>}
        {compact && <TB label="More" onClick={(e) => showMenu(e, bgMenu)}><Ellipsis size={19} /></TB>}
        {!compact && <div className="w-40"><SearchField value={q} onChange={setQ} /></div>}
      </>}>
      {compact && <div className="px-4 pb-2"><SearchField value={q} onChange={setQ} placeholder="Search all files" /></div>}
      <div className={cx("f-view", grid ? "f-grid" : "f-list")} role="listbox" aria-label="Files" aria-multiselectable tabIndex={-1}
        onPointerDown={(e) => { if (!(e.target as HTMLElement).closest("[data-item]")) setSel([]); }} onContextMenu={(e) => showMenu(e, bgMenu)}
        onKeyDown={(e) => { if (renaming || !sel.length) return; if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) del(sel); if (e.key === "F2" && !inTrash) setRenaming(sel[0]); }}
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && !inTrash && e.preventDefault()} onDrop={(e) => { if (!e.dataTransfer.files.length || inTrash) return; e.preventDefault(); e.stopPropagation(); void importFiles(e.dataTransfer.files, dir).then(setSel); }}>
        {!grid && !compact && items.length > 0 && <div className="f-head"><span>Name</span><span>Modified</span><span>Size</span><span>Kind</span></div>}
        {items.map((n) => <Item key={n.id} n={n} grid={grid} touch={mobile} selected={sel.includes(n.path)} renaming={renaming === n.path} showDir={!!q || !real} dropOk={!inTrash} onOpen={() => open(n)} onRename={(v) => rename(n.path, v)}
          onSelect={(add) => setSel((s) => (add ? (s.includes(n.path) ? s.filter((x) => x !== n.path) : [...s, n.path]) : [n.path]))} onMenu={(e) => { if (!sel.includes(n.path)) setSel([n.path]); showMenu(e, menuFor(n)); }} />)}
        {!items.length && <Empty title={q ? `Nothing matches “${q}”` : inTrash ? "Trash is empty" : "This folder is empty"}>{!q && !inTrash && <><p>{mobile ? "Upload something to get started." : "Drop files here, or upload them."}</p><Btn primary onClick={() => void upload()}>Upload files</Btn></>}</Empty>}
      </div>
      {!compact && <footer className="f-foot">{sel.length ? `${sel.length} of ${items.length} selected` : `${items.length} ${items.length === 1 ? "item" : "items"}`}</footer>}
      {inf && <Sheet title={baseName(inf.path)} onClose={() => setInfo(null)}><dl className="kv"><dt>Kind</dt><dd>{KIND_LABEL[kindOf(inf)]}</dd>{!inf.dir && <><dt>Size</dt><dd>{fmtSize(inf.size)}</dd></>}<dt>Where</dt><dd>{dirName(inf.path)}</dd><dt>Modified</dt><dd>{new Date(inf.mtime).toLocaleString()}</dd></dl><div className="sheet-acts"><Btn primary onClick={() => setInfo(null)}>Done</Btn></div></Sheet>}
      {confirm && <Sheet title={confirm.length === 1 ? `Delete “${baseName(confirm[0])}” permanently?` : `Delete ${confirm.length} items permanently?`} onClose={() => setConfirm(null)}><p>This can’t be undone.</p><div className="sheet-acts"><Btn onClick={() => setConfirm(null)}>Cancel</Btn><Btn danger onClick={() => { if (confirm.length === listDir(nodes, TRASH).length) emptyTrash(); else confirm.forEach(removeForever); setConfirm(null); setSel([]); }}>Delete</Btn></div></Sheet>}
    </AppShell>
  );
}
