const fs = require('node:fs');
const path = require('node:path');
const toolingRoot = path.resolve(__dirname, '../.qa-tools');
const playwrightVersion = '1.63.0';

function loadBrowserTooling() {
  try { return require(path.join(toolingRoot, 'node_modules/playwright-core')); }
  catch { throw Error('Optional visual QA tooling missing. Run npm run qa:install.'); }
}

function browserLaunchOptions() {
  if (process.env.QA_BROWSER_EXECUTABLE) {
    const executablePath = path.resolve(process.env.QA_BROWSER_EXECUTABLE);
    if (!fs.existsSync(executablePath)) throw Error('QA_BROWSER_EXECUTABLE does not exist.');
    return { headless: true, executablePath };
  }
  if (process.platform === 'win32') {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean)) {
      for (const relative of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
        const executablePath = path.join(base, relative);
        if (fs.existsSync(executablePath)) return { headless: true, executablePath };
      }
    }
  }
  throw Error('Install Edge/Chrome or set QA_BROWSER_EXECUTABLE to an existing Chromium-based browser.');
}

module.exports = { toolingRoot, playwrightVersion, loadBrowserTooling, browserLaunchOptions };
