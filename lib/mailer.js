'use strict';
const crypto = require('crypto');
const { mailSecret, isProductionEnv } = require('./secrets');
const { appendToSent } = require('./imap-sent');

const uid = (p) => `${p}_${crypto.randomBytes(9).toString('hex')}`;
const nowIso = () => new Date().toISOString();
const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const MAIL_SETTINGS_ID = 'mail_config';
const CLINIC_ADMIN_EMAIL = 'administrativo@psisocialonline.com.br';
const CLINIC_PUBLIC_EMAIL = CLINIC_ADMIN_EMAIL;
const CLINIC_SMTP_FALLBACK_EMAIL = 'administrativopsisocial@gmail.com'; // transporte reserva interno; nunca contato público
const smtpIdentityForHost = (host) => clean(host, 120).toLowerCase() === 'smtp.hostinger.com' ? CLINIC_PUBLIC_EMAIL : CLINIC_SMTP_FALLBACK_EMAIL;
// Usuário/remetente são editáveis no painel, mas as identidades conhecidas
// nunca cruzam de transporte: Gmail não autentica na Hostinger (e vice-versa).
// Campo vazio/inválido ou identidade do outro transporte deriva do host.
function smtpIdentity(host, supplied) {
  const derived = smtpIdentityForHost(host);
  const value = clean(supplied, 254).toLowerCase();
  if (!isEmail(value)) return derived;
  if ([CLINIC_PUBLIC_EMAIL, CLINIC_SMTP_FALLBACK_EMAIL].includes(value) && value !== derived) return derived;
  return value;
}
const INTERNAL_EMAIL_TYPES = new Set(['email_test','admin_email_test']);
const isInternalEmailType = (type) => {
  const t = clean(type, 60).toLowerCase();
  return INTERNAL_EMAIL_TYPES.has(t) || t.startsWith('admin_') || t.startsWith('clinic_') || t.startsWith('internal_');
};
/* Exceção estreita pedida pelo Willian: somente o TESTE manual do admin
   pode ir para o e-mail pessoal dele, para conferir formatação/assinatura.
   Avisos internos reais continuam sempre na clínica. */
const ADMIN_EMAIL_TEST_RECIPIENTS = Object.freeze([
  CLINIC_ADMIN_EMAIL,
  'willianaugusto1301@gmail.com',
]);
const isAdminEmailTestType = (type) => ['email_test','admin_email_test'].includes(clean(type, 60).toLowerCase());
const isAllowedAdminEmailTestRecipient = (to) => ADMIN_EMAIL_TEST_RECIPIENTS.includes(clean(to, 254).toLowerCase());
const forcedRecipient = (to, type) => {
  const recipient = clean(to, 254).toLowerCase();
  if (isAdminEmailTestType(type) && isAllowedAdminEmailTestRecipient(recipient)) return recipient;
  return isInternalEmailType(type) ? CLINIC_ADMIN_EMAIL : recipient;
};

/* Validade de reenvio por tipo (v70): e-mail pendente/com erro NÃO é
   reenviado depois que o conteúdo perde o sentido — lembrete de sessão
   após a sessão, código/link vencido, reserva de 10 min já expirada.
   Ao vencer: status 'expired', corpo apagado, nunca mais tenta.
   Transacionais (confirmação/cancelamento/reembolso) têm janela longa. */
