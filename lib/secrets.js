'use strict';
const crypto = require('crypto');

/* Segredos nunca têm valor conhecido no código (o repositório é público).
   Produção exige SESSION_SECRET nas variáveis da hospedagem e falha
   fechado sem ele. Fora de produção, uma chave aleatória efêmera por
   processo permite rodar local sem enfraquecer produção; dados
   criptografados com ela não sobrevivem a reinício, como esperado em dev. */
let ephemeralSecret = '';

function cleanSecret(value) {
  return String(value || '').trim();
}

function isProductionEnv(env = process.env) {
  const nodeEnv = cleanSecret(env.NODE_ENV).toLowerCase();
  if (nodeEnv === 'production') return true;
  if (nodeEnv === 'development' || nodeEnv === 'test') return false;
  // Hostinger nem sempre define NODE_ENV. APP_URL pública HTTPS ou banco
  // MySQL configurado indicam produção; localhost continua desenvolvimento.
  try {
    const url = new URL(cleanSecret(env.APP_URL));
    const host = url.hostname.toLowerCase();
    if (url.protocol === 'https:' && !['localhost', '127.0.0.1', '::1'].includes(host)) return true;
  } catch (_) { /* APP_URL ausente/inválida: usa os demais sinais */ }
  return Boolean(cleanSecret(env.DB_HOST) && cleanSecret(env.DB_USER) && cleanSecret(env.DB_NAME));
}

function ephemeral() {
  if (!ephemeralSecret) ephemeralSecret = crypto.randomBytes(32).toString('hex');
  return ephemeralSecret;
}

function assertProductionSecrets(env = process.env) {
  if (isProductionEnv(env) && !cleanSecret(env.SESSION_SECRET)) {
    throw new Error('SESSION_SECRET é obrigatório em produção. Configure a variável na hospedagem e reinicie a aplicação.');
  }
}

function sessionSecret(env = process.env) {
  assertProductionSecrets(env);
  return cleanSecret(env.SESSION_SECRET) || cleanSecret(env.MAIL_SECRET) || ephemeral();
}

function mailSecret(env = process.env) {
  assertProductionSecrets(env);
  // MAIL_SECRET é opcional: sem ele, a criptografia do e-mail usa
  // SESSION_SECRET (comportamento atual em produção). Nunca há chave
  // conhecida de reserva.
  return cleanSecret(env.MAIL_SECRET) || cleanSecret(env.SESSION_SECRET) || ephemeral();
}

module.exports = { isProductionEnv, assertProductionSecrets, sessionSecret, mailSecret };
