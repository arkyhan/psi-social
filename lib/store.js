'use strict';
const fs = require('fs');
const path = require('path');

const COLLECTIONS = ['users','sessions','appointments','payments','user_plans','credit_ledger','clinical_notes','invites','marketing_ideas','audit_log','settings','finance_entries','email_queue','password_change_codes','schedule_change_requests','waitlist_entries','notifications','patient_files','employee_files','companies','company_memberships','company_family_links','company_invoices','company_reports','abandoned_checkouts','funnel_daily','company_outreach','whatsapp_conversations','whatsapp_messages'];

/**
 * Camada de dados.
 * - Produção (Hostinger): MySQL via DB_HOST/DB_USER/DB_PASSWORD/DB_NAME.
 *   Tabela única `psi_docs` (collection, id, data JSON) criada automaticamente
 *   na inicialização (migração automática), com índice por coleção.
 * - Teste local sem MySQL: arquivo JSON em data/local.json (nunca vai no zip).
 */
class JsonStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    for (const c of COLLECTIONS) this.data[c] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const c of COLLECTIONS) if (Array.isArray(raw[c])) this.data[c] = raw[c];
    } catch (_) { /* primeira execução */ }
    this.kind = 'json-local';
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
  async init() {}
  async all(coll) { return [...this.data[coll]]; }
  async get(coll, id) { return this.data[coll].find(d => d.id === id) || null; }
  async insert(coll, doc) {
    // Paridade com a PK (collection, id) do MySQL: id repetido é erro,
    // nunca uma segunda linha silenciosa (ids determinísticos de dedupe
    // dependem disso também no teste local).
    if (this.data[coll].some(d => d.id === doc.id)) {
      const err = new Error(`Duplicate entry '${doc.id}' for key 'PRIMARY'`);
      err.code = 'ER_DUP_ENTRY';
      throw err;
    }
    this.data[coll].push(doc); this.persist(); return doc;
  }
  async update(coll, id, patch) {
    const i = this.data[coll].findIndex(d => d.id === id);
    if (i < 0) return null;
    this.data[coll][i] = { ...this.data[coll][i], ...patch, updatedAt: new Date().toISOString() };
    this.persist();
    return this.data[coll][i];
  }
  async updateIf(coll, id, field, allowed, patch) {
    const i = this.data[coll].findIndex(d => d.id === id);
    if (i < 0 || !allowed.includes(this.data[coll][i][field])) return null;
    this.data[coll][i] = { ...this.data[coll][i], ...patch, updatedAt: new Date().toISOString() };
    this.persist();
    return this.data[coll][i];
  }
  async remove(coll, id) {
    this.data[coll] = this.data[coll].filter(d => d.id !== id);
    this.persist();
  }
  async acquireSchedulerLock() { return true; }
  async releaseSchedulerLock() {}
  async acquireWriteLock() { return async () => {}; }
  async close() {}
}

class MysqlStore {
  constructor(cfg) {
    this.cfg = cfg;
    this.kind = 'mysql';
  }
  async init() {
    const mysql = require('mysql2/promise');
    this.pool = mysql.createPool({
      host: this.cfg.host, user: this.cfg.user, password: this.cfg.password,
      database: this.cfg.database, port: this.cfg.port || 3306,
      waitForConnections: true, connectionLimit: Math.min(5, Math.max(2, Number(process.env.DB_CONNECTION_LIMIT || 3) || 3)), charset: 'utf8mb4',
    });
    await this.pool.query(`CREATE TABLE IF NOT EXISTS psi_docs (
      collection VARCHAR(64) NOT NULL,
      id VARCHAR(64) NOT NULL,
      data JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (collection, id),
      INDEX idx_collection (collection)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  async all(coll) {
    const [rows] = await this.pool.query('SELECT data FROM psi_docs WHERE collection = ?', [coll]);
    return rows.map(r => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data));
  }
  async get(coll, id) {
    const [rows] = await this.pool.query('SELECT data FROM psi_docs WHERE collection = ? AND id = ?', [coll, id]);
    if (!rows.length) return null;
    const d = rows[0].data;
    return typeof d === 'string' ? JSON.parse(d) : d;
  }
  async insert(coll, doc) {
    await this.pool.query('INSERT INTO psi_docs (collection, id, data) VALUES (?, ?, ?)', [coll, doc.id, JSON.stringify(doc)]);
    return doc;
  }
  async update(coll, id, patch) {
    const cur = await this.get(coll, id);
    if (!cur) return null;
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() };
    await this.pool.query('UPDATE psi_docs SET data = ? WHERE collection = ? AND id = ?', [JSON.stringify(next), coll, id]);
    return next;
  }
  async updateIf(coll, id, field, allowed, patch) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field) || !allowed.length) return null;
    const nextPatch = { ...patch, updatedAt: new Date().toISOString() };
    const placeholders = allowed.map(() => '?').join(',');
    const [result] = await this.pool.query(
      `UPDATE psi_docs SET data = JSON_MERGE_PATCH(data, ?) WHERE collection = ? AND id = ? AND JSON_UNQUOTE(JSON_EXTRACT(data, '$.${field}')) IN (${placeholders})`,
      [JSON.stringify(nextPatch), coll, id, ...allowed]);
    return result.affectedRows ? this.get(coll, id) : null;
  }
  async remove(coll, id) {
    await this.pool.query('DELETE FROM psi_docs WHERE collection = ? AND id = ?', [coll, id]);
  }
  async acquireSchedulerLock(name) {
    if (this.schedulerConn) return true;
    const conn = await this.pool.getConnection();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, 0) AS locked', [name]);
      if (Number(rows[0] && rows[0].locked) === 1) { this.schedulerConn = conn; this.schedulerLockName = name; return true; }
    } catch (_) {}
    conn.release();
    return false;
  }
  async acquireWriteLock(name = 'psi-social-write', timeoutSeconds = 30) {
    const conn = await this.pool.getConnection();
    try {
      const [rows] = await conn.query('SELECT GET_LOCK(?, ?) AS locked', [name, timeoutSeconds]);
      if (Number(rows[0] && rows[0].locked) !== 1) { conn.release(); return null; }
    } catch (_) { conn.release(); return null; }
    let released = false;
    return async () => {
      if (released) return; released = true;
      try { await conn.query('SELECT RELEASE_LOCK(?)', [name]); } catch (_) {}
      conn.release();
    };
  }
  async releaseSchedulerLock() {
    if (!this.schedulerConn) return;
    try { await this.schedulerConn.query('SELECT RELEASE_LOCK(?)', [this.schedulerLockName]); } catch (_) {}
    this.schedulerConn.release(); this.schedulerConn = null;
  }
  async close() { await this.releaseSchedulerLock(); if (this.pool) await this.pool.end(); }
}

function createStore() {
  const { isProductionEnv } = require('./secrets');
  const { DB_HOST, DB_USER, DB_PASSWORD, DB_NAME, DB_PORT } = process.env;
  if (DB_HOST && DB_USER && DB_NAME) {
    return new MysqlStore({ host: DB_HOST, user: DB_USER, password: DB_PASSWORD || '', database: DB_NAME, port: Number(DB_PORT || 3306) });
  }
  if (isProductionEnv()) {
    throw new Error('Banco MySQL é obrigatório em produção (DB_HOST/DB_USER/DB_NAME).');
  }
  return new JsonStore(path.join(__dirname, '..', 'data', 'local.json'));
}

module.exports = { createStore, COLLECTIONS };