const MIN = 60e3, HOUR = 3600e3, DAY = 864e5;
function emailValidityMs(type) {
  const t = clean(type, 60).toLowerCase();
  if (t === 'password_change_code') return 2 * MIN; // código vale 2 min
  if (['password_reset', 'staff_access_reset'].includes(t)) return 1 * HOUR; // link de nova senha: 1h
  if (['appointment_held', 'manual_payment_link'].includes(t)) return 10 * MIN; // reserva/checkout: 10 min
  if (['session_reminder_2h', 'appointment_balance_reminder_2h'].includes(t)) return 110 * MIN; // antes de a sessão começar
  if (['session_reminder_24h', 'appointment_balance_reminder_24h'].includes(t)) return 22 * HOUR; // depois disso vale o lembrete de 2h
  if (t === 'credit_expiry_reminder_1d') return 23 * HOUR; // antes de os créditos vencerem
  if (t === 'credit_expiry_reminder_7d') return 6 * DAY; // depois disso vale o aviso de 1 dia
  if (t === 'manual_session_reminder') return 1 * DAY;
  if (t === 'first_session_continuity') return 2 * DAY; // continuidade pós-1ª consulta: reenvio só por 48h
  if (t === 'abandoned_checkout') return 1 * DAY; // aviso único pós-checkout: retry só por 24h, nunca atrasado
  if (['admin_email_test', 'email_test'].includes(t)) return 1 * DAY;
  if (t === 'boleto_test') return 7 * DAY; // PDF do boleto de teste: reenvio só até o vencimento
  if (/activation|link_confirm/.test(t)) return 7 * DAY; // link de ativação: 7 dias
  if (t === 'session_link') return 7 * DAY;
  if (/cancel|reschedul|schedule_change|manual_appointment/.test(t)) return 7 * DAY;
  return 14 * DAY; // confirmações, pagamentos, reembolsos, avisos internos e demais
}
function emailExpiresAt(record) {
  const created = new Date(record && record.createdAt).getTime();
  if (!Number.isFinite(created)) return null;
  const stored = new Date(record && record.expiresAt).getTime();
  // Registro novo já nasce com expiresAt; legado calcula pelo tipo.
  return Number.isFinite(stored) ? stored : created + emailValidityMs(record.type);
}
const isEmailExpired = (record, now = Date.now()) => {
  const exp = emailExpiresAt(record);
  return exp !== null && now >= exp;
};
async function expireEmailRecord(store, record) {
  return store.update('email_queue', record.id, {
    status: 'expired', payloadCipher: null, expiredAt: nowIso(),
    error: 'E-mail vencido para reenvio: o conteúdo perdeu a validade (lembrete/link/reserva fora do prazo) e não será enviado atrasado.',
  });
}

/* Criptografia em repouso (AES-256-GCM).
   Chave derivada de MAIL_SECRET (preferencial) ou SESSION_SECRET.
   Trocar essa chave torna senhas/corpos já criptografados ilegíveis:
   nesse caso o admin cadastra a senha de app novamente no painel. */
function encryptionKey() {
  // Sem chave conhecida de reserva: MAIL_SECRET ou SESSION_SECRET do
  // ambiente; fora de produção, chave aleatória efêmera por processo.
  return crypto.createHash('sha256').update(`psi-social-mail:${mailSecret()}`).digest();
}
function encryptText(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return {
    v: 1, alg: 'aes-256-gcm',
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  };
}
function decryptText(payload) {
  try {
    if (!payload || payload.alg !== 'aes-256-gcm') return '';
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm', encryptionKey(), Buffer.from(payload.iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'base64')), decipher.final(),
    ]).toString('utf8');
  } catch (_) { return ''; }
}

function envMailConfig() {
  const host = clean(process.env.SMTP_HOST || 'smtp.gmail.com', 120);
  const rawPort = Number(process.env.SMTP_PORT || 587);
  const port = Number.isFinite(rawPort) ? rawPort : 587;
  const user = smtpIdentity(host, process.env.SMTP_USER);
  const password = String(process.env.SMTP_PASSWORD || '');
  const fromName = clean(process.env.MAIL_FROM_NAME || 'PSI Social', 80);
  const from = smtpIdentity(host, process.env.MAIL_FROM || user);
  // Avisos internos/admin são sempre da clínica, mesmo se uma variável
  // antiga da hospedagem apontar para e-mail pessoal.
  const adminNotificationEmail = CLINIC_ADMIN_EMAIL;
  // Transporte de teste NUNCA em produção: variável esquecida na hospedagem
  // não pode fazer e-mail real "enviar" para o vazio (sent_test).
  const testTransport = isProductionEnv() ? '' : String(process.env.MAIL_TEST_TRANSPORT || '').trim().toLowerCase();
  return {
    host, port,
    // secure deriva da porta (465 = TLS direto, 587 = STARTTLS); campo
    // SMTP_SECURE divergente é ignorado para não quebrar o envio.
    secure: port === 465,
    user, password, fromName, from, replyTo: CLINIC_PUBLIC_EMAIL, publicEmail: CLINIC_PUBLIC_EMAIL, adminNotificationEmail, testTransport,
  };
}

