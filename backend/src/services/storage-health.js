const fs = require('node:fs/promises');
const path = require('node:path');
const { QueryTypes } = require('sequelize');
const GiB = 1024 ** 3;
async function windowsVolume(directory) {
  if (process.platform !== 'win32') throw Error('STORAGE_VOLUME_UNAVAILABLE');
  const { promisify } = require('node:util'), { execFile } = require('node:child_process');
  // PowerShell single-quoted literal, passed as an argument without a shell.
  // Get-Volume resolves mounted volumes; do not assume the path's drive letter.
  const directoryLiteral = "'" + (directory.endsWith('\\') ? directory : directory + '\\').replace(/'/g, "''") + "'";
  const command = '$ErrorActionPreference="Stop"; Get-Volume -FilePath ' + directoryLiteral + ' | Select-Object -ExpandProperty Path | ConvertTo-Json -Compress';
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { windowsHide: true, timeout: 8000, maxBuffer: 32768 });
  const volume = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
  if (typeof volume !== 'string' || !volume.startsWith('\\\\?\\Volume{')) throw Error('STORAGE_VOLUME_UNAVAILABLE');
  return volume;
}
class StorageHealth {
  constructor({ statfs = fs.statfs, now = Date.now, logger, intervalMs = 30000,
    warningBytes = 20 * GiB, criticalBytes = 5 * GiB, resolveVolume = windowsVolume } = {}) {
    Object.assign(this, { statfs, now, logger, intervalMs, warningBytes, criticalBytes, resolveVolume });
    this.state = { state: 'UNKNOWN', blockNewEntries: true, reason: 'STORAGE_NOT_CHECKED' };
    this.history = []; this.notified = new Map();
  }
  async initialize(sequelize, config) {
    try {
      if (config.storagePath) this.path = path.resolve(config.storagePath);
      else {
        if (!['localhost', '127.0.0.1', '::1'].includes(config.host)) throw Error('REMOTE_DB_STORAGE_PATH_REQUIRED');
        const rows = await sequelize.query('SELECT @@datadir AS datadir', { type: QueryTypes.SELECT });
        this.path = path.resolve(rows[0].datadir);
      }
      await this.check(true);
    } catch (error) { this.publish({ state: 'UNKNOWN', blockNewEntries: true, reason: error.code || error.message }); }
    this.timer = setInterval(() => { void this.check(true); }, this.intervalMs);
    this.timer.unref?.();
  }
  publish(next) {
    this.state = { ...next, path: this.path || null, volumePath: this.volumePath || null, checkedAt: new Date(this.now()).toISOString(),
      protectionRequiresBackendAndDatabase: true };
    // No DB events. Bound each alert class even if free space fluctuates.
    if (next.state !== 'OK' && this.now() - (this.notified.get(next.state) ?? -Infinity) >= 600000) {
      this.notified.set(next.state, this.now());
      const drive = /^[a-z]:/i.exec(this.path || '')?.[0];
      const volume = drive ? `volumen ${drive} completo` : 'volumen completo que aloja MySQL';
      this.logger?.warn?.({ type: 'MYSQL_STORAGE_HEALTH', ...this.state }, next.reason === 'VOLUME_GROWTH_HIGH'
        ? `Crecimiento elevado de ocupación del ${volume}. No atribuye el crecimiento a MySQL.`
        : 'El volumen que aloja MySQL requiere atención; la medición incluye todos los procesos del volumen.');
    }
  }
  async check(force = false) {
    if (this.job) return this.job;
    if (!force && this.state.checkedAt && this.now() - Date.parse(this.state.checkedAt) < this.intervalMs) return this.snapshot();
    this.job = (async () => {
      try {
        if (!this.path) throw Error('MYSQL_STORAGE_PATH_UNKNOWN');
        let stat;
        try { stat = await this.statfs(this.volumePath || this.path); }
        catch (error) {
          if (this.volumePath || !['EPERM', 'EACCES'].includes(error.code) || this.now() - (this.volumeResolveAttemptAt ?? -Infinity) < 600000) throw error;
          this.volumeResolveAttemptAt = this.now();
          this.volumePath = await this.resolveVolume(this.path);
          stat = await this.statfs(this.volumePath);
        }
        const total = Number(stat.blocks) * Number(stat.bsize), free = Number(stat.bavail) * Number(stat.bsize);
        if (!(total > 0) || !Number.isFinite(free) || free < 0) throw Error('STORAGE_MEASUREMENT_INVALID');
        const now = this.now(), warning = Math.max(this.warningBytes, total * 0.1), critical = Math.max(this.criticalBytes, total * 0.05);
        this.history.push({ at: now, free });
        this.history = this.history.filter(point => now - point.at <= 600000);
        const first = this.history[0], elapsed = now - first.at;
        const growthBytesPerHour = elapsed >= 60000 ? Math.max(0, (first.free - free) * 3600000 / elapsed) : 0;
        const fastGrowth = growthBytesPerHour >= GiB;
        const state = free <= critical ? 'CRITICAL' : free <= warning || fastGrowth ? 'WARNING' : 'OK';
        this.publish({ state, freeBytes: free, totalBytes: total, warningBytes: warning, criticalBytes: critical,
          growthBytesPerHour, fastGrowth, growthScope: 'WHOLE_VOLUME', blockNewEntries: state === 'CRITICAL',
          reason: state === 'CRITICAL' ? 'MYSQL_STORAGE_CRITICAL' : fastGrowth ? 'VOLUME_GROWTH_HIGH' : state === 'WARNING' ? 'MYSQL_STORAGE_LOW' : null });
      } catch (error) { this.publish({ state: 'UNKNOWN', blockNewEntries: true, reason: error.code || error.message }); }
      return this.snapshot();
    })();
    try { return await this.job; } finally { this.job = null; }
  }
  snapshot() {
    const stale = !this.state.checkedAt || this.now() - Date.parse(this.state.checkedAt) > this.intervalMs * 2;
    return stale ? { ...this.state, state: 'UNKNOWN', blockNewEntries: true, reason: 'STORAGE_CHECK_STALE' } : { ...this.state };
  }
  stop() { clearInterval(this.timer); }
}
module.exports = { StorageHealth, windowsVolume };
