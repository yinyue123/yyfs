// Notes are text files in Documents/Notes, the same ones the phone app shows: one line of the file is one line of the note, with Markdown marks.
import { listDir, mkdir, uniquePath, useFs, writeFile } from "./fs";
import { isRemote } from "./nas";

export const NOTES = "/Documents/Notes";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(s: string): string {
  const m = /`([^`]+)`|\*\*(?=\S)(.+?\S|\S)\*\*(?!\*)|~~(?=\S)(.+?)~~|<u>(.+?)<\/u>|\*(?=[^\s*])([^*]*[^\s*]|[^\s*])\*(?!\*)|\[([^\]]+)\]\(((?:https?:|mailto:)[^)\s]+)\)/.exec(s);
  if (!m) return esc(s);
  const [all, code, b, del, u, i, label, url] = m;
  const x = code ? `<code>${esc(code)}</code>` : b ? `<strong>${inline(b)}</strong>` : del ? `<s>${inline(del)}</s>` : u ? `<u>${inline(u)}</u>` : i ? `<em>${inline(i)}</em>` : `<a href="${esc(url)}">${inline(label)}</a>`;
  return esc(s.slice(0, m.index)) + x + inline(s.slice(m.index + all.length));
}

const LIST = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
export function toHtml(text: string): string {
  const L = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n"), out: string[] = [];
  const list = (i: number, depth: number): [string, number] => {
    const type = (m: RegExpExecArray) => (m[3] ? "ol" : m[4] ? "task" : "ul"), first = LIST.exec(L[i])!, t = type(first), items: string[] = [];
    while (i < L.length) {
      const m = LIST.exec(L[i]);
      if (!m || m[1].length < depth) break;
      if (m[1].length > depth && items.length) { const [h, n] = list(i, m[1].length); items[items.length - 1] += h; i = n; continue; }
      if (type(m) !== t) break;
      items.push((t === "task" ? `<li data-type="taskItem" data-checked="${m[4] !== " "}">` : "<li>") + `<p>${inline(m[5])}</p>`); i++;
    }
    const tag = t === "ol" ? "ol" : "ul";
    return [`<${tag}${t === "task" ? ' data-type="taskList"' : t === "ol" && first[3] !== "1" ? ` start="${first[3]}"` : ""}>${items.map((x) => x + "</li>").join("")}</${tag}>`, i];
  };
  for (let i = 0; i < L.length;) {
    const l = L[i], h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (/^```/.test(l)) { let j = i + 1; while (j < L.length && !/^```\s*$/.test(L[j])) j++; if (j < L.length) { out.push(`<pre><code>${esc(L.slice(i + 1, j).join("\n"))}</code></pre>`); i = j + 1; continue; } }
    if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; }
    else if (/^(---|\*\*\*)$/.test(l)) { out.push("<hr>"); i++; }
    else if (/^>/.test(l)) { let q = ""; for (; i < L.length && /^>/.test(L[i]); i++) q += `<p>${inline(L[i].replace(/^>\s?/, ""))}</p>`; out.push(`<blockquote>${q}</blockquote>`); }
    else if (LIST.test(l)) { const [x, n] = list(i, LIST.exec(l)![1].length); out.push(x); i = n; }
    else { out.push(`<p>${inline(l)}</p>`); i++; }
  }
  return out.join("");
}

export function toText(html: string): string {
  const flat = (n: Node): string => {
    if (n.nodeType === 3) return n.textContent ?? "";
    const s = [...n.childNodes].map(flat).join(""), t = (n as Element).tagName;
    if (t === "BR") return "\n";
    if (!s) return s;
    const mark = (a: string, b = a) => s.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, x, y, z) => (y ? x + a + y + b + z : x + z)); // "**word **" would not be bold
    return t === "STRONG" || t === "B" ? mark("**") : t === "EM" || t === "I" ? mark("*") : t === "S" ? mark("~~") : t === "U" ? mark("<u>", "</u>") : t === "CODE" ? "`" + s + "`" : t === "A" ? (s === (n as HTMLAnchorElement).getAttribute("href") ? s : `[${s}](${(n as HTMLAnchorElement).getAttribute("href")})`) : s;
  };
  const block = (e: Element, pad: string): string[] => {
    const t = e.tagName, h = /^H([1-6])$/.exec(t), kids = [...e.children];
    if (h) return ["#".repeat(+h[1]) + " " + flat(e).replace(/\n/g, " ")];
    if (t === "HR") return ["---"];
    if (t === "PRE") return ["```", ...(e.textContent ?? "").split("\n"), "```"];
    if (t === "BLOCKQUOTE") return kids.flatMap((k) => block(k, "")).map((l) => "> " + l);
    if (t === "UL" || t === "OL") return kids.flatMap((li, i) => {
      const task = li.getAttribute("data-type") === "taskItem", box = task ? [...li.children].find((x) => x.tagName === "DIV") ?? li : li;
      const sign = t === "OL" ? `${(+(e.getAttribute("start") ?? 1) || 1) + i}. ` : task ? `- [${li.getAttribute("data-checked") === "true" ? "x" : " "}] ` : "- ";
      const parts = [...box.children].filter((x) => x.tagName !== "LABEL"), isList = (x: Element) => x.tagName === "UL" || x.tagName === "OL";
      return [pad + sign + parts.filter((x) => !isList(x)).map((x) => block(x, "").join(" ")).join(" ").replace(/\n/g, " "), ...parts.filter(isList).flatMap((x) => block(x, pad + "  "))];
    });
    return flat(e).split("\n");
  };
  const lines = [...new DOMParser().parseFromString(html, "text/html").body.children].flatMap((e) => block(e, ""));
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.length ? lines.join("\n") + "\n" : "";
}

/** The lines of a note without marks, for the list. */
export const plain = (text: string) => text.split("\n").map((l) => l.replace(/^\s*(#{1,6}\s+|>\s?|([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?)/, "").replace(/\*\*|~~|`|<\/?u>/g, "").trim()).filter((l) => l && l !== "---");

const two = (n: number) => String(n).padStart(2, "0");
export async function addNote(text = "", at = Date.now()) {
  const n = useFs.getState().nodes, d = new Date(at);
  if (!n[NOTES]) mkdir(NOTES);
  const p = uniquePath(NOTES, `Note ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.md`);
  await writeFile(p, text, at);
  return p;
}

type Old = { id: string; html: string; at: number };
let moving: Promise<void> | null = null;
/** Older versions kept notes in the browser. Each goes to the NAS once; the browser's copy stays where it was. */
export const moveOld = (samples: Old[]) => (moving ??= (async () => {
  let old: Old[] = [], done: string[] = [];
  try { old = JSON.parse(localStorage.getItem("yyfs-notes") ?? "null")?.state?.notes ?? []; done = JSON.parse(localStorage.getItem("yyfs-notes-moved") ?? "[]"); } catch { /* not readable: nothing to move */ }
  const todo = isRemote() ? old.filter((n) => !samples.some((s) => s.id === n.id && s.html === n.html)) : old.length || listDir(useFs.getState().nodes, NOTES).length ? old : samples;
  for (const n of todo) {
    if (done.includes(n.id)) continue;
    const text = toText(n.html);
    if (text) await addNote(text, n.at);
    done.push(n.id);
    localStorage.setItem("yyfs-notes-moved", JSON.stringify(done));
  }
})().catch((e) => { moving = null; throw e; }));
