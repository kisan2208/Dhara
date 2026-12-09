/**
 * Renders docs/*.md into a print-quality PDF.
 *
 *   node scripts/make_docs_pdf.mjs [input.md] [output.pdf]
 *
 * No npm dependencies. The pipeline is:
 *
 *   Markdown -> HTML (a small renderer for the subset the doc uses)
 *            -> headless Chrome, which runs Mermaid to turn the ```mermaid
 *               blocks into real SVG diagrams
 *            -> Page.printToPDF over the DevTools Protocol
 *
 * Chrome is driven over CDP rather than with --print-to-pdf because only the
 * protocol call accepts header and footer templates, which is what gives the
 * document running titles and page numbers. Node 22+ ships a global WebSocket,
 * so no client library is needed.
 *
 * Mermaid is loaded from docs/vendor/mermaid.min.js so a build never depends on
 * a CDN being reachable. Fetch it once with:
 *
 *   curl -sSL -o docs/vendor/mermaid.min.js \
 *     https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

const INPUT = resolve(ROOT, process.argv[2] ?? 'docs/dhara-technical-documentation.md');
const OUTPUT = resolve(ROOT, process.argv[3] ?? 'docs/Dhara-Technical-Documentation.pdf');

const META = {
  title: 'Dhara Green Credits',
  subtitle: 'Complete Technical Documentation',
  tagline: 'Plant trees, return packaging, earn real rewards.',
  summary:
    'How the system works end to end: the Flutter client, the single privileged ' +
    'Appwrite Function, the credit ledger, the anti-fraud pipeline, the custody ' +
    'chain, and every schema, threshold and formula that governs them.',
  version: 'App 1.0.0+1 · Appwrite project 6aa42571001d94653e55 · database "dhara"',
};

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

// ---------------------------------------------------------------------------
// Markdown -> HTML
// ---------------------------------------------------------------------------

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Inline formatting.
 *
 * Code spans are pulled out into placeholders before anything else runs, so an
 * asterisk or a bracket inside `code` is never read as emphasis or a link.
 */
