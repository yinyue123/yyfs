// Generates every bundled wallpaper and sample file. Run: bun run samples
import fs from 'node:fs/promises';
import sharp from 'sharp';
import puppeteer from 'puppeteer-core';
import * as D from 'docx';
import ExcelJS from 'exceljs';
import PptxGenJS from 'pptxgenjs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const OUT = new URL('../public/', import.meta.url).pathname;
const rng = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);

function ridge(r, W, base, amp, rough = 0.5, n = 9) {
  let pts = [r() - 0.5, r() - 0.5], a = 1;
  for (let i = 0; i < n; i++) {
    const q = [];
    for (let j = 0; j < pts.length - 1; j++) q.push(pts[j], (pts[j] + pts[j + 1]) / 2 + (r() - 0.5) * a);
    q.push(pts.at(-1)); pts = q; a *= rough;
  }
  return pts.map((p, i) => [(i / (pts.length - 1)) * W, base - p * amp]);
}
const poly = (p, W, H) => `M0 ${H} ` + p.map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') + ` L${W} ${H} Z`;
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
const grad = (id, stops, extra = 'x1="0" y1="0" x2="0" y2="1"') => `<linearGradient id="${id}" ${extra}>${stops.map((c, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;

function scene({ kind, seed, sky, far, near, sun, W, H }) {
  const r = rng(seed); let d = grad('sky', sky), b = `<rect width="${W}" height="${H}" fill="url(#sky)"/>`;
  d += `<filter id="bl" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${W / 60}"/></filter><filter id="bs" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${W / 22}"/></filter>`;
  if (kind === 'aurora' || kind === 'city') for (let i = 0; i < 260; i++) b += `<circle cx="${r() * W}" cy="${r() * H * 0.65}" r="${r() * W / 1100 + 0.4}" fill="#fff" opacity="${(r() * 0.8).toFixed(2)}"/>`;
  if (sun) b += `<circle cx="${sun[0] * W}" cy="${sun[1] * H}" r="${W * 0.13}" fill="${sun[2]}" opacity=".55" filter="url(#bs)"/><circle cx="${sun[0] * W}" cy="${sun[1] * H}" r="${W * 0.035}" fill="${mix(sun[2], '#ffffff', 0.6)}"/>`;
  if (kind === 'aurora') for (let i = 0; i < 4; i++) {
    const y = H * (0.2 + i * 0.09), c = ['#4dffb0', '#38e0c8', '#7a7cff', '#c65cff'][i], p = ridge(r, W, y, H * 0.35, 0.42, 5);
    d += grad('au' + i, [c, c + '00']);
    b += `<path d="${'M' + p.map((q) => q.join(' ')).join(' L') + ' L' + [...p].reverse().map(([x, yy]) => `${x} ${yy + H * 0.34}`).join(' L')} Z" fill="url(#au${i})" opacity=".5" filter="url(#bl)"/>`;
  }
  if (kind !== 'aurora' && kind !== 'city') for (let i = 0; i < 7; i++) b += `<ellipse cx="${r() * W}" cy="${H * (0.1 + r() * 0.3)}" rx="${W * (0.08 + r() * 0.14)}" ry="${H * 0.014}" fill="#fff" opacity=".28" filter="url(#bl)"/>`;
  if (kind === 'ocean') {
    const hz = H * 0.52; d += grad('sea', [far, near]);
    b += `<path d="${poly(ridge(r, W, hz + H * .01, H * 0.12), W, hz)}" fill="${mix(sky.at(-1), near, 0.45)}"/><rect y="${hz}" width="${W}" height="${H - hz}" fill="url(#sea)"/>`;
    for (let i = 0; i < 420; i++) { const t = r() ** 1.7, y = hz + 3 + t * (H - hz), sx = (sun?.[0] ?? 0.5) * W; const near_ = r() < 0.45; const x = near_ ? sx + (r() - 0.5) * W * (0.07 + t * 0.3) : r() * W; b += `<ellipse cx="${x}" cy="${y}" rx="${(6 + t * 70) * W / 1600}" ry="${(0.7 + t * 2.6) * W / 1600}" fill="${near_ ? sun?.[2] ?? '#fff' : r() < .5 ? '#fff' : near}" opacity="${near_ ? 0.5 : 0.16}"/>`; }
  } else if (kind === 'city') {
    for (let l = 0; l < 3; l++) { let x = -20; const c = mix(far, near, l / 2); while (x < W) { const w = W * (0.03 + r() * 0.05), h = H * (0.2 + r() * 0.36) * (1 - l * 0.22), y = H * 0.86 - h; b += `<rect x="${x}" y="${y}" width="${w}" height="${H}" fill="${c}"/>`; const s = W / 170; for (let i = s; i < w - s; i += s * 1.6) for (let j = s; j < h; j += s * 2) if (r() < 0.36) b += `<rect x="${x + i}" y="${y + j}" width="${s * 0.75}" height="${s}" fill="${r() < 0.7 ? '#ffd48a' : '#a9d6ff'}" opacity="${0.35 + l * 0.25}"/>`; x += w + r() * W * 0.008; } }
    d += grad('w', [mix(near, '#ff9a5c', .25), near]); b += `<rect y="${H * 0.86}" width="${W}" height="${H * 0.14}" fill="url(#w)"/>`;
  } else {
    const L = kind === 'dunes' ? 5 : 7;
    for (let l = 0; l < L; l++) {
      const t = l / (L - 1), c = mix(far, near, t), base = H * (kind === 'dunes' ? 0.52 + t * 0.42 : 0.46 + t * 0.44);
      const p = ridge(r, W, base, H * (kind === 'dunes' ? 0.2 : 0.34 - t * 0.14), kind === 'dunes' ? 0.3 : 0.52, kind === 'dunes' ? 7 : 9);
      d += grad('m' + l, [mix(c, sun?.[2] ?? '#ffffff', kind === 'dunes' ? 0.34 : 0.14), c, mix(c, sky.at(-1), 0.25)]);
      b += `<path d="${poly(p, W, H)}" fill="url(#m${l})"/>`;
      if (kind === 'forest' && l > 2) for (let i = 0; i < 90; i++) { const q = p[Math.floor(r() * p.length)], h = H * (0.03 + t * 0.12) * (0.6 + r() * 0.7), w = h * 0.3; for (let k = 0; k < 4; k++) b += `<path d="M${q[0]} ${q[1] - h + k * h * 0.2} l${w * (0.3 + k * 0.2)} ${h * 0.38} h${-w * 2 * (0.3 + k * 0.2)} Z" fill="${mix(c, '#000000', 0.12 + r() * .1)}"/>`; }
      if (kind === 'lake' && l === 4) break;
    }
    if (kind === 'lake') { const y = H * 0.74; d += grad('lk', [mix(sky.at(-1), far, .35), near]); b += `<rect y="${y}" width="${W}" height="${H}" fill="url(#lk)"/>`; for (let i = 0; i < 160; i++) b += `<ellipse cx="${r() * W}" cy="${y + r() ** 1.5 * H * 0.26}" rx="${W * (0.01 + r() * 0.05)}" ry="${H * 0.0012}" fill="#fff" opacity=".2"/>`; }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs>${d}</defs>${b}</svg>`;
}

