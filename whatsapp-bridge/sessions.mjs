import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BridgeError } from './core.mjs';

export function botId(value = 'primary') {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value)) throw new BridgeError(400, 'Numéro du bot invalide.');
  return value;
}

/** One private authentication directory and separate journals per linked account. */
export class SessionRegistry {
  constructor(directory, factory, { maxSessions = 3 } = {}) {
    this.directory = directory; this.factory = factory; this.maxSessions = maxSessions;
    this.entries = new Map(); this.reconciling = false; this.stopped = false;
  }
  get(id = 'primary') {
    const entry = this.entries.get(botId(id));
    if (!entry?.session) throw new BridgeError(503, 'Ce numéro n’est pas connecté. Consultez le panneau administrateur.');
    return entry.session;
  }
  snapshots() {
    return [...this.entries].map(([id, entry]) => ({ id, ...entry.session?.state, ...(entry.error ? { connected: false, status: entry.error, error: entry.error === 'CAPACITY' ? 'Capacité du connecteur atteinte. Mettez un autre numéro en pause ou adaptez l’hébergement.' : 'Configuration de session à vérifier.' } : {}) }));
  }
  async reconcile(accounts) {
    if (this.stopped || this.reconciling) return;
    if (!Array.isArray(accounts) || accounts.length > 100) throw new BridgeError(502, 'Configuration des numéros invalide.');
    const normalized = accounts.map(account => {
      const id = botId(account.id);
      if (typeof account.enabled !== 'boolean' || typeof account.archived !== 'boolean' || !Number.isSafeInteger(account.resetVersion) || account.resetVersion < 0) throw new BridgeError(502, 'Configuration des numéros invalide.');
      return { ...account, id };
    });
    if (new Set(normalized.map(account => account.id)).size !== normalized.length) throw new BridgeError(502, 'Numéros dupliqués.');
    this.reconciling = true;
    try {
      const known = new Set(normalized.map(account => account.id));
      for (const [id, entry] of this.entries) if (!known.has(id)) { await entry.session?.stop(); this.entries.delete(id); }
      // Stop paused/reset accounts before starting others, so a pause frees capacity immediately.
      for (const account of normalized) {
        let entry = this.entries.get(account.id);
        if (!entry) {
          const directory = account.id === 'primary' ? this.directory : join(this.directory, 'accounts', account.id); await mkdir(directory, { recursive: true, mode: 0o700 });
          let version = 0;
          try { version = JSON.parse(await readFile(join(directory, 'control.json'), 'utf8')).resetVersion; } catch (error) { if (error.code !== 'ENOENT') throw error; }
          if (!Number.isSafeInteger(version) || version < 0) throw new BridgeError(503, 'Journal de connexion invalide.');
          entry = { directory, version, session: null, error: null }; this.entries.set(account.id, entry);
        }
        if (!account.enabled || account.archived || account.resetVersion !== entry.version) {
          await entry.session?.stop({ logout: account.resetVersion > entry.version }); entry.session = null;
        }
        if (account.resetVersion < entry.version) { entry.error = 'STALE_CONFIGURATION'; continue; }
        entry.error = null;
        if (account.resetVersion > entry.version) {
          await this.factory.reset(account.id, entry.directory);
          const temporary = join(entry.directory, 'control.json.tmp');
          await writeFile(temporary, JSON.stringify({ resetVersion: account.resetVersion }), { mode: 0o600 });
          await rename(temporary, join(entry.directory, 'control.json'));
          entry.version = account.resetVersion;
        }
      }
      for (const account of normalized) {
        const entry = this.entries.get(account.id);
        if (!account.enabled || account.archived || entry.error === 'STALE_CONFIGURATION') continue;
        if (!entry.session) {
          if ([...this.entries.values()].filter(item => item.session).length >= this.maxSessions) { entry.error = 'CAPACITY'; continue; }
          entry.error = null;
          entry.session = await this.factory.start(account.id, entry.directory);
        }
      }
    } finally { this.reconciling = false; }
  }
  async stop() {
    this.stopped = true;
    for (const entry of this.entries.values()) { await entry.session?.stop(); entry.session = null; }
  }
}
