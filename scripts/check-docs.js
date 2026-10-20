const fs = require("node:fs"),
  path = require("node:path"),
  { TextDecoder } = require("node:util");
const root = path.resolve(__dirname, ".."),
  errors = [],
  documents = [];
function scan(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "dist"].includes(e.name)) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) scan(f);
    else if (e.name.endsWith(".md")) documents.push(f);
  }
}
scan(root);
if (documents.length !== 1 || documents[0] !== path.join(root, "README.md"))
  errors.push("README.md debe ser la única documentación canónica.");
const text = new TextDecoder("utf-8", { fatal: true }).decode(
  fs.readFileSync(path.join(root, "README.md")),
);
for (const title of [
  '1. Arquitectura','2. Datos de mercado y scanner','3. Trend Pullback',
  '4. Mean Reversion','5. Breakout','6. Score, economics y Risk',
  '7. Ejecuci\u00f3n y gesti\u00f3n de posiciones','8. Persistencia y observabilidad',
  '9. Estructura del repositorio'
])
  if (!text.includes("## " + title + "\n"))
    errors.push("Falta sección: " + title);
if (!text.startsWith("# Trading Bot V3\n"))
  errors.push("Nombre oficial incorrecto.");
for (const m of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g))
  if (
    !/^https?:/.test(m[1]) &&
    !fs.existsSync(path.resolve(root, m[1].split("#")[0]))
  )
    errors.push("Enlace local inexistente: " + m[1]);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log("Documentation OK: README.md único, Binance Futures.");
