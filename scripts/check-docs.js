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
  "1. Qué hace",
  "2. Arranque del bot",
  "3. Universo y scanner",
  "4. Market data y timeframes",
  "5. Régimen",
  "6. Selector de estrategias",
  "7. Mean Reversion",
  "8. Trend Pullback",
  "9. Breakout",
  "10. Opportunity / episodio",
  "11. Confirmación",
  "12. Score",
  "13. Batch / selección",
  "14. Risk / portfolio",
  "15. Sizing",
  "16. Leverage y margin",
  "17. Ejecución PAPER",
  "18. Ejecución LIVE",
  "19. Exit manager",
  "20. Formas de cierre",
  "21. Contabilidad",
  "22. Restart / recovery",
  "23. Learning",
  "24. Ejemplo completo",
  "25. Resumen visual",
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
if (!text.includes("## Market Making\n")) errors.push("Falta Market Making.");
if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else
  console.log("Documentation OK: README.md único, Futuros y Market Making.");
