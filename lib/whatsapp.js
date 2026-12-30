'use strict';
const crypto = require('crypto');
const normalize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function verifySignature(rawBody, signature, appSecret) {
  if (!appSecret || !signature || !rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function parseWebhook(body) {
  const messages = [], statuses = [], contacts = {};
  for (const entry of body?.entry || []) for (const change of entry?.changes || []) {
    const v = change?.value || {};
    for (const c of v.contacts || []) if (c.wa_id) contacts[c.wa_id] = c.profile?.name || '';
    for (const m of v.messages || []) messages.push({
      waMessageId: m.id, from: String(m.from || '').replace(/\D/g, ''),
      type: m.type || 'unknown',
      text: m.text?.body || m.button?.text || m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '',
      timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString(),
      contactName: contacts[m.from] || '',
    });
    for (const s of v.statuses || []) statuses.push({ waMessageId: s.id, status: s.status, recipient: s.recipient_id, timestamp: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : null, error: s.errors?.[0]?.title || null });
  }
  return { messages, statuses };
}
// Regras simples e conservadoras (CRP): sem diagnóstico, sem promessa,
// preço só factual quando perguntado, crise encaminha CVV 188 e humano.
function autoReply(rawText) {
  const t = normalize(rawText);
  if (/\b(parar|sair|cancelar inscricao|nao quero receber)\b/.test(t)) return { kind: 'opt_out', escalate: false, text: 'Tudo bem, não enviaremos novas mensagens de divulgação para este número. Se precisar da clínica, é só chamar por aqui.' };
  if (/(suicid|me matar|quero morrer|acabar com tudo|me machucar|automutil)/.test(t)) return { kind: 'crisis', escalate: true, text: 'Sinto muito que você esteja passando por isso. Se houver risco imediato, ligue 190 ou procure o pronto atendimento mais próximo. Você também pode ligar gratuitamente para o CVV no 188, a qualquer hora. Vou chamar uma pessoa da equipe para continuar esta conversa.' };
  if (/(humano|atendente|falar com (uma )?pessoa|responsavel)/.test(t)) return { kind: 'human', escalate: true, text: 'Claro. Vou chamar uma pessoa da equipe da PSI Social para continuar por aqui em horário comercial (dias úteis, das 8h às 19h).' };
  if (/(empresa|parceria|colaborador|funcionario|conv[eê]nio|rh\b)/.test(t)) return { kind: 'company', escalate: true, text: 'Olá! A PSI Social oferece atendimento psicológico online para colaboradores, com painel próprio para a empresa cadastrar a equipe e sem trabalho extra para o RH. Posso deixar a apresentação: https://psisocialonline.com.br/apresentacao-parceria-empresas.pdf — uma pessoa da equipe continua esta conversa para explicar os formatos.' };
  if (/(preco|valor|quanto custa|consulta custa)/.test(t)) return { kind: 'price', escalate: false, text: 'Informação factual: a primeira consulta é R$ 100 e as seguintes são R$ 160 (R$ 80 para agendar e R$ 80 antes da sessão), com 50 minutos e atendimento online. Você pode ver horários e agendar em https://psisocialonline.com.br' };
  if (/(agendar|marcar|horario|consulta|terapia|psicolog)/.test(t)) return { kind: 'booking', escalate: false, text: 'Olá! O atendimento da PSI Social é online, em dias úteis das 8h às 19h, com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168. Para ver horários livres e agendar: https://psisocialonline.com.br — se preferir, uma pessoa da equipe ajuda por aqui em horário comercial.' };
  if (/^(oi|ola|bom dia|boa tarde|boa noite)\b/.test(t)) return { kind: 'greeting', escalate: false, text: 'Olá! Você falou com a PSI Social, clínica de psicologia online. Atendimento com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168, em dias úteis das 8h às 19h. Quer agendar, saber sobre parceria para empresas ou falar com uma pessoa da equipe?' };
  return { kind: 'fallback', escalate: true, text: 'Obrigado pela mensagem. Vou passar para uma pessoa da equipe da PSI Social responder por aqui em horário comercial (dias úteis, das 8h às 19h). Para agendar online: https://psisocialonline.com.br' };
}
module.exports = { verifySignature, parseWebhook, autoReply, normalize };
