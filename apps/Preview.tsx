"use client";
import { ChevronDown, ChevronUp, Download, FolderOpen, Minus, PanelLeft, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/TextLayer.css";
import "react-pdf/dist/Page/AnnotationLayer.css";
import { baseName, download, kindOf, useFileUrl, useFs } from "@/lib/fs";
import { pickFile, useWin } from "@/lib/store";
import { AppShell, cx, Empty, Spinner, StartScreen, TB } from "@/components/ui";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

/** Renders its children only near the viewport, so long PDFs stay light. */
function Lazy({ root, h, w, children, page, onSeen }: { root: React.RefObject<HTMLElement | null>; h: number; w: number; page: number; children: React.ReactNode; onSeen?: (p: number) => void }) {
  const ref = useRef<HTMLDivElement>(null), [near, setNear] = useState(false), seen = useRef(onSeen); seen.current = onSeen;
  useEffect(() => {
    const a = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: root.current, rootMargin: "600px" }), b = new IntersectionObserver(([e]) => e.isIntersecting && seen.current?.(page), { root: root.current, rootMargin: "-45% 0px -45% 0px" });
    a.observe(ref.current!); b.observe(ref.current!); return () => { a.disconnect(); b.disconnect(); };
  }, [root, page]);
  return <div ref={ref} data-page={page} className="pdf-page" style={{ minHeight: h, width: w }}>{near && children}</div>;
}
export default function Preview() {
  const { args, setArgs, setTitle, compact } = useWin(), path = args.path, node = useFs((s) => (path ? s.nodes[path] : undefined)), pdf = !!node && kindOf(node) === "pdf", url = useFileUrl(path, pdf ? undefined : 2048);
  const [pages, setPages] = useState(0), [ratio, setRatio] = useState(1.414), [zoom, setZoom] = useState(1), [cur, setCur] = useState(1), [side, setSide] = useState(true), [w, setW] = useState(600);
  const scroll = useRef<HTMLDivElement>(null), thumbs = useRef<HTMLDivElement>(null);
  useEffect(() => { setTitle(path ? baseName(path) : "Preview"); setPages(0); setCur(1); setZoom(1); }, [path, setTitle]);
  useEffect(() => { const el = scroll.current; if (!el) return; const ro = new ResizeObserver(() => el.clientWidth && setW(el.clientWidth)); ro.observe(el); return () => ro.disconnect(); }, [pdf, url, pages]);
  const width = Math.max(120, Math.min(w - (compact ? 20 : 56), 820) * zoom), file = useMemo(() => url, [url]);
  const go = (p: number) => scroll.current?.querySelector(`[data-page="${p}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  const open = async () => { const p = await pickFile("Open a PDF or image", ["pdf", "jpg", "jpeg", "png", "gif", "webp", "svg", "avif"]); if (p) setArgs({ path: p }); };
  const z = (f: number) => setZoom((s) => Math.min(4, Math.max(0.4, s * f)));
  return (
    <AppShell className="preview" title={path ? baseName(path) : "Preview"} subtitle={pdf && pages ? `Page ${cur} of ${pages}` : undefined} tools={<>
      {pdf && !compact && <TB label="Page thumbnails" active={side} onClick={() => setSide(!side)}><PanelLeft size={18} /></TB>}
      {pdf && !compact && <><TB label="Previous page" disabled={cur <= 1} onClick={() => go(cur - 1)}><ChevronUp size={18} /></TB><TB label="Next page" disabled={cur >= pages} onClick={() => go(cur + 1)}><ChevronDown size={18} /></TB></>}
      {node && <><TB label="Zoom out" onClick={() => z(1 / 1.2)}><Minus size={18} /></TB>{!compact && <button type="button" className="tb zoom" onClick={() => setZoom(1)} aria-label="Reset zoom">{Math.round(zoom * 100)}%</button>}<TB label="Zoom in" onClick={() => z(1.2)}><Plus size={18} /></TB>{!compact && <TB label="Download" onClick={() => void download(node.path)}><Download size={18} /></TB>}</>}
      <TB label="Open file" onClick={() => void open()}><FolderOpen size={18} /></TB></>}>
      {!node ? <StartScreen heading="Open a PDF or image" kinds={["pdf", "image"]} onOpen={(p) => setArgs({ path: p })} /> : !url ? <Spinner /> : pdf ? (
        <Document suspense={false} key={node.id} file={file} className="pdf" onLoadSuccess={async (d) => { setPages(d.numPages); const p = await d.getPage(1), v = p.getViewport({ scale: 1 }); setRatio(v.height / v.width); }} loading={<Spinner label="Opening PDF" />} error={<Empty title="This PDF couldn’t be opened"><p>The file may be damaged or protected with a password.</p></Empty>}>
          {side && !compact && <div className="pdf-thumbs" ref={thumbs}>{Array.from({ length: pages }, (_, i) => <button type="button" key={i} className={cx(cur === i + 1 && "on")} aria-label={`Page ${i + 1}`} onClick={() => go(i + 1)}><Lazy root={thumbs} page={i + 1} h={104 * ratio} w={104}><Page suspense={false} pageNumber={i + 1} width={104} renderTextLayer={false} renderAnnotationLayer={false} loading="" /></Lazy><span>{i + 1}</span></button>)}</div>}
          <div className="pdf-scroll" ref={scroll}>{Array.from({ length: pages }, (_, i) => <Lazy key={i} root={scroll} page={i + 1} h={width * ratio} w={width} onSeen={setCur}><Page suspense={false} pageNumber={i + 1} width={width} loading="" /></Lazy>)}</div>
        </Document>
        // eslint-disable-next-line @next/next/no-img-element
      ) : <div className="pdf-scroll img" ref={scroll}><img src={url} alt={baseName(node.path)} style={{ width: zoom === 1 ? undefined : zoom * 92 + "%", maxWidth: zoom === 1 ? "100%" : "none", maxHeight: zoom === 1 ? "100%" : "none" }} /></div>}
    </AppShell>
  );
}
