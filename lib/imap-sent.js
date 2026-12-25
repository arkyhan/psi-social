'use strict';
const tls = require('tls');

const quote = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
function parseListLine(line) {
  const text = String(line);
  const quoted = [...text.matchAll(/"((?:\\.|[^"\\])*)"/g)].map(m => m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
  // Hostinger/Dovecot pode responder caixa sem aspas: * LIST (\Sent) "." Sent
  // ou com delimitador NIL. Nesse caso o nome é o último token da linha.
  let name = quoted.length ? quoted[quoted.length - 1] : '';
  if (!name || /^[./]$/.test(name)) {
    const tail = text.replace(/^\* LIST\s+\([^)]*\)\s+(?:"(?:\\.|[^"\\])*"|NIL)\s+/i, '').trim();
    name = tail.replace(/^"|"$/g, '');
  }
  if (!name) return null;
  return { name, specialUse: /\\Sent\b/i.test(text) };
}
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
// APPEND exige internaldate IMAP (RFC 3501): "25-Dec-2026 10:00:00 +0000".
// O formato RFC822 (toUTCString) é recusado pelo servidor (BAD).
function imapDateTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}
function chooseSentMailbox(lines) {
  const boxes = lines.map(parseListLine).filter(Boolean);
  const special = boxes.find(b => b.specialUse);
  if (special) return special.name;
  const candidates = ['Sent', 'INBOX.Sent', 'Enviado', 'INBOX.Enviado', 'Enviados', 'INBOX.Enviados', 'Sent Items', 'INBOX.Sent Items'];
  for (const c of candidates) {
    const found = boxes.find(b => b.name.toLowerCase() === c.toLowerCase());
    if (found) return found.name;
  }
  return boxes.find(b => /(^|[./])(sent|enviado)/i.test(b.name))?.name || null;
}

class ImapClient {
  constructor(socket, timeoutMs = 12000) {
    this.socket = socket; this.timeoutMs = timeoutMs; this.buffer = ''; this.waiters = []; this.seq = 0;
    socket.setEncoding('utf8');
    socket.on('data', chunk => { this.buffer += chunk; this.pump(); });
    socket.on('error', err => this.fail(err));
    socket.on('close', () => this.fail(new Error('Conexão IMAP encerrada.')));
  }
  fail(err) { for (const w of this.waiters.splice(0)) { clearTimeout(w.timer); w.reject(err); } }
  pump() {
    let idx;
    while ((idx = this.buffer.indexOf('\r\n')) >= 0) {
      const line = this.buffer.slice(0, idx); this.buffer = this.buffer.slice(idx + 2);
      const waiter = this.waiters[0];
      if (!waiter) { if (/^\* (OK|BYE|PREAUTH)\b/i.test(line)) this.greetingLine = line; continue; }
      waiter.lines.push(line);
      if (line.startsWith('+') && waiter.onContinuation) {
        waiter.onContinuation(); waiter.onContinuation = null;
      } else if (waiter.continuation && line.startsWith('+')) {
        this.waiters.shift(); clearTimeout(waiter.timer); waiter.resolve(waiter.lines);
      } else if (new RegExp(`^${waiter.tag} (OK|NO|BAD)\\b`, 'i').test(line)) {
        this.waiters.shift(); clearTimeout(waiter.timer);
        if (/^[^ ]+ OK\b/i.test(line)) waiter.resolve(waiter.lines);
        else waiter.reject(new Error(`IMAP recusou comando: ${line.slice(0, 180)}`));
      }
    }
  }
  command(text, continuation = false) {
    const tag = `a${++this.seq}`;
    return new Promise((resolve, reject) => {
      const waiter = { tag, lines: [], continuation, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        reject(new Error('Tempo esgotado no IMAP ao salvar em Enviados.'));
        this.socket.destroy();
      }, this.timeoutMs);
      this.waiters.push(waiter);
      this.socket.write(`${tag} ${text}\r\n`);
    });
  }
  async greeting() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Tempo esgotado ao conectar no IMAP.')), this.timeoutMs);
      const check = () => {
        if (this.greetingLine) { const line=this.greetingLine; this.greetingLine=''; clearTimeout(timer); this.socket.off('data', check); if (/^\* (OK|PREAUTH)\b/i.test(line)) resolve(); else reject(new Error('IMAP não aceitou a conexão.')); return; }
        const idx = this.buffer.indexOf('\r\n');
        if (idx < 0) return;
        const line = this.buffer.slice(0, idx); this.buffer = this.buffer.slice(idx + 2);
        clearTimeout(timer); this.socket.off('data', check);
        if (/^\* OK\b/i.test(line)) resolve(); else reject(new Error('IMAP não aceitou a conexão.'));
      };
      this.socket.on('data', check); check();
    });
  }
}

async function appendToSent({ host = 'imap.hostinger.com', port = 993, user, password, raw, messageId, date = new Date(), connect, timeoutMs = 12000 }) {
  if (!user || !password || !raw) throw new Error('Configuração IMAP incompleta.');
  const socket = connect ? connect({ host, port }) : tls.connect({ host, port, servername: host, minVersion: 'TLSv1.2' });
  const client = new ImapClient(socket, timeoutMs);
  try {
    if (!connect) await new Promise((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject); });
    await client.greeting();
    await client.command(`LOGIN ${quote(user)} ${quote(password)}`);
    const list = await client.command('LIST "" "*"');
    const mailbox = chooseSentMailbox(list);
    if (!mailbox) throw new Error('Caixa Enviados não encontrada no IMAP.');
    await client.command(`SELECT ${quote(mailbox)}`);
    if (messageId) {
      const found = await client.command(`SEARCH HEADER Message-ID ${quote(messageId)}`);
      const ids = found.flatMap(line => {
        const m = line.match(/^\* SEARCH\s*(.*)$/i); return m && m[1].trim() ? m[1].trim().split(/\s+/) : [];
      });
      if (ids.length) return { mailbox, duplicate: true };
    }
    const bytes = Buffer.byteLength(raw);
    const imapDate = imapDateTime(date);
    await new Promise((resolve, reject) => {
      const tag = `a${++client.seq}`;
      const waiter = { tag, lines: [], continuation: false, resolve, reject, timer: null,
        onContinuation: () => { socket.write(raw); socket.write('\r\n'); } };
      waiter.timer = setTimeout(() => reject(new Error('Tempo esgotado no APPEND IMAP.')), timeoutMs);
      client.waiters.push(waiter);
      socket.write(`${tag} APPEND ${quote(mailbox)} (\\Seen) ${quote(imapDate)} {${bytes}}\r\n`);
    });
    return { mailbox, duplicate: false };
  } finally {
    try { socket.write(`a${++client.seq} LOGOUT\r\n`); } catch (_) {}
    setTimeout(() => socket.destroy(), 100).unref?.();
  }
}

module.exports = { appendToSent, chooseSentMailbox, parseListLine, imapDateTime };