/* Compatibilidade: configuração só por variáveis de ambiente. */
function mailConfig() {
  const cfg = envMailConfig();
  return {
    ...cfg,
    passwordSource: cfg.password ? 'env' : 'none',
    configured: Boolean(cfg.testTransport === 'json' || (cfg.host && cfg.user && cfg.password && isEmail(cfg.from))),
  };
}

async function getStoredMailConfig(store) {
  try { return await store.get('settings', MAIL_SETTINGS_ID); } catch (_) { return null; }
}

/**
 * Configuração efetiva.
 * - Campos salvos pelo admin no painel têm prioridade sobre as variáveis.
 * - Senha salva pelo admin no painel tem prioridade: salvar host + senha
 *   nova troca o transporte na hora (ex.: Gmail -> Hostinger), mesmo se
 *   SMTP_PASSWORD antiga continuar definida. Ambiente é só fallback.
 */
async function resolveMailConfig(store) {
  const env = envMailConfig();
  let stored = store ? await getStoredMailConfig(store) : null;
  const storedHost = clean(stored?.host || env.host, 120).toLowerCase();
  const storedUser = smtpIdentity(storedHost, stored?.user || env.user);
  const storedFrom = smtpIdentity(storedHost, stored?.from || storedUser);
  if (stored && (clean(stored.adminNotificationEmail, 254).toLowerCase() !== CLINIC_ADMIN_EMAIL
    || clean(stored.user, 254).toLowerCase() !== storedUser
    || clean(stored.from, 254).toLowerCase() !== storedFrom)) {
    // Migração v97/v98: contato/avisos no e-mail profissional e identidade
    // SMTP coerente com o host (Gmail nunca fica como usuário da Hostinger).
    try {
      stored = await store.update('settings', MAIL_SETTINGS_ID, {
        adminNotificationEmail: CLINIC_ADMIN_EMAIL, user: storedUser, from: storedFrom, updatedAt: nowIso(),
      }) || { ...stored, adminNotificationEmail: CLINIC_ADMIN_EMAIL, user: storedUser, from: storedFrom };
    } catch (_) { stored = { ...stored, adminNotificationEmail: CLINIC_ADMIN_EMAIL, user: storedUser, from: storedFrom }; }
  }
  const storedPassword = stored && stored.passwordCipher ? decryptText(stored.passwordCipher) : '';
  const password = storedPassword || env.password;
  const cfg = {
    host: clean(stored?.host || env.host, 120).toLowerCase(),
    port: Number(stored?.port || env.port) || 587,
    secure: false, // derivado da porta logo abaixo; valor salvo é ignorado
    user: storedUser,
    password,
    passwordSource: storedPassword ? 'database' : (env.password ? 'env' : 'none'),
    storedPasswordConfigured: Boolean(stored && stored.passwordCipher),
    storedPasswordReadable: Boolean(storedPassword),
    fromName: clean(stored?.fromName || env.fromName, 80),
    from: storedFrom,
    replyTo: CLINIC_PUBLIC_EMAIL, publicEmail: CLINIC_PUBLIC_EMAIL,
    adminNotificationEmail: CLINIC_ADMIN_EMAIL,
    testTransport: env.testTransport,
    updatedAt: stored?.updatedAt || null,
  };
  // Allowlist: Hostinger (principal) ou Gmail (reserva), sem SSRF interno.
  if (!(['smtp.hostinger.com', 'smtp.gmail.com'].includes(cfg.host) && [587, 465].includes(cfg.port))) {
    cfg.host = 'smtp.gmail.com'; cfg.port = 587;
  }
  cfg.user = smtpIdentity(cfg.host, cfg.user);
  cfg.from = smtpIdentity(cfg.host, cfg.from);
  cfg.secure = cfg.port === 465;
  if (isProductionEnv()) cfg.testTransport = '';
  cfg.configured = Boolean(
    cfg.testTransport === 'json' || (cfg.host && cfg.user && cfg.password && isEmail(cfg.from)),
  );
  return cfg;
}

