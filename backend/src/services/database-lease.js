const mysql = require('mysql2/promise');
const { observe } = require('./connection-diagnostics');

// A MySQL named lock belongs to one connection. A pool reconnect cannot restore
// it. Verify ownership on heartbeat; reacquire explicitly before permitting entry.
class DatabaseLease {
  constructor(options, name, onChange, connect = mysql.createConnection) {
    Object.assign(this, { options, name, onChange, connect });
    this.ready = false; this.closed = false; this.connection = null; this.busy = false;
    this.interval = 30000;
  }
  publish(ready, code) { this.ready = ready; this.lastChangeAt = new Date(); this.lastCode = code; this.onChange(ready, code); }
  snapshot() { return { status: this.ready ? 'HELD' : 'LOST', ownerConnectionId: this.ready ? this.connectionId : null, lastHeartbeatAt: this.lastHeartbeatAt || null, lastChangeAt: this.lastChangeAt || null, lastCode: /^[A-Z0-9_-]{1,64}$/.test(String(this.lastCode || '')) ? this.lastCode : null }; }
  async acquire() {
    const connection = await observe('mysql-lease', 'connect', this.options.host,
      () => this.connect({ ...this.options, connectTimeout: 5000, enableKeepAlive: true, keepAliveInitialDelay: 1000 }));
    try {
      const [[row]] = await connection.query({ sql: 'SELECT GET_LOCK(?,0) AS ok, CONNECTION_ID() AS id, @@wait_timeout AS idleTimeout', timeout: 5000 }, [this.name]);
      if (row.ok !== 1) throw Object.assign(Error('Another V3 process owns the database lease.'), { code: 'DATABASE_LEASE_CONFLICT' });
      if (this.closed) { await connection.end(); return; }
      this.connection = connection; this.connectionId = Number(row.id);
      this.lastHeartbeatAt = new Date();
      this.interval = Math.max(100, Math.min(30000, Number(row.idleTimeout || 28800) * 300));
      connection.on('error', error => { if (!this.closed && this.connection === connection) this.lost(error.code || 'DATABASE_LEASE_LOST'); });
      this.publish(true, 'DATABASE_LEASE_ACQUIRED');
    } catch (error) { connection.destroy(); throw error; }
  }
  lost(code) {
    this.publish(false, code);
    const connection = this.connection; this.connection = null;
    if (connection) connection.destroy();
  }
  async tick() {
    if (this.closed || this.busy) return;
    this.busy = true;
    let finish;
    this.pendingTick = new Promise(resolve => { finish = resolve; });
    try {
      if (!this.connection) await this.acquire();
      else {
        const [[row]] = await this.connection.query({ sql: 'SELECT IS_USED_LOCK(?) AS owner', timeout: 5000 }, [this.name]);
        if (this.closed) return;
        if (Number(row.owner) !== this.connectionId) this.lost('DATABASE_LEASE_LOST');
        else this.lastHeartbeatAt = new Date();
      }
    } catch (error) { if (!this.closed) this.lost(error.code || 'DATABASE_UNAVAILABLE'); }
    finally { this.busy = false; finish(); if (!this.closed) this.timer = setTimeout(() => void this.tick(), this.interval); }
  }
  async verify() {
    const connection = this.connection, owner = this.connectionId;
    if (this.closed || !this.ready || !connection) return false;
    try {
      const [[row]] = await connection.query({ sql: 'SELECT IS_USED_LOCK(?) AS owner', timeout: 5000 }, [this.name]);
      if (this.closed || this.connection !== connection || !this.ready) return false;
      if (Number(row.owner) !== owner) { this.lost('DATABASE_LEASE_LOST'); return false; }
      this.lastHeartbeatAt = new Date(); return true;
    } catch (error) { if (!this.closed && this.connection === connection) this.lost(error.code || 'DATABASE_UNAVAILABLE'); return false; }
  }
  async start() { await this.acquire(); if (!this.closed) this.timer = setTimeout(() => void this.tick(), this.interval); }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    this.closed = true; clearTimeout(this.timer); this.ready = false;
    this.stopPromise = (async () => {
      await this.pendingTick;
      const connection = this.connection; this.connection = null;
      if (connection) await connection.end().catch(() => connection.destroy());
    })();
    return this.stopPromise;
  }
}
module.exports = DatabaseLease;