function inline(src) {
  const spans = [];
  let text = src.replace(/`([^`]+)`/g, (_, code) => {
    spans.push(code);
    return `\u0000${spans.length - 1}\u0000`;
  });

  text = escapeHtml(text);
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  return text.replace(
    /\u0000(\d+)\u0000/g,
    (_, i) => `<code>${escapeHtml(spans[Number(i)])}</code>`,
  );
}

/** Splits a table row on unescaped pipes. */
function cells(row) {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const out = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      buf += '|';
      i++;
    } else if (ch === '|') {
      out.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  out.push(buf);
  return out.map((c) => c.trim());
}

const isTableRow = (l) => /^\s*\|/.test(l);
const isTableRule = (l) => /^\s*\|[\s:|-]+\|?\s*$/.test(l) && l.includes('-');

const slug = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);

function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const toc = [];
  const seen = new Map();
  let i = 0;
  let diagrams = 0;

  const uniqueId = (base) => {
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };

  while (i < lines.length) {
    const line = lines[i];

    // Explicit page break. Skipped when the next content is a part heading,
    // which already breaks the page itself — two breaks would leave a blank.
    if (/^<!--\s*pagebreak\s*-->$/.test(line.trim())) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === '') j++;
      if (!(j < lines.length && /^#\s/.test(lines[j]))) {
        html.push('<div class="pagebreak"></div>');
      }
      i++;
      continue;
    }

    // Any other HTML comment is dropped
    if (/^<!--/.test(line.trim())) {
      i++;
      continue;
    }

    // Fenced block
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence

      if (lang === 'mermaid') {
        diagrams++;
        html.push(
          `<figure class="diagram"><div class="mermaid">${escapeHtml(
            body.join('\n'),
          )}</div><figcaption>Figure ${diagrams}</figcaption></figure>`,
        );
      } else {
        html.push(
          `<pre class="code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${escapeHtml(
            body.join('\n'),
          )}</code></pre>`,
        );
      }
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const raw = heading[2].trim();
      const id = uniqueId(slug(raw));
      if (level <= 3) toc.push({ level, text: raw, id });
      html.push(`<h${level} id="${id}">${inline(raw)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+\s*$/.test(line)) {
      html.push('<hr/>');
      i++;
      continue;
    }

    // Table
    if (isTableRow(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const head = cells(lines[i]);
      i += 2;
      const body = [];
      while (i < lines.length && isTableRow(lines[i])) body.push(cells(lines[i++]));

      const thead = head.map((c) => `<th>${inline(c)}</th>`).join('');
      const tbody = body
        .map(
          (row) =>
            `<tr>${head
              .map((_, c) => `<td>${inline(row[c] ?? '')}</td>`)
              .join('')}</tr>`,
        )
        .join('');
      html.push(
        `<div class="tablewrap"><table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`,
      );
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${inline(body.join(' ').trim())}</blockquote>`);
      continue;
    }

    // List (one level of nesting)
    if (/^(\s*)([-*]|\d+\.)\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^(\s*)([-*]|\d+\.)\s+/.test(lines[i])) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        const indent = m[1].length;
        const ordered = /\d/.test(m[2]);
        let text = m[3];
        i++;
        // Continuation lines of the same item
        while (
          i < lines.length &&
          lines[i].trim() !== '' &&
          !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i]) &&
          !/^(#{1,6}\s|```|\||>|<!--|---+\s*$)/.test(lines[i].trim())
        ) {
          text += ' ' + lines[i].trim();
          i++;
        }
        items.push({ indent, ordered, text });
      }

      const base = Math.min(...items.map((it) => it.indent));
      let out = '';
      let open = [];
      for (const it of items) {
        const depth = it.indent > base ? 1 : 0;
        const tag = it.ordered ? 'ol' : 'ul';
        while (open.length > depth + 1) out += `</li></${open.pop()}>`;
        if (open.length === depth) {
          out += `<${tag}>`;
          open.push(tag);
        } else if (open.length === depth + 1) {
          out += '</li>';
        }
        out += `<li>${inline(it.text)}`;
      }
      while (open.length) out += `</li></${open.pop()}>`;
      html.push(out);
      continue;
    }

    // Blank
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Paragraph
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,6}\s|```|>|<!--|---+\s*$)/.test(lines[i].trim()) &&
      !isTableRow(lines[i]) &&
      !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i])
    ) {
      para.push(lines[i].trim());
      i++;
    }
    if (para.length) html.push(`<p>${inline(para.join(' '))}</p>`);
  }

  return { body: html.join('\n'), toc, diagrams };
}

// ---------------------------------------------------------------------------
// Page assembly
// ---------------------------------------------------------------------------

const CSS = `
:root {
  --ink: #15201a;
  --soft: #4a5a51;
  --faint: #7d8b83;
  --green: #1f7a4d;
  --forest: #11392a;
  --rule: #d8e2db;
  --wash: #f4f8f5;
  --code-bg: #f7f9f8;
}

@page { size: A4; margin: 17mm 15mm 16mm 15mm; }

* { box-sizing: border-box; }

html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

body {
  margin: 0;
  font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 9.6pt;
  line-height: 1.55;
  color: var(--ink);
  font-feature-settings: "kern" 1, "liga" 1;
}

/* ---- Cover ---- */
.cover { height: 252mm; display: flex; flex-direction: column; page-break-after: always; }
.cover-top { flex: 1; display: flex; flex-direction: column; justify-content: center; }
.cover .eyebrow {
  font-size: 8.5pt; letter-spacing: .22em; text-transform: uppercase;
  color: var(--green); font-weight: 700; margin-bottom: 10mm;
}
.cover h1 {
  font-size: 34pt; line-height: 1.04; letter-spacing: -.025em;
  margin: 0 0 3mm; color: var(--forest); font-weight: 800;
  /* Reset the running-head styling the global h1 rule applies. */
  background: none; border: 0; border-radius: 0; padding: 0;
  page-break-before: avoid;
}
.cover h2 {
  font-size: 15pt; font-weight: 600; letter-spacing: -.01em;
  margin: 0 0 7mm; color: var(--green); border: 0; padding: 0;
}
.cover .tagline { font-size: 11pt; font-style: italic; color: var(--soft); margin: 0 0 9mm; }
.cover .rule { height: 3px; width: 46mm; background: var(--green); margin-bottom: 9mm; }
.cover .summary { font-size: 10.5pt; line-height: 1.6; color: var(--soft); max-width: 128mm; }
.cover-foot { border-top: 1px solid var(--rule); padding-top: 5mm; font-size: 8.6pt; color: var(--faint); }
.cover-foot strong { color: var(--ink); font-weight: 600; }
.cover-foot div + div { margin-top: 1.6mm; }

