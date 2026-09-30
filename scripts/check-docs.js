const fs = require('node:fs');
const path = require('node:path');
const { TextDecoder } = require('node:util');

// Read-only documentation lint: no imports from the application or network calls.
const root = path.resolve(__dirname, '..');
const docsRoot = path.join(root, 'docs');
const decoder = new TextDecoder('utf-8', { fatal: true });
const errors = [];
const documents = new Map();
const groups = new Set(['getting-started', 'operations', 'architecture', 'reference', 'trading', 'research']);

function markdownFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? markdownFiles(file) : entry.name.endsWith('.md') ? [file] : [];
  });
}

function report(file, message) {
  errors.push(`${path.relative(root, file).replaceAll('\\', '/')}: ${message}`);
}

function withoutFences(text) {
  let marker = null;
  return text.split('\n').map(line => {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      if (!marker) marker = { character: fence[1][0], length: fence[1].length };
      else if (fence[1][0] === marker.character && fence[1].length >= marker.length) marker = null;
      return '';
    }
    return marker ? '' : line;
  }).join('\n');
}

function headingIds(text) {
  const ids = new Set();
  const counts = new Map();
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = match[1].replace(/\s+#+\s*$/, '').toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
    const count = counts.get(base) || 0;
    counts.set(base, count + 1);
    ids.add(count ? `${base}-${count}` : base);
  }
  return ids;
}

for (const file of [path.join(root, 'README.md'), ...markdownFiles(docsRoot)]) {
  const bytes = fs.readFileSync(file);
  let text;
  try { text = decoder.decode(bytes); }
  catch { report(file, 'invalid UTF-8'); continue; }
  if (bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) report(file, 'remove UTF-8 BOM');
  text = text.replaceAll('\r\n', '\n');
  const content = withoutFences(text);
  if (!/^# [^\n]+\n/.test(content)) report(file, 'start with a level-one title');
  if ([...content.matchAll(/^# /gm)].length !== 1) report(file, 'use exactly one level-one title');
  if (path.basename(file) !== 'README.md' && !/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(path.basename(file))) {
    report(file, 'use lowercase kebab-case filenames');
  }
  if (file.startsWith(docsRoot + path.sep) && file !== path.join(docsRoot, 'README.md')) {
    const parts = path.relative(docsRoot, file).split(path.sep);
    if (parts.length !== 2 || !groups.has(parts[0])) report(file, 'place documents in an indexed topic directory');
    if (!content.includes('[Volver al índice](../README.md)')) report(file, 'include navigation back to the documentation index');
  }
  if (/\bNOT_TESTED_IN_THIS_ENVIRONMENT\b|reports\/(?:incident|commission)-|LIVE_AUDIT_\d/.test(content)) {
    report(file, 'remove run-specific report references');
  }
  documents.set(file, { content, ids: headingIds(content) });
}

let localLinks = 0;
const indexed = new Set();
for (const [file, document] of documents) {
  for (const match of document.content.matchAll(/!?\[[^\]\n]*\]\((<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\)/g)) {
    let href = match[1].replace(/^<|>$/g, '');
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) continue;
    localLinks++;
    try { href = decodeURIComponent(href); }
    catch { report(file, `invalid link encoding: ${href}`); continue; }
    const [relative, fragment] = href.split('#');
    const target = relative ? path.resolve(path.dirname(file), relative) : file;
    if (target !== root && !target.startsWith(root + path.sep)) {
      report(file, `link leaves project: ${href}`); continue;
    }
    if (!fs.existsSync(target)) { report(file, `missing link target: ${href}`); continue; }
    if (fragment && documents.has(target) && !documents.get(target).ids.has(fragment)) {
      report(file, `missing heading: ${href}`);
    }
    if (file === path.join(docsRoot, 'README.md')) indexed.add(target);
  }
}
for (const file of documents.keys()) {
  if (file.startsWith(docsRoot + path.sep) && file !== path.join(docsRoot, 'README.md') && !indexed.has(file)) {
    report(file, 'add this document to docs/README.md');
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Documentation OK: ${documents.size} Markdown files, ${localLinks} local links.`);
}
