const fs = require('node:fs');
const { runNpm } = require('./setup-helpers');
const { toolingRoot, playwrightVersion } = require('./qa-helpers');

fs.mkdirSync(toolingRoot, { recursive: true });
runNpm(['install', '--prefix', toolingRoot, '--no-save', '--package-lock=false', `playwright-core@${playwrightVersion}`]);
console.log('Optional visual QA tooling installed locally (ignored by Git). Uses an existing browser; no browser download.');
