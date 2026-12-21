import { EventEmitter } from 'node:events';
import pino from 'pino';
import { BridgeError, MAX_MEDIA_BYTES } from './core.mjs';

const phoneJid = value => typeof value === 'string' && /^[1-9]\d{5,14}(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.test(value);
const jid = value => typeof value === 'string' ? value.replace(/:\d+@/, '@').replace(/@s\.whatsapp\.net$/, '@c.us') : '';
const groupJid = value => typeof value === 'string' && /^\d{5,25}(?:-\d{5,25})?@g\.us$/.test(value);
export class MessageMedia {
  constructor(mimeType, base64, filename) { this.mimetype = mimeType; this.data = base64; this.filename = filename; }
}
export function mediaLocation(content) {
  const output = { mediaKey: content.mediaKey };
  if (typeof content.directPath === 'string' && content.directPath.startsWith('/') && !content.directPath.startsWith('//') && !content.directPath.includes('\\') && content.directPath.length <= 2048) {
    output.directPath = content.directPath;
  } else {
    let url;
    try { url = new URL(content.url); } catch { throw new BridgeError(400, 'Adresse de pièce WhatsApp invalide.'); }
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !(url.hostname === 'mmg.whatsapp.net' || url.hostname.endsWith('.whatsapp.net'))) throw new BridgeError(400, 'Adresse de pièce WhatsApp refusée.');
    output.url = url.href;
  }
  return output;
}
export function normalizeEnvelope(message, download) {
  const key = message?.key;
  if (!key || typeof key.remoteJid !== 'string' || typeof key.id !== 'string' || key.id.length > 160 || key.fromMe) return null;
  let body = message.message;
  for (let i = 0; i < 3 && body; i++) {
    if (body.viewOnceMessage || body.viewOnceMessageV2 || body.viewOnceMessageV2Extension || key.isViewOnce) return null;
    if (body.ephemeralMessage?.message) body = body.ephemeralMessage.message;
    else if (body.documentWithCaptionMessage?.message) body = body.documentWithCaptionMessage.message;
    else break;
  }
  if (!body) return null;
  const group = groupJid(key.remoteJid);
  const sender = group ? (phoneJid(key.participantAlt) ? key.participantAlt : key.participant) : (phoneJid(key.remoteJidAlt) ? key.remoteJidAlt : key.remoteJid);
  const from = group ? key.remoteJid : jid(sender);
  let type = 'chat', content = null, text = body.conversation || body.extendedTextMessage?.text || '';
  if (body.imageMessage) { type = 'image'; content = body.imageMessage; }
  else if (body.documentMessage) { type = 'document'; content = body.documentMessage; }
  else if (body.videoMessage) { type = 'video'; content = body.videoMessage; }
  else if (!body.conversation && !body.extendedTextMessage) return null;
  if (content) text = content.caption || '';
  const size = content ? Number(content.fileLength) : 0;
  return {
    from, ...(group ? { author: jid(sender) } : {}), fromMe: false, isStatus: false,
    id: { _serialized: key.remoteJid + ':' + key.id }, timestamp: Number(message.messageTimestamp),
    type, body: String(text).slice(0, 4000), hasMedia: !!content, rawData: { size },
    downloadMedia: content ? async () => {
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_MEDIA_BYTES) throw new BridgeError(413, 'Pièce limitée à 10 Mo.');
      const bytes = await download(mediaLocation(content), type);
      return { data: bytes.toString('base64'), mimetype: String(content.mimetype || ''), filename: content.fileName || 'piece-whatsapp' };
    } : undefined,
  };
}