function publicStatusFromConfig(cfg) {
  // Nunca inclui senha, cipher ou qualquer segredo.
  return {
    configured: cfg.configured,
    host: cfg.host, port: cfg.port, secure: cfg.secure,
    user: cfg.user, fromName: cfg.fromName, from: cfg.from, replyTo: cfg.replyTo || CLINIC_PUBLIC_EMAIL, publicEmail: CLINIC_PUBLIC_EMAIL,
    adminNotificationEmail: cfg.adminNotificationEmail,
    passwordConfigured: Boolean(cfg.password),
    passwordSource: cfg.passwordSource,
    storedPasswordConfigured: Boolean(cfg.storedPasswordConfigured),
    testTransport: cfg.testTransport === 'json',
    updatedAt: cfg.updatedAt || null,
  };
}
function publicMailStatus() { return publicStatusFromConfig(mailConfig()); }
async function publicMailStatusAsync(store) {
  return publicStatusFromConfig(await resolveMailConfig(store));
}

function sanitizeError(err, cfg) {
  let msg = String((err && (err.message || err.code)) || 'Falha no envio de e-mail.');
  const password = cfg ? cfg.password : envMailConfig().password;
  if (password) msg = msg.split(password).join('[oculto]');
  msg = msg.replace(/(pass(word)?|token|secret)\s*[:=]\s*\S+/gi, '$1=[oculto]');
  return clean(msg, 300);
}

function createTransport(cfg) {
  const nodemailer = require('nodemailer');
  if (cfg.testTransport === 'json' && !isProductionEnv()) return nodemailer.createTransport({ jsonTransport: true });
  const secure = cfg.port === 465;
  return nodemailer.createTransport({
    host: cfg.host, port: cfg.port, secure, requireTLS: !secure,
    auth: { user: cfg.user, pass: cfg.password },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000,
    tls: { minVersion: 'TLSv1.2' },
  });
}

async function saveMailConfig(store, input, actorId) {
  const current = await getStoredMailConfig(store);
  const env = envMailConfig();
  const host = clean(input.host ?? current?.host ?? env.host, 120).toLowerCase();
  const port = Number(input.port ?? current?.port ?? env.port);
  // Editável, com derivação segura: ao trocar para smtp.hostinger.com,
  // usuário/remetente viram administrativo@psisocialonline.com.br mesmo
  // se o formulário ainda trouxer o Gmail antigo (readonly na v97).
  const user = smtpIdentity(host, input.user ?? current?.user ?? env.user);
  const fromName = clean(input.fromName ?? current?.fromName ?? env.fromName, 80) || 'PSI Social';
  const from = smtpIdentity(host, input.from ?? user);
  const adminNotificationEmail = CLINIC_ADMIN_EMAIL; // campo legado ignorado
  if (!['smtp.hostinger.com', 'smtp.gmail.com'].includes(host)) return { error: 'Servidor SMTP permitido: smtp.hostinger.com ou smtp.gmail.com (reserva).' };
  if (![587, 465].includes(port)) return { error: 'Porta SMTP permitida: 587 ou 465.' };
  if (!isEmail(user)) return { error: 'Informe o usuário SMTP como e-mail válido.' };
  if (!isEmail(from)) return { error: 'Informe o e-mail remetente válido.' };
  if (adminNotificationEmail && !isEmail(adminNotificationEmail)) {
    return { error: 'Informe um e-mail válido para avisos internos.' };
  }
  const rawPassword = String(input.password || '');
  // Senhas de app do Gmail costumam vir com espaços; na Hostinger, preserva.
  const password = host === 'smtp.gmail.com' ? rawPassword.replace(/\s+/g, '') : rawPassword;
  const doc = {
    id: MAIL_SETTINGS_ID,
    host, port,
    secure: port === 465, // derivado da porta; campo divergente do formulário é ignorado
    user, fromName, from, adminNotificationEmail,
    // Campo em branco mantém a senha já salva; nunca devolvemos o valor.
    passwordCipher: password ? encryptText(password) : (current?.passwordCipher || null),
    updatedAt: nowIso(), updatedBy: actorId || null,
  };
  if (current) await store.update('settings', MAIL_SETTINGS_ID, doc);
  else await store.insert('settings', doc);
  return { config: await resolveMailConfig(store), passwordChanged: Boolean(password) };
}