/* ---- Contents ---- */
.toc { page-break-after: always; }
.toc h2 {
  font-size: 17pt; color: var(--forest); margin: 0 0 7mm;
  border: 0; padding: 0; letter-spacing: -.015em;
}
.toc ol { list-style: none; margin: 0; padding: 0; }
.toc li { margin: 0; }
.toc a { text-decoration: none; color: inherit; display: flex; align-items: baseline; gap: 2mm; }
.toc .label { white-space: nowrap; }
.toc .dots { flex: 1; border-bottom: 1px dotted #c4d2ca; transform: translateY(-2px); }
.toc .lv1 {
  margin-top: 5.5mm; font-weight: 800; font-size: 10.4pt;
  color: var(--forest); text-transform: uppercase; letter-spacing: .04em;
}
.toc .lv1:first-child { margin-top: 0; }
.toc .lv2 { margin-top: 1.4mm; font-weight: 600; font-size: 9.5pt; padding-left: 4mm; }
.toc .lv3 { font-size: 8.9pt; color: var(--soft); padding-left: 10mm; }

/* ---- Headings ---- */
h1 {
  font-size: 20pt; font-weight: 800; letter-spacing: -.02em; color: #fff;
  background: var(--forest); margin: 0 0 7mm; padding: 6mm 6mm 5.4mm;
  border-radius: 2.5mm; page-break-before: always; page-break-after: avoid;
}
h1:first-of-type { page-break-before: avoid; }
h2 {
  font-size: 14pt; font-weight: 800; letter-spacing: -.018em; color: var(--forest);
  margin: 9mm 0 3.4mm; padding-bottom: 1.8mm; border-bottom: 2px solid var(--green);
  page-break-after: avoid;
}
h3 {
  font-size: 11pt; font-weight: 700; letter-spacing: -.01em; color: var(--green);
  margin: 6.5mm 0 2.2mm; page-break-after: avoid;
}
h4 {
  font-size: 9.8pt; font-weight: 700; color: var(--ink);
  margin: 5mm 0 1.8mm; page-break-after: avoid;
}

p { margin: 0 0 2.9mm; orphans: 3; widows: 3; }

a { color: var(--green); text-decoration: none; }

strong { font-weight: 700; color: var(--forest); }

ul, ol { margin: 0 0 3.2mm; padding-left: 6.5mm; }
li { margin-bottom: 1.4mm; }
li > ul, li > ol { margin: 1.4mm 0 0; }

hr { border: 0; border-top: 1px solid var(--rule); margin: 7mm 0; }

blockquote {
  margin: 3.4mm 0; padding: 3mm 4.5mm; background: var(--wash);
  border-left: 3px solid var(--green); border-radius: 0 2mm 2mm 0;
  color: var(--soft); font-style: italic; page-break-inside: avoid;
}
blockquote code { font-style: normal; }

/* ---- Code ---- */
code {
  font-family: Menlo, Consolas, "SF Mono", monospace;
  font-size: .855em; background: var(--code-bg);
  padding: .09em .34em; border-radius: 2px;
  border: 1px solid #e6ece8; color: #0f3d2a;
  word-break: break-word;
}
pre.code {
  margin: 3.2mm 0 4mm; padding: 3.4mm 4mm; background: var(--code-bg);
  border: 1px solid var(--rule); border-left: 3px solid var(--green);
  border-radius: 0 2mm 2mm 0; overflow: hidden; page-break-inside: avoid;
}
pre.code code {
  background: none; border: 0; padding: 0; color: #15291f;
  font-size: 7.7pt; line-height: 1.5; white-space: pre-wrap;
  word-break: break-word; display: block;
}
pre.code[data-lang]::before {
  content: attr(data-lang); display: block; font-family: Menlo, monospace;
  font-size: 6.6pt; letter-spacing: .13em; text-transform: uppercase;
  color: var(--faint); margin-bottom: 2mm;
}

/* ---- Tables ---- */
.tablewrap { margin: 3.2mm 0 4.4mm; page-break-inside: avoid; }
table { width: 100%; border-collapse: collapse; font-size: 8.1pt; line-height: 1.42; }
thead { display: table-header-group; }
th {
  text-align: left; font-weight: 700; color: #fff; background: var(--green);
  padding: 1.9mm 2.2mm; border: 1px solid var(--green); font-size: 7.9pt;
}
td { padding: 1.7mm 2.2mm; border: 1px solid var(--rule); vertical-align: top; }
tbody tr:nth-child(even) td { background: #fafcfb; }
td code, th code { font-size: .88em; padding: .04em .26em; }

/* ---- Diagrams ---- */
figure.diagram {
  margin: 5mm 0 6mm; padding: 4mm 3mm 2.5mm; background: #fff;
  border: 1px solid var(--rule); border-radius: 2.5mm;
  text-align: center; page-break-inside: avoid;
}
figure.diagram .mermaid { display: block; }
figure.diagram svg { max-width: 100%; height: auto; }
figcaption {
  margin-top: 2.5mm; font-size: 7.6pt; letter-spacing: .1em;
  text-transform: uppercase; color: var(--faint); font-weight: 600;
}

.pagebreak { page-break-after: always; height: 0; }
`;

function buildHtml({ body, toc, mermaidJs }) {
  const tocHtml = toc
    .map(
      (e) =>
        `<li class="lv${e.level}"><a href="#${e.id}"><span class="label">${inline(
          e.text,
        )}</span><span class="dots"></span></a></li>`,
    )
    .join('\n');

  const today = new Date().toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(META.title)} — ${escapeHtml(META.subtitle)}</title>
<style>${CSS}</style>
</head>
<body>

<section class="cover">
  <div class="cover-top">
    <div class="eyebrow">Technical Reference</div>
    <h1>${escapeHtml(META.title)}</h1>
    <h2>${escapeHtml(META.subtitle)}</h2>
    <p class="tagline">${escapeHtml(META.tagline)}</p>
    <div class="rule"></div>
    <p class="summary">${escapeHtml(META.summary)}</p>
  </div>
  <div class="cover-foot">
    <div><strong>Stack</strong> &nbsp; Flutter · Riverpod · go_router · Appwrite Cloud · Node 22 · React admin panel</div>
    <div><strong>Build</strong> &nbsp; ${escapeHtml(META.version)}</div>
    <div><strong>Compiled</strong> &nbsp; ${escapeHtml(today)} · generated from the repository source</div>
  </div>
</section>

<section class="toc">
  <h2>Contents</h2>
  <ol>${tocHtml}</ol>
</section>

${body}

<script>${mermaidJs}</script>
<script>
(async () => {
  try {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme: 'base',
      fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      themeVariables: {
        fontSize: '13px',
        primaryColor: '#eaf4ee',
        primaryTextColor: '#15201a',
        primaryBorderColor: '#1f7a4d',
        lineColor: '#4a5a51',
        secondaryColor: '#f4f8f5',
        tertiaryColor: '#ffffff',
        clusterBkg: '#f7faf8',
        clusterBorder: '#d8e2db',
        edgeLabelBackground: '#ffffff',
        noteBkgColor: '#fdf8e6',
        noteBorderColor: '#d8cf9a'
      },
      flowchart: { useMaxWidth: true, htmlLabels: true, curve: 'basis', padding: 10 },
      sequence: { useMaxWidth: true, actorMargin: 42, width: 150, mirrorActors: false },
      state: { useMaxWidth: true }
    });
    await mermaid.run({ querySelector: '.mermaid' });
  } catch (e) {
    console.error('mermaid failed:', e && e.message);
  }
  // Let fonts and layout settle before the PDF is taken.
  if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (_) {} }
  await new Promise((r) => setTimeout(r, 350));
  window.__docReady = true;
})();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Chrome over the DevTools Protocol
// ---------------------------------------------------------------------------

function findChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!hit) {
    throw new Error(
      'No Chrome-family browser found. Set CHROME_PATH to the executable.',
    );
  }
  return hit;
}

/** Minimal CDP client over the WebSocket built into Node 22+. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : '');
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.method ?? 'cdp'}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('CDP socket failed')), { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 180000);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already gone */
    }
  }
}

async function readPort(dir, timeoutMs = 30000) {
  const file = join(dir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').split('\n');
      if (port && /^\d+$/.test(port.trim())) return Number(port.trim());
    }
    await sleep(120);
  }
  throw new Error('Chrome did not report a DevTools port.');
}

const HEADER = `
<div style="width:100%;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;
            font-size:7pt;color:#9aa8a0;padding:0 15mm;">
  <div style="display:flex;justify-content:space-between;border-bottom:.5px solid #e2e9e5;padding-bottom:2mm;">
    <span style="letter-spacing:.09em;text-transform:uppercase;">Dhara Green Credits</span>
    <span>Technical Documentation</span>
  </div>
</div>`;

const FOOTER = `
<div style="width:100%;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;
            font-size:7pt;color:#9aa8a0;padding:0 15mm;">
  <div style="display:flex;justify-content:space-between;border-top:.5px solid #e2e9e5;padding-top:2mm;">
    <span>Generated from repository source</span>
    <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>
</div>`;

async function printPdf(htmlPath, pageRanges = '') {
  const chrome = findChrome();
  const profile = join(tmpdir(), `dhara-pdf-${Date.now()}`);
  mkdirSync(profile, { recursive: true });

  const proc = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--mute-audio',
      '--allow-file-access-from-files',
      '--font-render-hinting=none',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  let stderr = '';
  proc.stderr.on('data', (d) => {
    stderr += String(d);
  });

  let client;
  try {
    const port = await readPort(profile);
    const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    client = await Cdp.connect(info.webSocketDebuggerUrl);

    const { targetId } = await client.send('Target.createTarget', {
      url: pathToFileURL(htmlPath).href,
    });
    const { sessionId } = await client.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });

    await client.send('Page.enable', {}, sessionId);
    await client.send('Runtime.enable', {}, sessionId);

    // Wait for Mermaid to finish turning every block into SVG.
    const deadline = Date.now() + 150000;
    let ready = false;
    while (Date.now() < deadline) {
      const r = await client.send(
        'Runtime.evaluate',
        { expression: 'window.__docReady === true', returnByValue: true },
        sessionId,
      );
      if (r?.result?.value === true) {
        ready = true;
        break;
      }
      await sleep(250);
    }
    if (!ready) console.warn('  ! diagrams did not report ready; printing anyway');

    const rendered = await client.send(
      'Runtime.evaluate',
      {
        expression: "document.querySelectorAll('.mermaid svg').length",
        returnByValue: true,
      },
      sessionId,
    );

    const { stream } = await client.send(
      'Page.printToPDF',
      {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: HEADER,
        footerTemplate: FOOTER,
        transferMode: 'ReturnAsStream',
        ...(pageRanges ? { pageRanges } : {}),
      },
      sessionId,
    );

    const chunks = [];
    for (;;) {
      const part = await client.send('IO.read', { handle: stream, size: 1 << 20 }, sessionId);
      if (part.data) {
        chunks.push(Buffer.from(part.data, part.base64Encoded === false ? 'utf8' : 'base64'));
      }
      if (part.eof) break;
    }
    await client.send('IO.close', { handle: stream }, sessionId);

    return { pdf: Buffer.concat(chunks), svgCount: rendered?.result?.value ?? 0 };
  } catch (e) {
    if (stderr.trim()) console.error(stderr.trim().split('\n').slice(-6).join('\n'));
    throw e;
  } finally {
    client?.close();
    proc.kill('SIGTERM');
    await sleep(250);
    rmSync(profile, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  if (!existsSync(INPUT)) throw new Error(`Input not found: ${INPUT}`);

  const mermaidPath = resolve(ROOT, 'docs/vendor/mermaid.min.js');
  if (!existsSync(mermaidPath)) {
    throw new Error(
      `Missing ${mermaidPath}\nFetch it with:\n  curl -sSL -o docs/vendor/mermaid.min.js ` +
        'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js',
    );
  }

  const md = readFileSync(INPUT, 'utf8');
  console.log(`\x1b[1mRendering\x1b[0m ${INPUT.replace(ROOT + '/', '')}`);

  const { body, toc, diagrams } = renderMarkdown(md);
  console.log(`  + ${toc.length} headings, ${diagrams} diagrams, ${md.length} chars of source`);

  const html = buildHtml({ body, toc, mermaidJs: readFileSync(mermaidPath, 'utf8') });
  const htmlPath = resolve(ROOT, 'docs/.build-documentation.html');
  writeFileSync(htmlPath, html, 'utf8');
  console.log(`  + intermediate HTML ${(html.length / 1024 / 1024).toFixed(1)} MB`);

  const { pdf, svgCount } = await printPdf(htmlPath, process.env.PAGE_RANGES ?? '');
  console.log(`  + rendered ${svgCount}/${diagrams} diagrams as SVG`);

  writeFileSync(OUTPUT, pdf);
  // KEEP_HTML=1 leaves the intermediate file for inspection when a layout or
  // rendering question comes up.
  if (process.env.KEEP_HTML !== '1') rmSync(htmlPath, { force: true });

  console.log(
    `\n\x1b[32mWrote\x1b[0m ${OUTPUT.replace(ROOT + '/', '')} ` +
      `(${(pdf.length / 1024 / 1024).toFixed(2)} MB)`,
  );
}

main().catch((e) => {
  console.error(`\n\x1b[31mFailed\x1b[0m ${e.message}`);
  process.exit(1);
});
