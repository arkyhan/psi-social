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
const WA_TIMEZONE = 'America/Sao_Paulo';
// Fechamentos conhecidos da agenda. Em 31/12/2026 não há sessão, mas o
// atendimento comercial/prospecção foi mantido por decisão do Willian; por
// isso agenda e equipe são tratados separadamente.
const WA_AGENDA_CLOSED = new Set(['2026-12-24', '2026-12-25', '2026-12-31', '2027-01-01']);
const WA_COMMERCIAL_CLOSED = new Set(['2026-12-25', '2027-01-01']);
const WA_WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function waLocalParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: WA_TIMEZONE, weekday: 'short', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type) => parts.find((x) => x.type === type)?.value || '';
  return {
    dateKey: `${get('year')}-${get('month')}-${get('day')}`,
    weekday: WA_WEEKDAYS[get('weekday')],
    hour: Number(get('hour')), minute: Number(get('minute')),
  };
}
function waDateKeyAdd(dateKey, days) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function waWeekdayOfKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function waIsBusinessDay(dateKey) {
  const wd = waWeekdayOfKey(dateKey);
  return wd >= 1 && wd <= 5 && !WA_COMMERCIAL_CLOSED.has(dateKey);
}
function waFormatDateKey(dateKey) {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}
function businessStatus(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const local = waLocalParts(Number.isNaN(date.getTime()) ? new Date() : date);
  const minutes = local.hour * 60 + local.minute;
  const commercialOpen = waIsBusinessDay(local.dateKey) && minutes >= 8 * 60 && minutes < 19 * 60;
  let nextOpeningKey = local.dateKey;
  if (!commercialOpen) {
    // Antes das 8h em dia útil, abre hoje; nos demais casos, próximo dia útil.
    if (!(waIsBusinessDay(local.dateKey) && minutes < 8 * 60)) {
      do { nextOpeningKey = waDateKeyAdd(nextOpeningKey, 1); } while (!waIsBusinessDay(nextOpeningKey));
    }
  }
  return {
    ...local, commercialOpen,
    agendaClosedToday: WA_AGENDA_CLOSED.has(local.dateKey),
    nextOpeningKey,
    nextOpeningLabel: nextOpeningKey === local.dateKey ? 'hoje, às 8h' : `${waFormatDateKey(nextOpeningKey)}, às 8h`,
  };
}
function waHumanNotice(status) {
  return status.commercialOpen
    ? 'A equipe já foi avisada e responde por aqui assim que possível.'
    : `A equipe foi avisada e responde por aqui no próximo dia útil (${status.nextOpeningLabel}).`;
}
function waMenu() {
  return 'Como posso ajudar?\n1 — Agendar consulta\n2 — Valores\n3 — Parceria para empresas\n4 — Falar com uma pessoa';
}
function autoReply(rawText, options = {}) {
  const t = normalize(rawText).trim();
  const status = businessStatus(options.now || new Date());
  const context = options.context || {};
  const minutesSince = (value) => {
    const at = value ? new Date(value).getTime() : NaN;
    const now = (options.now ? new Date(options.now) : new Date()).getTime();
    return Number.isFinite(at) ? (now - at) / 60000 : Infinity;
  };
  const recentAuto = minutesSince(context.lastAutoAt) < 30;
  const recentHuman = minutesSince(context.lastHumanAt) < 30;
  const agendaNote = status.agendaClosedToday
    ? ' Hoje a agenda de sessões está fechada; no site você já vê os próximos horários disponíveis.'
    : '';

  if (/\b(parar|sair|cancelar inscricao|nao quero receber|sem interesse|nao tenho interesse|nao temos interesse)\b/.test(t)) {
    return { kind: 'opt_out', escalate: false, text: 'Tudo bem, não enviaremos novas mensagens de divulgação para este número. Se precisar da clínica, é só chamar por aqui.' };
  }
  if (/(suicid|me matar|quero morrer|acabar com tudo|me machucar|automutil|nao quero viver)/.test(t)) {
    return { kind: 'crisis', escalate: true, text: 'Sinto muito que você esteja passando por isso. Se houver risco imediato, ligue 190 ou procure o pronto atendimento mais próximo. Você também pode ligar gratuitamente para o CVV no 188, a qualquer hora. Vou chamar uma pessoa da equipe para continuar esta conversa.' };
  }
  // Empresa que já está encaminhando internamente não precisa de menu nem textão.
  if (/(encaminh|setor responsavel|responsavel vai|avaliar e|dar retorno|passar para (o|a) (rh|direcao|responsavel))/.test(t)) {
    return { kind: 'company_forwarded', escalate: true, text: `Perfeito, obrigado pelo encaminhamento. ${waHumanNotice(status)} Se o setor responsável quiser, explicamos o formato em poucos minutos por aqui.` };
  }
  if (/^(obrigad[oa]|valeu|ok|certo|entendi|perfeito|combinado)[!. ]*$/.test(t) && (recentAuto || recentHuman)) {
    return { kind: 'acknowledgement', escalate: false, suppress: true, text: '' };
  }
  // Pessoa da equipe já assumiu há pouco: o robô não atravessa a conversa,
  // salvo crise/opt-out acima ou pedido explícito de menu.
  if (recentHuman && !/^(menu|opcoes|opções)$/.test(t)) {
    return { kind: 'human_active', escalate: true, suppress: true, text: '' };
  }

  const option = t.match(/^(?:opcao\s*)?([1-4])[.)]?$/);
  const choice = option ? option[1] : null;
  if (choice === '4' || /(humano|atendente|falar com (uma )?pessoa|responsavel|falar com alguem)/.test(t)) {
    if (recentAuto && context.lastAutoKind === 'human') return { kind: 'human', escalate: true, suppress: true, text: '' };
    return { kind: 'human', escalate: true, text: `Claro. ${waHumanNotice(status)} Se quiser adiantar, me conte em uma frase o que você precisa.` };
  }
  if (choice === '3' || /(empresa|parceria|colaborador|funcionario|convenio|rh\b|beneficio)/.test(t)) {
    return { kind: 'company', escalate: true, text: `Posso ajudar. Na parceria, o colaborador agenda sozinho pelo painel, sem trabalho extra para o RH; a consulta de R$ 160 sai por R$ 60 para o funcionário, e a empresa pode deixar o custo todo com ele, dividir ou assumir. Apresentação: https://psisocialonline.com.br/apresentacao-parceria-empresas.pdf\n${waHumanNotice(status)}` };
  }
  if (choice === '2' || /(preco|valor|quanto custa|consulta custa|custa quanto)/.test(t)) {
    return { kind: 'price', escalate: false, text: `A primeira consulta é R$ 100. As seguintes são R$ 160, sendo R$ 80 para agendar e R$ 80 antes da sessão. São 50 minutos, online.${agendaNote}\nPara ver horários: https://psisocialonline.com.br` };
  }
  if (/(casal|casais)/.test(t)) {
    return { kind: 'service_scope', escalate: false, text: 'A PSI Social atende terapia individual, ansiedade, depressão e atendimento infantil, sempre online. Não trabalhamos com terapia de casal.' };
  }
  if (/(remarcar|reagendar|cancelar|desmarcar)/.test(t)) {
    return { kind: 'reschedule', escalate: true, text: `Consigo te ajudar com isso. ${waHumanNotice(status)} Para a equipe localizar, envie seu nome completo e o dia/horário da consulta. Não envie informações clínicas por aqui.` };
  }
  if (/(pagamento|pagar|pix|cartao|boleto|comprovante)/.test(t)) {
    return { kind: 'payment', escalate: false, text: 'O pagamento é feito no agendamento pelo site, por Pix ou cartão, e a confirmação é automática — não precisa enviar comprovante. Se o pagamento já foi feito e algo não confirmou, responda 4 que uma pessoa da equipe confere.' };
  }
  if (/(link da sessao|link da consulta|videochamada|google meet|zoom|como entro)/.test(t)) {
    return { kind: 'session_link', escalate: true, text: `O link da sessão é enviado pela clínica antes do atendimento. ${waHumanNotice(status)} Se sua consulta é hoje, envie seu nome completo e o horário para a equipe localizar.` };
  }
  if (/(presencial|endereco|onde fica|clinica fica)/.test(t)) {
    return { kind: 'online_only', escalate: false, text: 'O atendimento da PSI Social é somente online, em dias úteis das 8h às 19h. Você pode ver os horários e agendar em https://psisocialonline.com.br' };
  }
  if (choice === '1' || /(agendar|marcar|horario|consulta|terapia|psicolog|infantil|ansiedade|depressao)/.test(t)) {
    return { kind: 'booking', escalate: false, text: `O atendimento é online, com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168, em sessões de 50 minutos em dias úteis das 8h às 19h.${agendaNote}\nVeja os horários livres e agende aqui: https://psisocialonline.com.br\nSe travar em alguma etapa, responda 4.` };
  }
  if (/^(menu|opcoes|opções)$/.test(t)) return { kind: 'menu', escalate: false, text: waMenu() };
  if (/^(oi|ola|bom dia|boa tarde|boa noite|opa|e ai)\b/.test(t)) {
    if (minutesSince(context.lastAutoAt) < 12 * 60) {
      return { kind: 'greeting', escalate: false, text: `Oi! Estou por aqui.\n${waMenu()}` };
    }
    return { kind: 'greeting', escalate: false, text: `Olá! Você falou com a PSI Social, clínica de psicologia online. Atendimento com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.\n${waMenu()}` };
  }
  if (recentAuto && context.lastAutoKind === 'fallback') {
    return { kind: 'fallback', escalate: true, suppress: true, text: '' };
  }
  return { kind: 'fallback', escalate: true, text: `Recebi sua mensagem. ${waHumanNotice(status)}\nEnquanto isso, se for uma destas opções, responda o número:\n${waMenu()}` };
}
module.exports = { verifySignature, parseWebhook, autoReply, businessStatus, normalize, digits, waKey, messageText };