async function removeStoredMailPassword(store, actorId) {
  const current = await getStoredMailConfig(store);
  if (current) {
    await store.update('settings', MAIL_SETTINGS_ID, {
      passwordCipher: null, updatedAt: nowIso(), updatedBy: actorId || null,
    });
  }
  return resolveMailConfig(store);
}

function mailOptions(record, cfg, payload, messageId, date) {
  return {
    from: `"${cfg.fromName.replace(/"/g, '')}" <${cfg.from}>`,
    replyTo: cfg.replyTo || CLINIC_PUBLIC_EMAIL,
    to: record.to, subject: record.subject, messageId, date,
    text: String(payload.text || ''), html: payload.html || undefined,
    headers: (payload.headers && typeof payload.headers === 'object') ? Object.fromEntries(Object.entries(payload.headers).filter(([k,v]) => /^[A-Za-z-]+$/.test(k) && typeof v === 'string' && v.length <= 1000)) : undefined,
    attachments: (Array.isArray(payload.attachments) ? payload.attachments : []).map(a => ({
      filename: a.filename, contentType: a.contentType, content: Buffer.from(String(a.contentBase64 || ''), 'base64'),
    })),
  };
}
const isCorporateHostinger = (cfg) => cfg.host === 'smtp.hostinger.com' && cfg.user === CLINIC_PUBLIC_EMAIL && cfg.from === CLINIC_PUBLIC_EMAIL;
async function appendSentCopy(record, cfg, payload, messageId, date) {
  if (!isCorporateHostinger(cfg)) return { status: 'skipped', mailbox: '', error: 'Cópia em Enviados só na conta corporativa Hostinger.' };
  const nodemailer = require('nodemailer');
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const compiled = await stream.sendMail(mailOptions(record, cfg, payload, messageId, date));
  const raw = Buffer.isBuffer(compiled.message) ? compiled.message : Buffer.from(String(compiled.message || ''));
  if (!raw.length) throw new Error('Não foi possível gerar a cópia do e-mail.');
  const result = await appendToSent({ user: cfg.user, password: cfg.password, raw, messageId, date });
  return { status: result.duplicate ? 'duplicate' : 'saved', mailbox: result.mailbox, error: '' };
}
async function retrySentCopy(store, record, cfg) {
  if (!record.payloadCipher || !record.messageId) return record;
  let payload = {}; try { payload = JSON.parse(decryptText(record.payloadCipher) || '{}'); } catch (_) {}
  if (!payload.text && !payload.html) return record;
  const attempts = Number(record.sentCopyAttempts || 0) + 1;
  try {
    const copy = await appendSentCopy(record, cfg, payload, record.messageId, new Date(record.sentAt || record.createdAt));
    return store.update('email_queue', record.id, { payloadCipher: null, sentCopyStatus: copy.status, sentCopyMailbox: copy.mailbox, sentCopyError: copy.error, sentCopyAt: nowIso(), sentCopyAttempts: attempts });
  } catch (err) {
    return store.update('email_queue', record.id, {
      sentCopyStatus: 'error', sentCopyError: sanitizeError(err, cfg), sentCopyAttempts: attempts, sentCopyLastAttemptAt: nowIso(),
      ...(attempts >= 5 ? { payloadCipher: null } : {}),
    });
  }
}

