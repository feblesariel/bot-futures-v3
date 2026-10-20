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
  '1. Arquitectura','2. Instalaci\u00f3n y entorno','3. Inicio, detenci\u00f3n y modos',
  '4. Universo y scanner','5. Estrategias hist\u00f3ricas','6. Objetivos y break-even configurables',
  '7. Costos, Risk y sizing','8. Protecci\u00f3n y reemplazo del STOP',
  '9. Historial y contabilidad','10. Carpetas esenciales','11. Verificaciones focalizadas',
  '12. Adopci\u00f3n controlada y PAPER','13. Limitaciones'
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
