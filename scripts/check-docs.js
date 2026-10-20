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
  '1. Arquitectura','2. Instalaci\u00f3n e inicio','3. Entorno y configuraci\u00f3n','4. PAPER y LIVE','5. Universo, scanner y Watch',
  '6. Estrategias actuales','7. Score, economics y volatilidad','8. Sizing, margen y Risk','9. Parcial y TP final',
  '10. Protecci\u00f3n, tiempo y recuperaci\u00f3n','11. Persistencia y observabilidad','12. Carpetas','13. Actualizaci\u00f3n controlada',
  '14. Validaci\u00f3n y mantenimiento','15. Diagn\u00f3stico seguro'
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
if (!text.includes("npm run db:init")) errors.push("Falta inicialización canónica.");
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log("Documentation OK: README.md único, Binance Futures.");