export class LinkedClient extends EventEmitter {
  constructor({ dataPath }) { super(); this.dataPath = dataPath; this.closed = false; this.attempts = 0; this.writes = Promise.resolve(); }
  async initialize() {
    this.sdk = await import('@whiskeysockets/baileys');
    this.auth = await this.sdk.useMultiFileAuthState(this.dataPath);
    await this.connect();
  }
  async connect() {
    if (this.closed) return;
    const socket = this.sdk.default({
      auth: this.auth.state, version: [2, 3000, 1058888057], logger: pino({ level: 'silent' }), printQRInTerminal: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false, markOnlineOnConnect: false,
      shouldIgnoreJid: value => value === 'status@broadcast' || value.endsWith('@newsletter'),
      generateHighQualityLinkPreview: false, connectTimeoutMs: 45000, defaultQueryTimeoutMs: 20000,
    });
    this.socket = socket;
    socket.ev.on('creds.update', () => {
      if (this.closed || this.socket !== socket) return;
      this.writes = this.writes.then(() => this.auth.saveCreds()).catch(() => { this.closed = true; clearTimeout(this.reconnect); this.emit('auth_failure'); this.socket?.end(new Error('Credential storage unavailable')); });
    });
    socket.ev.on('connection.update', update => {
      if (this.closed || this.socket !== socket) return;
      if (update.qr) this.emit('qr', update.qr);
      if (update.connection === 'open') {
        this.attempts = 0;
        const identity = socket.user?.id || this.auth.state.creds.me?.id;
        this.info = { wid: { user: phoneJid(identity) ? jid(identity).split('@')[0] : null } };
        this.emit('authenticated'); this.emit('ready');
      }
      if (update.connection === 'close') {
        const code = update.lastDisconnect?.error?.output?.statusCode;
        const reason = this.sdk.DisconnectReason;
        if ([reason.loggedOut, reason.connectionReplaced, reason.badSession, reason.multideviceMismatch, reason.forbidden].includes(code)) { this.emit('auth_failure'); return; }
        this.emit('disconnected');
        clearTimeout(this.reconnect);
        const wait = Math.min(30000, 1000 * (2 ** Math.min(this.attempts++, 5)));
        this.reconnect = setTimeout(() => { void this.writes.then(() => this.connect()).catch(() => this.emit('auth_failure')); }, wait);
      }
    });
    socket.ev.on('messages.upsert', ({ messages, type }) => {
      if (this.closed || this.socket !== socket || type !== 'notify') return;
      for (const message of messages.slice(0, 100)) {
        const normalized = normalizeEnvelope(message, async (location, mediaType) => {
          const stream = await this.sdk.downloadContentFromMessage(location, mediaType, { options: { signal: AbortSignal.timeout(20000), redirect: 'error' } });
          const chunks = []; let size = 0;
          try {
            for await (const chunk of stream) { size += chunk.length; if (size > MAX_MEDIA_BYTES) throw new BridgeError(413, 'Pièce limitée à 10 Mo.'); chunks.push(chunk); }
            return Buffer.concat(chunks, size);
          } finally { stream.destroy(); }
        });
        if (normalized) this.emit('message', normalized);
      }
    });
  }
  async getContactLidAndPhone(values) {
    const records = [];
    for (const lid of values) {
      const pn = await this.socket?.signalRepository?.lidMapping?.getPNForLID(lid);
      if (phoneJid(pn)) records.push({ lid, pn: jid(pn) });
    }
    return records;
  }
  async getChats() {
    const groups = await this.socket.groupFetchAllParticipating();
    return Object.values(groups).slice(0, 200).map(group => ({ isGroup: true, id: { _serialized: group.id }, name: group.subject || 'Groupe' }));
  }
  async getChatById(value) {
    if (!groupJid(value)) throw new BridgeError(400, 'Groupe invalide.');
    const group = await this.socket.groupMetadata(value);
    return { isGroup: group?.id === value };
  }
  async sendMessage(to, content, options = {}) {
    const target = to.replace(/@c\.us$/, '@s.whatsapp.net');
    const value = content instanceof MessageMedia
      ? options.sendMediaAsDocument === false && /^image\/(?:png|jpeg)$/.test(content.mimetype)
        ? { image: Buffer.from(content.data, 'base64'), mimetype: content.mimetype, caption: options.caption || undefined }
        : { document: Buffer.from(content.data, 'base64'), mimetype: content.mimetype, fileName: content.filename, caption: options.caption || undefined }
      : { text: content, linkPreview: null };
    const sent = await this.socket.sendMessage(target, value);
    if (!sent?.key?.id) throw new Error('Unknown send result');
    return { id: { _serialized: sent.key.id } };
  }
  async logout() { clearTimeout(this.reconnect); await this.socket?.logout(); }
  async destroy() { this.closed = true; clearTimeout(this.reconnect); this.socket?.end(new Error('Komisio stopped')); await this.writes; }
}