async function deliverRecord(store, record, cfg) {
  if (isEmailExpired(record)) return expireEmailRecord(store, record);
  const recipient = forcedRecipient(record.to, record.type);
  if (recipient !== clean(record.to, 254).toLowerCase()) {
    record = await store.update('email_queue', record.id, { to: recipient }) || { ...record, to: recipient };
  }
  if (!isEmail(record.to)) {
    return store.update('email_queue', record.id, { status: 'error', error: 'Destinatário inválido.' });
  }
  if (!cfg.configured) {
    return store.update('email_queue', record.id, {
      status: 'pending',
      error: 'E-mail ainda não configurado: salve a senha SMTP em Configurações → E-mail automático.',
    });
  }
  let payload = { text: '', html: '' };
  if (record.payloadCipher) {
    try { payload = JSON.parse(decryptText(record.payloadCipher) || '{}'); } catch (_) { payload = {}; }
  }
  if (!payload.text && !payload.html) {
    return store.update('email_queue', record.id, {
      status: 'error',
      error: 'Conteúdo antigo não guardado; este e-mail não pode ser reenviado automaticamente.',
    });
  }
  // Claim anti-duplicidade: outro processo/instância já enviando este
  // registro (status sending recente) não dispara segundo SMTP. Sending
  // velho (>10min; timeouts SMTP somam ~28s) é tentativa incerta de
  // processo que morreu: pode retomar o MESMO registro, sem criar outro.
  const lastTry = new Date(record.lastAttemptAt || record.createdAt).getTime();
  if (record.status === 'sending' && Number.isFinite(lastTry) && Date.now() - lastTry < 10 * 60e3) return record;
  const claimAttempts = Number(record.attempts || 0) + 1;
  record = await store.update('email_queue', record.id, {
    status: 'sending', attempts: claimAttempts, lastAttemptAt: nowIso(),
    error: record.status === 'sending' ? 'Tentativa anterior incerta (processo interrompido); retomando o mesmo registro.' : (record.error || ''),
  }) || { ...record, status: 'sending', attempts: claimAttempts, lastAttemptAt: nowIso() };
  try {
    const transport = createTransport(cfg);
    const sentDate = new Date();
    const messageId = `<${record.id}@psisocialonline.com.br>`;
    const info = await transport.sendMail(mailOptions(record, cfg, payload, messageId, sentDate));
    const finalMessageId = clean(info && info.messageId, 160) || messageId;
    let copy = { status: cfg.testTransport === 'json' ? 'skipped_test' : 'pending', mailbox: '', error: '' };
    if (cfg.testTransport !== 'json') {
      try { copy = await appendSentCopy(record, cfg, payload, finalMessageId, sentDate); }
      catch (copyErr) { copy = { status: 'error', mailbox: '', error: sanitizeError(copyErr, cfg) }; }
    }
    return store.update('email_queue', record.id, {
      status: cfg.testTransport === 'json' ? 'sent_test' : 'sent',
      // Se APPEND falhar, mantém corpo criptografado só para retry da
      // cópia em Enviados; nunca reenvia o SMTP por causa disso.
      payloadCipher: copy.status === 'error' ? record.payloadCipher : null,
      error: '', sentAt: sentDate.toISOString(), from: cfg.from,
      messageId: finalMessageId,
      sentCopyStatus: copy.status, sentCopyMailbox: copy.mailbox, sentCopyError: copy.error,
      sentCopyAt: ['saved','duplicate'].includes(copy.status) ? nowIso() : null,
      sentCopyAttempts: cfg.testTransport === 'json' ? 0 : 1,
      sentCopyLastAttemptAt: cfg.testTransport === 'json' ? null : nowIso(),
      attempts: claimAttempts, lastAttemptAt: record.lastAttemptAt || nowIso(),
    });
  } catch (err) {
    const attempts = claimAttempts;
    return store.update('email_queue', record.id, {
      status: 'error', error: sanitizeError(err, cfg), attempts, lastAttemptAt: nowIso(),
      ...(attempts >= 5 ? { payloadCipher: null } : {}),
    });
  }
}