// Flowing ribbon wallpaper.
function ribbons(cols, bg, seed) {
  const W = 2560, H = 1600, r = rng(seed); let d = grad('bg', bg, 'x1="0" y1="0" x2="1" y2="1"') + '<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="46"/></filter>', b = `<rect width="${W}" height="${H}" fill="url(#bg)"/>`;
  cols.forEach((c, i) => {
    const y = H * (0.2 + i * 0.13), a = 260 + r() * 260, s = r() * 300, path = `M-100 ${y + s} C ${W * 0.28} ${y - a}, ${W * 0.42} ${y + a * 1.3}, ${W * 0.66} ${y + a * 0.15} S ${W * 0.95} ${y - a * 1.1}, ${W + 100} ${y - a * 0.3} L${W + 100} ${H + 100} L-100 ${H + 100} Z`;
    d += grad('r' + i, [mix(c, '#ffffff', 0.32), c, mix(c, bg[1], 0.55)], 'x1="0" y1="0" x2=".7" y2="1"');
    b += `<path d="${path}" fill="#000" opacity=".28" filter="url(#s)"/><path d="${path}" fill="url(#r${i})"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs>${d}</defs>${b}</svg>`;
}
const jpg = (svg, path, q = 86) => sharp(Buffer.from(svg), { unlimited: true }).jpeg({ quality: q, mozjpeg: true }).toFile(OUT + path);

const S = {
  dusk: { kind: 'mountains', sky: ['#28386f', '#8d6fb0', '#f2a38f', '#ffd9a8'], far: '#a383a8', near: '#1d1f3d', sun: [0.68, 0.4, '#ffc58a'] },
  alpine: { kind: 'lake', sky: ['#3f8fd8', '#9fd0f2', '#eaf6fb'], far: '#8fb0c9', near: '#123a52', sun: null },
  dunes: { kind: 'dunes', sky: ['#4a86b8', '#f0c9a0', '#ffe5c2'], far: '#e0a06a', near: '#7a3f26', sun: [0.25, 0.3, '#fff0c9'] },
  aurora: { kind: 'aurora', sky: ['#050b24', '#0b2140', '#17465a'], far: '#143548', near: '#04090f' },
  forest: { kind: 'forest', sky: ['#a9c8c9', '#dbe7dc', '#f5f0dc'], far: '#a4bdb2', near: '#14302a', sun: [0.5, 0.25, '#fff7d8'] },
  ocean: { kind: 'ocean', sky: ['#2f3f87', '#e0718a', '#ffc27a'], far: '#d98a86', near: '#1d2c5e', sun: [0.45, 0.42, '#ffdf9a'] },
  bay: { kind: 'ocean', sky: ['#2a8ad4', '#8fd0f0', '#e2f5fa'], far: '#54c3cf', near: '#0b5d8f', sun: [0.75, 0.14, '#ffffff'] },
  city: { kind: 'city', sky: ['#0d1238', '#4a2f72', '#e5735f'], far: '#3b2d62', near: '#0c0e24' },
};
const photos = [['Alpine Lake', 'alpine', 11], ['Golden Hour', 'dusk', 5], ['Dune Sea', 'dunes', 21], ['Northern Lights', 'aurora', 8], ['Misty Pines', 'forest', 14], ['Sunset Swim', 'ocean', 3], ['Quiet Bay', 'bay', 17], ['Downtown', 'city', 29], ['Second Summit', 'dusk', 44], ['Cedar Ridge', 'forest', 53], ['Harbour Lights', 'city', 61], ['Still Water', 'alpine', 72], ['Desert Morning', 'dunes', 83], ['Night Camp', 'aurora', 95], ['Last Ferry', 'ocean', 106], ['Island Noon', 'bay', 118]];

async function images() {
  await jpg(ribbons(['#5b6cff', '#8a5cf6', '#e0569f', '#ff7a59', '#ffb15c'], ['#1c2a78', '#2b1650'], 7), 'wallpapers/tide.jpg', 90);
  await jpg(ribbons(['#0c5a73', '#0f7f8c', '#1aa79a', '#7ccf9a', '#e8dd8f'], ['#07263d', '#04121f'], 19), 'wallpapers/lagoon.jpg', 90);
  for (const [n, s, seed] of [['ridge', 'dusk', 33], ['aurora', 'aurora', 12], ['dunes', 'dunes', 9], ['pines', 'forest', 27]]) await jpg(scene({ ...S[s], seed, W: 2560, H: 1600 }), `wallpapers/${n}.jpg`);
  for (const [i, [n, s, seed]] of photos.entries()) { const [W, H] = i % 5 === 4 ? [1200, 1600] : [1600, 1067]; await jpg(scene({ ...S[s], seed, W, H }), `samples/photos/${n.toLowerCase().replace(/ /g, '-')}.jpg`, 82); }
}

async function movies() {
  const b = await puppeteer.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  const clips = [['tidal', ['#5b6cff', '#e0569f', '#ffb15c'], '#120b33'], ['aurora-timelapse', ['#4dffb0', '#38a0e0', '#a45cff'], '#041022'], ['ember', ['#ff5a36', '#ffb03a', '#c2185b'], '#1a0508']];
  for (const [name, cols, bg] of clips) {
    const p = await b.newPage();
    const b64 = await p.evaluate(async (cols, bg) => {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const x = c.getContext('2d');
      const type = ['video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: type, videoBitsPerSecond: 2500000 }), parts = [];
      rec.ondataavailable = (e) => parts.push(e.data); const done = new Promise((r) => (rec.onstop = r)); rec.start(); const t0 = performance.now();
      await new Promise((res) => { const id = setInterval(() => { const t = (performance.now() - t0) / 1000; x.globalCompositeOperation = 'source-over'; x.fillStyle = bg; x.fillRect(0, 0, 1280, 720); x.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 9; i++) { const g = x.createLinearGradient(0, 100, 0, 720); g.addColorStop(0, cols[i % 3] + '88'); g.addColorStop(1, cols[i % 3] + '00'); x.fillStyle = g; x.beginPath(); x.moveTo(0, 720); for (let k = 0; k <= 1280; k += 16) x.lineTo(k, 330 + i * 16 + Math.sin(k / (170 + i * 26) + t * (0.5 + i * 0.09) + i) * 100 + Math.sin(k / 90 - t * 0.7 + i * 2) * 22); x.lineTo(1280, 720); x.fill(); }
        if (t > 14) { clearInterval(id); res(); } }, 33); });
      rec.stop(); await done; const u = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return type.slice(6, type.includes(';') ? type.indexOf(';') : undefined) + '|' + btoa(s);
    }, cols, bg);
    const [ext, data] = b64.split('|'); await fs.writeFile(`${OUT}samples/movies/${name}.${ext}`, Buffer.from(data, 'base64')); console.log(name, ext); await p.close();
  }
  await b.close();
}

async function docs() {
  const o = OUT + 'samples/docs/';
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } = D;
  const p = (t) => new Paragraph({ spacing: { after: 160 }, children: [new TextRun(t)] }), h = (t, l = HeadingLevel.HEADING_1) => new Paragraph({ text: t, heading: l, spacing: { before: 240, after: 120 } }), li = (t) => new Paragraph({ text: t, bullet: { level: 0 } });
  const row = (cs, bold) => new TableRow({ children: cs.map((c) => new TableCell({ width: { size: 3000, type: WidthType.DXA }, margins: { top: 80, bottom: 80, left: 120, right: 120 }, children: [new Paragraph({ children: [new TextRun({ text: c, bold })] })] })) });
  const mk = (children) => new Document({ styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } }, sections: [{ children }] });
  await fs.writeFile(o + 'home-server-guide.docx', await Packer.toBuffer(mk([h('Home Server Guide', HeadingLevel.TITLE), p('A sample document. Everything here is editable, and changes are saved back to the file as you type.'), h('Getting started'), p('The server keeps family photos, films and documents in one place, so every device in the house can reach them.'), li('Open Files to browse what is stored'), li('Drop files onto a window to upload them'), li('Resize the browser to a phone width to see the phone layout'), h('Shared folders'), new Table({ width: { size: 9000, type: WidthType.DXA }, columnWidths: [3000, 3000, 3000], rows: [row(['Folder', 'Purpose', 'Access'], true), row(['Documents', 'Letters and forms', 'Everyone']), row(['Photos', 'Camera backups', 'Everyone']), row(['Projects', 'Code and drafts', 'Admin'])] }), h('Backups'), p('Keep three copies of anything important, on two kinds of media, with one of them somewhere else.')])));
  await fs.writeFile(o + 'blank.docx', await Packer.toBuffer(mk([new Paragraph('')])));
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Budget'); ws.columns = [{ width: 24 }, { width: 13 }, { width: 13 }, { width: 13 }, { width: 14 }];
  ws.addRow(['Item', 'January', 'February', 'March', 'Total']); [['Groceries', 420, 398, 441], ['Utilities', 186, 201, 174], ['Internet', 55, 55, 55], ['Transport', 120, 96, 133], ['Drives and parts', 0, 249, 0]].forEach((r, i) => ws.addRow([...r, { formula: `SUM(B${i + 2}:D${i + 2})`, result: r[1] + r[2] + r[3] }]));
  ws.addRow(['Total', ...['B', 'C', 'D', 'E'].map((c, i) => ({ formula: `SUM(${c}2:${c}6)`, result: [781, 999, 803, 2583][i] }))]);
  ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F8A5B' } }; }); ws.getRow(7).font = { bold: true }; for (let c = 2; c < 6; c++) ws.getColumn(c).numFmt = '#,##0'; ws.views = [{ state: 'frozen', ySplit: 1, showRowColHeaders: true, showGridLines: true }];
  await wb.xlsx.writeFile(o + 'household-budget.xlsx'); const w2 = new ExcelJS.Workbook(); w2.addWorksheet('Sheet1', { views: [{ showRowColHeaders: true, showGridLines: true }] }); await w2.xlsx.writeFile(o + 'blank.xlsx');
  const px = new PptxGenJS(); px.layout = 'LAYOUT_WIDE'; const F = 'Arial'; let s = px.addSlide(); s.background = { color: '14213D' }; s.addText('Family Archive', { x: 0.8, y: 2.5, w: 11, h: 1.1, fontSize: 54, bold: true, color: 'FFFFFF', fontFace: F }); s.addText('Bringing twenty years of photos home', { x: 0.8, y: 3.7, w: 11, h: 0.6, fontSize: 24, color: 'FFC58A', fontFace: F });
  s = px.addSlide(); s.addText('What we are moving', { x: 0.8, y: 0.5, w: 11, h: 0.9, fontSize: 36, bold: true, color: '14213D', fontFace: F }); s.addText(['Phone camera rolls', 'Old laptop backups', 'Scanned prints', 'Home videos'].map((t) => ({ text: t, options: { bullet: true, breakLine: true } })), { x: 0.8, y: 1.7, w: 5.4, h: 3.6, fontSize: 24, color: '333333', fontFace: F, valign: 'top' }); s.addImage({ path: OUT + 'samples/photos/golden-hour.jpg', x: 6.8, y: 1.7, w: 5.7, h: 3.8 });
  s = px.addSlide(); s.addText('Order of work', { x: 0.8, y: 0.5, w: 11, h: 0.9, fontSize: 36, bold: true, color: '14213D', fontFace: F }); ['Collect', 'Sort', 'Back up'].forEach((t, i) => { s.addShape('roundRect', { x: 0.8 + i * 4, y: 2.4, w: 3.6, h: 2, fill: { color: ['5B6CFF', 'E0569F', 'FF7A59'][i] }, rectRadius: 0.15 }); s.addText(t, { x: 0.8 + i * 4, y: 2.4, w: 3.6, h: 2, align: 'center', valign: 'middle', fontSize: 28, bold: true, color: 'FFFFFF', fontFace: F }); });
  await px.writeFile({ fileName: o + 'family-archive.pptx' }); const p2 = new PptxGenJS(); p2.layout = 'LAYOUT_WIDE'; s = p2.addSlide(); s.addText('Title', { x: 1, y: 2.6, w: 11.3, h: 1.2, fontSize: 48, align: 'center', fontFace: F }); s.addText('Subtitle', { x: 1, y: 3.9, w: 11.3, h: 0.7, fontSize: 24, align: 'center', color: '777777', fontFace: F }); await p2.writeFile({ fileName: o + 'blank.pptx' });
  const pdf = await PDFDocument.create(), f = await pdf.embedFont(StandardFonts.Helvetica), fb = await pdf.embedFont(StandardFonts.HelveticaBold), img = await pdf.embedJpg(await fs.readFile(OUT + 'samples/photos/alpine-lake.jpg'));
  const pages = [['Lakeside Weekend', ['A sample PDF with a few pages, so you can try', 'scrolling, zooming and jumping between thumbnails.']], ['Packing list', ['- Warm layers and a rain jacket', '- Head torch and spare batteries', '- Water filter', '- Camera, with an empty card']], ['Route', ['Day one: car park to the north shore, 9 km.', 'Day two: over the saddle and down, 12 km.', 'Allow extra time if the stream is high.']], ['Contacts', ['Leave the plan with someone at home', 'and agree a time to check in.']]];
  pages.forEach(([t, ls], i) => { const g = pdf.addPage([595, 842]); let y = 740; if (!i) { g.drawImage(img, { x: 0, y: 462, width: 595, height: 397 }); y = 390; } g.drawText(t, { x: 56, y, size: 32, font: fb, color: rgb(0.08, 0.13, 0.24) }); ls.forEach((l, k) => g.drawText(l, { x: 56, y: y - 46 - k * 24, size: 15, font: f, color: rgb(0.25, 0.27, 0.32) })); g.drawText(String(i + 1), { x: 292, y: 36, size: 11, font: f, color: rgb(0.5, 0.5, 0.5) }); });
  await fs.writeFile(o + 'lakeside-weekend.pdf', await pdf.save());
}
const only = process.argv[2];
for (const [n, f] of Object.entries({ images, docs, movies })) if (!only || only === n) await f();
