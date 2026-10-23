const fs = require('node:fs/promises');
const path = require('node:path');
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
  constructor({ statfs = fs.statfs, now = Date.now, logger, intervalMs = 300000,
    resolveVolume = windowsVolume } = {}) {
    Object.assign(this, { statfs, now, logger, intervalMs, resolveVolume });
    this.state = { state: 'UNKNOWN', blockNewEntries: true, reason: 'STORAGE_NOT_CHECKED' };
    this.capacityAlert = null; this.recoveryReported = false; this.readFailure = false;
  }
  async initialize(config = {}) {
    this.path = path.resolve(config.storagePath || path.join(__dirname, '../..'));
    this.stopped = false;
    await this.check();
    this.schedule();
  }
  schedule() {
    if (this.stopped) return;
    const elapsed = this.now() - Date.parse(this.state.checkedAt);
    this.timer = setTimeout(() => { void this.check().finally(() => this.schedule()); }, Math.max(1, this.intervalMs - elapsed));
    this.timer.unref?.();
  }
  publish(next) {
    this.state = { ...next, path: this.path || null, volumePath: this.volumePath || null, checkedAt: new Date(this.now()).toISOString(),
      protectionRequiresBackendAndDatabase: true };
    // Only transitions are logged: no database events or per-measurement writes.
    if (next.state === 'UNKNOWN') {
      if (!this.readFailure) this.logger?.warn?.({ type: 'STORAGE_MONITOR_ERROR', code: next.reason, operational: true },
        'No se pudo consultar el espacio libre; almacenamiento sin verificar.');
      this.readFailure = true;
      return;
    }
    if (this.readFailure) this.logger?.info?.({ type: 'STORAGE_MONITOR_RECOVERED', operational: true, recovered: true },
      'Consulta de espacio libre recuperada.');
    this.readFailure = false;
    if (next.state === 'OK') {
      if (this.capacityAlert && !this.recoveryReported) {
        this.logger?.info?.({ type: 'STORAGE_RECOVERED', operational: true, recovered: true }, 'Espacio libre recuperado.');
        this.recoveryReported = true;
      }
      // Notification hysteresis only; health and admission use the exact 10%/5% thresholds.
      if (next.freeBytes > next.totalBytes * 0.11) { this.capacityAlert = null; this.recoveryReported = false; }
    } else if (!this.capacityAlert || next.state === 'CRITICAL' && this.capacityAlert !== 'CRITICAL') {
      this.capacityAlert = next.state; this.recoveryReported = false;
      const level = next.state === 'CRITICAL' ? 'error' : 'warn';
      this.logger?.[level]?.({ type: 'STORAGE_' + next.state, operational: true },
        `Espacio libre ${next.state === 'CRITICAL' ? 'crítico' : 'bajo'}: ${(100 * next.freeBytes / next.totalBytes).toFixed(1)}%.`);
    }
  }
  async check() {
    if (this.job) return this.job;
    // Legacy callers may pass true; they must still share the five-minute cache.
    if (this.state.checkedAt && this.now() - Date.parse(this.state.checkedAt) < this.intervalMs) return this.snapshot();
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
        if (!(total > 0) || !Number.isFinite(total) || !Number.isFinite(free) || free < 0 || free > total) throw Error('STORAGE_MEASUREMENT_INVALID');
        const warning = total * 0.1, critical = total * 0.05;
        const state = free <= critical ? 'CRITICAL' : free <= warning ? 'WARNING' : 'OK';
        this.publish({ state, freeBytes: free, totalBytes: total, warningBytes: warning, criticalBytes: critical,
          blockNewEntries: state === 'CRITICAL',
          reason: state === 'CRITICAL' ? 'MYSQL_STORAGE_CRITICAL' : state === 'WARNING' ? 'MYSQL_STORAGE_LOW' : null });
      } catch (error) { this.publish({ state: 'UNKNOWN', blockNewEntries: true, reason: error.code || error.message }); }
      return this.snapshot();
    })();
    try { return await this.job; } finally { this.job = null; }
  }
  snapshot() {
    const stale = !this.state.checkedAt || this.now() - Date.parse(this.state.checkedAt) > this.intervalMs * 2;
    return stale ? { ...this.state, state: 'UNKNOWN', blockNewEntries: true, reason: 'STORAGE_CHECK_STALE' } : { ...this.state };
  }
  stop() { this.stopped = true; clearTimeout(this.timer); }
}
module.exports = { StorageHealth, windowsVolume };