/**
 * Registra na fila e tenta enviar sem quebrar o fluxo principal.
 * O corpo fica criptografado no registro para permitir reenvio;
 * ele nunca é devolvido pela API do painel.
 */
const isDedupeEmailType = (type) => clean(type, 60).toLowerCase() === 'abandoned_checkout'
  || /confirmed|activated|refund_executed|admin_payment_confirmed|company_partnership_outreach/.test(String(type));
async function queueEmailOnce(store, { to, subject, text, html, type = 'notification', relatedId = '', attachments = [], headers = {} }) {
  const recipient = forcedRecipient(to, type);
  const isAbandoned = clean(type, 60).toLowerCase() === 'abandoned_checkout';
  // Dedupe: mesmo tipo+relacionado+destinatário já enviado não gera
  // segundo e-mail (retry de confirmação/reparo). No checkout abandonado
  // o relatedId é por dia do checkout (ver server.js): o mesmo abandono
  // nunca duplica, mas abandono em outro dia tem relatedId novo e envia.
  // 'expired' também é terminal aqui: aviso vencido não renasce.
  const cfg = await resolveMailConfig(store);
  const findExisting = async () => (await store.all('email_queue')).find(m => m.type === type
    && String(m.relatedId) === String(relatedId)
    && clean(m.to, 254).toLowerCase() === recipient
    && ['sent', 'sent_test', 'pending', 'error', 'sending', ...(isAbandoned ? ['expired'] : [])].includes(m.status));
  const resumeExisting = (existing) => {
    // Já enviado/vencido: nunca duplica. Pendente/erro/sending velho:
    // retoma o MESMO registro (antes retornava o erro para sempre e o
    // retry nunca acontecia).
    if (['sent', 'sent_test', 'expired'].includes(existing.status)) return existing;
    return deliverRecord(store, existing, cfg);
  };
  if (relatedId && isDedupeEmailType(type)) {
    const existing = await findExisting();
    if (existing) return resumeExisting(existing);
  }
  // Checkout abandonado ganha id determinístico (destinatário+relatedId):
  // corrida entre instâncias esbarra na PK (collection+id) do MySQL em
  // vez de criar um segundo registro que enviaria de novo.
  const recordId = isAbandoned && relatedId
    ? `mail_abn_${crypto.createHash('sha256').update(`${recipient}:${relatedId}`).digest('hex').slice(0, 32)}`
    : uid('mail');
  let record;
  try {
    record = await store.insert('email_queue', {
      id: recordId, to: recipient, subject: clean(subject, 200), type: clean(type, 60),
      relatedId: clean(relatedId, 80), status: 'pending', error: '',
      from: cfg.from, createdAt: nowIso(), sentAt: null, attempts: 0, lastAttemptAt: null,
      expiresAt: new Date(Date.now() + emailValidityMs(type)).toISOString(), expiredAt: null, sentCopyStatus: 'pending', sentCopyMailbox: '', sentCopyError: '', sentCopyAt: null, sentCopyAttempts: 0, sentCopyLastAttemptAt: null,
      payloadCipher: encryptText(JSON.stringify({ text: String(text || ''), html: String(html || ''), headers: (headers && typeof headers === 'object') ? headers : {},
        attachments: (Array.isArray(attachments) ? attachments : []).slice(0, 3)
          .filter(a => a && a.filename && a.contentBase64 && String(a.contentBase64).length <= 2800000)
          .map(a => ({ filename: clean(a.filename, 120), contentType: clean(a.contentType || 'application/octet-stream', 80), contentBase64: String(a.contentBase64) })) })),
    });
  } catch (err) {
    if (!isAbandoned || !relatedId) throw err;
    const winner = await findExisting().catch(() => null);
    if (!winner) throw err;
    return resumeExisting(winner);
  }
  return deliverRecord(store, record, cfg);
}
let abandonedMailChain = Promise.resolve();
function queueEmail(store, payload) {
  // Serializa só o aviso de checkout abandonado neste processo (volume
  // baixíssimo): duas chamadas concorrentes não passam juntas pela
  // checagem de dedupe. Entre instâncias vale o id determinístico.
  if (clean(payload && payload.type, 60).toLowerCase() !== 'abandoned_checkout') {
    return queueEmailOnce(store, payload);
  }
  const run = () => queueEmailOnce(store, payload);
  abandonedMailChain = abandonedMailChain.then(run, run);
  return abandonedMailChain;
}

