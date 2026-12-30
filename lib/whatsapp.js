'use strict';
const crypto = require('crypto');
const normalize = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function verifySignature(rawBody, signature, appSecret) {
  if (!appSecret || !signature || !rawBody) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const digits = (v) => String(v || '').replace(/\D/g, '');
const waKey = (v) => { const d = digits(v); return /^55\d{2}9\d{8}$/.test(d) ? d.slice(0,4)+d.slice(5) : d; };
const tsIso = (v) => { const n=Number(v); return Number.isFinite(n)&&n>0 ? new Date(n*1000).toISOString() : new Date().toISOString(); };
function messageText(m) {
  if (!m || typeof m !== 'object') return '';
  const body = m.message && typeof m.message === 'object' ? m.message : m;
  const type = body.type || m.type || 'unknown';
  const part = body[type] || {};
  return body.text?.body || part.caption || part.body || part.title || part.name || part.emoji ||
    body.button?.text || body.interactive?.button_reply?.title || body.interactive?.list_reply?.title ||
    body.reaction?.emoji || body.location?.name || body.location?.address ||
    (Array.isArray(body.contacts) ? body.contacts.map(c=>c.name?.formatted_name).filter(Boolean).join(', ') : '') ||
    body.order?.text || body.system?.body || body.template?.name || '';
}
function normalizeMessage(m, opts) {
  const body = m.message && typeof m.message === 'object' ? m.message : m;
  const waId = digits(opts.waId || body.to || m.to || m.from);
  return {
    waMessageId: m.id || body.id || null, waId, from: digits(m.from || body.from), to: digits(m.to || body.to),
    direction: opts.direction, source: opts.source, live: Boolean(opts.live),
    type: body.type || m.type || 'unknown', text: messageText(m),
    timestamp: tsIso(m.timestamp || body.timestamp),
    contactName: opts.contactName || '', status: opts.status || (opts.direction === 'in' ? 'received' : 'sent'),
    originalMessageId: m.original_message_id || body.original_message_id || body.edit?.original_message_id || body.revoke?.original_message_id || null,
    mediaId: body[body.type]?.id || null,
  };
}
function parseWebhook(body) {
  const messages = [], statuses = [], contacts = [], history = { phases: [], errors: [] };
  const contactNames = {};
  for (const entry of body?.entry || []) for (const change of entry?.changes || []) {
    const field = change?.field || 'messages';
    const v = change?.value || {};
    const business = digits(v.metadata?.display_phone_number);
    for (const c of v.contacts || []) {
      const waId = digits(c.wa_id || c.user_id);
      if (!waId) continue;
      contactNames[waKey(waId)] = c.profile?.name || '';
      contacts.push({ waId, contactName: c.profile?.name || '', action: 'add', source: field });
    }
    const pushStatus = (s) => statuses.push({ waMessageId: s.id, status: String(s.status || '').toLowerCase(), recipient: digits(s.recipient_id), timestamp: s.timestamp ? tsIso(s.timestamp) : null, error: s.errors?.[0]?.title || s.errors?.[0]?.message || null });
    if (field === 'messages' || field === 'message_echoes') {
      for (const m of v.messages || []) messages.push(normalizeMessage(m, { direction:'in', source:'whatsapp', live:true, waId:m.from, contactName:contactNames[waKey(m.from)] }));
      for (const m of v.message_echoes || []) messages.push(normalizeMessage(m, { direction:'out', source:'app', live:true, waId:m.to || m.message?.to }));
      for (const s of v.statuses || []) pushStatus(s);
    } else if (field === 'smb_message_echoes') {
      for (const m of v.message_echoes || []) messages.push(normalizeMessage(m, { direction:'out', source:'app', live:true, waId:m.to || m.message?.to }));
    } else if (field === 'standby') {
      const st = v.standby || {};
      for (const m of st.messages || []) messages.push(normalizeMessage(m, { direction:'in', source:'standby', live:true, waId:m.from, contactName:contactNames[waKey(m.from)] }));
      for (const m of st.message_echoes || []) messages.push(normalizeMessage(m, { direction:'out', source:'standby', live:true, waId:m.to || m.message?.to }));
      for (const s of st.statuses || []) pushStatus(s);
    } else if (field === 'history') {
      for (const h of v.history || []) {
        if (h.metadata) history.phases.push({ phase:h.metadata.phase ?? null, chunkOrder:h.metadata.chunk_order ?? null, progress:h.metadata.progress ?? null });
        for (const e of h.errors || []) history.errors.push({ code:e.code || null, title:e.title || e.message || '' });
        for (const thread of h.threads || []) {
          const waId = digits(thread.context?.wa_id || thread.id || thread.wa_id);
          const contactName = thread.context?.username || '';
          if (waId) contacts.push({ waId, contactName, action:'add', source:'history' });
          for (const m of thread.messages || []) {
            if (m.type === 'media_placeholder') continue;
            const outbound = Boolean(m.to) || (business && waKey(m.from) === waKey(business)) || ['5531983969223','553183969223'].includes(digits(m.from));
            messages.push(normalizeMessage(m, { direction:outbound?'out':'in', source:'history', live:false, waId:waId || (outbound?m.to:m.from), contactName, status:String(m.history_context?.status || (outbound?'sent':'received')).toLowerCase() }));
          }
          for (const m of thread.message_echoes || []) messages.push(normalizeMessage(m, { direction:'out', source:'history', live:false, waId:waId || m.to || m.message?.to, contactName, status:String(m.history_context?.status || 'sent').toLowerCase() }));
        }
      }
      for (const e of v.errors || []) history.errors.push({ code:e.code || null, title:e.title || e.message || '' });
    } else if (field === 'smb_app_state_sync') {
      for (const item of v.state_sync || []) {
        if (item.type && item.type !== 'contact') continue;
        const c = item.contact || {};
        const waId = digits(c.phone_number || c.wa_id || c.user_id);
        if (waId) contacts.push({ waId, contactName:c.full_name || c.first_name || c.username || '', action:item.action || 'add', source:'contacts' });
      }
    }
  }
  return { messages, statuses, contacts, history };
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
module.exports = { verifySignature, parseWebhook, autoReply, normalize, digits, waKey, messageText };