async function retryPendingEmails(store, limit = 20) {
  const cfg = await resolveMailConfig(store);
  // Retenção: corpo de e-mails antigos some; registro fica só metadado.
  for (const record of await store.all('email_queue')) {
    if (record.payloadCipher && record.status === 'sent' && record.sentCopyStatus === 'error' && Number(record.sentCopyAttempts || 0) < 5
      && (!record.sentCopyLastAttemptAt || Date.now() - new Date(record.sentCopyLastAttemptAt) > 5*60e3)) {
      await retrySentCopy(store, record, cfg).catch(() => null);
    } else if (record.payloadCipher && ['sent', 'sent_test'].includes(record.status) && record.sentCopyStatus !== 'error') {
      await store.update('email_queue', record.id, { payloadCipher: null }).catch(() => null);
    } else if (record.payloadCipher && Date.now() - new Date(record.createdAt) > 30 * 864e5) {
      await store.update('email_queue', record.id, { payloadCipher: null }).catch(() => null);
    }
  }
  // Pendentes antigos de aviso interno gerados com destinatário pessoal
  // são redirecionados para a clínica antes de qualquer reenvio.
  for (const record of await store.all('email_queue')) {
    if (['pending', 'error'].includes(record.status)
      && isInternalEmailType(record.type)
      && forcedRecipient(record.to, record.type) !== clean(record.to, 254).toLowerCase()) {
      await store.update('email_queue', record.id, { to: forcedRecipient(record.to, record.type) });
    }
  }
  // Vencidos por tipo saem da fila de reenvio de vez (status expired,
  // corpo apagado), mesmo se já passaram do limite de tentativas.
  let expired = 0;
  for (const record of await store.all('email_queue')) {
    if (['pending', 'error', 'sending'].includes(record.status) && isEmailExpired(record)) {
      await expireEmailRecord(store, record).catch(() => null);
      expired += 1;
    }
  }
  const queue = (await store.all('email_queue'))
    .filter(m => ['pending', 'error', 'sending'].includes(m.status))
    .filter(m => m.type !== 'company_partnership_outreach') // campanha só pela fila própria (janela/quota/opt-out)
    .filter(m => !isEmailExpired(m))
    .filter(m => Number(m.attempts || 0) < 5)
    .filter(m => m.status === 'pending' || !m.lastAttemptAt || (Date.now() - new Date(m.lastAttemptAt)) > (m.status === 'sending' ? 10*60e3 : 5*60e3))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, Math.max(1, Math.min(Number(limit) || 20, 50)));
  const results = [];
  for (const record of queue) results.push(await deliverRecord(store, record, cfg));
  return {
    config: cfg,
    attempted: results.length,
    sent: results.filter(r => ['sent', 'sent_test'].includes(r.status)).length,
    pending: results.filter(r => r.status === 'pending').length,
    errors: results.filter(r => r.status === 'error').length,
    expired,
    records: results,
  };
}

async function queueEmailSafe(store, payload) {
  try { return await queueEmail(store, payload); }
  catch (err) { console.error('email_queue', sanitizeError(err)); return null; }
}

module.exports = {
  mailConfig, resolveMailConfig, publicMailStatus, publicMailStatusAsync,
  publicStatusFromConfig, saveMailConfig, removeStoredMailPassword,
  queueEmail, queueEmailSafe, retryPendingEmails, sanitizeError, CLINIC_ADMIN_EMAIL, CLINIC_PUBLIC_EMAIL, CLINIC_SMTP_FALLBACK_EMAIL, isInternalEmailType,
  emailValidityMs, emailExpiresAt, isEmailExpired,
  ADMIN_EMAIL_TEST_RECIPIENTS, isAllowedAdminEmailTestRecipient, forcedRecipient,
};
