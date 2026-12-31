'use strict';
// Hostinger compartilhada: limitar pool libuv antes de qualquer I/O/crypto.
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '2';
const express = require('express');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { createStore } = require('./lib/store');
const { resolveMailConfig, publicMailStatusAsync, publicStatusFromConfig, saveMailConfig, removeStoredMailPassword, retryPendingEmails, queueEmailSafe, ADMIN_EMAIL_TEST_RECIPIENTS, isAllowedAdminEmailTestRecipient } = require('./lib/mailer');
const { emailTemplate: buildEmailTemplate } = require('./lib/email-template');
const companyOutreach = require('./lib/company-outreach');
const { createSchedulerLockGate } = require('./lib/scheduler-gate');
const whatsapp = require('./lib/whatsapp');
const APP_VERSION = '1.0.3 (v155)';
const { assertProductionSecrets, sessionSecret, isProductionEnv } = require('./lib/secrets');
// Falha fechado: produção sem SESSION_SECRET não sobe (sem chave reserva).
assertProductionSecrets();

const app = express();
const store = createStore();
const PORT = Number(process.env.PORT || 3000);
const CANONICAL_APP_URL = 'https://psisocialonline.com.br';
const APP_URL = (() => {
  const raw = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
  // Domínio oficial ativo: env continua tendo precedência, mas o endereço
  // temporário antigo (e o www) nunca vazam para e-mails, sitemap,
  // back_urls ou notification_url do Mercado Pago.
  if (/^https:\/\/(graphic-orchid-trout-43\.hostingersite\.com|www\.psisocialonline\.com\.br)$/i.test(raw)) return CANONICAL_APP_URL;
  try { const u = new URL(raw); if (/^https?:$/.test(u.protocol)) return u.origin; } catch (_) { /* inválida: cai no fallback abaixo */ }
  // Sem APP_URL: produção usa o domínio oficial; desenvolvimento, localhost.
  return isProductionEnv() ? CANONICAL_APP_URL : `http://localhost:${PORT}`;
})();
const MP_TOKEN = String(process.env.MERCADO_PAGO_ACCESS_TOKEN || '').trim();
const IS_PRODUCTION = isProductionEnv();
const MP_API_BASE = (() => {
  const raw = String(process.env.MERCADO_PAGO_API_BASE || 'https://api.mercadopago.com').replace(/\/$/, '');
  try {
    const u = new URL(raw);
    const localStub = ['localhost','127.0.0.1','::1'].includes(u.hostname);
    // Token nunca vai para host arbitrário: produção só API oficial;
    // stub local apenas fora de produção (testes isolados).
    if (u.protocol === 'https:' && u.hostname === 'api.mercadopago.com') return raw;
    if (!IS_PRODUCTION && localStub) return raw;
  } catch (_) {}
  return 'https://api.mercadopago.com';
})();
const MP_WEBHOOK_PATH = '/api/mercado-pago/webhook';
const MP_WEBHOOK_LEGACY_PATH = '/api/webhooks/mercadopago';
// Preferências anteriores levavam payer (nome/e-mail) e podiam travar o
// botão do Checkout Pro quando divergiam da conta MP logada/recebedora.
// Só reutilizar links gerados nesta versão, sem payer.
const MP_CHECKOUT_PREFERENCE_VERSION = '20261222-no-payer-v2';
const hasCurrentMpCheckout = (payment) => Boolean(payment && payment.initPoint && payment.checkoutPreferenceVersion === MP_CHECKOUT_PREFERENCE_VERSION);
const paymentWithCurrentCheckout = (payment) => hasCurrentMpCheckout(payment) ? payment : { ...payment, initPoint: null, preferenceId: null, checkoutCreatedAt: null };
// Contas a Receber só nasce quando o cliente realmente vai ao checkout
// (preferência Mercado Pago gerada no Continuar pagamento) ou em
// agendamento manual da recepção. Visualizar plano/pré-pagamento, cotação
// e pedido criado sem checkout NÃO geram fluxo no caixa.
const paymentReachedCheckout = (payment) => Boolean(payment && (payment.manual || payment.checkoutCreatedAt || payment.preferenceId || payment.initPoint || payment.mpPaymentId));
// Segredo de assinatura do webhook (painel de desenvolvedor do Mercado Pago).
// Sem ele, o webhook segue em modo compatível (registrado em auditoria);
// com ele, assinatura inválida/ausente é rejeitada com 401.
const MP_WEBHOOK_SECRET = String(process.env.MERCADO_PAGO_WEBHOOK_SECRET || '').trim();
// WhatsApp Cloud API (API direta; número sai do app). Sem variáveis, fica
// desligado e nada é enviado. Segredos só nas variáveis da Hostinger.
const WA_VERIFY_TOKEN = String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
const WA_APP_SECRET = String(process.env.WHATSAPP_APP_SECRET || '').trim();
const WA_ACCESS_TOKEN = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
const WA_PHONE_NUMBER_ID = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
const WA_WABA_ID = String(process.env.WHATSAPP_WABA_ID || '').trim();
const WA_APP_ID = String(process.env.WHATSAPP_APP_ID || '').trim();
const WA_GRAPH_VERSION = /^v\d+\.\d+$/.test(String(process.env.WHATSAPP_GRAPH_VERSION || '')) ? process.env.WHATSAPP_GRAPH_VERSION : 'v21.0';
const WA_API_BASE = (() => { const raw=String(process.env.WHATSAPP_API_BASE||'https://graph.facebook.com').replace(/\/$/,'');
  try{const u=new URL(raw); if(u.protocol==='https:'&&u.hostname==='graph.facebook.com')return raw;
  if(!IS_PRODUCTION&&['localhost','127.0.0.1'].includes(u.hostname))return raw;}catch(_){} return 'https://graph.facebook.com'; })();
const WA_AUTO_REPLY = !['false','0','no','off'].includes(String(process.env.WHATSAPP_AUTO_REPLY ?? 'true').trim().toLowerCase());
const waConfigured = () => Boolean(WA_ACCESS_TOKEN && WA_PHONE_NUMBER_ID);
const mpTokenMode = () => !MP_TOKEN ? 'not_configured' : /^TEST-/i.test(MP_TOKEN) ? 'test' : /^APP_USR-/i.test(MP_TOKEN) ? 'production' : 'unknown';
// Lembretes automáticos por e-mail (sessão, saldo e créditos). O agendador
// interno roda na instância única; REMINDERS_ENABLED=false desliga o timer
// (o endpoint manual do admin continua disponível).
const REMINDERS_ENABLED = !['false', '0', 'no', 'off'].includes(String(process.env.REMINDERS_ENABLED ?? 'true').trim().toLowerCase());
const REMINDERS_INTERVAL_MINUTES = Math.min(1440, Math.max(1, Number(process.env.REMINDERS_INTERVAL_MINUTES || 15) || 15));
const REMINDERS_INITIAL_DELAY_SECONDS = Math.min(3600, Math.max(5, Number(process.env.REMINDERS_INITIAL_DELAY_SECONDS || 60) || 60));
const TEST_DATA_CLEANUP_CONFIRMATION = 'APAGAR DADOS DE TESTE';
// Tabelas administrativas exportáveis no backup. Fora de propósito:
// clinical_notes (prontuário), sessions e invites (tokens de acesso).
const BACKUP_TABLES = ['users', 'appointments', 'payments', 'user_plans', 'credit_ledger', 'finance_entries', 'marketing_ideas', 'settings', 'schedule_change_requests', 'waitlist_entries', 'companies', 'company_memberships', 'company_family_links', 'company_invoices', 'company_reports'];
const roundMoney = (v) => Math.round((Number(v) || 0) * 100) / 100;
const fmtBRL = (v) => roundMoney(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
/* v68 financeiro: taxas MP, eventos de estorno/contestação e serializers.
   Evento de estorno ativo subtrai do realizado como reembolso até decisão
   humana: "dinheiro saiu de vez" mantém a subtração; "foi restaurado"
   desativa o evento. Webhook repetido não duplica (chave mpId+status). */
function mpFeeInfo(body) {
  if (!body || typeof body !== 'object') return {};
  const fees = Array.isArray(body.fee_details)
    ? body.fee_details.reduce((sum, f) => sum + (Number(f && f.amount) || 0), 0) : null;
  const net = body.transaction_details && Number.isFinite(Number(body.transaction_details.net_received_amount))
    ? roundMoney(body.transaction_details.net_received_amount) : null;
  const out = {};
  if (fees !== null && Number.isFinite(fees)) out.mpFeeAmount = roundMoney(fees);
  else if (net !== null && Number.isFinite(Number(body.transaction_amount))) {
    out.mpFeeAmount = roundMoney(Math.max(0, Number(body.transaction_amount) - net));
  }
  if (net !== null) out.mpNetAmount = net;
  return out;
}
const reversalEventsOf = (payment) => (Array.isArray(payment?.mpReversalEvents) ? payment.mpReversalEvents : []);
const activeReversalEvents = (payment) => reversalEventsOf(payment)
  .filter(e => e && e.amount > 0 && e.resolution !== 'restored');
const activeReversalAmount = (payment) => roundMoney(activeReversalEvents(payment).reduce((sum, e) => sum + roundMoney(e.amount), 0));
function reversalEventSummary(e) {
  return { id: e.id, type: e.type, amount: roundMoney(e.amount), date: e.date || null,
    mpPaymentId: e.mpPaymentId || null, resolvedAt: e.resolvedAt || null,
    resolution: e.resolution || null };
}
function financeEntrySummary(entry) {
  if (!entry) return null;
  return {
    id: entry.id, type: entry.type, description: entry.description || '',
    category: entry.category || '', amount: roundMoney(entry.amount),
    date: entry.date || null, dueDate: entry.dueDate || entry.date || null,
    status: entry.status, settledAt: entry.settledAt || null,
    paymentMethod: entry.paymentMethod || entry.method || null,
    method: entry.method || entry.paymentMethod || null,
    // Observação só de lançamento manual; espelho de consulta nunca expõe
    // nota administrativa (legado pode ter adminNotes copiado aqui).
    observations: entry.appointmentId ? '' : (entry.observations || ''),
    appointmentId: entry.appointmentId || null, clientId: entry.clientId || null, companyId: entry.companyId || null, companyInvoiceId: entry.companyInvoiceId || null,
    userPlanId: entry.userPlanId || null, source: entry.source || null,
    createdBy: entry.createdBy || null, createdAt: entry.createdAt || null,
    updatedAt: entry.updatedAt || null, cancelledAt: entry.cancelledAt || null,
    manualEdited: Boolean(entry.manualEdited),
    receipt: entry.receiptFilename ? {
      filename: entry.receiptFilename, mimeType: entry.receiptMimeType || null,
      size: entry.receiptSize || null, uploadedAt: entry.receiptUploadedAt || null,
    } : null,
  };
}
const FINANCE_AMOUNT_MAX = 1000000;
function parseFinanceAmount(raw) {
  const value = roundMoney(raw);
  if (!Number.isFinite(Number(raw)) || value < 0.01) return { error: 'Informe um valor de pelo menos R$ 0,01.' };
  if (value > FINANCE_AMOUNT_MAX) return { error: `Valor acima do teto de lançamento (${fmtBRL(FINANCE_AMOUNT_MAX)}). Confira se não houve erro de digitação.` };
  return { value };
}

const PSYCHOLOGIST = { name: 'Bruna Rafaela Vieira Rocha', title: 'Psicóloga', crp: 'CRP 04/87168' };
const SERVICES = ['Terapia', 'Ansiedade', 'Depressão', 'Infantil'];
const HOURS = [8, 9, 10, 11, 14, 15, 16, 17, 18]; // 50 min; grade interna sem inícios às 12h/13h; último início 18h, termina 18h50
const LEGACY_HOURS = [8, 9, 10, 11, 14, 15, 16, 17]; // grade até v77
const CLINIC_TIME_ZONE = 'America/Sao_Paulo'; // agenda sempre neste fuso, independente do servidor
const BOOKING_HORIZON_MONTHS = 12; // agendamento aberto até ~12 meses à frente (fim daquele mês)
const BOOKING_MIN_LEAD_MS = 60 * 60e3; // antecedência mínima de 1 hora para novos agendamentos
const PAYMENT_WAIT_MINUTES = 10; // espera do pagamento: não pagou, operação expira e some
const PAYMENT_WAIT_MS = PAYMENT_WAIT_MINUTES * 60e3;
const paymentWaitExpiresAt = (from = Date.now()) => new Date(from + PAYMENT_WAIT_MS).toISOString();
const PRICES = { first: 100, follow: 160, deposit: 80 };
// v130/v132 (aprovado por Willian/Bruna): pacote quinzenal de 2 consultas
// por R$ 200 pagos de uma vez. Segunda consulta exatamente 15 dias depois,
// em horário livre escolhido pelo cliente naquele dia (não precisa ser o
// mesmo horário); cada consulta vale R$ 100 para remarcação/cancelamento/
// reembolso, sem quebrar a outra.
const BIWEEKLY_PACKAGE = { id: 'quinzenal-2', name: 'Pacote quinzenal', appointments: 2, price: 200, perAppointment: 100, intervalDays: 15 };
const isBiweeklyPackagePayment = (payment) => Boolean(payment && payment.type === 'biweekly_package');
const paymentAppointmentIds = (payment) => [...new Set([
  ...(Array.isArray(payment?.appointmentIds) ? payment.appointmentIds : []),
  ...(payment?.appointmentId ? [payment.appointmentId] : []),
].filter(Boolean))];
const paymentCoversAppointment = (payment, appointmentId) => paymentAppointmentIds(payment).includes(appointmentId);
// Valida o segundo horário do pacote: obrigatório, futuro e no dia exato
// primeira + 15 dias (dia da clínica), em qualquer horário livre da grade.
function resolveBiweeklySecondSlot(first, rawSecond) {
  const second = new Date(rawSecond || '');
  if (isNaN(second) || second <= new Date()) {
    return { error: 'Escolha também o horário da segunda consulta do pacote quinzenal (15 dias depois da primeira).' };
  }
  if (clinicDayKey(second) !== addDaysToKey(clinicDayKey(first), BIWEEKLY_PACKAGE.intervalDays)) {
    return { error: 'A segunda consulta do pacote quinzenal precisa ser exatamente 15 dias depois da primeira. Escolha um horário livre nesse dia.' };
  }
  return { second };
}
// Versão vigente dos Termos e da política de privacidade exibidos no site.
// Gravada junto do aceite (termsAcceptedAt) para prova do texto aceito;
// ao alterar os termos, subir esta versão.
const TERMS_VERSION = '1.5';
const TEST_PRODUCT = { type: 'test_product', amount: 1, description: 'Produto de teste interno — PSI Social' };
// Produção real: produto de teste DESLIGADO por padrão. Só religar de forma
// temporária e interna com TEST_PRODUCT_ENABLED=true; histórico financeiro
// de testes já confirmados continua separado no admin, fora da receita.
const TEST_PRODUCT_ENABLED = ['true', '1', 'yes', 'on'].includes(String(process.env.TEST_PRODUCT_ENABLED ?? 'false').trim().toLowerCase());
// Ferramenta temporária de validação do boleto direto: desligada por padrão.
// Só o administrador geral aciona, com BOLETO_TEST_ENABLED=true na hospedagem,
// valor fixo de R$ 5 e confirmação digitada. Dados do pagador são usados só
// na chamada ao Mercado Pago e nunca gravados em banco, auditoria ou logs.
const BOLETO_TEST_ENABLED = ['true', '1', 'yes', 'on'].includes(String(process.env.BOLETO_TEST_ENABLED ?? 'false').trim().toLowerCase());
const BOLETO_TEST_AMOUNT = 5;
const BOLETO_TEST_CONFIRMATION = 'GERAR BOLETO TESTE';
// Alternativa sem navegador (v93): somente o SHA-256 do token temporário
// fica no código; o token puro fica fora do Git. Expira em 31/12/2026.
// Desde a v95 o marcador é por pagador; v96 separa payerEmail do destinatário (HMAC do CPF, sem gravar o CPF):
// uma tentativa recusada de um pagador não bloqueia nem reaproveita a
// chave de idempotência de outro pagador.
const BOLETO_TEST_ONCE_TOKEN_SHA256 = 'c53de40f5b45662b32990a79231009db774edc9f9e2a2743b128bd0f491e047b';
const BOLETO_TEST_ONCE_EXPIRES_AT = Date.parse('2027-01-01T02:59:59.000Z');
const BOLETO_TEST_ONCE_MARKER_PREFIX = 'boleto-test-once-v96:';
const isTestPayment = (payment) => Boolean(payment && payment.type === TEST_PRODUCT.type);
const publicTestPayment = (payment) => payment ? { id: payment.id, type: TEST_PRODUCT.type, amount: 1, status: payment.status, createdAt: payment.createdAt, paidAt: payment.paidAt || null, source: payment.source || null } : null;
const PLANS = [
  { id: 'essencial', name: 'Essencial', credits: 4, price: 610, validityDays: 60, validityLabel: '60 dias' },
  { id: 'continuidade', name: 'Continuidade', credits: 8, price: 1150, validityDays: 90, validityLabel: '90 dias' },
  { id: 'semestral', name: 'Semestral', credits: 24, price: 3260, validityDays: 180, validityLabel: '6 meses' },
  { id: 'anual', name: 'Anual', credits: 48, price: 6140, validityDays: 365, validityLabel: '12 meses' },
];
/* Perfis canônicos (menor privilégio, LGPD/CRP). Papéis legados são
   migrados na inicialização e também normalizados em tempo de execução,
   para nenhuma conta existente perder acesso no deploy:
   admin→administrador_geral; finance→administrativo; hr→rh;
   reception→recepcao; psychologist→psicologo; client→cliente. */
const ROLE_ADMINISTRADOR_GERAL = 'administrador_geral';
const ROLE_ADMINISTRATIVO = 'administrativo';
const ROLE_RH = 'rh';
const ROLE_RECEPCAO = 'recepcao';
const ROLE_PSICOLOGO = 'psicologo';
const ROLE_CLIENTE = 'cliente';
const ROLE_EMPRESA = 'empresa';
const STAFF_ROLES = [ROLE_ADMINISTRADOR_GERAL, ROLE_ADMINISTRATIVO, ROLE_RH, ROLE_RECEPCAO, ROLE_PSICOLOGO];
const ALL_ROLES = [...STAFF_ROLES, ROLE_EMPRESA, ROLE_CLIENTE];
const LEGACY_ROLE_MAP = {
  admin: ROLE_ADMINISTRADOR_GERAL, administrador: ROLE_ADMINISTRADOR_GERAL,
  finance: ROLE_ADMINISTRATIVO, financeiro: ROLE_ADMINISTRATIVO,
  hr: ROLE_RH, rh: ROLE_RH,
  reception: ROLE_RECEPCAO, recepção: ROLE_RECEPCAO,
  psychologist: ROLE_PSICOLOGO, psicologa: ROLE_PSICOLOGO, 'psicóloga': ROLE_PSICOLOGO,
  client: ROLE_CLIENTE,
};
function normalizeRole(role) {
  const raw = String(role || '').trim().toLowerCase();
  return ALL_ROLES.includes(raw) ? raw : (LEGACY_ROLE_MAP[raw] || raw);
}
const ROLE_PRIORITY = [ROLE_ADMINISTRADOR_GERAL, ROLE_ADMINISTRATIVO, ROLE_RH, ROLE_RECEPCAO, ROLE_PSICOLOGO, ROLE_EMPRESA, ROLE_CLIENTE];
function normalizeRoles(input) {
  const raw = Array.isArray(input) ? input
    : input && Array.isArray(input.roles) ? input.roles
      : input && typeof input === 'object' ? [input.role]
        : String(input || '').split(',');
  const roles = [...new Set(raw.map(normalizeRole).filter(r => ALL_ROLES.includes(r)))];
  // A mesma conta pode ser equipe e cliente. A prioridade só define a área
  // principal (painel da equipe); o perfil cliente é preservado para a área
  // do cliente separada, sem rebaixar permissões de equipe.
  return ROLE_PRIORITY.filter(r => roles.includes(r));
}
function primaryRole(input) { return normalizeRoles(input)[0] || ROLE_CLIENTE; }
function userRoles(user) { return normalizeRoles(user || {}); }
function hasRole(user, role) { return userRoles(user).includes(normalizeRole(role)); }
function hasAnyRole(user, roles) { const own = userRoles(user); return (roles || []).map(normalizeRole).some(r => own.includes(r)); }
function withNormalizedRoles(user) {
  if (!user) return user;
  const roles = userRoles(user);
  return { ...user, roles, role: roles[0] || normalizeRole(user.role) };
}
function roleLabelsFor(user) { return userRoles(user).map(r => ROLE_LABELS[r] || r); }
function permissionsFor(user) { return [...new Set(userRoles(user).flatMap(r => ROLE_PERMISSIONS[r] || []))]; }
const isAdministradorGeral = (u) => hasRole(u, ROLE_ADMINISTRADOR_GERAL);
const isAdministrativo = (u) => hasRole(u, ROLE_ADMINISTRATIVO);
const isRh = (u) => hasRole(u, ROLE_RH);
const isRecepcao = (u) => hasRole(u, ROLE_RECEPCAO);
const isPsicologo = (u) => hasRole(u, ROLE_PSICOLOGO);
const isCliente = (u) => hasRole(u, ROLE_CLIENTE);
const isPureCliente = (u) => isCliente(u) && !hasAnyRole(u, STAFF_ROLES);
const ROLE_LABELS = {
  administrador_geral: 'Administrador geral', administrativo: 'Administrativo', rh: 'RH',
  recepcao: 'Recepção', psicologo: 'Psicóloga/o', empresa: 'Empresa parceira', cliente: 'Cliente',
};
/* Matriz resumida exibida em Equipe/Configurações. O enforcement real é
   sempre no servidor (requireAuth + regras por registro); a UI só esconde. */
const ROLE_PERMISSIONS = {
  administrador_geral: ['Gestão completa: equipe, agenda, clientes e pacientes manuais', 'Financeiro, planos, reembolsos e relatórios', 'Marketing, configurações, backup e auditoria', 'Aprova solicitações de alteração de horário', 'Sem anotações clínicas (prontuário é só da psicóloga)'],
  administrativo: ['Dashboard completo e financeiro operacional: contas a pagar/receber, despesas e reembolsos', 'Relatórios financeiros, fluxo de caixa e DRE', 'Leitura operacional de pacientes manuais/pagamentos pendentes', 'Sem gestão de funcionários, anotações clínicas, configurações sensíveis e marketing'],
  rh: ['Funcionários: cadastrar, listar, ficha, editar e desativar (exceto administrador geral e a si)', 'Arquivos de funcionários com acesso restrito', 'Enviar notificação interna para um funcionário ou todos e listar envios', 'Sem financeiro completo, agenda clínica, configurações ou anotações clínicas'],
  recepcao: ['Clientes e pacientes manuais: cadastrar e editar dados administrativos', 'Agendar, remarcar e cancelar conforme as regras da clínica', 'Presença administrativa, link da sessão e lembretes', 'Status de pagamento e marcar pago manual (com auditoria)', 'Lista de espera e aprovação de alteração de horário', 'Sem financeiro completo, equipe, configurações ou anotações clínicas'],
  psicologo: ['Somente a própria agenda e pacientes atribuídos', 'Ficha administrativa necessária dos próprios pacientes', 'Somente suas anotações clínicas', 'Presença/falta e link da sessão', 'Adicionar paciente manual na própria agenda', 'Solicitar alteração de horário (aprovação da recepção/administrativo/administrador geral)'],
  empresa: ['Painel leve da própria empresa: funcionários cadastrados, utilização agregada por nome/quantidade/valor, relatórios e faturas', 'Sem conteúdo clínico, diagnóstico, tipo de atendimento ou data/horário detalhado'],
  cliente: ['Site público e área do cliente no mesmo link', 'Perfil, créditos, agendamentos e link da sessão', 'Somente os próprios dados'],
};
const ROLE_MATRIX = [
  { area: 'Equipe (criar/editar/desativar)', administrador_geral: 'Sim', administrativo: 'Não', rh: 'Sim, exceto administrador geral', recepcao: 'Não', psicologo: 'Não', cliente: 'Não' },
  { area: 'Financeiro completo e relatórios', administrador_geral: 'Sim', administrativo: 'Sim', rh: 'Não', recepcao: 'Não (só status/marcar pago manual)', psicologo: 'Não (só própria agenda)', cliente: 'Só os próprios pagamentos' },
  { area: 'Agenda e pacientes', administrador_geral: 'Sim', administrativo: 'Leitura operacional', rh: 'Não', recepcao: 'Sim', psicologo: 'Só própria agenda', cliente: 'Só próprias consultas' },
  { area: 'Anotações clínicas', administrador_geral: 'Não', administrativo: 'Não', rh: 'Não', recepcao: 'Não', psicologo: 'Só as próprias', cliente: 'Não' },
  { area: 'Marketing, configurações e auditoria', administrador_geral: 'Sim', administrativo: 'Não', rh: 'Não', recepcao: 'Não', psicologo: 'Não', cliente: 'Não' },
  { area: 'Alteração de horário solicitada pela psicóloga', administrador_geral: 'Aprova', administrativo: 'Aprova', rh: 'Não', recepcao: 'Aprova', psicologo: 'Solicita', cliente: 'Não' },
];

app.disable('x-powered-by');
app.set('trust proxy', 1); // Hostinger fica atrás de proxy; necessário p/ IP real e HTTPS
const isHttpsRequest = (req) => APP_URL.startsWith('https://')
  || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  || Boolean(req.socket && req.socket.encrypted);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // 'unsafe-inline' ainda é necessário pelos handlers onclick do front vanilla;
  // remover quando os handlers forem migrados para addEventListener.
  // upgrade-insecure-requests só em HTTPS: em http local quebraria os assets.
  const csp = [
    "default-src 'self'", "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
    "font-src 'self'", "connect-src 'self'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
  ];
  if (isHttpsRequest(req)) csp.push('upgrade-insecure-requests');
  res.setHeader('Content-Security-Policy', csp.join('; '));
  if (isHttpsRequest(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Cookie');
  }
  next();
});
// CSRF defesa em profundidade: mutação cross-site é rejeitada mesmo se o
// cookie um dia mudar. Webhook do Mercado Pago é a única exceção (assinado).
app.use('/api', (req, res, next) => {
  if (!['POST','PATCH','PUT','DELETE'].includes(req.method)) return next();
  if ([MP_WEBHOOK_PATH, MP_WEBHOOK_LEGACY_PATH, '/api/whatsapp/webhook'].includes(req.path)) return next();
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') return res.status(403).json({ error: 'Requisição bloqueada por segurança.' });
  const origin = String(req.headers.origin || '');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
      if (host && originHost !== host) return res.status(403).json({ error: 'Requisição bloqueada por segurança.' });
    } catch (_) { return res.status(403).json({ error: 'Requisição bloqueada por segurança.' }); }
  }
  return next();
});
// Corpo pequeno por padrão; 4 MB só nas rotas de upload base64 (até 2 MB).
const jsonSmall = express.json({ limit: '256kb', verify: (req, res, buf) => { req.rawBody = buf; } });
const jsonUpload = express.json({ limit: '4mb' });
app.use((req, res, next) => {
  const isUpload = /\/(files|receipt)(\/|$)/.test(req.path) && ['POST','PUT','PATCH'].includes(req.method);
  return (isUpload ? jsonUpload : jsonSmall)(req, res, next);
});
// Mutex em processo: instância única na Hostinger; serializa escritas da API
// para evitar dupla reserva, crédito gasto 2x e confirmação duplicada.
let writeQueue = Promise.resolve();
const writeContext = new AsyncLocalStorage();
async function withDbWriteLock(fn) {
  if (writeContext.getStore()?.dbLockHeld) return fn();
  const release = store.acquireWriteLock ? await store.acquireWriteLock('psi-social-write', 30) : async () => {};
  if (!release) { const e = new Error('Sistema ocupado processando outra operação financeira. Tente novamente em instantes.'); e.statusCode = 503; throw e; }
  try { return await writeContext.run({ dbLockHeld: true }, fn); }
  finally { await release().catch(() => null); }
}
function runExclusiveWrite(fn) {
  if (writeContext.getStore()) return fn();
  const queued = writeQueue.then(() => withDbWriteLock(fn));
  writeQueue = queued.catch(() => null);
  return queued;
}
app.use('/api', (req, res, next) => {
  // Toda rota da API que pode ler estado financeiro e gravar passa pela
  // mesma fila (inclusive GETs mutantes/que expiram holds). Só leituras
  // públicas sem efeito ficam fora. Sem timeout que libere a fila com o
  // handler ainda gravando: disconnect/timeout não pode criar concorrência.
  if (['/health','/public','/availability/day','/availability/month'].includes(req.path)) return next();
  writeQueue = writeQueue.then(() => new Promise(resolve => {
    let done=false; const finish=()=>{ if(!done){done=true;resolve();} };
    res.on('finish', finish);
    withDbWriteLock(() => new Promise((resolveHandler, rejectHandler) => {
      let settled=false;
      const doneHandler=(err)=>{ if(!settled){settled=true; err ? rejectHandler(err) : resolveHandler();} };
      res.on('finish', () => doneHandler());
      try { writeContext.run({ dbLockHeld: true }, () => next()); }
      catch (err) { doneHandler(err); }
    })).catch(err => {
      if (!res.headersSent) res.status(err.statusCode || 503).json({ error: err.message || 'Sistema ocupado. Tente novamente.' });
      finish();
    });
  }));
});
app.use((err, req, res, next) => { // JSON malformado: erro limpo, sem stack/HTML
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({ error: 'Requisição inválida. Recarregue a página e tente novamente.' });
  }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Requisição muito grande.' });
  return next(err);
});
// Assets versionados (?v=...) podem ser cacheados por 1 ano; o HTML, nunca.
app.use((req, res, next) => {
  if (/^\/(?:app\.js|styles\.css)$/.test(req.path) && req.query.v) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  next();
});
// Gzip dos assets de texto (app.js+styles.css ~720 KB → ~170 KB no celular).
// Sem dependência nova: zlib nativo, buffer em memória por arquivo/mtime.
// Só GET/HEAD com Accept-Encoding: gzip; qualquer erro cai no static normal.
const GZIP_ASSETS = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};
const gzipCache = new Map();
app.use((req, res, next) => {
  const asset = GZIP_ASSETS[req.path];
  if (!asset || !['GET', 'HEAD'].includes(req.method)) return next();
  if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return next();
  try {
    const filePath = path.join(__dirname, 'public', asset[0]);
    const stat = fs.statSync(filePath);
    const key = `${asset[0]}:${stat.size}:${stat.mtimeMs}`;
    let entry = gzipCache.get(key);
    if (!entry) {
      entry = { body: zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }), etag: `W/"${stat.size}-${Math.floor(stat.mtimeMs)}-gzip"` };
      for (const k of gzipCache.keys()) if (k.startsWith(`${asset[0]}:`)) gzipCache.delete(k);
      gzipCache.set(key, entry);
    }
    res.setHeader('Content-Type', asset[1]);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('ETag', entry.etag);
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    if (String(req.headers['if-none-match'] || '') === entry.etag) return res.status(304).end();
    res.setHeader('Content-Length', entry.body.length);
    return res.status(200).end(req.method === 'HEAD' ? undefined : entry.body);
  } catch (_) { return next(); }
});
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: 0,
  etag: true,
  setHeaders(res, filePath) {
    if (/index\.html$/.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    } else if (/(?:app\.js|styles\.css)$/.test(filePath) && !res.getHeader('Cache-Control')) {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    } else if (/\.(?:jpg|jpeg|png|webp|svg|ico)$/i.test(filePath)) {
      // Fotos/ícones não são versionados: 7 dias equilibra velocidade no
      // celular e troca de foto (nome novo ou espera máxima de 7 dias).
      res.setHeader('Cache-Control', 'public, max-age=604800');
    } else if (/robots\.txt$/.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  },
}));
// Limite simples em memória contra força bruta/abuso (sem dependência nova).
const rateBuckets = new Map();
function rateLimit({ windowMs, max, keyFn }) {
  return (req, res, next) => {
    const now = Date.now();
    const key = keyFn(req);
    const bucket = (rateBuckets.get(key) || []).filter(t => now - t < windowMs);
    if (bucket.length >= max) {
      res.setHeader('Retry-After', String(Math.ceil((windowMs - (now - bucket[0])) / 1000)));
      return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    }
    bucket.push(now);
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 5000) { // poda oportunista p/ não crescer sem limite
      for (const [k, v] of rateBuckets) if (!v.some(t => now - t < windowMs)) rateBuckets.delete(k);
    }
    next();
  };
}
const ipKey = (prefix) => (req) => `${prefix}:${req.ip || 'sem-ip'}`;

const uid = (p) => `${p}_${crypto.randomBytes(9).toString('hex')}`;
const nowIso = () => new Date().toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(18).toString('hex'));
function verifyPassword(password, stored) {
  try {
    const [, salt, hash] = String(stored).split(':');
    const candidate = crypto.scryptSync(password, salt, 64);
    return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
  } catch (_) { return false; }
}
function validateNewPassword(password, currentPassword) {
  const value = String(password || '');
  if (value.length < 10) return 'A nova senha deve ter pelo menos 10 caracteres.';
  if (!/[A-Za-zÀ-ÿ]/.test(value) || !/\d/.test(value)) return 'A nova senha deve conter pelo menos uma letra e um número.';
  if (currentPassword && value === String(currentPassword)) return 'A nova senha deve ser diferente da senha atual.';
  return null;
}
/* Identidade do paciente (CPF/nascimento/endereço): lista sempre com CPF
   mascarado; completo só no detalhe para admin/psicóloga autorizada. */
const cpfDigits = (v) => String(v ?? '').replace(/\D/g, '');
function isValidCpf(v) {
  const d = cpfDigits(v);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const check = (len) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return (rest === 10 ? 0 : rest) === Number(d[len]);
  };
  return check(9) && check(10);
}
const formatCpf = (v) => { const d = cpfDigits(v); return d.length === 11 ? `${d.slice(0,3)}.${d.slice(3,6)}.${d.slice(6,9)}-${d.slice(9)}` : ''; };
const maskCpf = (v) => { const d = cpfDigits(v); return d.length === 11 ? `***.***.${d.slice(6,9)}-**` : ''; };
function parseBirthDate(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return { value: '' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { error: 'Informe a data de nascimento válida ou deixe em branco.' };
  const [y, m, day] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  const now = new Date();
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day
    || dt > now || y < now.getUTCFullYear() - 130) {
    return { error: 'Informe a data de nascimento válida ou deixe em branco.' };
  }
  return { value: raw };
}
/* Endereço separado (rua/número/complemento/bairro/cidade/UF/CEP),
   mantendo `address` formatado para compatibilidade com telas antigas. */
function cleanAddressParts(body = {}, existing = {}) {
  const src = body.addressParts && typeof body.addressParts === 'object' ? body.addressParts : body;
  const old = existing.addressParts && typeof existing.addressParts === 'object' ? existing.addressParts : {};
  const pick = (...names) => {
    for (const name of names) if (src[name] !== undefined) return cleanText(src[name], 120);
    for (const name of names) if (old[name] !== undefined) return cleanText(old[name], 120);
    return '';
  };
  const parts = {
    street: pick('street', 'addressStreet', 'rua'),
    number: pick('number', 'addressNumber', 'numero'),
    complement: pick('complement', 'addressComplement', 'complemento'),
    district: pick('district', 'addressDistrict', 'bairro'),
    city: pick('city', 'addressCity', 'cidade'),
    state: pick('state', 'addressState', 'uf').toUpperCase().slice(0, 2),
    zipCode: pick('zipCode', 'addressZipCode', 'cep').replace(/\D/g, '').slice(0, 8),
  };
  if (parts.state && !/^[A-Z]{2}$/.test(parts.state)) return { error: 'Informe a UF com 2 letras ou deixe em branco.' };
  if (parts.zipCode && parts.zipCode.length !== 8) return { error: 'Informe um CEP válido com 8 dígitos ou deixe em branco.' };
  return { parts };
}
function formatAddressParts(parts = {}) {
  const line1 = [parts.street, parts.number].filter(Boolean).join(', ');
  const cityState = [parts.city, parts.state].filter(Boolean).join('/');
  const zip = parts.zipCode && parts.zipCode.length === 8 ? `${parts.zipCode.slice(0,5)}-${parts.zipCode.slice(5)}` : parts.zipCode;
  return [line1, parts.complement, parts.district, cityState, zip ? `CEP ${zip}` : ''].filter(Boolean).join(' · ');
}
function ageFromBirthDate(birthDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(birthDate || ''))) return null;
  const [y, m, d] = birthDate.split('-').map(Number);
  const todayKey = clinicDayKey(new Date());
  const [ty, tm, td] = todayKey.split('-').map(Number);
  let age = ty - y;
  if (tm < m || (tm === m && td < d)) age--;
  return age >= 0 && age <= 130 ? age : null;
}
/* Lê cpf/birthDate/address do corpo; campo ausente mantém o existente. */
function patientIdentity(body, existing = {}, { allowCpf = false } = {}) {
  const cpfRaw = allowCpf ? (body.cpf === undefined ? (existing.cpf || '') : body.cpf) : (existing.cpf || '');
  const cpf = cpfDigits(cpfRaw);
  // CPF já salvo e inalterado não bloqueia edição (legado pode ter dígito
  // errado); CPF novo/alterado continua exigindo validade.
  if (cpf && cpf !== cpfDigits(existing.cpf) && !isValidCpf(cpf)) return { error: 'Informe um CPF válido ou deixe em branco.' };
  const birth = parseBirthDate(body.birthDate ?? body.dateOfBirth ?? existing.birthDate ?? '');
  if (birth.error) return birth;
  const addressPartsResult = cleanAddressParts(body, existing);
  if (addressPartsResult.error) return addressPartsResult;
  const addressParts = addressPartsResult.parts;
  const hasParts = Object.values(addressParts).some(Boolean);
  const address = hasParts ? formatAddressParts(addressParts)
    : body.address === undefined ? (existing.address || '') : cleanText(body.address, 300);
  return { cpf, birthDate: birth.value, address, addressParts, age: ageFromBirthDate(birth.value) };
}
function publicUser(u, opts = {}) {
  if (!u) return null;
  // Allowlist: campo novo no banco NÃO vaza por padrão para API/cliente.
  const rest = {
    id: u.id, name: u.name || '', email: u.email || '', phone: u.phone || '',
    status: u.status || 'active', active: u.active !== false && u.status !== 'archived' && u.status !== 'inactive',
    manual: Boolean(u.manual), manualOrigin: Boolean(u.manualOrigin), guestBooking: Boolean(u.guestBooking),
    crp: u.crp || '', bio: u.bio || '', specialties: u.specialties || [], availability: u.availability || null,
    bookable: u.bookable !== false, createdAt: u.createdAt || null, updatedAt: u.updatedAt || null,
    lastLoginAt: u.lastLoginAt || null, admissionDate: u.admissionDate || u.startDate || '',
    startDate: u.startDate || u.admissionDate || '', terminationDate: u.terminationDate || '',
    termsAcceptedAt: u.termsAcceptedAt || null, termsVersion: u.termsVersion || null, companyId: u.companyId || null,
  };
  rest.roles = userRoles(u);
  rest.role = rest.roles[0] || normalizeRole(u.role);
  rest.roleLabel = roleLabelsFor(u).join(' + ');
  rest.roleLabels = roleLabelsFor(u);
  rest.permissions = permissionsFor(u);
  rest.hasPassword = Boolean(u.passwordHash);
  rest.mustChangePassword = Boolean(u.mustChangePassword);
  if (opts.admin) {
    rest.notesAdmin = u.notesAdmin || '';
    rest.adminNotes = u.adminNotes || u.notesAdmin || '';
    rest.revenueSharePercent = u.revenueSharePercent ?? null;
    rest.salary = u.salary ?? null;
    rest.employeeNotes = u.employeeNotes || u.notesAdmin || '';
  }
  if (opts.patientDetail) {
    rest.cpf = formatCpf(u.cpf); rest.cpfMasked = maskCpf(u.cpf); rest.hasCpf = cpfDigits(u.cpf).length === 11;
    rest.birthDate = u.birthDate || u.dateOfBirth || '';
    rest.address = u.address || formatAddressParts(u.addressParts || {});
    rest.addressParts = u.addressParts || {};
    rest.age = ageFromBirthDate(rest.birthDate);
  }
  return rest;
}
const cleanText = (v, max = 300) => String(v ?? '').trim().slice(0, max);
/* Paginação/busca para listas grandes (500+ pacientes/agendamentos).
   Compatibilidade: sem page/limit/q/status/date/range na query, os
   endpoints de visão geral continuam devolvendo a lista completa como
   antes; com qualquer um deles, devolvem só a página + metadados
   { total, page, limit, totalPages, hasNext, hasPrev }. */
const normalizeSearch = (v) => String(v ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const matchesQuery = (q, parts) => !q || normalizeSearch(parts.filter(Boolean).join(' ')).includes(normalizeSearch(q));
function parsePagination(query, prefix = '', defaultLimit = 25) {
  const get = (name) => query[prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name];
  const rawPage = get('page'); const rawLimit = get('limit');
  const has = rawPage !== undefined || rawLimit !== undefined;
  const page = Math.max(1, Math.min(100000, parseInt(rawPage, 10) || 1));
  const limit = Math.max(1, Math.min(100, parseInt(rawLimit, 10) || defaultLimit));
  return { has, page, limit };
}
function paginateList(list, { page, limit }) {
  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;
  return {
    items: list.slice(start, start + limit),
    pagination: { total, page: safePage, limit, totalPages, hasNext: safePage < totalPages, hasPrev: safePage > 1 },
  };
}
const hasListParams = (query, names) => names.some(n => query[n] !== undefined && query[n] !== '');
const cleanEmail = (v) => cleanText(v, 254).toLowerCase();
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
const normalizeInviteCode = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, '');
function normalizeCrp(v) {
  const raw = cleanText(v, 30).toUpperCase().replace(/^CRP\s*/, '');
  if (!/^\d{2}\/\d{4,6}$/.test(raw)) return null;
  return `CRP ${raw}`;
}
function sanitizeAvailability(input) {
  const days = Array.isArray(input?.days) ? [...new Set(input.days.map(Number).filter(d => Number.isInteger(d) && d >= 1 && d <= 5))] : [1,2,3,4,5];
  let hours = Array.isArray(input?.hours) ? [...new Set(input.hours.map(Number).filter(h => HOURS.includes(h)))] : [...HOURS];
  // v78: quem estava na grade completa antiga (até 17h) ganha o início das
  // 18h (sessão até 18h50). Disponibilidade personalizada é preservada.
  if (hours.length === LEGACY_HOURS.length && LEGACY_HOURS.every(h => hours.includes(h))) hours = [...HOURS];
  return { days: days.sort(), hours: hours.sort((a,b)=>a-b) };
}
function sanitizeSpecialties(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const out = [...new Set(list.map(x => cleanText(x, 60)).filter(x => SERVICES.includes(x)))];
  return out.length ? out : [...SERVICES];
}
function staffSummary(u, invites = [], emailQueue = []) {
  const invite = invites.filter(i => i.userId === u.id && !i.usedAt).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
  const activationEmail = emailQueue
    .filter(m => m.relatedId === u.id && ['staff_activation','staff_access_reset'].includes(m.type))
    .sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
  return {
    ...publicUser(u, { admin: true }),
    roles: userRoles(u),
    roleLabel: roleLabelsFor(u).join(' + '),
    roleLabels: roleLabelsFor(u),
    permissions: permissionsFor(u),
    accountStatus: u.status || (u.passwordHash ? 'active' : 'pending'),
    inviteStatus: invite ? (new Date(invite.expiresAt) > new Date() ? 'pending' : 'expired') : 'none',
    inviteExpiresAt: invite ? invite.expiresAt : null,
    invitePurpose: invite ? (invite.purpose || 'activation') : null,
    activationEmailStatus: activationEmail ? activationEmail.status : 'none',
    activationEmailAt: activationEmail ? (activationEmail.sentAt || activationEmail.createdAt) : null,
    activationEmailError: activationEmail ? (activationEmail.error || '') : '',
    hasPassword: Boolean(u.passwordHash),
    mustChangePassword: Boolean(u.mustChangePassword),
    cpf: formatCpf(u.cpf), cpfMasked: maskCpf(u.cpf), birthDate: u.birthDate || '',
    age: ageFromBirthDate(u.birthDate), address: u.address || formatAddressParts(u.addressParts || {}),
    addressParts: u.addressParts || {}, admissionDate: u.admissionDate || u.startDate || '',
    startDate: u.startDate || u.admissionDate || '', terminationDate: u.terminationDate || '',
    active: u.active !== false && (u.status || 'active') !== 'inactive',
    employeeNotes: u.employeeNotes || u.notesAdmin || '',
    salary: u.salary ?? null,
  };
}
async function invalidateUserSessions(userId) {
  const sessions = await store.all('sessions');
  for (const session of sessions.filter(x => x.userId === userId)) await store.remove('sessions', session.id);
}
async function invalidateInvites(userId, reason = 'invalidated') {
  for (const inv of (await store.all('invites')).filter(i => i.userId === userId && !i.usedAt)) {
    await store.update('invites', inv.id, { usedAt: nowIso(), invalidatedAt: nowIso(), invalidatedReason: reason });
  }
}
async function makeInvite(actor, user, purpose = 'activation') {
  const invites = await store.all('invites');
  for (const old of invites.filter(i => i.userId === user.id && !i.usedAt && (i.purpose || 'activation') === purpose)) {
    await store.update('invites', old.id, { usedAt: nowIso(), invalidatedAt: nowIso(), invalidatedReason: 'replaced' });
  }
  // Token longo e aleatório para link de e-mail. Somente o hash fica no banco;
  // o valor puro existe apenas no e-mail enviado e nunca volta para o admin.
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + (purpose === 'password_reset' || purpose === 'reset' ? 1 : 7 * 24) * 3600e3).toISOString();
  await store.insert('invites', {
    id: uid('inv'), userId: user.id, email: user.email, role: primaryRole(user), roles: userRoles(user), purpose,
    tokenHash: sha(token), codeHash: sha(normalizeInviteCode(token)),
    expiresAt, createdBy: actor.id, createdAt: nowIso(),
  });
  return { token, activationUrl: `${APP_URL}/?ativar=${encodeURIComponent(token)}`, expiresAt, purpose };
}
async function getSettings() {
  const all = await store.all('settings');
  const saved = all.find(x => x.id === 'clinic');
  if (saved) {
    if (cleanEmail(saved.supportEmail || '') !== 'administrativo@psisocialonline.com.br') {
      try { await store.update('settings', 'clinic', { supportEmail: 'administrativo@psisocialonline.com.br', updatedAt: nowIso() }); } catch (_) {}
    }
    const { bookingHoldHours, ...savedClean } = saved;
    return { ...savedClean, supportEmail: 'administrativo@psisocialonline.com.br', supportWhatsapp: (!saved.supportWhatsapp || String(saved.supportWhatsapp).includes('97531')) ? '+55 31 98396-9223' : saved.supportWhatsapp, bookingHoldMinutes: PAYMENT_WAIT_MINUTES };
  }
  return {
    id: 'clinic', acceptNewBookings: true, supportEmail: 'administrativo@psisocialonline.com.br', supportWhatsapp: '+55 31 98396-9223',
    sessionLinkWindow: '24h a 2h antes', bookingHoldMinutes: PAYMENT_WAIT_MINUTES, updatedAt: null,
  };
}
async function audit(actor, action, detail) {
  try { await store.insert('audit_log', { id: uid('aud'), actorId: actor ? actor.id : null, actorRole: actor ? userRoles(actor).join('+') : 'system', action, detail: detail || '', createdAt: nowIso() }); } catch (_) {}
}
/* ---------- E-mail automático (SMTP por variáveis) ---------- */
const fmtDateTimeBr = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: CLINIC_TIME_ZONE, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function emailTemplate(title, lines, options = {}) {
  return buildEmailTemplate(title, lines, { appUrl: APP_URL, ...options });
}
async function sendTemplateEmail(to, subject, title, lines, type, relatedId = '', options = {}) {
  if (!to) return null;
  const { text, html } = emailTemplate(title, lines, options);
  return queueEmailSafe(store, { to, subject, text, html, type, relatedId, attachments: options.attachments || [], headers: options.headers || {} });
}
async function notifyAdmin(subject, title, lines, type, relatedId = '') {
  const internalType = String(type || '').startsWith('admin_') ? type : `admin_${type || 'notification'}`;
  return sendTemplateEmail('administrativo@psisocialonline.com.br', subject, title, lines, internalType, relatedId);
}
async function sendStaffActivationEmail(user, invite) {
  if (!user || !invite || !isEmail(user.email) || user.email.endsWith('@psisocial.local')) return null;
  const reset = ['reset','password_reset'].includes(invite.purpose);
  const validity = reset ? '1 hora' : '7 dias';
  return sendTemplateEmail(
    user.email,
    reset ? 'Crie uma nova senha — PSI Social' : 'Ative sua conta de equipe — PSI Social',
    reset ? 'Crie uma nova senha' : 'Bem-vinda(o) à equipe PSI Social',
    [
      `Olá, ${user.name.split(' ')[0]}.`,
      reset
        ? `Foi solicitado um novo acesso para sua conta de ${roleLabelsFor(user).join(' + ')} na PSI Social.`
        : `Sua conta de ${roleLabelsFor(user).join(' + ')} na PSI Social foi criada pelo administrador.`,
      'Para concluir, abra o link seguro abaixo e crie sua própria senha. O administrador não define nem conhece sua senha.',
      `Este link é pessoal, pode ser usado uma única vez e vale por ${validity} (até ${fmtDateTimeBr(invite.expiresAt)}).`,
      'Se você não reconhecer este cadastro, ignore este e-mail e avise a administração da PSI Social.',
      'Por segurança, nunca compartilhe este link. Senhas nunca são enviadas por e-mail.',
    ],
    invite.purpose === 'password_reset' ? 'password_reset' : reset ? 'staff_access_reset' : 'staff_activation',
    user.id,
    { ctaLabel: reset ? 'Criar nova senha' : 'Ativar minha conta e criar senha', ctaUrl: invite.activationUrl },
  );
}
/* Conta pendente/manual sem senha: reenvia link de criar senha com
   trava anti-spam (no máximo 1 a cada 2 minutos por conta). */
async function resendPendingActivation(user, source) {
  if (!user || user.passwordHash || !isEmail(user.email)) return { sent: false };
  const invites = await store.all('invites');
  const recent = invites
    .filter(i => i.userId === user.id && !i.usedAt && (i.purpose || 'activation') === 'activation')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (recent && Date.now() - new Date(recent.createdAt).getTime() < 2 * 60e3) {
    return { sent: false, cooldown: true };
  }
  const invite = await makeInvite(user, user, 'activation');
  if (hasAnyRole(user, STAFF_ROLES)) {
    await sendStaffActivationEmail(user, invite);
  } else {
    await sendTemplateEmail(user.email, 'Crie sua senha — PSI Social', 'Seu acesso à PSI Social', [
      `Olá, ${String(user.name || '').split(' ')[0]}.`,
      'Você já tem um registro na PSI Social com este e-mail. Para acessar sua área do cliente, crie sua senha pelo link seguro abaixo:',
      invite.activationUrl,
      'O link vale por 7 dias e só pode ser usado uma vez. Criar a senha é opcional: sem ativar, você pode agendar novamente pelo site informando nome, telefone e e-mail.',
      'Se não foi você, ignore este e-mail.',
    ], 'client_activation_resend', user.id);
  }
  await audit(user, 'activation_link_resent', source || 'pending_account');
  return { sent: true };
}
function publicInviteResult(invite, emailRecord) {
  if (!invite) return null;
  return {
    expiresAt: invite.expiresAt,
    purpose: invite.purpose,
    emailStatus: emailRecord ? emailRecord.status : 'not_sent',
    emailError: emailRecord ? (emailRecord.error || '') : '',
  };
}
function appointmentLines(appt, extra = []) {
  return [
    `Atendimento: ${appt.service}.`,
    `Data e horário: ${fmtDateTimeBr(appt.slot)} (sessão online de 50 minutos).`,
    appt.psychologistName ? `Profissional: ${appt.psychologistName}${appt.psychologistCrp ? `, ${appt.psychologistCrp}` : ''}.` : '',
    ...extra,
  ];
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      const raw = part.slice(i + 1).trim();
      try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); }
      catch (_) { out[part.slice(0, i).trim()] = raw; } // cookie malformado não derruba a rota
    }
  }
  return out;
}
async function currentSession(req) {
  const token = parseCookies(req).psi_session;
  if (!token) return null;
  const sessions = await store.all('sessions');
  const session = sessions.find(x => x.tokenHash === sha(token) && new Date(x.expiresAt) > new Date());
  if (!session) return null;
  const found = await store.get('users', session.userId);
  const user = found ? withNormalizedRoles(found) : null;
  return user ? { user, session } : null;
}
async function currentUser(req) {
  const current = await currentSession(req);
  return current ? current.user : null;
}
function requireAuth(roles) {
  return async (req, res, next) => {
   try {
    const current = await currentSession(req);
    if (!current) return res.status(401).json({ error: 'Faça login para continuar.' });
    const { user, session } = current;
    if ((user.status || 'active') !== 'active') return res.status(403).json({ error: 'Conta inativa ou pendente de ativação.' });
    if (user.mustChangePassword && !['/api/auth/change-password', '/api/auth/change-password/code'].includes(req.path)) {
      return res.status(403).json({ error: 'Troque a senha inicial em Minha conta para continuar.', mustChangePassword: true });
    }
    if (roles && !hasAnyRole(user, roles)) return res.status(403).json({ error: `Sem permissão: seus perfis (${roleLabelsFor(user).join(' + ')}) não podem acessar esta área.`, code: 'PERMISSION_DENIED', role: user.role, roles: user.roles });
    req.user = user;
    req.session = session;
    next();
   } catch (err) { next(err); }
  };
}
const MAX_ACTIVE_SESSIONS_PER_USER = 5;
async function createSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  const session = await store.insert('sessions', { id: uid('ses'), userId: user.id, tokenHash: sha(token), expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), createdAt: nowIso() });
  // Teto de sessões ativas por usuário: mantém a nova + as 4 mais recentes;
  // as mais antigas são encerradas (aparelho antigo pede login de novo).
  try {
    const active = (await store.all('sessions'))
      .filter(x => x.userId === user.id && new Date(x.expiresAt) > new Date())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const keep = new Set([session.id, ...active.filter(x => x.id !== session.id).slice(0, MAX_ACTIVE_SESSIONS_PER_USER - 1).map(x => x.id)]);
    for (const old of active) if (!keep.has(old.id)) await store.remove('sessions', old.id);
  } catch (_) { /* teto é defesa extra: nunca bloqueia o login */ }
  const secure = (IS_PRODUCTION || isHttpsRequest(req)) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `psi_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}${secure}`);
}
const wrap = (fn) => (req, res) => fn(req, res).catch(err => { console.error(err); res.status(500).json({ error: 'Erro interno. Tente novamente.' }); });

/* ---------- Agenda (sempre America/Sao_Paulo) ---------- */
const clinicPartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CLINIC_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
function clinicDateParts(date) {
  const parts = Object.fromEntries(clinicPartsFormatter.formatToParts(date).map(p => [p.type, p.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour) % 24, minute: Number(parts.minute), second: Number(parts.second),
  };
}
function clinicDayKey(dateOrIso) {
  // Data pura YYYY-MM-DD já é o dia da clínica; não converter via UTC
  // (meia-noite UTC ainda é o dia anterior em Brasília).
  if (typeof dateOrIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOrIso)) return dateOrIso;
  const p = clinicDateParts(dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso));
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
function clinicMonthKey(dateOrIso) { return clinicDayKey(dateOrIso).slice(0, 7); }
function clinicTimeZoneOffsetMs(date) {
  const p = clinicDateParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
// Converte uma data/hora de parede em São Paulo para o instante UTC correto,
// sem depender do TZ do servidor (Hostinger pode rodar em UTC).
function clinicWallTimeToUtc(year, month, day, hour, minute = 0) {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = wallAsUtc - clinicTimeZoneOffsetMs(new Date(wallAsUtc));
  utc = wallAsUtc - clinicTimeZoneOffsetMs(new Date(utc));
  return new Date(utc);
}
function isHoliday(month, day) {
  // Só 25/12 e 01/01. Feriados de 2027 (Carnaval, Semana Santa, Corpus
  // Christi etc.) NÃO foram fechados: aguardando decisão do Willian.
  return (month === 12 && day === 25) || (month === 1 && day === 1);
}
/* Fechamentos pontuais decididos pela clínica (vésperas de 2026):
   dia inteiro sem atendimento, na agenda pública e na manual.
   Consultas já existentes nessas datas NÃO são canceladas por esta regra. */
const CLINIC_CLOSED_DATES = new Set(['2026-12-24', '2026-12-31']);
function isClinicClosedDateKey(dateKey) { return CLINIC_CLOSED_DATES.has(dateKey); }
function isClinicClosedSlot(slotDate) {
  return slotDate instanceof Date && !isNaN(slotDate) && isClinicClosedDateKey(clinicDayKey(slotDate));
}
async function psychologistProfiles() {
  const users = await store.all('users');
  return users.filter(u => hasRole(u, 'psicologo') && (u.status || 'active') === 'active' && u.bookable !== false && u.crp);
}
/* Janela de agendamento: de hoje (São Paulo) até o fim do mês que fica
   BOOKING_HORIZON_MONTHS à frente — ex.: em dez/2026 dá para agendar
   qualquer dia útil de dez/2027, sem carregar um ano de horários. */
function bookingWindow(now = new Date()) {
  const today = clinicDateParts(now);
  const minDate = `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
  const limit = new Date(Date.UTC(today.year, today.month - 1 + BOOKING_HORIZON_MONTHS + 1, 0));
  const maxDate = `${limit.getUTCFullYear()}-${String(limit.getUTCMonth() + 1).padStart(2, '0')}-${String(limit.getUTCDate()).padStart(2, '0')}`;
  return { minDate, maxDate, horizonMonths: BOOKING_HORIZON_MONTHS, minLeadMinutes: BOOKING_MIN_LEAD_MS / 60000, timeZone: CLINIC_TIME_ZONE };
}
function parseDateKey(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() + 1 !== month || calendar.getUTCDate() !== day) return null;
  return { year, month, day, weekday: calendar.getUTCDay(), key: `${m[1]}-${m[2]}-${m[3]}` };
}
function addDaysToKey(key, days) {
  const parsed = parseDateKey(key);
  const calendar = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
  return `${calendar.getUTCFullYear()}-${String(calendar.getUTCMonth() + 1).padStart(2, '0')}-${String(calendar.getUTCDate()).padStart(2, '0')}`;
}

/* v104 funil agregado e privado: só contagens diárias por etapa.
   Visita/clique usam sessão anônima do navegador, rotativa por dia e
   guardada apenas como HMAC com a data (sem IP, user-agent, página,
   atendimento ou qualquer dado de saúde). Checkout/pago deduplicam por
   pagamento (hash). Registros diários somem após 90 dias. */
let funnelWriteQueue = Promise.resolve();
const funnelHash = (dateKey, value) => crypto.createHmac('sha256', sessionSecret())
  .update(`funnel:${dateKey}:${value}`).digest('hex');
function recordFunnelEvent(stage, dedupeValue) {
  if (!['visits','bookingClicks','checkouts','paid'].includes(stage) || !dedupeValue) return Promise.resolve(false);
  const run = async () => {
    const dateKey = clinicDayKey(new Date());
    const id = `funnel_${dateKey}`;
    const hash = funnelHash(dateKey, String(dedupeValue));
    const existing = await store.get('funnel_daily', id).catch(() => null);
    const doc = existing || { id, date: dateKey, visits: [], bookingClicks: [], checkouts: [], paid: [], createdAt: nowIso() };
    const list = Array.isArray(doc[stage]) ? doc[stage] : [];
    if (list.includes(hash)) return false;
    doc[stage] = [...list, hash];
    doc.updatedAt = nowIso();
    if (existing) await store.update('funnel_daily', id, doc);
    else await store.insert('funnel_daily', doc);
    const cutoff = addDaysToKey(dateKey, -90);
    for (const old of await store.all('funnel_daily').catch(() => [])) {
      if (old.date && old.date < cutoff) await store.remove('funnel_daily', old.id).catch(() => null);
    }
    return true;
  };
  funnelWriteQueue = funnelWriteQueue.then(run, run).catch(() => false);
  return funnelWriteQueue;
}
async function funnelSummary() {
  const rows = await store.all('funnel_daily').catch(() => []);
  const byDate = new Map(rows.map(r => [r.date, r]));
  const today = clinicDayKey(new Date());
  const period = (days) => {
    const out = { visits: 0, bookingClicks: 0, checkouts: 0, paid: 0 };
    for (let i = 0; i < days; i++) {
      const row = byDate.get(addDaysToKey(today, -i));
      if (!row) continue;
      for (const k of Object.keys(out)) out[k] += Array.isArray(row[k]) ? row[k].length : 0;
    }
    const pct = (a, b) => b > 0 ? Math.round((a / b) * 1000) / 10 : null;
    return { days, ...out,
      clickRate: pct(out.bookingClicks, out.visits),
      checkoutRate: pct(out.checkouts, out.bookingClicks),
      paidRate: pct(out.paid, out.checkouts),
      conversionRate: pct(out.paid, out.visits) };
  };
  return { today: period(1), last7: period(7), last30: period(30), startedAt: rows.map(r => r.date).filter(Boolean).sort()[0] || today };
}
const funnelEligiblePayment = (payment) => Boolean(payment && !payment.manual && !isTestPayment(payment)
  && !payment.companyInvoiceId && (payment.appointmentId || payment.userPlanId)
  && !/saldo restante/i.test(payment.description || ''));
/* Contexto de disponibilidade de uma psicóloga: reservas vigentes uma única
   vez, para responder dia/mês/próximo dia sem reler o banco a cada data. */
async function availabilityContext(psychologistId = null, excludeAppointmentId = null, { includePaused = false } = {}) {
  const [appointments, psychologists] = await Promise.all([store.all('appointments'), psychologistProfiles()]);
  let psych = psychologistId ? psychologists.find(u => u.id === psychologistId) : psychologists[0] || null;
  if (!psych && psychologistId && includePaused) {
    // bookable=false pausa só a captação pública nova: quem já é paciente
    // remarca e a equipe agenda manual na agenda dela normalmente.
    const found = await store.get('users', psychologistId).catch(() => null);
    if (found && hasRole(found, 'psicologo') && (found.status || 'active') === 'active' && normalizeCrp(found.crp)) psych = found;
  }
  const now = new Date();
  // Intervalos ocupados (sessão de 50 min): consulta manual em horário
  // quebrado (ex.: 8h30) também bloqueia os horários públicos sobrepostos.
  const excludeIds = new Set([].concat(excludeAppointmentId || []).filter(Boolean));
  const busy = appointments
    .filter(a => !excludeIds.has(a.id))
    .filter(a => a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > now))
    .filter(a => psych && a.psychologistId === psych.id)
    .map(a => {
      const start = new Date(a.slot).getTime();
      return { start, end: start + 50 * 60e3 };
    })
    .filter(x => Number.isFinite(x.start));
  const taken = new Set(busy.map(x => new Date(x.start).toISOString()));
  return { psych, availability: sanitizeAvailability(psych?.availability), taken, busy, now, window: bookingWindow(now) };
}
function dayAvailability(ctx, dateKey) {
  const parsed = parseDateKey(dateKey);
  if (!parsed) return null;
  // Grade completa do dia (ideia do sistema de referência): todos os
  // horários aparecem como livre, ocupado ou indisponível; só livre marca.
  // `slots` continua sendo só os livres (contrato antigo preservado).
  const base = { date: parsed.key, weekday: parsed.weekday, slots: [], schedule: [] };
  let dayReason = '';
  if (parsed.key < ctx.window.minDate) dayReason = 'past';
  else if (parsed.key > ctx.window.maxDate) dayReason = 'beyond_horizon';
  else if (isClinicClosedDateKey(parsed.key)) dayReason = 'closed';
  else if (isHoliday(parsed.month, parsed.day)) dayReason = 'holiday';
  else if (!ctx.availability.days.includes(parsed.weekday)) dayReason = 'weekend';
  const earliest = ctx.now.getTime() + BOOKING_MIN_LEAD_MS;
  for (const h of HOURS) {
    const slot = clinicWallTimeToUtc(parsed.year, parsed.month, parsed.day, h, 0);
    const start = slot.getTime();
    let status = 'livre';
    if (dayReason || !ctx.availability.hours.includes(h) || start < earliest) status = 'indisponivel';
    else if ((ctx.busy || []).some(x => start < x.end && x.start < start + 50 * 60e3)) status = 'ocupado';
    if (status === 'livre') base.slots.push(slot.toISOString());
    base.schedule.push({ slot: slot.toISOString(), hour: h, status });
  }
  return { ...base, reason: dayReason || (base.slots.length ? 'ok' : 'full') };
}
function nextAvailableDate(ctx, fromKey) {
  let key = fromKey < ctx.window.minDate ? ctx.window.minDate : fromKey;
  while (key <= ctx.window.maxDate) {
    if (dayAvailability(ctx, key).slots.length) return key;
    key = addDaysToKey(key, 1);
  }
  return null;
}
async function availableSlots(days = 14, psychologistId = null) {
  const ctx = await availabilityContext(psychologistId);
  const out = [];
  for (let i = 0; i < days; i++) {
    out.push(...dayAvailability(ctx, addDaysToKey(ctx.window.minDate, i)).slots);
  }
  return out;
}
/* Validação autoritativa de um horário escolhido (agendar/remarcar),
   inclusive datas longínquas dentro da janela de ~12 meses. */
async function isSlotAvailable(slotDate, psychologistId, excludeAppointmentId = null) {
  if (!(slotDate instanceof Date) || isNaN(slotDate) || !psychologistId) return false;
  const ctx = await availabilityContext(psychologistId, excludeAppointmentId, { includePaused: true });
  if (!ctx.psych) return false;
  return dayAvailability(ctx, clinicDayKey(slotDate)).slots.includes(slotDate.toISOString());
}
/* Espera do pagamento: 10 minutos. Não pagou, a operação é cancelada e
   some de agenda, contas a pagar/receber e histórico de pagamentos:
   apaga reserva/plano/pagamento pendente e vínculos operacionais.
   Resta só auditoria mínima (IDs, sem dados pessoais). Pago nunca é
   tocado; pagamento aprovado depois da expiração vira alerta órfão. */
let expireChain = Promise.resolve();
function expireHolds() {
  // GET público/cliente também expira, mas sempre na mesma fila das
  // escritas: nunca apaga operação no meio de webhook/checkout. Dentro
  // de uma mutação já estamos na fila (AsyncLocalStorage), sem deadlock.
  if (!writeContext.getStore()) {
    const queued = writeQueue.then(() => withDbWriteLock(() => expireHolds()));
    writeQueue = queued.catch(() => null);
    return queued;
  }
  const run = expireChain.then(() => runExclusiveWrite(() => expireUnpaidOperations()));
  expireChain = run.catch(() => null);
  return run;
}
function expireHoldsFromScheduler() { return expireHolds(); }
/* Antes de apagar operação vencida que chegou ao checkout, reconcilia no
   Mercado Pago: aprovado no minuto 9 com webhook atrasado confirma em vez
   de sumir. Falha de consulta adia a exclusão (retry a cada 5 min, teto
   de 2h) para não liberar horário já pago. */
async function reconcilePaymentBeforeExpire(payment) {
  if (!payment || payment.status === 'paid') return 'clear';
  if (payment.needsRefundReview) return 'defer-review';
  if (!MP_TOKEN || !paymentReachedCheckout(payment) || payment.manual) return 'clear';
  const nowMs = Date.now();
  const lastTry = new Date(payment.reconcileLastAttemptAt || '').getTime();
  if (Number.isFinite(lastTry) && nowMs - lastTry < 5 * 60e3) return 'defer';
  const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
  if (status < 200 || status >= 300) {
    const firstDefer = new Date(payment.reconcileDeferSince || '').getTime();
    if (Number.isFinite(firstDefer) && nowMs - firstDefer > 2 * 3600e3) {
      await audit(null, 'payment_reconcile_gave_up', payment.id);
      await notifyAdmin('Reconciliação Mercado Pago falhou — PSI Social', 'Verificar pagamento', [`Não foi possível reconciliar o pagamento ${payment.id} antes da expiração. Verifique no Mercado Pago.`], 'admin_reconcile_failed', payment.id).catch(() => null);
      return 'clear';
    }
    await store.update('payments', payment.id, {
      reconcileLastAttemptAt: nowIso(),
      reconcileDeferSince: payment.reconcileDeferSince || nowIso(),
    }).catch(() => null);
    return 'defer';
  }
  const approved = (body.results || []).find(x => x.status === 'approved'
    && (!x.currency_id || x.currency_id === 'BRL')
    && Math.abs(Number(x.transaction_amount) - payment.amount) <= 0.01
    && ['bank_transfer','credit_card','debit_card','account_money'].includes(x.payment_type_id || 'bank_transfer'));
  if (!approved) return 'clear';
  await confirmPayment(payment, 'mercadopago-reconcile-expire', {
    mpPaymentId: approved.id, mpStatus: approved.status, mpDateApproved: approved.date_approved || null, mpAmount: approved.transaction_amount, mpBody: approved,
  });
  return 'confirmed';
}
async function reconcilePaymentsBeforeExpire(payments) {
  for (const pay of payments) {
    const result = await reconcilePaymentBeforeExpire(pay);
    if (result === 'confirmed') return 'confirmed';
    if (result === 'defer' || result === 'defer-review') return 'defer';
  }
  return 'clear';
}
async function deleteRelatedOperational(relatedIds) {
  const ids = new Set(relatedIds.filter(Boolean));
  if (!ids.size) return;
  for (const n of (await store.all('notifications')).filter(x => ids.has(x.relatedId))) {
    await store.remove('notifications', n.id);
  }
  for (const m of (await store.all('email_queue')).filter(x => ids.has(x.relatedId))) {
    await store.remove('email_queue', m.id);
  }
  for (const r of (await store.all('schedule_change_requests')).filter(x => ids.has(x.appointmentId))) {
    await store.remove('schedule_change_requests', r.id);
  }
  for (const e of (await store.all('finance_entries')).filter(x => ids.has(x.appointmentId))) {
    await store.remove('finance_entries', e.id);
  }
}
/* v101: cadastro provisório do checkout (guestBooking, sem senha) que
   nunca virou cliente some junto com a operação vencida. Só apaga se
   NÃO houver nenhum histórico/vínculo: consultas, pagamentos, planos,
   créditos, notas, arquivos, empresa/familiar, lista de espera ou
   pedidos de remarcação. Conta com senha ou qualquer referência fica. */
async function cleanupProvisionalGuestUsers() {
  const users = await store.all('users');
  const cutoff = Date.now() - PAYMENT_WAIT_MS;
  const candidates = users.filter(u => u.guestBooking && !u.passwordHash
    && ['pending', 'inactive'].includes(u.status || 'pending')
    && !hasAnyRole(u, STAFF_ROLES)
    && new Date(u.createdAt || '').getTime() <= cutoff);
  if (!candidates.length) return 0;
  const [appointments, payments, userPlans, creditLedger, clinicalNotes, patientFiles,
    memberships, familyLinks, waitlist, scheduleRequests, financeEntries] = await Promise.all([
    store.all('appointments'), store.all('payments'), store.all('user_plans'),
    store.all('credit_ledger'), store.all('clinical_notes'), store.all('patient_files'),
    store.all('company_memberships'), store.all('company_family_links'),
    store.all('waitlist_entries'), store.all('schedule_change_requests'), store.all('finance_entries'),
  ]);
  const referenced = (id) =>
    appointments.some(a => a.clientId === id)
    || payments.some(x => x.userId === id)
    || userPlans.some(x => x.userId === id)
    || creditLedger.some(x => x.userId === id)
    || clinicalNotes.some(x => x.clientId === id || x.patientId === id)
    || patientFiles.some(x => x.clientId === id || x.patientId === id || x.userId === id)
    || memberships.some(x => x.userId === id || x.employeeUserId === id)
    || familyLinks.some(x => x.userId === id || x.familyUserId === id || x.employeeUserId === id)
    || waitlist.some(x => x.clientId === id || x.userId === id)
    || scheduleRequests.some(x => x.clientId === id || x.userId === id)
    || financeEntries.some(x => x.clientId === id);
  let removed = 0;
  for (const user of candidates) {
    if (referenced(user.id)) continue;
    for (const sess of (await store.all('sessions')).filter(x => x.userId === user.id)) await store.remove('sessions', sess.id);
    for (const inv of (await store.all('invites')).filter(x => x.userId === user.id)) await store.remove('invites', inv.id);
    for (const code of (await store.all('password_change_codes')).filter(x => x.userId === user.id)) await store.remove('password_change_codes', code.id);
    for (const n of (await store.all('notifications')).filter(x => x.userId === user.id)) await store.remove('notifications', n.id);
    for (const m of (await store.all('email_queue')).filter(x => x.userId === user.id || (user.email && x.to === user.email && x.relatedId === user.id))) await store.remove('email_queue', m.id);
    await store.remove('users', user.id);
    removed++;
    await audit(null, 'provisional_guest_user_removed', user.id);
  }
  return removed;
}
/* v101 checkout abandonado: fila mínima separada (só nome/e-mail/link),
   porque o cadastro provisório é apagado aos 10 min. Um único e-mail
   30 min após o checkout, sem desconto/pressão (CRP), apagando o registro
   após envio ou expiração (24h). Não recria cliente. Opt-out guarda só
   HMAC do e-mail. Não envia se pagou/agendou depois do checkout.
   v113 anti-duplicidade (em 24/12 o mesmo aviso saiu 2x no mesmo segundo):
   três travas independentes, porque nenhuma sozinha cobre corrida entre
   requisições/instâncias e linhas duplicadas legadas —
   1) fila: id pendente determinístico por e-mail (PK no MySQL barra a
      segunda inserção concorrente) + serialização neste processo;
   2) processamento: agrupa pendentes por e-mail, mantém só o checkout
      mais recente, apaga duplicados e envia no máximo 1 por e-mail/run;
   3) mailer: relatedId por dia do checkout (America/Sao_Paulo) com
      dedupe em lib/mailer.js — mesmo abandono nunca duplica, mas um
      abandono legítimo em outro dia gera relatedId novo e pode enviar.
      Dia do checkout (não do envio): duplicado/retry processado depois
      da meia-noite continua no mesmo balde do abandono original. */
const abandonedEmailHash = (email) => crypto.createHmac('sha256', sessionSecret())
  .update(`abandoned-checkout:${cleanEmail(email)}`).digest('hex');
const abandonedPendingId = (email) => `abn_${abandonedEmailHash(email).slice(0, 32)}`;
function abandonedRelatedId(row) {
  const checkoutMs = new Date(row.checkoutAt || row.createdAt || '').getTime();
  const day = clinicDayKey(Number.isFinite(checkoutMs) ? new Date(checkoutMs) : new Date());
  // Domínio próprio: o relatedId gravado na fila de e-mail não é o token
  // de opt-out nem um prefixo dele.
  const hash = crypto.createHmac('sha256', sessionSecret())
    .update(`abandoned-checkout-related:${cleanEmail(row.email)}:${day}`).digest('hex');
  return `abandoned:${hash.slice(0, 32)}:${day}`;
}
const abandonedCheckoutMs = (row) => {
  const ms = new Date(row.checkoutAt || row.createdAt || '').getTime();
  return Number.isFinite(ms) ? ms : 0;
};
async function queueAbandonedCheckoutEmailOnce({ name, email }) {
  const clean = cleanEmail(email);
  if (!isEmail(clean)) return null;
  const rows = await store.all('abandoned_checkouts').catch(() => []);
  if (rows.some(r => r.type === 'optout' && r.emailHash === abandonedEmailHash(clean))) return null;
  const now = Date.now();
  const payload = {
    type: 'pending', name: cleanText(name || '', 80), email: clean,
    link: `${APP_URL}/#agendar`,
    checkoutAt: new Date(now).toISOString(),
    sendAfter: new Date(now + 30 * 60e3).toISOString(),
    expiresAt: new Date(now + 24 * 3600e3).toISOString(),
    updatedAt: nowIso(),
  };
  // Reabandono atualiza o pendente existente (relógio de 30 min corre do
  // checkout mais recente) e limpa duplicados legados do mesmo e-mail.
  const mergeIntoPending = async (pendingRows) => {
    const keep = pendingRows.find(r => r.id === abandonedPendingId(clean))
      || [...pendingRows].sort((a, b) => abandonedCheckoutMs(b) - abandonedCheckoutMs(a))[0];
    const updated = await store.update('abandoned_checkouts', keep.id, payload);
    for (const dup of pendingRows.filter(r => r.id !== keep.id)) {
      await store.remove('abandoned_checkouts', dup.id).catch(() => null);
    }
    return updated;
  };
  const pending = rows.filter(r => r.type === 'pending' && cleanEmail(r.email) === clean);
  if (pending.length) return mergeIntoPending(pending);
  try {
    return await store.insert('abandoned_checkouts', {
      id: abandonedPendingId(clean), ...payload, createdAt: nowIso(),
    });
  } catch (err) {
    // Corrida entre instâncias: outra inseriu o mesmo id determinístico
    // (PK collection+id) entre a leitura e a inserção. Relê e funde na
    // linha vencedora em vez de criar uma segunda pendente.
    const fresh = await store.all('abandoned_checkouts').catch(() => []);
    if (fresh.some(r => r.type === 'optout' && r.emailHash === abandonedEmailHash(clean))) return null;
    const winners = fresh.filter(r => r.type === 'pending' && cleanEmail(r.email) === clean);
    if (!winners.length) throw err;
    return mergeIntoPending(winners);
  }
}
let abandonedQueueChain = Promise.resolve();
function queueAbandonedCheckoutEmail(input) {
  const run = () => queueAbandonedCheckoutEmailOnce(input);
  abandonedQueueChain = abandonedQueueChain.then(run, run);
  return abandonedQueueChain;
}
async function processAbandonedCheckoutsOnce() {
  const rows = await store.all('abandoned_checkouts').catch(() => []);
  const now = Date.now();
  let sent = 0; let suppressed = 0; let expired = 0; let duplicatesRemoved = 0;
  const optoutHashes = new Set(rows.filter(r => r.type === 'optout').map(r => r.emailHash));
  const pendingByEmail = new Map();
  for (const row of rows.filter(r => r.type === 'pending')) {
    const email = cleanEmail(row.email);
    if (!pendingByEmail.has(email)) pendingByEmail.set(email, []);
    pendingByEmail.get(email).push(row);
  }
  for (const [email, group] of pendingByEmail) {
    // Só o checkout mais recente vale: é dele que correm os 30 min, a
    // expiração de 24h e a supressão por pagamento/agendamento posterior.
    const [canonical, ...duplicates] = [...group]
      .sort((a, b) => abandonedCheckoutMs(b) - abandonedCheckoutMs(a));
    for (const dup of duplicates) {
      await store.remove('abandoned_checkouts', dup.id).catch(() => null);
      duplicatesRemoved++;
    }
    const row = { ...canonical, email };
    if (!isEmail(email) || optoutHashes.has(abandonedEmailHash(email))) {
      await store.remove('abandoned_checkouts', row.id); suppressed++; continue;
    }
    if (new Date(row.expiresAt).getTime() <= now) {
      await store.remove('abandoned_checkouts', row.id); expired++; continue;
    }
    if (new Date(row.sendAfter).getTime() > now) continue;
    const since = new Date(row.checkoutAt).getTime() - 60e3;
    const [users, appointments, payments] = await Promise.all([
      store.all('users'), store.all('appointments'), store.all('payments'),
    ]);
    const userIds = new Set(users.filter(u => cleanEmail(u.email) === row.email).map(u => u.id));
    const bookedAfter = appointments.some(a => (userIds.has(a.clientId) || cleanEmail(a.clientEmail) === row.email)
      && ['confirmed', 'completed'].includes(a.status)
      && new Date(a.createdAt || '').getTime() >= since);
    const paidAfter = payments.some(pay => userIds.has(pay.userId) && pay.status === 'paid'
      && new Date(pay.paidAt || pay.createdAt || '').getTime() >= since);
    if (bookedAfter || paidAfter) {
      await store.remove('abandoned_checkouts', row.id); suppressed++; continue;
    }
    const optoutToken = abandonedEmailHash(row.email);
    await sendTemplateEmail(row.email, 'Sua consulta na PSI Social — quando quiser continuar',
      'Sem pressa: seu agendamento pode ser retomado', [
        `Olá, ${(row.name || '').split(' ')[0] || 'tudo bem'}.`,
        'Notamos que você começou um agendamento na PSI Social e não concluiu o pagamento. O horário reservado foi liberado, sem nenhuma cobrança.',
        'Se ainda fizer sentido para você, é só escolher um novo dia e horário pelo site. Sem desconto, sem prazo e sem pressão: no seu tempo.',
        'Atendimento online com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.',
        `Se preferir não receber este tipo de aviso, cancele aqui: ${APP_URL}/api/public/abandoned-checkout/opt-out?token=${optoutToken}`,
        'Este é um aviso único. Seus dados desta tentativa são apagados após este envio.',
      ], 'abandoned_checkout', abandonedRelatedId(row), { ctaLabel: 'Agendar consulta', ctaUrl: row.link || `${APP_URL}/#agendar` });
    await store.remove('abandoned_checkouts', row.id);
    sent++;
  }
  return { sent, suppressed, expired, duplicatesRemoved };
}
let abandonedProcessChain = Promise.resolve();
function processAbandonedCheckouts() {
  const run = () => processAbandonedCheckoutsOnce();
  abandonedProcessChain = abandonedProcessChain.then(run, run);
  return abandonedProcessChain;
}
app.get('/api/public/abandoned-checkout/opt-out', wrap(async (req, res) => {
  const token = cleanText(req.query.token || '', 128).toLowerCase();
  const rows = await store.all('abandoned_checkouts').catch(() => []);
  const pending = rows.filter(r => r.type === 'pending' && abandonedEmailHash(r.email) === token);
  // Token é HMAC do e-mail: sem conhecer o e-mail não dá para forjar.
  // Registra opt-out só se havia fila pendente correspondente. Remove
  // TODOS os pendentes do e-mail (duplicados legados inclusive).
  if (pending.length) {
    for (const row of pending) await store.remove('abandoned_checkouts', row.id);
    if (!rows.some(r => r.type === 'optout' && r.emailHash === token)) {
      // Id determinístico: cliques concorrentes não duplicam o opt-out.
      await store.insert('abandoned_checkouts', {
        id: `abn_optout_${token.slice(0, 32)}`, type: 'optout', emailHash: token, createdAt: nowIso(),
      }).catch(() => null);
    }
  }
  res.type('html').send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>PSI Social</title><body style="font-family:system-ui;padding:2rem"><h1>Pronto.</h1><p>Você não receberá mais avisos de agendamento não concluído da PSI Social.</p></body></html>');
}));
async function reconcileAppointmentPaymentsForCancel(apptId) {
  const pays=(await store.all('payments')).filter(p=>paymentCoversAppointment(p, apptId) && p.status==='pending' && !p.manual && paymentReachedCheckout(p));
  if (!pays.length) return true;
  if (!MP_TOKEN) return false;
  for (const payment of pays) {
    const {status,body}=await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
    if (status<200||status>=300) return false;
    const approved=(body.results||[]).find(x=>x.status==='approved' && (!x.currency_id||x.currency_id==='BRL') && ['bank_transfer','credit_card','debit_card','account_money'].includes(x.payment_type_id||'bank_transfer') && (Math.abs(Number(x.transaction_amount)-payment.amount)<=0.01 || (payment.convertedFromPending && Math.abs(Number(x.transaction_amount)-roundMoney(payment.originalAmount??payment.amount))<=0.01)));
    if (approved) await confirmPayment(payment,'mercadopago-reconcile-cancel',{mpPaymentId:approved.id,mpStatus:approved.status,mpDateApproved:approved.date_approved||null,mpAmount:approved.transaction_amount,mpBody:approved});
  }
  return true;
}
async function reconcilePendingPaymentsPeriodic() {
  if (!MP_TOKEN) return {checked:0,confirmed:0};
  const now=Date.now(); let checked=0,confirmed=0;
  const payments=await store.all('payments');
  const pending=payments.filter(p=>p.status==='pending'&&!p.manual&&paymentReachedCheckout(p)&&now-new Date(p.createdAt).getTime()>2*60e3&&now-new Date(p.createdAt).getTime()<7*864e5).slice(0,50);
  for (const payment of pending) {
    checked++;
    const {status,body}=await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
    if (status<200||status>=300) continue;
    const approved=(body.results||[]).find(x=>x.status==='approved');
    if (approved) { const out=await confirmMercadoPagoPaymentById(approved.id,'mercadopago-periodic-reconcile'); if(out===true)confirmed++; }
  }
  const paidRecent=payments.filter(p=>p.status==='paid'&&p.mpPaymentId&&now-new Date(p.paidAt||p.createdAt).getTime()<30*864e5).sort((a,b)=>String(a.mpReconciledAt||'').localeCompare(String(b.mpReconciledAt||''))).slice(0,20);
  for (const payment of paidRecent) { checked++; await confirmMercadoPagoPaymentById(payment.mpPaymentId,'mercadopago-periodic-reconcile'); await store.update('payments',payment.id,{mpReconciledAt:nowIso()}).catch(()=>null); }
  const processing=payments.filter(p=>p.status==='paid'&&p.confirmationState==='processing'&&now-new Date(p.confirmationStartedAt||p.paidAt||p.createdAt).getTime()>2*60e3).slice(0,20);
  for (const payment of processing) await confirmPayment(payment,'confirmation-repair',{}).catch(()=>null);
  for (const invoice of (await store.all('company_invoices')).filter(i=>i.status==='pending').slice(0,50)) await reconcileCompanyInvoice(invoice).catch(()=>null);
  await reconcileAllPendingRefunds().catch(()=>null);
  return {checked,confirmed};
}
async function expireUnpaidOperations() {
  const nowMs = Date.now();
  const deadlineOf = (...isos) => {
    const times = isos.map(v => new Date(v || '').getTime()).filter(Number.isFinite);
    return times.length ? Math.min(...times) : Infinity;
  };
  const createdDeadline = (record) => {
    const t = new Date(record?.createdAt || '').getTime();
    return Number.isFinite(t) ? t + PAYMENT_WAIT_MS : Infinity;
  };
  // Reservas online não pagas (inclui legado de 2h: vale o menor prazo).
  for (const a of await store.all('appointments')) {
    const unpaidHeld = a.status === 'held' && !(Number(a.paidAmount) > 0);
    const legacyExpired = a.status === 'expired' && !(Number(a.paidAmount) > 0);
    if (!unpaidHeld && !legacyExpired) continue;
    // holdExpiresAt é o prazo autoritativo: remarcar reserva renova os
    // 10 minutos de verdade. Legado sem o campo cai para createdAt+10.
    const holdDeadline = a.holdExpiresAt ? new Date(a.holdExpiresAt).getTime() : createdDeadline(a);
    if (unpaidHeld && holdDeadline > nowMs) continue;
    const pays = (await store.all('payments')).filter(x => paymentCoversAppointment(x, a.id) && x.status !== 'paid');
    if (await reconcilePaymentsBeforeExpire(pays) !== 'clear') continue;
    // Relê: a reconciliação pode ter confirmado o pacote (as duas consultas).
    const fresh = await store.get('appointments', a.id).catch(() => null);
    if (!fresh || fresh.status === 'confirmed' || Number(fresh.paidAmount) > 0) continue;
    // Pacote quinzenal não pago expira inteiro: as duas reservas e o
    // pagamento único somem juntos, sem deixar a segunda travada.
    const groupIds = a.packageId
      ? (await store.all('appointments')).filter(x => x.packageId === a.packageId && x.status === 'held' && !(Number(x.paidAmount) > 0)).map(x => x.id)
      : [a.id];
    const idsToDelete = [...new Set([a.id, ...groupIds])];
    await deleteRelatedOperational([...idsToDelete, ...pays.map(x => x.id)]);
    for (const pay of pays) await store.remove('payments', pay.id);
    for (const id of idsToDelete) await store.remove('appointments', id);
    await audit(null, 'hold_expired', idsToDelete.join(','));
  }
  // Planos aguardando pagamento: 10 min da criação do pedido/checkout.
  for (const up of await store.all('user_plans')) {
    if (!['pending', 'expired', 'cancelled'].includes(up.status)) continue;
    if (up.status === 'pending' && createdDeadline(up) > nowMs) continue;
    const pays = (await store.all('payments')).filter(x => x.userPlanId === up.id && x.status !== 'paid');
    if (pays.some(x => x.status === 'paid')) continue;
    if (await reconcilePaymentsBeforeExpire(pays) !== 'clear') continue;
    await deleteRelatedOperational([up.id, ...pays.map(x => x.id)]);
    for (const pay of pays) await store.remove('payments', pay.id);
    await store.remove('user_plans', up.id);
    if (up.status === 'pending') await audit(null, 'plan_payment_expired', up.id);
  }
  // Checkout vencido de saldo/manual/teste: apaga só o pagamento pendente
  // (consulta confirmada/manual e seu A Receber combinado permanecem;
  // um novo link pode ser gerado). Legado expirado/cancelado não pago
  // também sai do histórico financeiro.
  for (const pay of await store.all('payments')) {
    if (pay.status === 'paid') continue;
    const checkoutDeadline = pay.preferenceExpiresAt
      ? new Date(pay.preferenceExpiresAt).getTime()
      : pay.checkoutCreatedAt ? new Date(pay.checkoutCreatedAt).getTime() + PAYMENT_WAIT_MS : Infinity;
    const expiredCheckout = pay.status === 'pending' && checkoutDeadline <= nowMs;
    const legacyDead = ['expired', 'cancelled'].includes(pay.status) && !pay.needsRefundReview;
    if (!expiredCheckout && !legacyDead) continue;
    if (expiredCheckout && await reconcilePaymentBeforeExpire(pay) !== 'clear') continue;
    await deleteRelatedOperational([pay.id]);
    await store.remove('payments', pay.id);
    if (expiredCheckout) await audit(null, 'payment_checkout_expired', pay.id);
  }
  // Operação vencida apagada (já reconciliada acima): cadastro
  // provisório sem histórico também sai, fora de Contas a receber.
  await cleanupProvisionalGuestUsers().catch(() => null);
}

/* ---------- Pagamentos ---------- */
async function insertLedgerOnce(id, row) {
  const existing = await store.get('credit_ledger', id).catch(() => null);
  if (existing) return existing;
  try { return await store.insert('credit_ledger', { id, ...row, createdAt: nowIso() }); }
  catch { return store.get('credit_ledger', id).catch(() => null); }
}
async function confirmPayment(paymentInput, source, mpInfo = {}) {
  // Relê o registro: expiração/webhook concorrentes não confirmam estado velho.
  const payment = await store.get('payments', paymentInput.id).catch(() => null);
  if (!payment) {
    // Registro apagado pela expiração: nunca confirmar estado fantasma.
    if (mpInfo && mpInfo.mpPaymentId) await alertOrphanMpPayment(mpInfo.mpPaymentId, paymentInput.id, paymentInput.amount, source).catch(() => null);
    return { ...paymentInput, status: 'expired', orphan: true, needsRefundReview: true };
  }
  const mpPaymentId = mpInfo && mpInfo.mpPaymentId ? String(mpInfo.mpPaymentId) : '';
  if (payment.status === 'paid') {
    // Reparo de confirmação parcial: pago mas consulta/plano não ativou.
    const apptsRepair = await Promise.all(paymentAppointmentIds(payment).map(id => store.get('appointments', id).catch(() => null)));
    const planRepair = payment.userPlanId ? await store.get('user_plans', payment.userPlanId).catch(() => null) : null;
    const needsRepair = apptsRepair.some(a => a && a.status === 'held') || (planRepair && planRepair.status === 'pending') || payment.confirmationState === 'processing';
    if (!needsRepair) {
    if (mpPaymentId && payment.mpPaymentId && String(payment.mpPaymentId) !== mpPaymentId) {
      // Segundo pagamento aprovado no mesmo registro = duplicidade real.
      const dup = [...(Array.isArray(payment.mpDuplicateIds) ? payment.mpDuplicateIds : []), mpPaymentId];
      await audit(null, 'payment_duplicate_mp', `${payment.id}:${mpPaymentId}`);
      await notifyAdmin('Pagamento duplicado no Mercado Pago', 'Pagamento duplicado', [`Pagamento ${payment.id} recebeu um segundo pagamento aprovado (${mpPaymentId}). Verifique e reembolse o duplicado.`]).catch(() => null);
      return store.update('payments', payment.id, { mpDuplicateIds: dup, needsRefundReview: true });
    }
    if (mpPaymentId && !payment.mpPaymentId) {
      // Baixa manual que converteu o checkout pendente + webhook aprovado
      // do mesmo valor: é o mesmo dinheiro se confirmando, não duplicidade.
      const mpAmount = Number(mpInfo && mpInfo.mpAmount);
      const expected = roundMoney(payment.originalAmount ?? payment.amount);
      if (payment.convertedFromPending && Number.isFinite(mpAmount) && Math.abs(mpAmount - expected) <= 0.01
        && roundMoney(payment.amount) >= expected - 0.01) {
        await audit(null, 'payment_mp_confirmed_after_manual', `${payment.id}:${mpPaymentId}`);
        return store.update('payments', payment.id, {
          mpPaymentId, mpStatus: cleanText(mpInfo.mpStatus || 'approved', 40),
          mpDateApproved: mpInfo.mpDateApproved || null, ...mpFeeInfo(mpInfo.mpBody),
        });
      }
      const paidViaMp = String(payment.source || '').startsWith('mercadopago');
      if (!paidViaMp) {
        // Já pago manualmente/por outra via e o link MP também foi pago:
        // duplicidade real, nunca só preencher o ID em silêncio.
        const dup = [...(Array.isArray(payment.mpDuplicateIds) ? payment.mpDuplicateIds : []), mpPaymentId];
        await audit(null, 'payment_duplicate_mp', `${payment.id}:${mpPaymentId}`);
        await notifyAdmin('Pagamento duplicado (manual + Mercado Pago)', 'Pagamento duplicado', [`Pagamento ${payment.id} já estava pago e recebeu também pagamento aprovado no Mercado Pago (${mpPaymentId}). Verifique e reembolse o duplicado.`]).catch(() => null);
        return store.update('payments', payment.id, { mpDuplicateIds: dup, needsRefundReview: true });
      }
      return store.update('payments', payment.id, {
        mpPaymentId, mpStatus: cleanText(mpInfo.mpStatus || payment.mpStatus || 'approved', 40),
        mpDateApproved: mpInfo.mpDateApproved || payment.mpDateApproved || null, ...mpFeeInfo(mpInfo.mpBody),
      });
    }
    return payment; // idempotente
    }
  }
  if (payment.status !== 'pending') {
    await audit(null, 'payment_confirm_blocked_status', `${payment.id}:${payment.status}`);
    if (mpPaymentId) await notifyAdmin('Pagamento aprovado sem destino (órfão)', 'Pagamento órfão', [`Pagamento ${payment.id} está ${payment.status}, mas o Mercado Pago aprovou ${mpPaymentId}. Reembolse ou reaproveite manualmente.`]).catch(() => null);
    if (mpPaymentId && paymentAppointmentIds(payment).length) {
      // Pacote: o reembolso devido se divide R$ 100/R$ 100 entre as duas.
      const totalAdd = roundMoney(mpInfo.mpAmount ?? payment.amount);
      const ids = paymentAppointmentIds(payment);
      for (const id of ids) {
        const cancelledAppt = await store.get('appointments', id).catch(() => null);
        if (cancelledAppt && cancelledAppt.status === 'cancelled' && !(cancelledAppt.refundHistory || []).some(h => h.mpPaymentId === mpPaymentId)) {
          const add = isBiweeklyPackagePayment(payment) ? BIWEEKLY_PACKAGE.perAppointment : totalAdd;
          await store.update('appointments', cancelledAppt.id, { refundAmount: roundMoney((cancelledAppt.refundAmount || 0) + add), refundStatus: 'pending',
            refundHistory: [...(cancelledAppt.refundHistory || []), { id: uid('rfd'), amount: 0, requestedAmount: add, status: 'due', mpPaymentId, createdAt: nowIso() }] });
        }
      }
    }
    return store.update('payments', payment.id, { needsRefundReview: true, ...(mpPaymentId ? { mpOrphanId: mpPaymentId } : {}) });
  }
  if (isTestPayment(payment) && Math.abs(Number(payment.amount) - TEST_PRODUCT.amount) > 0.001) {
    await audit(null, 'test_payment_amount_rejected', payment.id);
    throw new Error('Valor do pagamento de teste divergente.');
  }
  if (payment.userPlanId) {
    const upCheck = await store.get('user_plans', payment.userPlanId);
    if (!upCheck || !PLANS.some(pl => pl.id === upCheck.planId)) throw new Error('Plano do pagamento não encontrado.');
    if (upCheck.status !== 'pending') {
      await audit(null, 'plan_confirm_blocked_status', `${payment.id}:${upCheck.status}`);
      await notifyAdmin('Pagamento de plano sem ativação', 'Plano não ativado', [`Pagamento ${payment.id}: plano está ${upCheck.status}; não foi reativado. Verifique reembolso.`]).catch(() => null);
      return store.update('payments', payment.id, { needsRefundReview: true, ...(mpPaymentId ? { mpOrphanId: mpPaymentId } : {}) });
    }
  }
  if (paymentAppointmentIds(payment).length && payment.status !== 'paid') {
    const destAppts = await Promise.all(paymentAppointmentIds(payment).map(id => store.get('appointments', id).catch(() => null)));
    const badDest = destAppts.find(a => !a || !['held', 'confirmed'].includes(a.status));
    if (badDest !== undefined && (destAppts.some(a => !a) || badDest)) {
      await audit(null, 'payment_confirm_blocked_appointment', `${payment.id}:${badDest ? badDest.status : 'missing'}`);
      await notifyAdmin('Pagamento aprovado sem consulta ativa', 'Pagamento para revisão', [`Pagamento ${payment.id} foi aprovado, mas uma consulta do pagamento está ${badDest ? badDest.status : 'inexistente'}. Verifique reembolso/aproveitamento.`]).catch(() => null);
      return store.update('payments', payment.id, { needsRefundReview: true, ...(mpPaymentId ? { mpOrphanId: mpPaymentId } : {}) });
    }
    if (isBiweeklyPackagePayment(payment)
      && (destAppts.length !== BIWEEKLY_PACKAGE.appointments || Math.abs(roundMoney(payment.amount) - BIWEEKLY_PACKAGE.price) > 0.01)) {
      await audit(null, 'biweekly_package_confirm_blocked', `${payment.id}:appts=${destAppts.length}:amount=${payment.amount}`);
      await notifyAdmin('Pacote quinzenal para revisão', 'Pagamento para revisão', [`Pagamento ${payment.id} do pacote quinzenal está divergente (consultas/valor). Verifique antes de confirmar.`]).catch(() => null);
      return store.update('payments', payment.id, { needsRefundReview: true, ...(mpPaymentId ? { mpOrphanId: mpPaymentId } : {}) });
    }
  }
  if (payment.status === 'pending' && payment.appointmentId && !isBiweeklyPackagePayment(payment) && !payment.appliedToAppointmentAt) {
    const apptDue = await store.get('appointments', payment.appointmentId).catch(() => null);
    if (apptDue) {
      const dueTotal = apptDue.corporate ? Number(apptDue.corporate.employeeAmount || 0) : Number(apptDue.price || 0);
      const excess = roundMoney((apptDue.paidAmount || 0) + Number(payment.amount || 0) - dueTotal);
      if (dueTotal > 0 && excess > 0.01) {
        await audit(null, 'payment_overpayment_duplicate', `${payment.id}:excess=${excess}:mp=${mpPaymentId}`);
        await notifyAdmin('Pagamento duplicado/excedente — PSI Social', 'Pagamento excedente', [`Pagamento ${payment.id} excede o devido da consulta em ${fmtBRL(excess)} (baixa manual parcial + link integral ou duplicidade). Não foi aplicado de novo; verifique reembolso do excedente.`]).catch(() => null);
        return store.update('payments', payment.id, { status: 'paid', paidAt: nowIso(), source, needsRefundReview: true, duplicateExcessAmount: excess,
          ...(mpPaymentId ? { mpPaymentId, mpStatus: cleanText(mpInfo.mpStatus || 'approved', 40), mpDateApproved: mpInfo.mpDateApproved || null, ...mpFeeInfo(mpInfo.mpBody) } : {}) });
      }
    }
  }
  const paid = payment.status === 'paid' ? payment : await store.updateIf('payments', payment.id, 'status', ['pending'], {
    status: 'paid', paidAt: nowIso(), source, confirmationState: 'processing', confirmationStartedAt: nowIso(),
    ...(mpPaymentId ? {
      mpPaymentId,
      mpStatus: cleanText(mpInfo.mpStatus || 'approved', 40),
      mpDateApproved: mpInfo.mpDateApproved || null, ...mpFeeInfo(mpInfo.mpBody),
    } : {}),
  });
  if (!paid) return confirmPayment(paymentInput, source, mpInfo);
  let confirmedAppt = null; const confirmedAppts = []; let activatedPlan = null; let activatedUserPlan = null;
  for (const appointmentId of paymentAppointmentIds(payment)) {
    const appt = await store.get('appointments', appointmentId);
    if (appt && ['held', 'confirmed'].includes(appt.status)) {
      // Pacote quinzenal: R$ 200 de uma vez, R$ 100 alocados em cada consulta.
      const allocation = isBiweeklyPackagePayment(payment) ? BIWEEKLY_PACKAGE.perAppointment : roundMoney(payment.amount);
      const appliedIds = Array.isArray(payment.appliedAppointmentIds) ? payment.appliedAppointmentIds : [];
      const alreadyApplied = appliedIds.includes(appt.id)
        || (!isBiweeklyPackagePayment(payment) && Boolean(payment.appliedToAppointmentAt))
        || (Array.isArray(appt.paymentHistory) && appt.paymentHistory.some(h => h.paymentId === payment.id && h.action === 'paid_via_mercadopago'));
      const clientDueTotal = appt.corporate ? Number(appt.corporate.employeeAmount || 0) : (appt.price || 0);
      const nextPaidAmount = roundMoney(Math.min(clientDueTotal || Infinity, (appt.paidAmount || 0) + (alreadyApplied ? 0 : allocation)));
      const remaining = roundMoney(Math.max(0, clientDueTotal - nextPaidAmount));
      const updatedAppt = await store.update('appointments', appt.id, {
        status: 'confirmed',
        paidAmount: nextPaidAmount,
        remainingDue: remaining,
        ...(isBiweeklyPackagePayment(payment) ? { packagePaymentId: payment.id } : {}),
        // Consulta manual paga pelo link do MP entra no mesmo fluxo financeiro.
        // No pacote, o histórico por consulta é a trava de idempotência da alocação.
        ...((appt.manual || isBiweeklyPackagePayment(payment)) ? {
          paymentStatus: remaining <= 0 ? 'paid' : 'partially_paid',
          paymentMethod: 'mercadopago',
          paidAt: remaining <= 0 ? nowIso() : (appt.paidAt || null),
          paymentHistory: alreadyApplied ? (appt.paymentHistory || []) : [...(Array.isArray(appt.paymentHistory) ? appt.paymentHistory : []), {
            action: 'paid_via_mercadopago', amount: allocation,
            date: nowIso(), method: 'mercadopago', paymentId: payment.id, at: nowIso(),
          }],
        } : {}),
      });
      confirmedAppts.push(updatedAppt);
      if (!alreadyApplied) {
        payment.appliedAppointmentIds = [...new Set([...appliedIds, appt.id])];
        await store.update('payments', payment.id, {
          appliedToAppointmentAt: nowIso(), appliedAppointmentIds: payment.appliedAppointmentIds,
        }).catch(() => null);
      }
    }
  }
  confirmedAppt = confirmedAppts[0] || null;
  if (payment.userPlanId) {
    const up = await store.get('user_plans', payment.userPlanId);
    if (up && up.status === 'pending') {
      const plan = PLANS.find(p => p.id === up.planId);
      activatedPlan = plan;
      activatedUserPlan = await store.updateIf('user_plans', up.id, 'status', ['pending'], {
        status: 'active', creditsTotal: plan.credits, creditsRemaining: plan.credits,
        activatedAt: nowIso(), expiresAt: new Date(Date.now() + plan.validityDays * 864e5).toISOString(),
      }) || await store.get('user_plans', up.id);
      await insertLedgerOnce(`crd_plan_${payment.id}`, { userId: up.userId, userPlanId: up.id, paymentId: payment.id, delta: plan.credits, reason: `Plano ${plan.name} ativado` });
    }
  }
  for (const apptConfirmed of confirmedAppts) {
    if (typeof syncAppointmentReceivable === 'function') await syncAppointmentReceivable(apptConfirmed, null);
    if (apptConfirmed.psychologistId && !apptConfirmed.psychNotifiedAt) {
      await store.update('appointments', apptConfirmed.id, { psychNotifiedAt: nowIso(), psychologistDecision: apptConfirmed.psychologistDecision || 'pending' }).catch(() => null);
      await createInternalNotifications({ userIds: [apptConfirmed.psychologistId], type: 'novo_agendamento', title: 'Novo agendamento', body: `${apptConfirmed.clientName || 'Paciente'} · ${apptConfirmed.service || 'Consulta'} · ${fmtDateTimeBr(apptConfirmed.slot)}${isBiweeklyPackagePayment(payment) ? ` · pacote quinzenal (${apptConfirmed.packageIndex || ''}/2)` : ''}. Já está na sua agenda/lista; Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: apptConfirmed.id }).catch(() => null);
    }
  }
  await audit(null, isTestPayment(payment) ? 'test_payment_confirmed' : 'payment_confirmed', `${payment.id} via ${source}`);
  if (funnelEligiblePayment(payment) && source !== 'manual-admin') await recordFunnelEvent('paid', `payment:${payment.id}`).catch(() => null);
  const payer = await store.get('users', payment.userId).catch(() => null);
  let activationLines = [];
  if (payer && payer.email && !payer.passwordHash && hasRole(payer, 'cliente') && !isTestPayment(payment)) {
    const validInvite = (await store.all('invites')).some(i => i.userId === payer.id && !i.usedAt
      && (i.purpose || 'activation') === 'activation' && new Date(i.expiresAt) > new Date());
    if (validInvite) {
      // Não invalidar o link do e-mail anterior a cada novo pagamento.
      activationLines = ['O link para criar sua senha (opcional) já foi enviado em e-mail anterior. Se não encontrar, use Entrar no site para receber um novo.'];
    } else {
      const invite = await makeInvite(payer, payer, 'activation');
      activationLines = [
        'Se quiser acessar sua área do cliente, crie sua senha pelo link seguro abaixo (opcional):',
        invite.activationUrl,
        'O link vale por 7 dias e só pode ser usado uma vez. Criar a senha é opcional: sem ativar, sua consulta continua confirmada e você pode agendar novamente pelo site informando nome, telefone e e-mail.',
      ];
      await audit(payer, 'client_activation_link_sent', payment.id);
    }
  }
  if (payer && payer.email) {
    if (isTestPayment(payment)) {
      await sendTemplateEmail(payer.email, 'Pagamento de teste confirmado — PSI Social', 'Pagamento de teste confirmado', [
        `Olá, ${payer.name.split(' ')[0]}.`,
        'O pagamento de teste interno de R$ 1,00 foi reconhecido pelo sistema.',
        `Confirmado em ${fmtDateTimeBr(paid.paidAt)}.`,
        'Este teste não libera consulta nem créditos.',
      ], 'test_payment_confirmed', payment.id);
    } else if (activatedPlan && activatedUserPlan) {
      await sendTemplateEmail(payer.email, 'Plano ativado — PSI Social', 'Seus créditos foram ativados', [
        `Olá, ${payer.name.split(' ')[0]}.`,
        `O pagamento foi confirmado e o plano ${activatedPlan.name} está ativo com ${activatedPlan.credits} créditos de consulta.`,
        `Validade: ${fmtDateTimeBr(activatedUserPlan.expiresAt)}.`,
        'Você já pode agendar usando um crédito na sua área do cliente.',
        ...activationLines,
      ], 'plan_activated', payment.id);
    } else {
      const isPackage = isBiweeklyPackagePayment(payment) && confirmedAppts.length > 1;
      await sendTemplateEmail(payer.email, isPackage ? 'Consultas confirmadas — PSI Social' : confirmedAppt ? 'Consulta confirmada — PSI Social' : 'Pagamento confirmado — PSI Social', isPackage ? 'Suas duas consultas estão confirmadas' : confirmedAppt ? 'Sua consulta está confirmada' : 'Pagamento confirmado', [
        `Olá, ${payer.name.split(' ')[0]}.`,
        'Recebemos a confirmação do seu pagamento.',
        ...(isPackage
          ? [`Pacote quinzenal: 2 consultas por ${fmtBRL(BIWEEKLY_PACKAGE.price)}, pagas de uma vez (${fmtBRL(BIWEEKLY_PACKAGE.perAppointment)} por consulta).`,
            ...confirmedAppts.flatMap((a, i) => appointmentLines(a, [`Consulta ${i + 1} de 2 do pacote quinzenal.`])),
            'O link de cada sessão será enviado entre 24h e 2h antes. Remarcar ou cancelar uma consulta segue a regra normal, sem alterar a outra.']
          : confirmedAppt ? appointmentLines(confirmedAppt, ['Sua consulta está confirmada. O link da sessão será enviado entre 24h e 2h antes.']) : []),
        !isPackage && confirmedAppt && confirmedAppt.remainingDue > 0 ? 'Ainda há saldo restante a pagar antes da consulta, conforme mostrado na sua área do cliente.' : '',
        ...activationLines,
      ], 'payment_confirmed', payment.id);
    }
  }
  // v103: aviso interno somente após pagamento confirmado (nunca ao
  // iniciar checkout/agendamento pendente), uma vez por pagamento.
  await notifyAdmin(isTestPayment(payment) ? 'Pagamento de teste confirmado — PSI Social' : 'Pagamento confirmado — PSI Social', isTestPayment(payment) ? 'Pagamento de teste confirmado' : 'Pagamento confirmado', [
    'Status: pagamento confirmado.',
    payer ? `Cliente: ${payer.name}.` : '',
    payer?.email ? `E-mail: ${payer.email}.` : '',
    payer?.phone ? `Telefone/WhatsApp: ${payer.phone}.` : '',
    `Descrição: ${payment.description || 'Pagamento PSI Social'}.`,
    `Valor pago: ${fmtBRL(paid.amount ?? payment.amount)}.`,
    paid.paidAt ? `Confirmado em: ${fmtDateTimeBr(paid.paidAt)}.` : '',
    ...(isTestPayment(payment) ? ['Teste interno; não libera consulta nem créditos.'] : []),
    activatedPlan ? `Plano ativado: ${activatedPlan.name} (${activatedPlan.credits} créditos).` : '',
    ...confirmedAppts.flatMap(a => appointmentLines(a, [
      a.remainingDue > 0 ? `Saldo restante: ${fmtBRL(a.remainingDue)}.` : 'Sem saldo restante nesta consulta.',
    ])),
  ], 'admin_payment_confirmed', payment.id);
  return store.update('payments', payment.id, { confirmationState: 'completed', confirmationCompletedAt: nowIso() }) || paid;
}
function sanitizeMpText(value, max = 300) {
  let text = String(value ?? '');
  // Nunca deixar token/credencial/e-mail vazar para console, auditoria ou cliente,
  // mesmo se a API devolver algum desses dados dentro de message/cause.
  if (MP_TOKEN) text = text.split(MP_TOKEN).join('[redacted]');
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:APP_USR|TEST)-[A-Za-z0-9._-]+\b/g, '[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/([?&](?:access_token|token|password|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, max);
}
function sanitizeMpCause(cause) {
  if (!Array.isArray(cause)) return [];
  return cause.slice(0, 5).map(item => {
    if (!item || typeof item !== 'object') return { description: sanitizeMpText(item, 240) };
    const out = {};
    for (const key of ['code', 'description', 'message', 'error']) {
      if (item[key] !== undefined && item[key] !== null && item[key] !== '') out[key] = sanitizeMpText(item[key], key === 'code' ? 80 : 240);
    }
    return out;
  }).filter(item => Object.keys(item).length);
}
function mpErrorInfo(status, body, fallbackMessage = 'Erro ao comunicar com o Mercado Pago.') {
  const source = body && typeof body === 'object' ? body : {};
  const cause = sanitizeMpCause(source.cause);
  const error = sanitizeMpText(source.error || source.code || (status ? `http_${status}` : 'network_error'), 100);
  const message = sanitizeMpText(source.message || cause[0]?.description || cause[0]?.message || fallbackMessage, 300);
  const rawCode = sanitizeMpText(cause[0]?.code || source.code || error, 80)
    .toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const diagnosticCode = `MP_${status || 0}_${(rawCode || 'ERRO').slice(0, 48)}`;
  return { status: Number(status) || 0, error, message, cause, diagnosticCode };
}
async function logMpError(actor, action, paymentId, info) {
  const safe = {
    paymentId: paymentId || null,
    status: info.status,
    error: info.error,
    message: info.message,
    cause: info.cause,
    diagnosticCode: info.diagnosticCode,
    tokenMode: mpTokenMode(),
  };
  console.error(`[mercado-pago] ${action}`, JSON.stringify(safe));
  await audit(actor, action, JSON.stringify(safe).slice(0, 1200));
  return safe;
}
function mpDateTimeSaoPaulo(date) {
  // Formato aceito/documentado pelo Checkout Pro: ISO 8601 com offset,
  // ex.: 2026-12-21T13:00:00.000-03:00 (não usar sufixo Z aqui).
  const shifted = new Date(date.getTime() - 3 * 3600e3);
  return `${shifted.toISOString().slice(0, 23)}-03:00`;
}
async function mpFetch(urlPath, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${MP_API_BASE}${urlPath}`, {
      ...options,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${MP_TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json', ...(options.headers || {}) },
    });
    const raw = await res.text().catch(() => '');
    let body = {};
    if (raw) {
      try { body = JSON.parse(raw); }
      catch (_) { body = { error: 'invalid_json_response', message: sanitizeMpText(raw, 240) }; }
    }
    return { status: res.status, body };
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return {
      status: 0,
      body: {
        error: timedOut ? 'timeout' : 'network_error',
        message: timedOut ? 'Tempo esgotado ao comunicar com o Mercado Pago.' : 'Falha de rede ao comunicar com o Mercado Pago.',
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

/* Expurgo seguro de artefatos de autenticação (LGPD, minimização):
   sessões expiradas saem de imediato; convites e códigos de troca de
   senha só 30 dias depois de vencidos (janela de suporte/auditoria do
   link). NUNCA toca paciente, financeiro, clínico ou auditoria.
   Data inválida/ausente é preservada (não apagar o que não se entende). */
const AUTH_PURGE_GRACE_MS = 30 * 864e5;
async function purgeExpiredAuthArtifacts(nowMs = Date.now()) {
  const counts = { sessions: 0, invites: 0, passwordCodes: 0 };
  const expiredBefore = (value, cutoff) => {
    const t = new Date(value).getTime();
    return Number.isFinite(t) && t <= cutoff;
  };
  for (const session of await store.all('sessions')) {
    if (expiredBefore(session.expiresAt, nowMs)) { await store.remove('sessions', session.id); counts.sessions += 1; }
  }
  for (const invite of await store.all('invites')) {
    if (expiredBefore(invite.expiresAt, nowMs - AUTH_PURGE_GRACE_MS)) { await store.remove('invites', invite.id); counts.invites += 1; }
  }
  for (const code of await store.all('password_change_codes')) {
    if (expiredBefore(code.expiresAt, nowMs - AUTH_PURGE_GRACE_MS)) { await store.remove('password_change_codes', code.id); counts.passwordCodes += 1; }
  }
  if (counts.sessions || counts.invites || counts.passwordCodes) {
    await audit(null, 'auth_artifacts_purged',
      `sessions=${counts.sessions};invites=${counts.invites};passwordCodes=${counts.passwordCodes}`);
  }
  return counts;
}
/* ---------- Rotas públicas ---------- */
app.get('/sitemap.xml', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('sitemap') }), wrap(async (req, res) => {
  // SPA por hash: só a home é URL indexável (#termos etc. não indexam).
  let base = APP_URL;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (/^[a-z0-9.-]+(:\d+)?$/i.test(host)) base = `${isHttpsRequest(req) ? 'https' : 'http'}://${host}`;
  }
  const loc = `${base}/`.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${loc}</loc></url>\n</urlset>\n`);
}));
/* ---------- WhatsApp Cloud API (v141) ----------
   Webhook assinado, conversas no painel e auto-resposta por regras.
   Sem credenciais Meta nas variáveis, webhook recusa e nada é enviado:
   a migração do número é etapa separada, com backup e confirmação. */
function waMetaError(j, status) {
  const e = j?.error || {};
  const code = e.code ?? null, subcode = e.error_subcode ?? null;
  const message = e.message || (status ? `HTTP ${status}` : 'Erro de rede ao falar com a Meta');
  const auth = status === 401 || code === 190 || code === 200 || code === 10 || /authentication|permission|access token/i.test(message);
  return { code, subcode, type: e.type || null, message,
    hint: auth ? 'Token sem acesso à conta real: no Meta Business, atribua ao usuário do sistema o app, a conta de mensageria e a conta WhatsApp (controle total) e GERE UM TOKEN NOVO depois disso — token antigo não enxerga ativo atribuído depois. Atualize WHATSAPP_ACCESS_TOKEN na Hostinger e reinicie.' : null };
}
function waErrorText(err) { return err ? `${err.message}${err.code ? ` (código ${err.code}${err.subcode ? '/' + err.subcode : ''})` : ''}${err.hint ? ' — ' + err.hint : ''}` : null; }
async function waSendText(to, text) {
  if (!waConfigured()) return { ok: false, status: 'not_configured' };
  const r = await fetch(`${WA_API_BASE}/${WA_GRAPH_VERSION}/${WA_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${WA_ACCESS_TOKEN}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const err = waMetaError(j, r.status); return { ok: false, status: 'error', error: waErrorText(err), errorDetail: err }; }
  return { ok: true, status: 'sent', waMessageId: j?.messages?.[0]?.id || null };
}
async function waRecordOutbound(conv, text, source, actor) {
  const sent = await waSendText(conv.waId, text).catch((e) => ({ ok: false, status: 'error', error: e.message }));
  const msg = await store.insert('whatsapp_messages', {
    id: uid('wam'), conversationId: conv.id, direction: 'out', source,
    text, status: sent.status, waMessageId: sent.waMessageId || null,
    error: sent.error || null, actorId: actor ? actor.id : null, createdAt: nowIso(),
  });
  await store.update('whatsapp_conversations', conv.id, {
    lastMessageAt: nowIso(), lastMessagePreview: text.slice(0, 120), updatedAt: nowIso(),
  }).catch(() => null);
  return { msg, sent };
}
app.get('/api/whatsapp/webhook', (req, res) => {
  const mode = req.query['hub.mode'], token = req.query['hub.verify_token'], challenge = req.query['hub.challenge'];
  if (WA_VERIFY_TOKEN && mode === 'subscribe' && token === WA_VERIFY_TOKEN) return res.status(200).send(String(challenge || ''));
  return res.status(403).json({ error: 'Verificação recusada.' });
});
let waWebhookQueue = Promise.resolve();
async function waFindConversation(waId, contactName = '', create = true) {
  const key = whatsapp.waKey(waId);
  let conv = (await store.all('whatsapp_conversations').catch(() => [])).find((c) => whatsapp.waKey(c.waId) === key);
  if (!conv && create) conv = await store.insert('whatsapp_conversations', {
    id: uid('wac'), waId: whatsapp.digits(waId), contactName: contactName || '',
    unread: 0, autoReply: true, optOut: false, needsHuman: false, createdAt: nowIso(), updatedAt: nowIso(),
  });
  if (conv && contactName && contactName !== conv.contactName) {
    conv = await store.update('whatsapp_conversations', conv.id, { contactName, updatedAt: nowIso() }).catch(() => conv) || conv;
  }
  return conv;
}
async function waProcessWebhook(body) {
  const parsed = whatsapp.parseWebhook(body || {});
  // Contatos sincronizados viram conversa pesquisável, sem apagar histórico em remove.
  for (const contact of parsed.contacts) {
    if (contact.action === 'remove') continue;
    await waFindConversation(contact.waId, contact.contactName, true);
  }
  let existing = await store.all('whatsapp_messages').catch(() => []);
  const byWaId = new Map(existing.filter(m=>m.waMessageId).map(m=>[m.waMessageId,m]));
  for (const st of parsed.statuses) {
    const m = byWaId.get(st.waMessageId);
    if (m) await store.update('whatsapp_messages', m.id, { status: st.status, statusAt: st.timestamp, error: st.error || m.error || null }).catch(() => null);
  }
  const touched = new Map();
  const markTouched = (conv, msg) => {
    const cur = touched.get(conv.id) || { conv, latest:null, latestInbound:null, unread:0, needsHuman:false, optOut:false, clearNeedsHuman:false };
    if (!cur.latest || String(msg.timestamp) > String(cur.latest.timestamp)) cur.latest = msg;
    if (msg.direction === 'in' && (!cur.latestInbound || String(msg.timestamp) > String(cur.latestInbound))) cur.latestInbound = msg.timestamp;
    touched.set(conv.id, cur); return cur;
  };
  for (const incoming of parsed.messages) {
    if (!incoming.waId) continue;
    const conv = await waFindConversation(incoming.waId, incoming.contactName, true);
    if (!conv) continue;
    if (['edit','revoke'].includes(incoming.type) && incoming.originalMessageId) {
      const original = byWaId.get(incoming.originalMessageId);
      if (original) {
        const patch = incoming.type === 'revoke' ? { text:'Mensagem apagada', revoked:true } : { text:incoming.text || original.text, edited:true };
        await store.update('whatsapp_messages', original.id, patch).catch(()=>null);
        continue;
      }
    }
    if (incoming.waMessageId && byWaId.has(incoming.waMessageId)) {
      const old = byWaId.get(incoming.waMessageId);
      const patch = {};
      if (incoming.text && (!old.text || /^\[.*\]$/.test(old.text))) patch.text = incoming.text;
      if (incoming.status && incoming.source === 'history') patch.status = incoming.status;
      if (incoming.mediaId && !old.mediaId) patch.mediaId = incoming.mediaId;
      if (Object.keys(patch).length) await store.update('whatsapp_messages', old.id, patch).catch(()=>null);
      continue;
    }
    const text = incoming.text || `[${incoming.type || 'mensagem'}]`;
    const stored = await store.insert('whatsapp_messages', {
      id: uid('wam'), conversationId: conv.id, direction: incoming.direction, source: incoming.source,
      type: incoming.type, text, status: incoming.status, waMessageId: incoming.waMessageId || null,
      mediaId: incoming.mediaId || null, createdAt: incoming.timestamp,
    });
    if (incoming.waMessageId) byWaId.set(incoming.waMessageId, stored);
    const state = markTouched(conv, { ...incoming, text });
    if (incoming.live && incoming.direction === 'in') {
      state.unread += 1;
      if (incoming.source === 'standby') state.needsHuman = true;
    }
    if (incoming.live && incoming.direction === 'out' && incoming.source === 'app') state.clearNeedsHuman = true;
    // Auto-resposta só para mensagem nova recebida no campo messages.
    if (incoming.live && incoming.direction === 'in' && incoming.source === 'whatsapp') {
      const prior = existing.filter((m) => m.conversationId === conv.id && m.id !== stored.id)
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      const lastAuto = [...prior].reverse().find((m) => m.direction === 'out' && m.source === 'auto');
      const lastHuman = [...prior].reverse().find((m) => m.direction === 'out' && ['manual', 'app'].includes(m.source));
      const reply = whatsapp.autoReply(incoming.text, { now: incoming.timestamp, context: {
        lastAutoAt: lastAuto?.createdAt || null, lastAutoKind: lastAuto?.autoKind || null,
        lastHumanAt: lastHuman?.createdAt || null,
      } });
      state.optOut = state.optOut || reply.kind === 'opt_out';
      state.needsHuman = state.needsHuman || Boolean(reply.escalate);
      if (WA_AUTO_REPLY && conv.autoReply !== false && incoming.type === 'text' && !reply.suppress && reply.text) {
        const recorded = await waRecordOutbound(conv, reply.text, 'auto', null);
        if (recorded?.msg?.id) await store.update('whatsapp_messages', recorded.msg.id, { autoKind: reply.kind }).catch(() => null);
      }
    }
  }
  for (const state of touched.values()) {
    const fresh = await store.get('whatsapp_conversations', state.conv.id).catch(() => state.conv);
    const patch = { updatedAt: nowIso() };
    if (state.latest && (!fresh.lastMessageAt || String(state.latest.timestamp) >= String(fresh.lastMessageAt))) {
      patch.lastMessageAt = state.latest.timestamp;
      patch.lastMessagePreview = String(state.latest.text || '').slice(0,120);
    }
    if (state.latestInbound && (!fresh.lastInboundAt || String(state.latestInbound) > String(fresh.lastInboundAt))) patch.lastInboundAt = state.latestInbound;
    if (state.unread) patch.unread = (fresh.unread || 0) + state.unread;
    if (state.optOut) patch.optOut = true;
    if (state.clearNeedsHuman && !state.needsHuman) patch.needsHuman = false;
    if (state.needsHuman) patch.needsHuman = true;
    await store.update('whatsapp_conversations', fresh.id, patch).catch(()=>null);
  }
  if (parsed.history.phases.length || parsed.history.errors.length) {
    const marker = { id:'whatsapp-sync', history:parsed.history, updatedAt:nowIso() };
    const old = (await store.all('settings').catch(()=>[])).find(x=>x.id==='whatsapp-sync');
    if (old) await store.update('settings','whatsapp-sync',marker).catch(()=>null);
    else await store.insert('settings',marker).catch(()=>null);
  }
  return parsed;
}
app.post('/api/whatsapp/webhook', wrap(async (req, res) => {
  if (!WA_APP_SECRET) return res.status(503).json({ error: 'WhatsApp ainda não configurado.' });
  if (!whatsapp.verifySignature(req.rawBody, req.headers['x-hub-signature-256'], WA_APP_SECRET)) {
    return res.status(401).json({ error: 'Assinatura inválida.' });
  }
  const run = waWebhookQueue.then(() => waProcessWebhook(req.body || {}));
  waWebhookQueue = run.catch(()=>null);
  await run;
  return res.json({ ok: true });
}));
async function waRequestSync(syncType) {
  const r = await fetch(`${WA_API_BASE}/${WA_GRAPH_VERSION}/${WA_PHONE_NUMBER_ID}/smb_app_data`, {
    method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${WA_ACCESS_TOKEN}`},
    body:JSON.stringify({ messaging_product:'whatsapp', sync_type:syncType }),
  });
  const j = await r.json().catch(()=>({}));
  const err = r.ok ? null : waMetaError(j, r.status); return { syncType, ok:r.ok, status:r.status, requestId:j.request_id || null, error: err ? waErrorText(err) : null, errorDetail: err };
}
const WA_STAFF = [ROLE_ADMINISTRADOR_GERAL, ROLE_RECEPCAO, ROLE_ADMINISTRATIVO];
app.get('/api/admin/whatsapp/diagnostic', requireAuth(WA_STAFF), wrap(async (req, res) => {
  const out = { configured: waConfigured(), autoReply: WA_AUTO_REPLY, graphVersion: WA_GRAPH_VERSION,
    phoneNumberId: WA_PHONE_NUMBER_ID ? '…' + WA_PHONE_NUMBER_ID.slice(-4) : null,
    wabaId: WA_WABA_ID ? '…' + WA_WABA_ID.slice(-4) : null, phone: null, token: null };
  if (!waConfigured()) return res.json(out);
  try {
    const r = await fetch(`${WA_API_BASE}/${WA_GRAPH_VERSION}/${WA_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,quality_rating,platform_type,status`, { headers:{authorization:`Bearer ${WA_ACCESS_TOKEN}`} });
    const j = await r.json().catch(()=>({}));
    out.phone = r.ok ? { ok:true, displayPhoneNumber:j.display_phone_number||null, verifiedName:j.verified_name||null, qualityRating:j.quality_rating||null, platformType:j.platform_type||null, status:j.status||null }
      : { ok:false, status:r.status, error:waErrorText(waMetaError(j,r.status)), errorDetail:waMetaError(j,r.status) };
  } catch (e) { out.phone = { ok:false, error:e.message }; }
  if (WA_APP_ID && WA_APP_SECRET) {
    try {
      const u = `${WA_API_BASE}/${WA_GRAPH_VERSION}/debug_token?input_token=${encodeURIComponent(WA_ACCESS_TOKEN)}&access_token=${encodeURIComponent(WA_APP_ID + '|' + WA_APP_SECRET)}`;
      const r = await fetch(u); const j = await r.json().catch(()=>({})); const d = j?.data || {};
      out.token = r.ok ? { ok:true, isValid:Boolean(d.is_valid), type:d.type||null, appId:d.app_id||null,
        expiresAt:d.expires_at ? new Date(d.expires_at*1000).toISOString() : null,
        scopes:Array.isArray(d.scopes)?d.scopes:[], granularScopes:(d.granular_scopes||[]).map(g=>({scope:g.scope,targetIds:g.target_ids||[]})) }
        : { ok:false, status:r.status, error:waErrorText(waMetaError(j,r.status)) };
    } catch (e) { out.token = { ok:false, error:e.message }; }
  } else out.token = { ok:null, error:'Defina WHATSAPP_APP_ID para validar validade/escopos do token.' };
  return res.json(out);
}));
app.get('/api/admin/whatsapp/conversations', requireAuth(WA_STAFF), wrap(async (req, res) => {
  const convs = (await store.all('whatsapp_conversations').catch(() => []))
    // Conversa de teste da Meta fica guardada, mas fora da operação da clínica.
    .filter(c => !(String(c.waId || '') === '16315551181' && /test user/i.test(String(c.contactName || ''))))
    .sort((a, b) => String(b.lastMessageAt || b.updatedAt).localeCompare(String(a.lastMessageAt || a.updatedAt))).slice(0, 500);
  const sync = (await store.all('settings').catch(()=>[])).find(x=>x.id==='whatsapp-sync') || null;
  res.json({ configured: waConfigured(), autoReply: WA_AUTO_REPLY, conversations: convs, sync });
}));

app.post('/api/admin/whatsapp/sync', requireAuth(WA_STAFF), wrap(async (req, res) => {
  if (!waConfigured()) return res.status(409).json({ error:'WhatsApp ainda não configurado nas variáveis.' });
  const results = [];
  for (const type of ['smb_app_state_sync','history']) results.push(await waRequestSync(type).catch(e=>({syncType:type,ok:false,error:e.message})));
  const marker = { id:'whatsapp-sync', requestedAt:nowIso(), results, updatedAt:nowIso() };
  const old = (await store.all('settings').catch(()=>[])).find(x=>x.id==='whatsapp-sync');
  if (old) await store.update('settings','whatsapp-sync',{...old,...marker}).catch(()=>null); else await store.insert('settings',marker).catch(()=>null);
  await audit(req.user,'whatsapp_sync_requested',results.map(r=>`${r.syncType}:${r.ok?'ok':'erro'}`).join(';'));
  return res.status(results.some(r=>r.ok)?200:502).json({ ok:results.some(r=>r.ok), results });
}));
app.get('/api/admin/whatsapp/conversations/:id', requireAuth(WA_STAFF), wrap(async (req, res) => {
  const conv = await store.get('whatsapp_conversations', req.params.id).catch(() => null);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const messages = (await store.all('whatsapp_messages').catch(() => []))
    .filter((m) => m.conversationId === conv.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))).slice(-500);
  await store.update('whatsapp_conversations', conv.id, { unread: 0, updatedAt: nowIso() }).catch(() => null);
  res.json({ configured: waConfigured(), conversation: { ...conv, unread: 0 }, messages });
}));
app.post('/api/admin/whatsapp/conversations/:id/reply', requireAuth(WA_STAFF), wrap(async (req, res) => {
  const conv = await store.get('whatsapp_conversations', req.params.id).catch(() => null);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const text = cleanText((req.body || {}).text, 4096);
  if (!text) return res.status(400).json({ error: 'Escreva a mensagem.' });
  // Janela de 24h da Meta: fora dela, texto livre é recusado (precisa template).
  const lastIn = conv.lastInboundAt ? Date.parse(conv.lastInboundAt) : 0;
  if (!lastIn || Date.now() - lastIn > 24 * 3600e3) {
    return res.status(409).json({ error: 'Fora da janela de 24h da última mensagem da pessoa: a Meta só aceita template aprovado para retomar. Aguarde a pessoa chamar ou use um template.' });
  }
  const { msg, sent } = await waRecordOutbound(conv, text, 'manual', req.user);
  await store.update('whatsapp_conversations', conv.id, { needsHuman: false, updatedAt: nowIso() }).catch(() => null);
  await audit(req.user, 'whatsapp_manual_reply', conv.id);
  return res.status(sent.ok ? 200 : 502).json({ ok: sent.ok, message: msg, error: sent.ok ? undefined : (sent.error || 'WhatsApp ainda não configurado nas variáveis.') });
}));
app.patch('/api/admin/whatsapp/conversations/:id', requireAuth(WA_STAFF), wrap(async (req, res) => {
  const conv = await store.get('whatsapp_conversations', req.params.id).catch(() => null);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const patch = { updatedAt: nowIso() };
  if (typeof (req.body || {}).autoReply === 'boolean') patch.autoReply = req.body.autoReply;
  if (typeof (req.body || {}).needsHuman === 'boolean') patch.needsHuman = req.body.needsHuman;
  const updated = await store.update('whatsapp_conversations', conv.id, patch);
  await audit(req.user, 'whatsapp_conversation_updated', conv.id);
  res.json({ ok: true, conversation: updated });
}));

app.get('/api/health', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('health') }), wrap(async (req, res) => {
  // Público e mínimo de propósito: não revelar banco, modo do Mercado Pago nem e-mail.
  res.json({ ok: true, service: 'psi-social', version: APP_VERSION, time: nowIso() });
}));
app.post('/api/public/funnel-event', rateLimit({ windowMs: 3600e3, max: 60, keyFn: ipKey('funnel') }), wrap(async (req, res) => {
  const event = cleanText((req.body || {}).event, 30);
  const sessionId = cleanText((req.body || {}).sessionId, 80);
  if (!['visit','booking_click'].includes(event) || !/^[A-Za-z0-9_-]{16,80}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Evento inválido.' });
  }
  const user = await currentUser(req).catch(() => null);
  if (user && hasAnyRole(user, [...STAFF_ROLES, ROLE_EMPRESA])) return res.json({ ok: true, skipped: true });
  await recordFunnelEvent(event === 'visit' ? 'visits' : 'bookingClicks', `session:${sessionId}`);
  res.json({ ok: true });
}));
app.get('/api/public', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('public') }), wrap(async (req, res) => {
  await expireHolds();
  const [psychologists, settings] = await Promise.all([psychologistProfiles(), getSettings()]);
  const publicPsychologists = psychologists.map(u => ({
    id: u.id, name: u.name, title: 'Psicóloga/o', crp: u.crp || '', specialties: sanitizeSpecialties(u.specialties),
    bio: u.bio || '', availability: sanitizeAvailability(u.availability),
  }));
  const slotSets = await Promise.all(publicPsychologists.map(async p => [p.id, (await availableSlots(14, p.id)).slice(0, 80)]));
  const slotsByPsychologist = Object.fromEntries(slotSets);
  const nextSlots = [...new Set(slotSets.flatMap(([, v]) => v))].sort().slice(0, 60);
  res.json({
    psychologist: PSYCHOLOGIST, psychologists: publicPsychologists, services: SERVICES, plans: PLANS,
    biweeklyPackage: BIWEEKLY_PACKAGE,
    prices: PRICES, termsVersion: TERMS_VERSION, sessionMinutes: 50, hours: 'Dias úteis, das 8h às 19h, horário de Brasília',
    nextSlots, slotsByPsychologist, supportWhatsapp: settings.supportWhatsapp || '+55 31 98396-9223', bookingOpen: settings.acceptNewBookings !== false, bookingWindow: bookingWindow(),
  });
}));

/* ---------- Autenticação ---------- */
app.post('/api/auth/register', rateLimit({ windowMs: 3600e3, max: 20, keyFn: ipKey('register') }), wrap(async (req, res) => {
  const { name, email, password, phone, inviteCode, termsAccepted } = req.body || {};
  const identity = patientIdentity({ cpf: (req.body || {}).cpf });
  if (identity.error) return res.status(400).json({ error: identity.error });
  const cleanMail = cleanEmail(email);
  const registerPasswordError = validateNewPassword(password);
  if (termsAccepted !== true) return res.status(400).json({ error: 'Aceite os Termos e a política de privacidade para criar a conta.' });
  if (!String(name || '').trim() || String(name).trim().split(/\s+/).filter(Boolean).length < 2 || !isEmail(cleanMail) || registerPasswordError) return res.status(400).json({ error: registerPasswordError || 'Informe nome completo e e-mail válido.' });
  if (phone && !normalizeBrPhone(phone)) return res.status(400).json({ error: 'Informe um telefone/WhatsApp válido com DDD ou deixe em branco.' });
  if (/[<>&]/.test(String(name))) return res.status(400).json({ error: 'Informe o nome sem símbolos especiais.' });
  const users = await store.all('users');
  const existingByEmail = users.find(u => String(u.email || '').toLowerCase() === cleanMail);
  // Paciente manual (sem login/senha) cadastrado pela clínica com este
  // e-mail: o cadastro vincula a conta ao mesmo registro, preservando
  // consultas e pagamentos manuais já lançados.
  const linkableManual = existingByEmail && hasRole(existingByEmail, 'cliente')
    && !hasAnyRole(existingByEmail, STAFF_ROLES)
    && !existingByEmail.passwordHash && ['pending', 'manual', 'archived'].includes(existingByEmail.status || 'pending')
    ? existingByEmail : null;
  if (existingByEmail && !linkableManual) return res.status(409).json({ error: 'Já existe uma conta com este e-mail. Se você recebeu convite da equipe, use Ativar convite.' });
  let role = 'cliente';
  let invite = null;
  if (inviteCode) return res.status(400).json({ error: 'Convites genéricos foram desativados. Funcionários devem usar o link pessoal enviado por e-mail.' });
  if (false) {
    const invites = await store.all('invites');
    invite = invites.find(i => i.codeHash === sha(normalizeInviteCode(inviteCode)) && !i.usedAt && new Date(i.expiresAt) > new Date());
    if (!invite) return res.status(400).json({ error: 'Convite inválido ou expirado.' });
    if (invite.userId) return res.status(400).json({ error: 'Este convite é pessoal. Use a opção Ativar convite da equipe.' });
    if (invite.email && invite.email !== cleanMail) return res.status(403).json({ error: 'Este convite foi emitido para outro e-mail.' });
    role = invite.role;
  }
  if (linkableManual) {
    // Segurança: conhecer o e-mail não basta para assumir o histórico.
    // Envia link de uso único ao e-mail cadastrado; só quem acessa a caixa
    // define a senha e vincula consultas/pagamentos (fluxo de ativação).
    const resent = await resendPendingActivation(linkableManual, 'register_existing_pending');
    return res.status(202).json({
      pendingEmailConfirmation: true, code: 'ACCOUNT_PENDING',
      message: resent.cooldown
        ? 'Você já tem um registro com este e-mail. O link para criar sua senha já foi enviado há pouco — confira sua caixa de entrada e spam/lixo eletrônico.'
        : 'Você já tem um registro com este e-mail. Reenviamos o link para criar sua senha; abra o e-mail para acessar sua área. Criar a senha é opcional para agendar pelo site.',
    });
  }
  const user = await store.insert('users', {
      id: uid('usr'), name: cleanText(name, 160), email: cleanMail,
      phone: cleanText(phone, 40), cpf: identity.cpf, birthDate: identity.birthDate, address: identity.address,
      role, roles: [role], status: 'active', startDate: '', notesAdmin: '',
      passwordHash: hashPassword(String(password)), termsAcceptedAt: nowIso(), termsVersion: TERMS_VERSION, createdAt: nowIso(), lastLoginAt: nowIso(),
    });
  if (invite) await store.update('invites', invite.id, { usedAt: nowIso(), usedBy: user.id });
  await audit(user, 'register', role);
  let linkedAppointments = 0;
  if (linkableManual) {
    linkedAppointments = (await store.all('appointments')).filter(a => a.clientId === user.id).length;
    await audit(user, 'manual_patient_linked', `appointments=${linkedAppointments}`);
  }
  if (role === 'cliente') {
    await sendTemplateEmail(user.email, 'Bem-vinda(o) à PSI Social', 'Cadastro confirmado', [
      `Olá, ${user.name.split(' ')[0]}.`,
      'Seu cadastro na PSI Social foi criado com sucesso.',
      linkableManual
        ? 'Identificamos seu cadastro anterior feito pela clínica com este e-mail e vinculamos sua conta: suas consultas e pagamentos já lançados aparecem na sua área do cliente.'
        : 'Na sua área do cliente você pode ver horários, agendar consulta online e acompanhar créditos e pagamentos.',
    ], 'client_welcome', user.id);
  }
  await createSession(req, res, user);
  res.status(201).json({
    user: publicUser(user),
    ...(linkableManual ? { linkedManualPatient: true, linkedAppointments } : {}),
  });
}));
async function findActivationInvite(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  const invites = await store.all('invites');
  return invites.find(i => !i.usedAt && new Date(i.expiresAt) > new Date()
    && (i.tokenHash === sha(token) || i.codeHash === sha(normalizeInviteCode(token)))) || null;
}
app.get('/api/auth/activation', rateLimit({ windowMs: 3600e3, max: 60, keyFn: ipKey('activation') }), wrap(async (req, res) => {
  const invite = await findActivationInvite(req.query.token);
  if (!invite || !invite.userId) return res.status(400).json({ error: 'Link inválido, expirado ou já utilizado. Peça um novo link ao administrador.' });
  const user = await store.get('users', invite.userId);
  if (!user) return res.status(400).json({ error: 'Link inválido, expirado ou já utilizado. Peça um novo link ao administrador.' });
  if ((user.status || 'active') === 'inactive') return res.status(403).json({ error: 'Conta desativada. Fale com o administrador.' });
  res.json({
    name: user.name, email: user.email, role: user.role,
    roleLabel: roleLabelsFor(user).join(' + '),
    purpose: invite.purpose || 'activation', expiresAt: invite.expiresAt,
  });
}));
app.post('/api/auth/activate', rateLimit({ windowMs: 3600e3, max: 30, keyFn: ipKey('activate') }), wrap(async (req, res) => {
  const { email, inviteCode, token, password, confirmPassword, phone } = req.body || {};
  const rawToken = token || inviteCode;
  if (!rawToken) return res.status(400).json({ error: 'Abra o link recebido por e-mail para ativar sua conta.' });
  if (String(password || '') !== String(confirmPassword || '')) return res.status(400).json({ error: 'A confirmação não confere com a nova senha.' });
  const passwordError = validateNewPassword(password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  const invite = await findActivationInvite(rawToken);
  if (!invite || !invite.userId) return res.status(400).json({ error: 'Link inválido, expirado ou já utilizado. Peça um novo link ao administrador.' });
  const user = await store.get('users', invite.userId);
  if (!user) return res.status(400).json({ error: 'Link inválido, expirado ou já utilizado. Peça um novo link ao administrador.' });
  // Links antigos por código pediam e-mail; links novos já identificam a conta pelo token.
  if (email && user.email !== cleanEmail(email)) return res.status(403).json({ error: 'Este link não corresponde ao e-mail informado.' });
  if ((user.status || 'active') === 'inactive') return res.status(403).json({ error: 'Conta desativada. Fale com o administrador.' });
  const updated = await store.update('users', user.id, {
    passwordHash: hashPassword(String(password)), passwordChangedAt: nowIso(), mustChangePassword: false, status: 'active',
    phone: cleanText(phone || user.phone, 40), activatedAt: user.activatedAt || nowIso(), lastLoginAt: nowIso(),
    ...(isManualPatient(user) ? { manualOrigin: true, linkedAt: nowIso(), archivedAt: null, archivedBy: null } : {}),
  });
  await store.update('invites', invite.id, { usedAt: nowIso(), usedBy: user.id });
  await invalidateInvites(user.id, 'password_set'); // link antigo de outro tipo não troca a senha depois
  await invalidateUserSessions(user.id);
  await audit(updated, ['reset','password_reset'].includes(invite.purpose) ? 'access_reset_completed' : 'invite_activated', updated.role);
  await sendTemplateEmail(updated.email, 'Acesso ativado — PSI Social', 'Seu acesso foi ativado', [
    `Olá, ${updated.name.split(' ')[0]}.`,
    `Sua conta de ${roleLabelsFor(updated).join(' + ')} na PSI Social está ativa.`,
    'Entre com seu e-mail e a senha que você definiu. Por segurança, senhas nunca são enviadas por e-mail.',
  ], 'staff_activated', updated.id);
  await createSession(req, res, updated);
  res.json({ user: publicUser(updated), message: 'Conta ativada. Bem-vinda(o) à PSI Social.' });
}));
app.post('/api/auth/forgot-password',
  rateLimit({ windowMs: 3600e3, max: 5, keyFn: (req) => `forgot:${req.ip || 'sem-ip'}:${cleanEmail((req.body || {}).email)}` }),
  // Teto global por e-mail: IPs rotativos não invalidam o link nem geram spam.
  rateLimit({ windowMs: 3600e3, max: 5, keyFn: (req) => `forgot-global:${cleanEmail((req.body || {}).email) || `sem-email:${req.ip || 'sem-ip'}`}` }),
  wrap(async (req, res) => {
  const email = cleanEmail((req.body || {}).email);
  const generic = { ok: true, message: 'Se houver uma conta ativa com este e-mail, enviaremos um link para criar uma nova senha. Verifique também spam/lixo eletrônico.' };
  if (!isEmail(email)) return res.json(generic);
  const users = await store.all('users');
  const user = users.find(u => u.email === email && (u.status || 'active') === 'active' && u.passwordHash);
  if (user) {
    const recentReset = (await store.all('invites')).some(i => i.userId === user.id && !i.usedAt
      && ['password_reset','reset'].includes(i.purpose || '') && Date.now() - new Date(i.createdAt) < 2 * 60e3);
    if (!recentReset) {
      const invite = await makeInvite(user, user, 'password_reset');
      await sendStaffActivationEmail(user, invite);
      await audit(user, 'password_reset_requested', user.role);
    }
  } else {
    const pending = users.find(u => u.email === email && !u.passwordHash
      && ['pending', 'manual', 'archived'].includes(u.status || 'pending'));
    if (pending) await resendPendingActivation(pending, 'forgot_password_pending');
  }
  res.json(generic);
}));
app.post('/api/auth/login',
  rateLimit({ windowMs: 15 * 60e3, max: 15, keyFn: (req) => `login:${req.ip || 'sem-ip'}:${cleanEmail((req.body || {}).email)}` }),
  // Teto global generoso por e-mail contra força bruta distribuída, sem
  // travar o uso legítimo (o limite por IP+e-mail continua o principal).
  rateLimit({ windowMs: 15 * 60e3, max: 50, keyFn: (req) => `login-global:${cleanEmail((req.body || {}).email) || `sem-email:${req.ip || 'sem-ip'}`}` }),
  wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const users = await store.all('users');
  const user = users.find(u => u.email && u.email === cleanEmail(email));
  // Paciente manual não tem login/senha: só entra depois de se cadastrar
  // com o mesmo e-mail (vínculo) e criar a própria senha.
  if (user && !user.passwordHash && ['pending', 'manual', 'archived'].includes(user.status || 'pending')) {
    const resent = await resendPendingActivation(user, 'login_existing_pending');
    return res.status(403).json({
      code: 'ACCOUNT_PENDING',
      error: resent.cooldown
        ? 'Você já tem um registro com este e-mail, ainda sem senha. O link para criar sua senha já foi enviado há pouco — confira sua caixa de entrada e spam/lixo eletrônico.'
        : 'Você já tem um registro com este e-mail, ainda sem senha. Reenviamos o link para criar sua senha. Criar a senha é opcional para agendar pelo site.',
    });
  }
  if (!user || !user.passwordHash) { verifyPassword(String(password || ''), DUMMY_PASSWORD_HASH); return res.status(401).json({ error: 'E-mail ou senha incorretos.' }); }
  if (!verifyPassword(String(password || ''), user.passwordHash)) return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
  if ((user.status || 'active') === 'inactive') return res.status(403).json({ error: 'Conta desativada. Fale com o administrador.' });
  if ((user.status || 'active') === 'pending') return res.status(403).json({ error: 'Conta pendente de ativação pelo convite.' });
  if ((user.status || 'active') !== 'active') return res.status(403).json({ error: 'Esta conta ainda não está ativa. Use o link enviado ao seu e-mail ou fale com a clínica.' });
  const updated = await store.update('users', user.id, { lastLoginAt: nowIso() });
  await createSession(req, res, updated);
  await audit(updated, 'login', '');
  res.json({ user: publicUser(updated) });
}));
app.post('/api/auth/logout', wrap(async (req, res) => {
  const token = parseCookies(req).psi_session;
  if (token) {
    const sessions = await store.all('sessions');
    const s = sessions.find(x => x.tokenHash === sha(token));
    if (s) await store.remove('sessions', s.id);
  }
  res.setHeader('Set-Cookie', `psi_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${isHttpsRequest(req) ? '; Secure' : ''}`);
  res.json({ ok: true });
}));
/* Troca de senha logado: além da senha atual, exige código de 6 dígitos
   enviado ao e-mail da conta, válido por 2 minutos, uso único, máximo de
   5 tentativas. Somente o HMAC do código fica no banco; o valor puro só
   existe no e-mail (corpo criptografado na fila) — nunca na API/logs. */
const PASSWORD_CHANGE_CODE_TTL_MS = 2 * 60e3;
const PASSWORD_CHANGE_CODE_MAX_ATTEMPTS = 5;
function passwordChangeCodeHash(userId, code) {
  return crypto.createHmac('sha256', sessionSecret()).update(`password-change:${userId}:${String(code)}`).digest('hex');
}
function passwordChangeCodeMatches(userId, code, storedHash) {
  try {
    const candidate = Buffer.from(passwordChangeCodeHash(userId, code), 'hex');
    const stored = Buffer.from(String(storedHash || ''), 'hex');
    return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
  } catch (_) { return false; }
}
app.post('/api/auth/change-password/code',
  rateLimit({ windowMs: 3600e3, max: 5, keyFn: (req) => `pwcode:${req.ip || 'sem-ip'}` }),
  requireAuth(),
  rateLimit({ windowMs: 3600e3, max: 5, keyFn: (req) => `pwcode-user:${req.user.id}` }),
  wrap(async (req, res) => {
    const { currentPassword } = req.body || {};
    if (!currentPassword) return res.status(400).json({ error: 'Informe a senha atual antes de solicitar o código.' });
    if (!verifyPassword(String(currentPassword), req.user.passwordHash)) {
      return res.status(401).json({ error: 'Senha atual incorreta. Nenhum código foi enviado.' });
    }
    if (!isEmail(req.user.email) || String(req.user.email).endsWith('@psisocial.local')) {
      return res.status(400).json({ error: 'Sua conta não tem um e-mail válido para receber o código. Fale com a administração.' });
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + PASSWORD_CHANGE_CODE_TTL_MS).toISOString();
    // Novo código invalida qualquer código anterior ainda não usado.
    const previous = await store.all('password_change_codes');
    for (const old of previous.filter(x => x.userId === req.user.id && !x.usedAt && !x.invalidatedAt)) {
      await store.update('password_change_codes', old.id, { invalidatedAt: nowIso(), invalidatedReason: 'replaced' });
    }
    const record = await store.insert('password_change_codes', {
      id: uid('pwc'), userId: req.user.id, codeHash: passwordChangeCodeHash(req.user.id, code),
      expiresAt, attempts: 0, createdAt: nowIso(), usedAt: null, invalidatedAt: null,
    });
    const emailRecord = await sendTemplateEmail(
      req.user.email,
      'Código para trocar sua senha — PSI Social',
      'Código de confirmação',
      [
        `Olá, ${String(req.user.name || '').split(' ')[0]}.`,
        `Seu código para trocar a senha da PSI Social é: ${code}`,
        'Ele vale por apenas 2 minutos e pode ser usado uma única vez. Se expirar, solicite um novo código em Minha conta.',
        'Se você não pediu a troca de senha, ignore este e-mail, não compartilhe o código e avise a administração.',
      ],
      'password_change_code', req.user.id,
      { ctaLabel: 'Acessar a PSI Social', ctaUrl: APP_URL },
    );
    if (!emailRecord || !['sent', 'sent_test'].includes(emailRecord.status)) {
      await store.update('password_change_codes', record.id, { invalidatedAt: nowIso(), invalidatedReason: 'email_not_sent' });
      await audit(req.user, 'password_change_code_email_failed', req.user.role); // sem código
      return res.status(503).json({ error: 'Não foi possível enviar o código ao seu e-mail agora. A senha não foi alterada; tente novamente em alguns minutos.' });
    }
    await audit(req.user, 'password_change_code_sent', req.user.role); // sem código
    res.json({ ok: true, expiresAt, message: 'Código enviado ao seu e-mail. Ele vale por 2 minutos e pode ser usado uma única vez.' });
  }));
app.post('/api/auth/change-password',
  rateLimit({ windowMs: 10 * 60e3, max: 15, keyFn: (req) => `pwchange:${req.ip || 'sem-ip'}` }),
  requireAuth(), wrap(async (req, res) => {
  const { currentPassword, newPassword, confirmPassword, verificationCode } = req.body || {};
  if (!currentPassword || !newPassword || !confirmPassword) {
    return res.status(400).json({ error: 'Informe a senha atual, a nova senha e a confirmação.' });
  }
  const code = String(verificationCode || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Informe o código de 6 dígitos enviado ao seu e-mail. Sem código válido, a senha não é trocada.' });
  }
  if (String(newPassword) !== String(confirmPassword)) {
    return res.status(400).json({ error: 'A confirmação não confere com a nova senha.' });
  }
  const passwordError = validateNewPassword(newPassword, currentPassword);
  if (passwordError) return res.status(400).json({ error: passwordError });
  if (!verifyPassword(String(currentPassword), req.user.passwordHash)) {
    return res.status(401).json({ error: 'Senha atual incorreta.' });
  }
  const codes = (await store.all('password_change_codes'))
    .filter(x => x.userId === req.user.id && !x.usedAt && !x.invalidatedAt)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const record = codes[0];
  if (!record) {
    return res.status(400).json({ error: 'Nenhum código ativo. Solicite um novo código por e-mail para trocar a senha.' });
  }
  if (new Date(record.expiresAt) <= new Date()) {
    await store.update('password_change_codes', record.id, { invalidatedAt: nowIso(), invalidatedReason: 'expired' });
    return res.status(400).json({ error: 'Código expirado (validade de 2 minutos). Solicite um novo código; a senha não foi trocada.' });
  }
  if (Number(record.attempts || 0) >= PASSWORD_CHANGE_CODE_MAX_ATTEMPTS) {
    await store.update('password_change_codes', record.id, { invalidatedAt: nowIso(), invalidatedReason: 'too_many_attempts' });
    return res.status(429).json({ error: 'Muitas tentativas com código incorreto. Solicite um novo código; a senha não foi trocada.' });
  }
  if (!passwordChangeCodeMatches(req.user.id, code, record.codeHash)) {
    const attempts = Number(record.attempts || 0) + 1;
    const exhausted = attempts >= PASSWORD_CHANGE_CODE_MAX_ATTEMPTS;
    await store.update('password_change_codes', record.id, {
      attempts,
      ...(exhausted ? { invalidatedAt: nowIso(), invalidatedReason: 'too_many_attempts' } : {}),
    });
    await audit(req.user, 'password_change_code_rejected', req.user.role); // sem código
    return res.status(400).json({ error: exhausted
      ? 'Código incorreto e limite de tentativas atingido. Solicite um novo código; a senha não foi trocada.'
      : 'Código incorreto. Confira o e-mail e tente novamente dentro dos 2 minutos; a senha não foi trocada.' });
  }
  // Uso único: consome o código antes de trocar a senha.
  await store.update('password_change_codes', record.id, { usedAt: nowIso() });
  await store.update('users', req.user.id, {
    passwordHash: hashPassword(String(newPassword)),
    passwordChangedAt: nowIso(), mustChangePassword: false,
  });
  // Encerra todas as sessões anteriores (inclusive outros aparelhos) e emite
  // uma nova sessão apenas para esta requisição já autenticada.
  const sessions = await store.all('sessions');
  for (const session of sessions.filter(x => x.userId === req.user.id)) {
    await store.remove('sessions', session.id);
  }
  await invalidateInvites(req.user.id, 'password_changed');
  await createSession(req, res, req.user);
  await audit(req.user, 'password_changed', req.user.role); // nunca registrar senhas
  res.json({ ok: true, message: 'Senha alterada com sucesso. Outras sessões foram encerradas.' });
}));
app.get('/api/me', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('me') }), wrap(async (req, res) => {
  const user = await currentUser(req);
  const usable = user && (user.status || 'active') === 'active' ? user : null;
  res.json({ user: publicUser(usable) });
}));

/* ---------- Cliente ---------- */
function clientAppointment(a) {
  return {
    id: a.id, clientId: a.clientId, clientName: a.clientName || '', psychologistId: a.psychologistId || null,
    psychologistName: a.psychologistName || '', psychologistCrp: a.psychologistCrp || '',
    service: a.service || '', slot: a.slot, status: a.status, price: a.price ?? null,
    paidAmount: a.paidAmount ?? 0, remainingDue: a.remainingDue ?? 0, paymentMethod: a.paymentMethod || '',
    paymentStatus: a.paymentStatus || '', isFirst: Boolean(a.isFirst), manual: Boolean(a.manual),
    sessionLink: (a.status === 'confirmed' && new Date(a.slot).getTime() > Date.now() - 60*60e3
      && new Date(a.slot).getTime() - Date.now() <= 24*3600e3) ? (a.sessionLink || '') : '',
    holdExpiresAt: a.holdExpiresAt || null,
    refundAmount: a.refundAmount ?? null, refundStatus: a.refundStatus || null,
    userPlanId: a.userPlanId || null, createdAt: a.createdAt || null,
    bookingChannel: a.bookingChannel || (a.corporate ? 'corporate' : a.familyBenefit ? 'family' : null),
    packageId: a.packageId || null, packageType: a.packageType || null,
    packageIndex: a.packageIndex || null, packageOccurrences: a.packageOccurrences || null,
    corporate: a.corporate ? { companyName: a.corporate.companyName || '', employeeAmount: a.corporate.employeeAmount, companyAmount: a.corporate.companyAmount, total: a.corporate.total } : null,
    familyBenefit: a.familyBenefit ? { price: a.familyBenefit.price } : null,
  };
}
function clientPayment(pay) {
  const current = paymentWithCurrentCheckout(pay);
  return {
    id: pay.id, userId: pay.userId, appointmentId: pay.appointmentId || null,
    appointmentIds: paymentAppointmentIds(pay), packageId: pay.packageId || null, type: pay.type || null,
    userPlanId: pay.userPlanId || null,
    amount: pay.amount, status: pay.status, description: pay.description || '', manual: Boolean(pay.manual),
    initPoint: current.initPoint || null, checkoutCreatedAt: pay.checkoutCreatedAt || null, preferenceExpiresAt: pay.preferenceExpiresAt || null,
    createdAt: pay.createdAt || null, paidAt: pay.paidAt || null,
  };
}
/* Status efetivo do plano: 'active'/'review' com validade encerrada é
   'expired' para cliente e financeiro, mesmo sem job gravando a troca.
   Sem isso o plano vencido aparecia Ativo, com botão de cancelar e
   sugestão de reembolso proporcional aos créditos vencidos. */
function effectivePlanStatus(plan, now = new Date()) {
  if (!plan) return null;
  if (['active', 'review'].includes(plan.status) && plan.expiresAt
    && new Date(plan.expiresAt) <= now) return 'expired';
  return plan.status;
}
const planExpired = (plan, now = new Date()) => effectivePlanStatus(plan, now) === 'expired';
/* Devolve 1 crédito ao plano do agendamento. Se o plano já venceu entre
   agendar e cancelar, só o crédito devolvido revive (prorrogação de 30
   dias): os demais créditos vencidos são encerrados no ledger e NÃO
   voltam a ficar utilizáveis junto com ele. */
async function returnCreditToPlan(appt, reason) {
  if (await store.get('credit_ledger', `crd_return_${appt.id}`).catch(() => null)) return false;
  const plan = (await store.all('user_plans')).find(x => x.id === appt.userPlanId);
  if (!plan || plan.status !== 'active' || !(Number(plan.creditsRemaining) < Number(plan.creditsTotal))) return false;
  const expired = planExpired(plan);
  if (expired) {
    const forfeited = Number(plan.creditsRemaining || 0);
    await store.update('user_plans', plan.id, {
      status: 'active', creditsRemaining: 1,
      expiresAt: new Date(Date.now() + 30 * 864e5).toISOString(),
    });
    if (forfeited > 0) {
      await insertLedgerOnce(`crd_forfeit_${appt.id}`, { userId: appt.clientId, userPlanId: plan.id, appointmentId: appt.id, delta: -forfeited, reason: 'Créditos vencidos encerrados: só o crédito devolvido foi prorrogado' });
    }
  } else {
    await store.update('user_plans', plan.id, {
      creditsRemaining: Math.min(Number(plan.creditsTotal), Number(plan.creditsRemaining || 0) + 1),
    });
  }
  await insertLedgerOnce(`crd_return_${appt.id}`, { userId: appt.clientId, userPlanId: plan.id, appointmentId: appt.id, delta: 1, reason });
  return true;
}
function clientUserPlan(up) {
  return {
    id: up.id, userId: up.userId, planId: up.planId, planName: up.planName || '', status: effectivePlanStatus(up),
    creditsTotal: up.creditsTotal ?? 0, creditsRemaining: up.creditsRemaining ?? 0, price: up.price ?? null,
    createdAt: up.createdAt || null, activatedAt: up.activatedAt || null, expiresAt: up.expiresAt || null,
  };
}
app.get('/api/client/overview', requireAuth(['cliente']), wrap(async (req, res) => {
  await expireHolds();
  const [appointments, payments, userPlans, ledger] = await Promise.all([
    store.all('appointments'), store.all('payments'), store.all('user_plans'), store.all('credit_ledger'),
  ]);
  res.json({
    appointments: appointments.filter(a => a.clientId === req.user.id).sort((a, b) => a.slot.localeCompare(b.slot)).map(clientAppointment),
    payments: payments.filter(p => p.userId === req.user.id && !isTestPayment(p)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(clientPayment),
    userPlans: userPlans.filter(p => p.userId === req.user.id).map(clientUserPlan),
    creditLedger: ledger.filter(l => l.userId === req.user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(l => ({ id: l.id, delta: l.delta, reason: l.reason || '', createdAt: l.createdAt || null })),
    slots: (await availableSlots(14)).slice(0, 80),
    psychologists: (await psychologistProfiles()).map(u => ({ id: u.id, name: u.name, crp: u.crp || '', specialties: sanitizeSpecialties(u.specialties), bio: u.bio || '', availability: sanitizeAvailability(u.availability) })),
    slotsByPsychologist: Object.fromEntries(await Promise.all((await psychologistProfiles()).map(async u => [u.id, (await availableSlots(14, u.id)).slice(0, 80)]))),
    bookingWindow: bookingWindow(),
    company: await clientCompanyOverview(req.user),
  });
}));

/* ---------- Empresas conveniadas (v85) ----------
   Sem painel para a empresa: cadastro interno, código de vínculo,
   relatório semanal e fatura do subsídio por e-mail ao RH.
   Privacidade: a empresa recebe somente nome do funcionário, quantidade
   de sessões e valor do subsídio, mediante consentimento expresso.
   Nunca recebe conteúdo clínico, diagnóstico, tipo de atendimento ou
   data/horário detalhado. Familiares não entram no relatório. */
const CORPORATE_PRICE = 60;
const FAMILY_PRICE = 100;
const CORPORATE_MODELS = {
  full_subsidy: { employeeAmount: 0, companyAmount: 60, label: 'Empresa subsidia integralmente' },
  copay: { employeeAmount: 30, companyAmount: 30, label: 'Coparticipação' },
  employee_pays: { employeeAmount: 60, companyAmount: 0, label: 'Funcionário paga integralmente pelo convênio' },
};
const COMPANY_CONSENT_VERSION = 'empresa-1.0';
const COMPANY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateCompanyCode() {
  let code = '';
  for (let i = 0; i < 8; i++) code += COMPANY_CODE_ALPHABET[crypto.randomInt(COMPANY_CODE_ALPHABET.length)];
  return code;
}
const normalizeCompanyCode = (v) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
const companyCodeHash = (code) => sha(`company:${normalizeCompanyCode(code)}`);
const familyCodeHash = (code) => sha(`family:${normalizeCompanyCode(code)}`);
function isValidCnpj(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = (len) => {
    let sum = 0; let pos = len - 7;
    for (let i = 0; i < len; i++) { sum += Number(d[i]) * pos--; if (pos < 2) pos = 9; }
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}
const formatCnpj = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  return d.length === 14 ? `${d.slice(0,2)}.${d.slice(2,5)}.${d.slice(5,8)}/${d.slice(8,12)}-${d.slice(12)}` : '';
};
function companySummary(company, memberships = [], invoices = [], reports = []) {
  if (!company) return null;
  const model = CORPORATE_MODELS[company.model] || CORPORATE_MODELS.copay;
  return {
    id: company.id, name: company.name || '', cnpj: formatCnpj(company.cnpj), cnpjDigits: String(company.cnpj || ''),
    hrName: company.hrName || '', hrEmail: company.hrEmail || '', hrPhone: company.hrPhone || '',
    address: company.address || null,
    model: company.model, modelLabel: model.label,
    employeeAmount: model.employeeAmount, companyAmount: model.companyAmount, price: CORPORATE_PRICE,
    monthlyCap: company.monthlyCap ?? null, status: company.status || 'active',
    codeHint: company.codeHint || '', codeRotatedAt: company.codeRotatedAt || null, codeEnabled: company.codeEnabled === true, loginEmail: company.loginEmail || '', loginUserId: company.loginUserId || null,
    activeEmployees: memberships.filter(m => m.companyId === company.id && m.status === 'active').length,
    pendingInvoices: invoices.filter(i => i.companyId === company.id && i.status === 'pending').length,
    pendingInvoiceAmount: roundMoney(invoices.filter(i => i.companyId === company.id && i.status === 'pending').reduce((s, i) => s + Number(i.amount || 0), 0)),
    lastReportAt: reports.filter(r => r.companyId === company.id).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0]?.createdAt || null,
    createdAt: company.createdAt || null, updatedAt: company.updatedAt || null,
  };
}
function parseCompanyInput(body = {}, existing = {}) {
  const pick = (name, max) => body[name] === undefined ? (existing[name] || '') : cleanText(body[name], max);
  const name = pick('name', 180);
  const cnpj = String(body.cnpj === undefined ? (existing.cnpj || '') : body.cnpj || '').replace(/\D/g, '');
  const hrName = pick('hrName', 160);
  const hrEmail = cleanEmail(body.hrEmail === undefined ? existing.hrEmail : body.hrEmail);
  const hrPhone = pick('hrPhone', 40);
  const model = cleanText(body.model === undefined ? existing.model : body.model, 40);
  let monthlyCap = body.monthlyCap === undefined ? (existing.monthlyCap ?? null) : body.monthlyCap;
  if (monthlyCap === '' || monthlyCap === null) monthlyCap = null;
  else {
    monthlyCap = roundMoney(monthlyCap);
    if (!Number.isFinite(monthlyCap) || monthlyCap < 0) return { error: 'Informe um teto mensal válido ou deixe em branco para não limitar.' };
    if (monthlyCap > FINANCE_AMOUNT_MAX) return { error: 'Teto mensal acima do limite do sistema.' };
  }
  if (name.length < 2 || /[<>&]/.test(name)) return { error: 'Informe o nome da empresa.' };
  if (cnpj && !isValidCnpj(cnpj)) return { error: 'Informe um CNPJ válido ou deixe em branco.' };
  if (!isEmail(hrEmail)) return { error: 'Informe o e-mail do RH responsável pelo relatório e pela fatura.' };
  if (hrPhone && !normalizeBrPhone(hrPhone)) return { error: 'Informe um telefone do RH válido com DDD ou deixe em branco.' };
  if (!CORPORATE_MODELS[model]) return { error: 'Escolha o modelo: empresa subsidia integralmente, coparticipação ou funcionário paga integralmente.' };
  const codeEnabled = body.codeEnabled === undefined ? existing.codeEnabled === true : body.codeEnabled === true;
  // Endereço do sacado: obrigatório para emitir boleto direto no Mercado Pago.
  const rawAddress = body.address && typeof body.address === 'object' ? body.address : body;
  const address = {
    zipCode: String(rawAddress.zipCode === undefined ? (existing.address?.zipCode || '') : rawAddress.zipCode || '').replace(/\D/g, ''),
    streetName: cleanText(rawAddress.streetName === undefined ? (existing.address?.streetName || '') : rawAddress.streetName, 160),
    streetNumber: cleanText(rawAddress.streetNumber === undefined ? (existing.address?.streetNumber || '') : rawAddress.streetNumber, 20),
    neighborhood: cleanText(rawAddress.neighborhood === undefined ? (existing.address?.neighborhood || '') : rawAddress.neighborhood, 120),
    city: cleanText(rawAddress.city === undefined ? (existing.address?.city || '') : rawAddress.city, 120),
    federalUnit: cleanText(rawAddress.federalUnit === undefined ? (existing.address?.federalUnit || '') : rawAddress.federalUnit, 2).toUpperCase(),
  };
  const addressFilled = Object.values(address).some(Boolean);
  if (addressFilled && (!/^\d{8}$/.test(address.zipCode) || !address.streetName || !address.streetNumber
    || !address.neighborhood || !address.city || !/^[A-Z]{2}$/.test(address.federalUnit))) {
    return { error: 'Para emitir boleto, complete o endereço da empresa: CEP (8 dígitos), rua, número, bairro, cidade e UF.' };
  }
  return { name, cnpj, hrName, hrEmail, hrPhone, model, monthlyCap, codeEnabled, address: addressFilled ? address : null };
}
async function uniqueCompanyCode() {
  const companies = await store.all('companies');
  for (let i = 0; i < 50; i++) {
    const code = generateCompanyCode();
    if (!companies.some(c => c.codeHash === companyCodeHash(code))) return code;
  }
  throw new Error('Não foi possível gerar um código único. Tente novamente.');
}
function clinicWeekRange(dateOrIso = new Date()) {
  const key = clinicDayKey(dateOrIso);
  const [y, m, d] = key.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
  const start = addDaysToKey(key, mondayOffset);
  return { start, end: addDaysToKey(start, 6) };
}
function corporateCountsTowardLimit(appt) {
  if (!appt?.corporate) return false;
  if (['held', 'confirmed', 'completed', 'no_show'].includes(appt.status)) {
    return !(appt.status === 'held' && new Date(appt.holdExpiresAt) <= new Date());
  }
  return appt.status === 'cancelled' && appt.corporate.chargeCompany === true;
}
function corporateUsage(appointments, userId, slotDate, excludeAppointmentId = null) {
  const week = clinicWeekRange(slotDate);
  const month = clinicDayKey(slotDate).slice(0, 7);
  const own = appointments.filter(a => a.clientId === userId && a.id !== excludeAppointmentId && corporateCountsTowardLimit(a));
  return {
    week: own.filter(a => { const k = clinicDayKey(a.slot); return k >= week.start && k <= week.end; }).length,
    month: own.filter(a => clinicDayKey(a.slot).slice(0, 7) === month).length,
    weekRange: week, monthKey: month,
  };
}
function companyMonthSubsidy(appointments, companyId, slotDate, excludeAppointmentId = null) {
  const month = clinicDayKey(slotDate).slice(0, 7);
  return roundMoney(appointments
    .filter(a => a.id !== excludeAppointmentId && a.corporate?.companyId === companyId && corporateCountsTowardLimit(a)
      && clinicDayKey(a.slot).slice(0, 7) === month)
    .reduce((sum, a) => sum + Number(a.corporate.companyAmount || 0), 0));
}
async function activeCompanyMembershipForUser(userId) {
  const [memberships, companies] = await Promise.all([store.all('company_memberships'), store.all('companies')]);
  const membership = memberships.filter(m => m.userId === userId && m.status === 'active')
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  if (!membership) return { membership: null, company: null };
  const company = companies.find(c => c.id === membership.companyId && (c.status || 'active') === 'active') || null;
  return { membership: company ? membership : null, company, inactiveMembership: company ? null : membership };
}
async function activeFamilyBenefitForUser(userId) {
  const links = await store.all('company_family_links');
  const link = links.filter(l => l.familyUserId === userId && l.status === 'active')
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  if (!link) return { link: null, sponsor: null, company: null };
  const sponsorMembership = await activeCompanyMembershipForUser(link.sponsorUserId);
  if (!sponsorMembership.membership || !sponsorMembership.company) return { link: null, inactiveLink: link, sponsor: null, company: null };
  const sponsor = await store.get('users', link.sponsorUserId).catch(() => null);
  return { link, sponsor, company: sponsorMembership.company };
}
async function clientCompanyOverview(user) {
  const [appointments, users, familyLinks] = await Promise.all([
    store.all('appointments'), store.all('users'), store.all('company_family_links'),
  ]);
  const { membership, company } = await activeCompanyMembershipForUser(user.id);
  const familyBenefit = await activeFamilyBenefitForUser(user.id);
  const usage = membership ? corporateUsage(appointments, user.id, new Date()) : null;
  const sponsored = familyLinks.filter(l => l.sponsorUserId === user.id && ['pending','active'].includes(l.status))
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)))
    .map(l => {
      const fam = users.find(u => u.id === l.familyUserId);
      return {
        id: l.id, status: l.status, relationship: l.relationship || '',
        name: fam?.name || l.invitedName || l.name || '', email: fam?.email || l.invitedEmail || l.email || '',
        invitedName: l.invitedName || l.name || '', invitedEmail: l.invitedEmail || l.email || '',
        familyName: fam?.name || '', expiresAt: l.expiresAt || l.inviteExpiresAt || null,
        createdAt: l.createdAt, activatedAt: l.activatedAt || null,
        benefitActive: Boolean(membership && company && l.status === 'active'),
      };
    });
  const model = company ? CORPORATE_MODELS[company.model] : null;
  return {
    membership: membership && company ? {
      id: membership.id, companyId: company.id, companyName: company.name,
      model: company.model, modelLabel: model.label, price: CORPORATE_PRICE,
      employeeAmount: model.employeeAmount, companyAmount: model.companyAmount,
      consentAt: membership.consentAt, usageWeek: usage.week, usageMonth: usage.month,
      weeklyLimit: 1, monthlyLimit: 4,
    } : null,
    familyBenefit: familyBenefit.link ? {
      id: familyBenefit.link.id, sponsorName: familyBenefit.sponsor?.name || '',
      companyName: familyBenefit.company?.name || '',
      relationship: familyBenefit.link.relationship || '', price: FAMILY_PRICE,
    } : null,
    sponsoredFamily: sponsored,
    familyLinks: sponsored, familyPrice: FAMILY_PRICE, familyLimit: 2,
    familySlotsUsed: sponsored.length, familySlotsLimit: 2,
    consentText: 'Autorizo a PSI Social a informar à empresa somente meu nome, a quantidade de sessões realizadas pelo convênio e o valor do subsídio, para controle e faturamento. Conteúdo clínico, diagnóstico, tipo de atendimento e data/horário detalhado não serão informados.',
  };
}
function corporateReportRows(appointments, users, companyId, periodStart, periodEnd, now = new Date()) {
  const usersById = new Map(users.map(u => [u.id, u]));
  const eligible = appointments.filter(a => {
    if (a.corporate?.companyId !== companyId) return false;
    const day = clinicDayKey(a.slot);
    if (day < periodStart || day > periodEnd) return false;
    if (['completed', 'no_show'].includes(a.status)) return true;
    if (a.status === 'confirmed' && new Date(a.slot).getTime() + 50 * 60e3 <= now.getTime()) return true;
    return a.status === 'cancelled' && a.corporate.chargeCompany === true;
  });
  const byEmployee = new Map();
  for (const appt of eligible) {
    const current = byEmployee.get(appt.clientId) || {
      userId: appt.clientId, name: usersById.get(appt.clientId)?.name || appt.clientName || 'Funcionário',
      sessions: 0, subsidy: 0, appointmentIds: [],
    };
    current.sessions += 1;
    current.subsidy = roundMoney(current.subsidy + Number(appt.corporate.companyAmount || 0));
    current.appointmentIds.push(appt.id);
    byEmployee.set(appt.clientId, current);
  }
  return [...byEmployee.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
const fmtDayKeyBr = (key) => {
  const [y,m,d] = String(key).split('-').map(Number);
  return `${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')}/${y}`;
};
async function sendCompanyReport(company, periodStart, periodEnd, actor = null, { force = false, now = new Date(), invoice = null } = {}) {
  const [appointments, users, reports] = await Promise.all([
    store.all('appointments'), store.all('users'), store.all('company_reports'),
  ]);
  const existing = reports.find(r => r.companyId === company.id && r.periodStart === periodStart && r.periodEnd === periodEnd);
  if (existing && !force) return { report: existing, reused: true, rows: existing.rows || [] };
  const rows = corporateReportRows(appointments, users, company.id, periodStart, periodEnd, now);
  const totalSessions = rows.reduce((s,r)=>s+r.sessions,0);
  // Sem utilização no período, nenhum relatório é enviado (nem vazio):
  // a empresa só recebe e-mail quando algum funcionário usou o convênio.
  if (!totalSessions) return { report: null, reused: false, skipped: true, reason: 'no_usage', rows: [] };
  const totalSubsidy = roundMoney(rows.reduce((s,r)=>s+r.subsidy,0));
  const lines = [
    `Olá${company.hrName ? `, ${company.hrName.split(' ')[0]}` : ''}.`,
    `Relatório semanal de utilização do convênio da ${company.name}, de ${fmtDayKeyBr(periodStart)} a ${fmtDayKeyBr(periodEnd)}.`,
    'Este relatório contém somente nome, quantidade de sessões e valor do subsídio, conforme consentimento do funcionário. Conteúdo clínico, diagnóstico, tipo de atendimento e data/horário detalhado não são informados.',
    'Familiares vinculados não fazem parte deste relatório.',
    ...(invoice ? companyInvoiceEmailLines(invoice) : []),
  ];
  const email = await sendTemplateEmail(company.hrEmail,
    invoice ? `Relatório semanal e boleto do convênio — ${company.name}` : `Relatório semanal do convênio — ${company.name}`,
    'Relatório semanal de utilização', lines, 'company_weekly_report', `${company.id}:${periodStart}:${periodEnd}`,
    {
      ctaLabel: invoice?.boletoUrl ? 'Abrir boleto' : 'Acessar a PSI Social',
      ctaUrl: invoice?.boletoUrl || APP_URL,
      attachments: invoice?.boletoPdfBase64 ? [{
        filename: `boleto-psi-social-${invoice.dueDate}.pdf`, contentType: 'application/pdf',
        contentBase64: invoice.boletoPdfBase64,
      }] : [],
      table: {
        headers: ['Funcionário', 'Sessões', 'Subsídio'],
        rows: rows.map(r => [r.name, String(r.sessions), fmtBRL(r.subsidy)]),
        footer: ['Total do período', String(totalSessions), fmtBRL(totalSubsidy)],
      },
    });
  const reportData = {
    companyId: company.id, periodStart, periodEnd, rows, totalSessions, totalSubsidy,
    emailId: email?.id || null, sentTo: company.hrEmail, emailStatus: email?.status || 'pending', sentAt: email?.status === 'sent' ? nowIso() : null, queuedAt: nowIso(), createdBy: actor?.id || null,
  };
  const report = existing
    ? await store.update('company_reports', existing.id, { ...reportData, resentAt: nowIso() })
    : await store.insert('company_reports', { id: uid('crep'), ...reportData, createdAt: nowIso() });
  await audit(actor, 'company_weekly_report_sent', `${company.id}:${periodStart}:${periodEnd}:sessions=${totalSessions}`);
  return { report, reused: false, rows };
}
/* Boleto direto (Payments API) da fatura da empresa: sem direcionar o RH
   ao Checkout Pro. O PDF oficial é baixado e anexado ao e-mail; a linha
   digitável vai no corpo. Se a conta/dados não permitirem boleto, o erro
   exato fica registrado e o fallback é Pix copia-e-cola direto. */
function publicCompanyInvoice(invoice) {
  if (!invoice) return invoice;
  return { id: invoice.id, companyId: invoice.companyId, periodStart: invoice.periodStart, periodEnd: invoice.periodEnd,
    dueDate: invoice.dueDate, amount: invoice.amount, totalSessions: invoice.totalSessions || 0,
    rows: (invoice.rows || []).map(r => ({ name: r.name || '', sessions: r.sessions || 0, subsidy: r.subsidy || 0 })),
    status: invoice.status, boletoBarcode: invoice.boletoBarcode || '', boletoUrl: invoice.boletoUrl || '',
    pixCopyPaste: invoice.pixCopyPaste || '', boletoPdfAttached: Boolean(invoice.boletoPdfBase64),
    createdAt: invoice.createdAt, paidAt: invoice.paidAt || null };
}
function companyInvoiceEmailLines(invoice) {
  const lines = [
    `Fatura do subsídio: ${fmtBRL(invoice.amount)}, com vencimento em ${fmtDayKeyBr(invoice.dueDate)}.`,
  ];
  if (invoice.boletoBarcode) {
    lines.push(invoice.boletoPdfBase64
      ? 'O boleto em PDF está anexado a este e-mail.'
      : 'O boleto pode ser aberto pelo botão abaixo (link oficial do Mercado Pago).');
    lines.push(`Linha digitável do boleto: ${invoice.boletoBarcode}`);
  } else if (invoice.pixCopyPaste) {
    lines.push('Não foi possível emitir o boleto nesta fatura; segue o Pix copia-e-cola para pagamento:');
    lines.push(invoice.pixCopyPaste);
  } else {
    lines.push('Para pagamento, fale com a PSI Social pelos canais oficiais. Não envie informações clínicas por e-mail.');
  }
  lines.push('Após a confirmação do pagamento, a baixa é automática.');
  return lines;
}

function mpBoletoDetails(resp) {
  const td = resp?.transaction_details || {};
  const poi = resp?.point_of_interaction?.transaction_data || {};
  const barcode = resp?.barcode?.content || td?.barcode?.content || poi?.barcode?.content
    || resp?.barcode_content || td?.barcode_content || poi?.barcode_content || '';
  const boletoUrl = td?.external_resource_url || poi?.ticket_url || resp?.external_resource_url
    || resp?.ticket_url || td?.ticket_url || '';
  return { barcode: String(barcode || ''), boletoUrl: String(boletoUrl || '') };
}
function mpSafePaymentDiagnostic(status, resp) {
  const clean = (v) => cleanText(v || '', 80).replace(/[^A-Za-z0-9_.:-]/g, '_');
  const d = mpBoletoDetails(resp);
  return {
    httpStatus: status, mpPaymentId: resp?.id ? String(resp.id) : null,
    status: clean(resp?.status), statusDetail: clean(resp?.status_detail),
    paymentMethodId: clean(resp?.payment_method_id), paymentTypeId: clean(resp?.payment_type_id),
    hasBarcode: Boolean(d.barcode), hasBoletoUrl: Boolean(d.boletoUrl),
    hasTransactionDetails: Boolean(resp?.transaction_details),
    hasPointOfInteraction: Boolean(resp?.point_of_interaction),
  };
}
async function recoverMpBoletoPayment(status, resp) {
  let details = mpBoletoDetails(resp);
  if (status >= 200 && status < 300 && resp?.id && !details.barcode && !details.boletoUrl) {
    // A criação pode responder 201 antes de preencher barcode/URL.
    // GET pelo mesmo ID recupera o mesmo pagamento, sem nova emissão.
    for (let attempt = 0; attempt < 3 && !details.barcode && !details.boletoUrl; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 1200 * attempt));
      const got = await mpFetch(`/v1/payments/${encodeURIComponent(resp.id)}`);
      if (got.status >= 200 && got.status < 300 && got.body?.id) {
        resp = got.body; status = got.status; details = mpBoletoDetails(resp);
      }
    }
  }
  return { status, resp, ...details, diagnostic: mpSafePaymentDiagnostic(status, resp) };
}
async function downloadBoletoPdf(url) {
  if (!url || !(/^(https:\/\/|http:\/\/127\.0\.0\.1)/i.test(url))) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow',
      headers: { Accept: 'application/pdf,text/html;q=0.8,*/*;q=0.5' } });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) return null;
    if (buf.subarray(0, 4).toString('latin1') === '%PDF') return buf.toString('base64');
    // A URL oficial às vezes abre a página do ticket; procurar nela o PDF.
    const html = buf.toString('utf8');
    const links = [...html.matchAll(/href=["']([^"']+)["']/gi)].map(m => m[1].replace(/&amp;/g, '&'));
    const pdfLink = links.find(x => /\.pdf(?:\?|$)|ticket[^"']*(?:pdf|download)/i.test(x));
    if (pdfLink) {
      const abs = new URL(pdfLink, res.url || url).toString();
      if (abs !== url) return downloadBoletoPdf(abs);
    }
    return null;
  } catch (_) { return null; }
}
async function issueCompanyInvoiceBoleto(company, invoice, now = new Date()) {
  if (invoice.status === 'paid') return invoice;
  if (invoice.mpPaymentId && invoice.boletoBarcode) return invoice;
  const fail = async (message) => {
    const updated = await store.update('company_invoices', invoice.id, {
      boletoError: cleanText(message, 400), boletoErrorAt: nowIso(),
    }).catch(() => invoice);
    await audit(null, 'company_invoice_boleto_failed', `${invoice.id}:${company.id}:${cleanText(message, 200)}`);
    return updated || invoice;
  };
  if (!MP_TOKEN) return fail('Mercado Pago não configurado (token ausente).');
  const cnpj = String(company.cnpj || '').replace(/\D/g, '');
  if (!isValidCnpj(cnpj)) return issueCompanyInvoicePixFallback(company, await fail('CNPJ da empresa ausente ou inválido; boleto exige CNPJ do sacado.'), now);
  const address = company.address || {};
  if (!/^\d{8}$/.test(String(address.zipCode || '')) || !address.streetName || !address.streetNumber
    || !address.neighborhood || !address.city || !/^[A-Z]{2}$/.test(String(address.federalUnit || ''))) {
    return issueCompanyInvoicePixFallback(company, await fail('Endereço da empresa incompleto; boleto exige CEP, rua, número, bairro, cidade e UF.'), now);
  }
  const due = clinicWallTimeToUtc(...invoice.dueDate.split('-').map(Number), 23, 59);
  const nameParts = String(company.name || 'Empresa').trim().split(/\s+/);
  const body = {
    transaction_amount: roundMoney(invoice.amount),
    description: `PSI Social — subsídio convênio ${fmtDayKeyBr(invoice.periodStart)} a ${fmtDayKeyBr(invoice.periodEnd)}`,
    payment_method_id: 'bolbradesco',
    date_of_expiration: mpDateTimeSaoPaulo(due),
    external_reference: `company_invoice:${invoice.id}`,
    notification_url: /^https:\/\//i.test(APP_URL) ? `${APP_URL}${MP_WEBHOOK_PATH}` : undefined,
    metadata: { type: 'company_invoice', company_invoice_id: invoice.id, company_id: company.id },
    payer: {
      email: company.hrEmail,
      first_name: nameParts[0] || 'Empresa',
      last_name: nameParts.slice(1).join(' ') || 'Parceira',
      identification: { type: 'CNPJ', number: cnpj },
      address: {
        zip_code: String(address.zipCode), street_name: address.streetName,
        street_number: String(address.streetNumber), neighborhood: address.neighborhood,
        city: address.city, federal_unit: address.federalUnit,
      },
    },
  };
  let { status, body: resp } = await mpFetch('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': `company-invoice-${invoice.id}-${invoice.reissueCount||0}` },
    body: JSON.stringify(body),
  });
  const recovered = await recoverMpBoletoPayment(status, resp);
  resp = recovered.resp; status = recovered.status;
  const barcode = recovered.barcode; const boletoUrl = recovered.boletoUrl;
  if (status < 200 || status >= 300 || !resp?.id || (!barcode && !boletoUrl)) {
    const info = mpErrorInfo(status, resp, 'Mercado Pago recusou a emissão do boleto.');
    info.diagnostic = recovered.diagnostic;
    await logMpError(null, 'company_invoice_boleto_error', invoice.id, info).catch(() => null);
    const withError = await fail(`Boleto recusado pelo Mercado Pago: ${info.message || resp?.message || `HTTP ${status}`}`);
    return issueCompanyInvoicePixFallback(company, withError, now);
  }
  const boletoPdfBase64 = await downloadBoletoPdf(boletoUrl);
  const updated = await store.update('company_invoices', invoice.id, {
    mpPaymentId: String(resp.id), boletoMpPaymentId: String(resp.id), mpPaymentIds: [...new Set([...(invoice.mpPaymentIds||[]), String(resp.id)])], mpStatus: resp.status || 'pending',
    boletoBarcode: barcode || null, boletoUrl: boletoUrl || null,
    boletoPdfBase64: boletoPdfBase64 || null,
    boletoIssuedAt: nowIso(), boletoError: null, boletoErrorAt: null,
  });
  await audit(null, 'company_invoice_boleto_issued', `${invoice.id}:${company.id}:mp=${resp.id}:pdf=${boletoPdfBase64 ? 'anexo' : 'link'}`);
  return updated || invoice;
}
async function issueCompanyInvoicePixFallback(company, invoice, now = new Date()) {
  if (invoice.status === 'paid' || invoice.pixCopyPaste) return invoice;
  if (!MP_TOKEN) return invoice;
  const due = clinicWallTimeToUtc(...invoice.dueDate.split('-').map(Number), 23, 59);
  const { status, body: resp } = await mpFetch('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': `company-invoice-pix-${invoice.id}-${invoice.reissueCount||0}` },
    body: JSON.stringify({
      transaction_amount: roundMoney(invoice.amount),
      description: `PSI Social — subsídio convênio ${fmtDayKeyBr(invoice.periodStart)} a ${fmtDayKeyBr(invoice.periodEnd)}`,
      payment_method_id: 'pix',
      date_of_expiration: mpDateTimeSaoPaulo(due),
      external_reference: `company_invoice:${invoice.id}`,
      notification_url: /^https:\/\//i.test(APP_URL) ? `${APP_URL}${MP_WEBHOOK_PATH}` : undefined,
      metadata: { type: 'company_invoice', company_invoice_id: invoice.id, company_id: company.id },
      payer: { email: company.hrEmail },
    }),
  });
  const copyPaste = resp?.point_of_interaction?.transaction_data?.qr_code || '';
  if (status < 200 || status >= 300 || !resp?.id || !copyPaste) {
    const info = mpErrorInfo(status, resp, 'Mercado Pago recusou o Pix de contingência.');
    await logMpError(null, 'company_invoice_pix_error', invoice.id, info).catch(() => null);
    await audit(null, 'company_invoice_pix_failed', `${invoice.id}:${company.id}:${cleanText(info.message || '', 200)}`);
    return invoice;
  }
  const updated = await store.update('company_invoices', invoice.id, {
    mpPaymentId: String(resp.id), pixMpPaymentId: String(resp.id), mpPaymentIds: [...new Set([...(invoice.mpPaymentIds||[]), String(resp.id)])], mpStatus: resp.status || 'pending',
    pixCopyPaste: copyPaste, pixIssuedAt: nowIso(),
  });
  await audit(null, 'company_invoice_pix_issued', `${invoice.id}:${company.id}:mp=${resp.id}`);
  return updated || invoice;
}
async function settleCompanyInvoice(invoice, mpBody, source) {
  if (!invoice) return invoice;
  invoice = await store.get('company_invoices', invoice.id).catch(() => invoice) || invoice;
  if (invoice.status === 'paid') {
    if (String(invoice.mpPaymentId||'') !== String(mpBody.id)) {
      if ((invoice.mpDuplicateIds||[]).includes(String(mpBody.id))) return invoice;
      const dup=[...new Set([...(invoice.mpDuplicateIds||[]),String(mpBody.id)])];
      await audit(null,'company_invoice_duplicate_mp',`${invoice.id}:${mpBody.id}`);
      await notifyAdmin('Fatura de empresa paga em duplicidade — PSI Social','Duplicidade empresa',[`Fatura ${invoice.id} já paga e recebeu outro pagamento aprovado (${mpBody.id}), possivelmente boleto+Pix. Verifique reembolso.`]).catch(()=>null);
      return store.update('company_invoices',invoice.id,{mpDuplicateIds:dup,needsRefundReview:true});
    }
    return invoice;
  }
  const paidAt = mpBody.date_approved || nowIso();
  const updated = await store.updateIf('company_invoices', invoice.id, 'status', ['pending'], {
    status: 'paid', paidAt, mpPaymentId: String(mpBody.id), mpStatus: mpBody.status,
    paidVia: mpBody.payment_method_id || mpBody.payment_type_id || 'mercadopago',
    boletoPdfBase64: null, // PDF não fica retido após a baixa
  });
  if (!updated) return settleCompanyInvoice(invoice, mpBody, source);
  if (invoice.financeEntryId) {
    await store.update('finance_entries', invoice.financeEntryId, {
      status: 'paid', settledAt: paidAt, paymentMethod: 'mercadopago', method: 'mercadopago',
      updatedAt: nowIso(),
    }).catch(() => null);
  }
  await audit(null, 'company_invoice_paid', `${invoice.id}:${invoice.companyId}:mp=${mpBody.id}:source=${source}`);
  const company = await store.get('companies', invoice.companyId).catch(() => null);
  if (company) {
    await sendTemplateEmail(company.hrEmail,
      `Pagamento confirmado — convênio ${company.name}`,
      'Pagamento do convênio confirmado', [
        `Olá${company.hrName ? `, ${company.hrName.split(' ')[0]}` : ''}.`,
        `Confirmamos o pagamento de ${fmtBRL(invoice.amount)} referente ao subsídio de ${fmtDayKeyBr(invoice.periodStart)} a ${fmtDayKeyBr(invoice.periodEnd)}. Obrigado.`,
      ], 'company_invoice_paid', invoice.id, { ctaLabel: 'Acessar a PSI Social', ctaUrl: APP_URL }).catch(() => null);
  }
  return updated || invoice;
}
async function reconcileCompanyInvoice(invoice) {
  if (!invoice || !MP_TOKEN) return invoice;
  const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent('company_invoice:'+invoice.id)}`);
  if (status < 200 || status >= 300) return invoice;
  const approved=(body.results||[]).filter(x=>x.status==='approved'&&Math.abs(Number(x.transaction_amount)-Number(invoice.amount))<=0.01);
  let current=invoice;
  for (const pay of approved) current=await settleCompanyInvoice(current,pay,'mercadopago-reconcile');
  if (approved.length) return current;
  const latest=(body.results||[]).sort((a,b)=>String(b.date_created||'').localeCompare(String(a.date_created||'')))[0];
  if (invoice.status==='pending' && latest?.status && latest.status!==invoice.mpStatus) return store.update('company_invoices',invoice.id,{mpStatus:latest.status}).catch(()=>invoice);
  return invoice;
}
async function generateCompanyInvoice(company, periodStart, periodEnd, actor = null,
  { sendEmail = true, dueDays = 7, now = new Date(), kind = 'weekly' } = {}) {
  const [appointments, users, invoices] = await Promise.all([
    store.all('appointments'), store.all('users'), store.all('company_invoices'),
  ]);
  const existing = invoices.filter(i => i.companyId === company.id && i.periodStart === periodStart && i.periodEnd === periodEnd && i.status !== 'cancelled')
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)))[0] || null;
  const rows = corporateReportRows(appointments, users, company.id, periodStart, periodEnd, now);
  const eligibleIds = new Set(rows.flatMap(r => r.appointmentIds));
  const cancelledInvoiceIds=new Set(invoices.filter(i=>i.status==='cancelled').map(i=>i.id));
  const eligible = appointments.filter(a => eligibleIds.has(a.id) && (!a.corporate.invoiceId || cancelledInvoiceIds.has(a.corporate.invoiceId)) && Number(a.corporate.companyAmount || 0) > 0);
  const amount = roundMoney(eligible.reduce((s,a)=>s+Number(a.corporate.companyAmount || 0),0));
  if (!(amount > 0)) {
    if (!existing) return { invoice: null, reused: false, amount: 0, rows };
    let completed = await reconcileCompanyInvoice(existing).catch(()=>existing);
    if (completed.status==='pending' && ['expired','rejected','cancelled','canceled'].includes(String(completed.mpStatus||'').toLowerCase())) {
      completed = await store.update('company_invoices',completed.id,{reissueCount:Number(completed.reissueCount||0)+1,boletoBarcode:null,boletoUrl:null,boletoPdfBase64:null,pixCopyPaste:null,mpStatus:null,dueDate:addDaysToKey(clinicDayKey(now),dueDays)}) || completed;
      completed = await issueCompanyInvoiceBoleto(company,completed,now);
    } else if (completed.status==='pending' && !completed.boletoBarcode && !completed.pixCopyPaste) completed=await issueCompanyInvoiceBoleto(company,completed,now);
    return { invoice: completed, reused: true, amount: 0, rows };
  }
  const invoiceKind = existing ? `${kind}_complement` : kind;
  const invoiceRows = [...eligible.reduce((map, a) => {
    const user = users.find(u => u.id === a.clientId);
    const row = map.get(a.clientId) || { userId: a.clientId, name: user?.name || a.clientName || 'Funcionário', sessions: 0, subsidy: 0 };
    row.sessions += 1; row.subsidy = roundMoney(row.subsidy + Number(a.corporate.companyAmount || 0));
    map.set(a.clientId, row); return map;
  }, new Map()).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const issuedAt = now.toISOString();
  const dueDate = addDaysToKey(clinicDayKey(now), dueDays);
  const invoice = await store.insert('company_invoices', {
    id: uid('cinv'), companyId: company.id, periodStart, periodEnd, kind: invoiceKind, complementOf: existing?.id || null,
    appointmentIds: eligible.map(a=>a.id), rows: invoiceRows, totalSessions: eligible.length,
    amount, status: 'pending', issuedAt, dueDate, createdBy: actor?.id || null, createdAt: issuedAt,
  });
  for (const appt of eligible) {
    await store.update('appointments', appt.id, { corporate: { ...appt.corporate, invoiceId: invoice.id } });
  }
  const entry = await store.insert('finance_entries', {
    id: uid('fin'), type: 'revenue', companyId: company.id, companyInvoiceId: invoice.id,
    description: `Subsídio convênio ${company.name} · ${fmtDayKeyBr(periodStart)} a ${fmtDayKeyBr(periodEnd)}`,
    category: 'Convênios com empresas', amount, date: clinicDayKey(now), dueDate,
    status: 'pending', settledAt: null, paymentMethod: null, method: null,
    observations: '', source: 'company_invoice', createdBy: actor?.id || null,
    createdAt: issuedAt, updatedAt: issuedAt,
  });
  let saved = await store.update('company_invoices', invoice.id, { financeEntryId: entry.id });
  saved = await issueCompanyInvoiceBoleto(company, saved || invoice, now);
  if (sendEmail) {
    await sendTemplateEmail(company.hrEmail,
      `Boleto do convênio — ${company.name}`,
      'Fatura do subsídio do convênio', [
        `Olá${company.hrName ? `, ${company.hrName.split(' ')[0]}` : ''}.`,
        `Período: ${fmtDayKeyBr(periodStart)} a ${fmtDayKeyBr(periodEnd)}.`,
        ...companyInvoiceEmailLines(saved),
        'Este documento contém somente nome, quantidade de sessões e valor do subsídio, conforme consentimento do funcionário.',
      ], 'company_invoice', invoice.id, {
        ctaLabel: saved.boletoUrl ? 'Abrir boleto' : 'Acessar a PSI Social',
        ctaUrl: saved.boletoUrl || APP_URL,
        attachments: saved.boletoPdfBase64 ? [{
          filename: `boleto-psi-social-${dueDate}.pdf`, contentType: 'application/pdf',
          contentBase64: saved.boletoPdfBase64,
        }] : [],
        table: {
          headers: ['Funcionário', 'Sessões', 'Subsídio'],
          rows: saved.rows.map(r => [r.name, String(r.sessions), fmtBRL(r.subsidy)]),
          footer: ['Valor total da fatura', String(saved.totalSessions), fmtBRL(amount)],
        },
      });
  }
  await audit(actor, 'company_invoice_generated', `${invoice.id}:${company.id}:amount=${amount}:kind=${invoiceKind}`);
  return { invoice: saved, reused: false, financeEntry: entry };
}
/* Fluxo semanal das empresas: toda segunda-feira (horário de Brasília, a
   partir das 8h) a empresa recebe o relatório da semana anterior
   (segunda a domingo) junto com o boleto do subsídio, vencendo na
   segunda seguinte (+7 dias). Sem utilização na semana, nenhum e-mail é
   enviado. Se o servidor ficar fora na segunda, a rotina recupera nas
   varreduras seguintes (idempotente por empresa+período), inclusive
   semanas anteriores ainda não processadas (até 12 semanas). */
function companyWeeklyDuePeriods(company, now = new Date()) {
  const todayKey = clinicDayKey(now);
  const parts = clinicDateParts(now);
  const currentWeek = clinicWeekRange(todayKey);
  const mondayKey = currentWeek.start;
  const isMonday = todayKey === mondayKey;
  if (isMonday && parts.hour < 8) return []; // segunda antes das 8h: ainda não
  const periods = [];
  const createdKey = clinicDayKey(company.createdAt || todayKey);
  for (let back = 1; back <= 12; back += 1) {
    const start = addDaysToKey(mondayKey, -7 * back);
    const end = addDaysToKey(start, 6);
    if (end < createdKey) break;
    periods.push({ start, end });
  }
  return periods.reverse();
}
async function runCompanyBillingJobs(actor = null, now = new Date()) {
  const companies = (await store.all('companies')).filter(c => (c.status || 'active') === 'active');
  let reports = 0; let invoices = 0; let skippedNoUsage = 0;
  for (const company of companies) {
    // Baixa de faturas pendentes mesmo se o webhook atrasar/falhar.
    const pending = (await store.all('company_invoices'))
      .filter(i => i.companyId === company.id && i.status === 'pending');
    for (const invoice of pending) await reconcileCompanyInvoice(invoice).catch(() => null);
    for (const period of companyWeeklyDuePeriods(company, now)) {
      const [appointments, users] = await Promise.all([store.all('appointments'), store.all('users')]);
      const rows = corporateReportRows(appointments, users, company.id, period.start, period.end, now);
      const totalSessions = rows.reduce((s,r)=>s+r.sessions,0);
      if (!totalSessions) { skippedNoUsage += 1; continue; }
      const totalSubsidy = roundMoney(rows.reduce((s,r)=>s+r.subsidy,0));
      const reportsExisting = await store.all('company_reports');
      const reportExists = reportsExisting.some(r => r.companyId === company.id
        && r.periodStart === period.start && r.periodEnd === period.end);
      let invoice = null;
      if (totalSubsidy > 0) {
        const out = await generateCompanyInvoice(company, period.start, period.end, actor,
          { sendEmail: reportExists, dueDays: 7, now, kind: 'weekly' }).catch(() => null);
        invoice = out?.invoice || null;
        if (invoice && !out.reused) invoices += 1;
      }
      if (!reportExists) {
        const out = await sendCompanyReport(company, period.start, period.end, actor,
          { now, invoice }).catch(() => null);
        if (out && !out.reused && !out.skipped) reports += 1;
      }
    }
  }
  return { reports, invoices, skippedNoUsage };
}

/* Cliente: vínculo com empresa e familiares */
app.get('/api/client/company', requireAuth(['cliente']), wrap(async (req, res) => {
  res.json(await clientCompanyOverview(req.user));
}));
app.post('/api/client/company/link', requireAuth(['cliente']),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `company-link:${req.user.id}` }),
  wrap(async (req, res) => {
    const code = normalizeCompanyCode((req.body || {}).code);
    if ((req.body || {}).consent !== true) return res.status(400).json({ error: 'Para vincular, aceite o compartilhamento somente de nome, quantidade de sessões e valor do subsídio com a empresa.' });
    if (code.length !== 8) return res.status(400).json({ error: 'Informe o código da empresa com 8 caracteres.' });
    const companies = await store.all('companies');
    const company = companies.find(c => c.codeEnabled === true && c.codeHash === companyCodeHash(code) && (c.status || 'active') === 'active');
    if (!company) return res.status(404).json({ error: 'Código não encontrado ou empresa inativa. Confira com o RH.' });
    const memberships = await store.all('company_memberships');
    const active = memberships.find(m => m.userId === req.user.id && m.status === 'active');
    if (active && active.companyId !== company.id) return res.status(409).json({ error: 'Você já está vinculado a outra empresa. Desvincule primeiro ou fale com a clínica.' });
    if (active) return res.json({ ...(await clientCompanyOverview(req.user)), reused: true, message: 'Você já está vinculado a esta empresa.' });
    const membership = await store.insert('company_memberships', {
      id: uid('cmem'), userId: req.user.id, companyId: company.id, status: 'active',
      consentAt: nowIso(), consentVersion: COMPANY_CONSENT_VERSION,
      consentText: 'Nome, quantidade de sessões e valor do subsídio para controle/faturamento; sem conteúdo clínico, diagnóstico, tipo de atendimento ou data/horário detalhado.',
      createdAt: nowIso(),
    });
    await audit(req.user, 'company_membership_linked', `${membership.id}:${company.id}`);
    res.status(201).json({ ...(await clientCompanyOverview(req.user)), message: `Vínculo com ${company.name} ativado.` });
  }));
app.post('/api/client/company/unlink', requireAuth(['cliente']), wrap(async (req, res) => {
  const memberships = await store.all('company_memberships');
  const active = memberships.find(m => m.userId === req.user.id && m.status === 'active');
  if (!active) return res.status(404).json({ error: 'Nenhum vínculo ativo com empresa.' });
  await store.update('company_memberships', active.id, { status: 'inactive', deactivatedAt: nowIso(), deactivatedBy: req.user.id, deactivationReason: 'employee_unlinked' });
  await audit(req.user, 'company_membership_unlinked', `${active.id}:${active.companyId}`);
  res.json({ ...(await clientCompanyOverview(req.user)), message: 'Vínculo com a empresa encerrado. Consultas já confirmadas continuam valendo; novos agendamentos pelo convênio e benefício de familiares ficam inativos.' });
}));
app.post('/api/client/company/family', requireAuth(['cliente']),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `family-add:${req.user.id}` }),
  wrap(async (req, res) => {
    const { membership, company } = await activeCompanyMembershipForUser(req.user.id);
    if (!membership || !company) return res.status(403).json({ error: 'Vincule sua empresa antes de adicionar familiares.' });
    const links = await store.all('company_family_links');
    const current = links.filter(l => l.sponsorUserId === req.user.id && ['pending','active'].includes(l.status));
    if (current.length >= 2) return res.status(409).json({ error: 'Limite de 2 familiares atingido. Remova um vínculo para adicionar outro.' });
    const invitedName = cleanText((req.body || {}).name, 160);
    const invitedEmail = cleanEmail((req.body || {}).email);
    const relationship = cleanText((req.body || {}).relationship, 80);
    if (invitedName.trim().split(/\s+/).filter(Boolean).length < 2 || /[<>&]/.test(invitedName)) return res.status(400).json({ error: 'Informe o nome completo do familiar.' });
    if (!isEmail(invitedEmail)) return res.status(400).json({ error: 'Informe o e-mail do familiar. Ele precisará criar a própria conta com esse e-mail.' });
    if (invitedEmail === req.user.email) return res.status(400).json({ error: 'O familiar precisa ter conta própria, com outro e-mail.' });
    if (current.some(l => l.invitedEmail === invitedEmail)) return res.status(409).json({ error: 'Este familiar já está vinculado ou aguardando aceite.' });
    let code = '';
    for (let i = 0; i < 50 && !code; i++) {
      const candidate = generateCompanyCode();
      if (!links.some(l => l.codeHash === familyCodeHash(candidate) && ['pending','active'].includes(l.status))) code = candidate;
    }
    if (!code) return res.status(500).json({ error: 'Não foi possível gerar o código do familiar. Tente novamente.' });
    const link = await store.insert('company_family_links', {
      id: uid('cfam'), sponsorUserId: req.user.id, familyUserId: null, companyId: company.id,
      invitedName, invitedEmail, relationship, status: 'pending', codeHash: familyCodeHash(code),
      codeHint: `••••${code.slice(-2)}`, createdAt: nowIso(),
    });
    await sendTemplateEmail(invitedEmail, 'Convite de familiar — PSI Social', 'Você foi convidado como familiar', [
      `Olá, ${invitedName.split(' ')[0]}.`,
      `${req.user.name} adicionou você como familiar na PSI Social.`,
      'Para aceitar, crie sua própria conta com este e-mail, entre em Minha conta e informe o código de familiar que a pessoa que convidou vai compartilhar com você.',
      'O código não vai neste e-mail por segurança. A empresa não recebe informações sobre familiares.',
    ], 'company_family_invite', link.id);
    await audit(req.user, 'company_family_invited', `${link.id}:${company.id}`);
    res.status(201).json({ ...(await clientCompanyOverview(req.user)), familyCode: code, message: 'Familiar adicionado. Compartilhe o código somente com ele; o código aparece uma única vez.' });
  }));
app.post('/api/client/company/family/accept', requireAuth(['cliente']),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `family-accept:${req.user.id}` }),
  wrap(async (req, res) => {
    const code = normalizeCompanyCode((req.body || {}).code);
    if (code.length !== 8) return res.status(400).json({ error: 'Informe o código de familiar com 8 caracteres.' });
    const links = await store.all('company_family_links');
    const link = links.find(l => l.codeHash === familyCodeHash(code) && l.status === 'pending');
    if (!link) return res.status(404).json({ error: 'Código de familiar não encontrado ou já utilizado.' });
    if (link.sponsorUserId === req.user.id) return res.status(400).json({ error: 'Você não pode aceitar o próprio convite de familiar.' });
    if (link.invitedEmail && link.invitedEmail !== req.user.email) return res.status(403).json({ error: 'Este convite foi criado para outro e-mail. Entre com a conta do e-mail convidado.' });
    const existing = links.find(l => l.familyUserId === req.user.id && l.status === 'active');
    if (existing) return res.status(409).json({ error: 'Você já está vinculado como familiar. Encerre o vínculo atual antes de aceitar outro.' });
    const sponsor = await activeCompanyMembershipForUser(link.sponsorUserId);
    if (!sponsor.membership || !sponsor.company) return res.status(409).json({ error: 'O vínculo do funcionário com a empresa não está ativo no momento.' });
    await store.update('company_family_links', link.id, {
      familyUserId: req.user.id, status: 'active', activatedAt: nowIso(), codeHash: null, codeHint: '',
    });
    await audit(req.user, 'company_family_accepted', link.id);
    res.json({ ...(await clientCompanyOverview(req.user)), message: 'Vínculo de familiar ativado. A empresa não recebe informações sobre você.' });
  }));
app.post('/api/client/company/family/:id/revoke', requireAuth(['cliente']), wrap(async (req, res) => {
  const link = await store.get('company_family_links', req.params.id).catch(() => null);
  if (!link || (link.sponsorUserId !== req.user.id && link.familyUserId !== req.user.id)) return res.status(404).json({ error: 'Vínculo de familiar não encontrado.' });
  if (!['pending','active'].includes(link.status)) return res.status(409).json({ error: 'Este vínculo já está encerrado.' });
  await store.update('company_family_links', link.id, { status: 'inactive', deactivatedAt: nowIso(), deactivatedBy: req.user.id, codeHash: null, codeHint: '' });
  await audit(req.user, 'company_family_revoked', link.id);
  res.json({ ...(await clientCompanyOverview(req.user)), message: 'Vínculo de familiar encerrado.' });
}));


/* Empresa parceira: login próprio e painel leve (v85, decisão Willian).
   A empresa cadastra funcionários; cada funcionário recebe convite
   individual por e-mail, cria/confirma a própria senha e aceita o
   consentimento. Só então o benefício ativa. Código genérico fica
   desligado por padrão para não vazar. */
async function companyForPortalUser(user) {
  if (!user || !hasRole(user, ROLE_EMPRESA)) return null;
  const companies = await store.all('companies');
  return companies.find(c => c.id === user.companyId || c.loginUserId === user.id) || null;
}
async function requireCompanyPortal(req, res) {
  const company = await companyForPortalUser(req.user);
  if (!company) { res.status(403).json({ error: 'Conta de empresa não vinculada. Fale com a PSI Social.' }); return null; }
  if ((company.status || 'active') !== 'active') { res.status(403).json({ error: 'Empresa inativa no convênio. Fale com a PSI Social.' }); return null; }
  return company;
}
function companyEmployeeSummary(membership) {
  return {
    id: membership.id,
    name: membership.invitedName || 'Funcionário',
    email: membership.invitedEmail || '',
    phone: membership.invitedPhone || '',
    status: membership.status,
    inviteExpiresAt: membership.status === 'pending_invite' ? (membership.inviteExpiresAt || null) : null,
    createdAt: membership.createdAt,
  };
}
function companyReportSummary(report) {
  return { id: report.id, periodStart: report.periodStart, periodEnd: report.periodEnd,
    rows: (report.rows || []).map(r => ({ name: r.name || '', sessions: r.sessions || 0, subsidy: r.subsidy || 0 })),
    totalSessions: report.totalSessions || 0, totalSubsidy: report.totalSubsidy || 0,
    sentTo: report.sentTo || '', emailStatus: report.emailStatus || '', sentAt: report.sentAt || null, createdAt: report.createdAt };
}
function companyPortalSummary(company, memberships, invoices) {
  const model = CORPORATE_MODELS[company.model] || CORPORATE_MODELS.copay;
  return { id: company.id, name: company.name || '', model: company.model, modelLabel: model.label,
    employeeAmount: model.employeeAmount, companyAmount: model.companyAmount, price: CORPORATE_PRICE,
    monthlyCap: company.monthlyCap ?? null, status: company.status || 'active',
    activeEmployees: memberships.filter(m => m.companyId === company.id && m.status === 'active').length,
    pendingInvoices: invoices.filter(i => i.companyId === company.id && i.status === 'pending').length,
    pendingInvoiceAmount: roundMoney(invoices.filter(i => i.companyId === company.id && i.status === 'pending').reduce((sum,i)=>sum+Number(i.amount||0),0)) };
}
async function sendCompanyEmployeeInvite(company, membership, user, actor = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 7 * 864e5).toISOString();
  const updated = await store.update('company_memberships', membership.id, {
    inviteTokenHash: sha(`company-invite:${token}`), inviteExpiresAt: expiresAt,
    invitedAt: nowIso(), inviteUsedAt: null,
  });
  const url = `${APP_URL}/?empresaConvite=${encodeURIComponent(token)}`;
  await sendTemplateEmail(user.email, 'Convite do convênio da sua empresa — PSI Social', 'Ative seu benefício na PSI Social', [
    `Olá, ${user.name.split(' ')[0]}.`,
    `${company.name} cadastrou você no convênio com a PSI Social, clínica de psicologia online.`,
    'Para ativar, abra o link seguro abaixo, crie ou confirme sua senha e aceite o consentimento de compartilhamento limitado.',
    'A empresa receberá somente seu nome, a quantidade de sessões realizadas pelo convênio e o valor do subsídio, para controle e faturamento.',
    'Conteúdo clínico, diagnóstico, tipo de atendimento e data/horário detalhado nunca serão informados à empresa.',
    `Este link é pessoal, de uso único e vale por 7 dias (até ${fmtDateTimeBr(expiresAt)}). Não compartilhe.`,
    'Se você não reconhece este cadastro, ignore este e-mail e fale com o RH da empresa.',
  ], 'company_employee_invite', membership.id, { ctaLabel: 'Aceitar convite e ativar benefício', ctaUrl: url });
  await audit(actor, 'company_employee_invite_sent', `${membership.id}:${company.id}`);
  return updated;
}
app.get('/api/company/overview', requireAuth(['empresa']), wrap(async (req, res) => {
  const company = await requireCompanyPortal(req, res); if (!company) return;
  const [memberships, users, invoices, reports, appointments, financeEntries] = await Promise.all([
    store.all('company_memberships'), store.all('users'), store.all('company_invoices'),
    store.all('company_reports'), store.all('appointments'), store.all('finance_entries'),
  ]);
  const usersById = new Map(users.map(u=>[u.id,u]));
  const employees = memberships.filter(m=>m.companyId===company.id)
    .sort((a,b)=>(a.invitedName || '').localeCompare(b.invitedName || ''))
    .map(m=>companyEmployeeSummary(m));
  const currentWeek = clinicWeekRange(new Date());
  const prevStart = addDaysToKey(currentWeek.start, -7);
  const prevEnd = addDaysToKey(currentWeek.start, -1);
  const prevRows = corporateReportRows(appointments, users, company.id, prevStart, prevEnd)
    .map(r => ({ name: r.name, sessions: r.sessions, subsidy: r.subsidy }));
  res.json({
    company: { ...companyPortalSummary(company, memberships, invoices), monthSubsidy: companyMonthSubsidy(appointments, company.id, new Date()) },
    employees,
    usage: {
      weekStart: prevStart, weekEnd: prevEnd, rows: prevRows,
      totalSessions: prevRows.reduce((s,r)=>s+r.sessions,0),
      totalSubsidy: roundMoney(prevRows.reduce((s,r)=>s+r.subsidy,0)),
    },
    invoices: invoices.filter(i=>i.companyId===company.id).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(i=>{ const e=financeEntries.find(x=>x.id===i.financeEntryId); return { ...publicCompanyInvoice(i), status:e?.status==='paid'?'paid':e?.status==='cancelled'?'cancelled':i.status }; }),
    reports: reports.filter(r=>r.companyId===company.id).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,20).map(companyReportSummary),
    privacyNote: 'A empresa vê somente funcionários cadastrados, nome, quantidade de sessões e valor do subsídio. Nunca conteúdo clínico, diagnóstico, tipo de atendimento ou data/horário detalhado.',
  });
}));
app.post('/api/company/employees', requireAuth(['empresa']),
  rateLimit({ windowMs: 3600e3, max: 60, keyFn: (req) => `company-employee:${req.user.id}` }),
  wrap(async (req, res) => {
    const company = await requireCompanyPortal(req, res); if (!company) return;
    const body = req.body || {};
    const name = cleanText(body.name, 160);
    const cpf = cpfDigits(body.cpf);
    const phone = normalizeBrPhone(body.phone);
    const email = cleanEmail(body.email);
    if (name.trim().split(/\s+/).filter(Boolean).length < 2 || /[<>&]/.test(name)) return res.status(400).json({ error: 'Informe o nome completo do funcionário.' });
    if (!isValidCpf(cpf)) return res.status(400).json({ error: 'Informe um CPF válido do funcionário.' });
    if (!phone) return res.status(400).json({ error: 'Informe telefone/WhatsApp válido com DDD.' });
    if (!isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido do funcionário.' });
    const [users, memberships] = await Promise.all([store.all('users'), store.all('company_memberships')]);
    const byEmail = users.find(u=>String(u.email||'').toLowerCase()===email);
    const byCpf = users.find(u=>cpfDigits(u.cpf)===cpf);
    if ((byEmail && byCpf && byEmail.id !== byCpf.id) || (!byEmail && byCpf)) return res.status(409).json({ error: 'Não foi possível cadastrar com estes dados. Confira nome, CPF e e-mail ou fale com a PSI Social.' });
    let user = byEmail || null;
    if (user && hasAnyRole(user, [...STAFF_ROLES, ROLE_EMPRESA])) return res.status(409).json({ error: 'Não foi possível cadastrar com estes dados. Confira nome, CPF e e-mail ou fale com a PSI Social.' });
    if (user && (user.status || 'active') === 'inactive') return res.status(409).json({ error: 'Esta conta está desativada. Fale com a PSI Social.' });
    if (user && user.cpf && cpfDigits(user.cpf) !== cpf) return res.status(409).json({ error: 'Não foi possível cadastrar com estes dados. Confira nome, CPF e e-mail ou fale com a PSI Social.' });
    if (user && memberships.some(m=>m.userId===user.id && m.companyId===company.id && ['pending_invite','active'].includes(m.status))) {
      return res.status(409).json({ error: 'Este funcionário já está cadastrado nesta empresa ou aguardando aceite do convite.' });
    }
    if (user && memberships.some(m=>m.userId===user.id && m.companyId!==company.id && m.status==='active')) {
      return res.status(409).json({ error: 'Este funcionário já tem benefício ativo em outra empresa. Ele precisa encerrar o vínculo anterior.' });
    }
    if (!user) {
      user = await store.insert('users', {
        id: uid('usr'), name, email, phone, cpf, role: 'cliente', roles: ['cliente'],
        status: 'pending', companyEmployeePending: true, startDate: '', notesAdmin: '', createdAt: nowIso(),
      });
    }
    let membership = await store.insert('company_memberships', {
      id: uid('cmem'), userId: user.id, companyId: company.id, status: 'pending_invite',
      invitedName: name, invitedEmail: email, invitedPhone: phone, cpf,
      consentAt: null, consentVersion: COMPANY_CONSENT_VERSION, createdBy: req.user.id, createdAt: nowIso(),
    });
    membership = await sendCompanyEmployeeInvite(company, membership, user, req.user);
    await audit(req.user, 'company_employee_registered', `${membership.id}:${company.id}`);
    res.status(201).json({
      employee: companyEmployeeSummary(membership),
      message: 'Funcionário cadastrado. Enviamos convite individual por e-mail; o benefício ativa após ele criar/confirmar a senha e aceitar o consentimento.',
    });
  }));
app.post('/api/company/employees/:membershipId/resend-invite', requireAuth(['empresa']), rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `company-resend:${req.user.id}` }), wrap(async (req, res) => {
  const company = await requireCompanyPortal(req, res); if (!company) return;
  const membership = await store.get('company_memberships', req.params.membershipId).catch(() => null);
  if (!membership || membership.companyId !== company.id) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  if (membership.status !== 'pending_invite') return res.status(409).json({ error: 'Convite só pode ser reenviado enquanto o funcionário não aceitou.' });
  if (membership.invitedAt && Date.now() - new Date(membership.invitedAt).getTime() < 5*60e3) return res.status(429).json({ error: 'Convite enviado há pouco. Aguarde alguns minutos para reenviar.' });
  const user = await store.get('users', membership.userId).catch(() => null);
  if (!user) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const updated = await sendCompanyEmployeeInvite(company, membership, user, req.user);
  res.json({ employee: companyEmployeeSummary(updated), message: 'Novo convite enviado. O link anterior deixou de valer.' });
}));
app.post('/api/company/employees/:membershipId/status', requireAuth(['empresa']), wrap(async (req, res) => {
  const company = await requireCompanyPortal(req, res); if (!company) return;
  const membership = await store.get('company_memberships', req.params.membershipId).catch(() => null);
  if (!membership || membership.companyId !== company.id) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const status = cleanText((req.body || {}).status, 20);
  if (!['active','inactive'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  if (status === 'active') {
    if (membership.status === 'active') return res.json({ employee: companyEmployeeSummary(membership), message: 'Funcionário já está ativo no convênio.' });
    if (membership.status !== 'inactive') return res.status(409).json({ error: 'Funcionário ainda não aceitou o convite. Reenvie o convite.' });
    const user = await store.get('users', membership.userId).catch(() => null);
    if (!user) return res.status(404).json({ error: 'Funcionário não encontrado.' });
    const pending = await store.update('company_memberships', membership.id, {
      status: 'pending_invite', consentAt: null, consentVersion: COMPANY_CONSENT_VERSION,
      deactivatedAt: null, deactivatedBy: null, deactivationReason: null,
    });
    const updated = await sendCompanyEmployeeInvite(company, pending, user, req.user);
    await audit(req.user, 'company_employee_reinvite_sent', `${membership.id}:${company.id}`);
    return res.json({ employee: companyEmployeeSummary(updated), message: 'Novo convite enviado. O benefício só reativa após o funcionário aceitar novamente o consentimento.' });
  }
  const updated = await store.update('company_memberships', membership.id, {
    status: 'inactive', deactivatedAt: nowIso(), deactivatedBy: req.user.id,
    deactivationReason: 'company_disabled_employee', inviteTokenHash: null,
  });
  await audit(req.user, 'company_employee_disabled_by_company', `${membership.id}:${company.id}`);
  res.json({ employee: companyEmployeeSummary(updated),
    message: 'Funcionário desligado do convênio. Novos agendamentos pelo convênio e benefício de familiares ficam inativos; consultas confirmadas continuam valendo.' });
}));
app.post('/api/company/report', requireAuth(['empresa']), rateLimit({ windowMs: 3600e3, max: 3, keyFn: (req) => `company-report:${req.user.id}` }), wrap(async (req, res) => {
  const company = await requireCompanyPortal(req, res); if (!company) return;
  const currentWeek = clinicWeekRange(new Date());
  const periodStart = addDaysToKey(currentWeek.start, -7);
  const periodEnd = addDaysToKey(currentWeek.start, -1);
  const out = await sendCompanyReport(company, periodStart, periodEnd, req.user, { force: false });
  res.json({ report: out.report ? companyReportSummary(out.report) : null, reused: Boolean(out.reused), skipped: Boolean(out.skipped),
    message: out.skipped ? 'Nenhuma utilização na semana anterior; nenhum relatório foi enviado.' : out.reused ? 'Relatório da semana anterior já enviado.' : `Relatório enviado para ${company.hrEmail}.` });
}));

/* Aceite do convite do funcionário (link pessoal, uso único) */
async function findCompanyEmployeeInvite(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  const memberships = await store.all('company_memberships');
  return memberships.find(m => m.status === 'pending_invite' && m.inviteTokenHash === sha(`company-invite:${token}`)
    && new Date(m.inviteExpiresAt) > new Date()) || null;
}
app.get('/api/company/invite', rateLimit({ windowMs: 3600e3, max: 60, keyFn: ipKey('company-invite') }), wrap(async (req, res) => {
  const membership = await findCompanyEmployeeInvite(req.query.token);
  if (!membership) return res.status(400).json({ error: 'Convite inválido, expirado ou já utilizado. Peça ao RH para reenviar.' });
  const [user, company] = await Promise.all([
    store.get('users', membership.userId).catch(()=>null),
    store.get('companies', membership.companyId).catch(()=>null),
  ]);
  if (!user || !company || (company.status || 'active') !== 'active') return res.status(400).json({ error: 'Convite não está mais ativo. Fale com o RH.' });
  const model = CORPORATE_MODELS[company.model];
  res.json({
    name: user.name, email: user.email, companyName: company.name,
    modelLabel: model.label, price: CORPORATE_PRICE,
    employeeAmount: model.employeeAmount, companyAmount: model.companyAmount,
    hasPassword: Boolean(user.passwordHash), expiresAt: membership.inviteExpiresAt,
    consentText: 'Autorizo a PSI Social a informar à empresa somente meu nome, a quantidade de sessões realizadas pelo convênio e o valor do subsídio, para controle e faturamento. Conteúdo clínico, diagnóstico, tipo de atendimento e data/horário detalhado não serão informados.',
  });
}));
app.post('/api/company/invite/accept',
  rateLimit({ windowMs: 3600e3, max: 20, keyFn: ipKey('company-invite-accept') }),
  wrap(async (req, res) => {
    const body = req.body || {};
    if (body.consent !== true) return res.status(400).json({ error: 'Aceite o consentimento de compartilhamento limitado para ativar o benefício.' });
    if (body.termsAccepted !== true) return res.status(400).json({ error: 'Aceite os Termos e a política de privacidade.' });
    const membership = await findCompanyEmployeeInvite(body.token);
    if (!membership) return res.status(400).json({ error: 'Convite inválido, expirado ou já utilizado. Peça ao RH para reenviar.' });
    const [user, company, memberships] = await Promise.all([
      store.get('users', membership.userId).catch(()=>null),
      store.get('companies', membership.companyId).catch(()=>null),
      store.all('company_memberships'),
    ]);
    if (!user || !company || (company.status || 'active') !== 'active') return res.status(400).json({ error: 'Convite não está mais ativo. Fale com o RH.' });
    if (memberships.some(m=>m.userId===user.id && m.status==='active' && m.id!==membership.id)) {
      return res.status(409).json({ error: 'Você já tem benefício ativo em outra empresa. Encerre o vínculo anterior antes de aceitar este convite.' });
    }
    let updatedUser = user;
    if (!user.passwordHash) {
      if (String(body.password || '') !== String(body.confirmPassword || '')) return res.status(400).json({ error: 'A confirmação não confere com a senha.' });
      const passwordError = validateNewPassword(body.password);
      if (passwordError) return res.status(400).json({ error: passwordError });
      updatedUser = await store.update('users', user.id, {
        passwordHash: hashPassword(String(body.password)), passwordChangedAt: nowIso(),
        status: 'active', activatedAt: nowIso(), lastLoginAt: nowIso(),
        termsAcceptedAt: nowIso(), termsVersion: TERMS_VERSION,
      });
    } else {
      const current = await currentUser(req).catch(()=>null);
      const passwordOk = body.password && verifyPassword(String(body.password), user.passwordHash);
      if ((!current || current.id !== user.id) && !passwordOk) {
        return res.status(401).json({ error: 'Você já tem conta na PSI Social. Informe sua senha atual ou entre na sua conta e abra o convite novamente.' });
      }
      updatedUser = await store.update('users', user.id, {
        status: 'active', lastLoginAt: nowIso(), termsAcceptedAt: nowIso(), termsVersion: TERMS_VERSION,
      });
    }
    await store.update('company_memberships', membership.id, {
      status: 'active', consentAt: nowIso(), consentVersion: COMPANY_CONSENT_VERSION,
      consentText: 'Nome, quantidade de sessões e valor do subsídio para controle/faturamento; sem conteúdo clínico, diagnóstico, tipo de atendimento ou data/horário detalhado.',
      inviteTokenHash: null, inviteUsedAt: nowIso(), activatedAt: nowIso(),
    });
    await invalidateInvites(user.id, 'company_invite_accepted').catch(()=>null);
    await audit(updatedUser, 'company_employee_invite_accepted', `${membership.id}:${company.id}`);
    await sendTemplateEmail(user.email, 'Benefício ativado — PSI Social', 'Seu benefício foi ativado', [
      `Olá, ${user.name.split(' ')[0]}.`,
      `Seu vínculo com ${company.name} está ativo na PSI Social.`,
      'Na sua área do cliente você pode agendar pelo convênio e adicionar até 2 familiares com conta própria.',
      'A empresa recebe somente nome, quantidade de sessões e valor do subsídio. Conteúdo clínico nunca é compartilhado.',
    ], 'company_employee_activated', membership.id);
    await createSession(req, res, updatedUser);
    res.json({ user: publicUser(updatedUser), message: 'Benefício ativado. Bem-vinda(o) à PSI Social.' });
  }));


/* Admin/administrativo: empresas, membros, relatórios e faturas */
app.get('/api/admin/companies', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const [companies, memberships, invoices, reports, appointments] = await Promise.all([
    store.all('companies'), store.all('company_memberships'), store.all('company_invoices'),
    store.all('company_reports'), store.all('appointments'),
  ]);
  res.json({
    companies: companies.sort((a,b)=>a.name.localeCompare(b.name)).map(c => ({
      ...companySummary(c, memberships, invoices, reports),
      monthSubsidy: companyMonthSubsidy(appointments, c.id, new Date()),
    })),
    models: Object.entries(CORPORATE_MODELS).map(([id,m]) => ({ id, ...m, price: CORPORATE_PRICE })),
    canManage: isAdministradorGeral(req.user),
  });
}));
app.post('/api/admin/companies', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const parsed = parseCompanyInput(req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const companies = await store.all('companies');
  if (parsed.cnpj && companies.some(c => c.cnpj === parsed.cnpj && (c.status || 'active') === 'active')) {
    return res.status(409).json({ error: 'Já existe empresa ativa com este CNPJ.' });
  }
  const loginEmail = cleanEmail((req.body || {}).loginEmail || parsed.hrEmail);
  const temporaryPassword = String((req.body || {}).temporaryPassword || '');
  if (!isEmail(loginEmail)) return res.status(400).json({ error: 'Informe o e-mail de login da empresa.' });
  const passwordError = validateNewPassword(temporaryPassword);
  if (passwordError) return res.status(400).json({ error: `Senha temporária da empresa: ${passwordError}` });
  const users = await store.all('users');
  if (users.some(u => String(u.email || '').toLowerCase() === loginEmail)) {
    return res.status(409).json({ error: 'Já existe uma conta com este e-mail de login. Use outro e-mail para a empresa.' });
  }
  const code = await uniqueCompanyCode();
  const company = await store.insert('companies', {
    id: uid('comp'), ...parsed, status: 'active', codeHash: companyCodeHash(code),
    codeHint: `••••${code.slice(-2)}`, codeRotatedAt: nowIso(), loginEmail,
    createdBy: req.user.id, createdAt: nowIso(),
  });
  const loginUser = await store.insert('users', {
    id: uid('usr'), name: parsed.name, email: loginEmail, phone: parsed.hrPhone,
    role: ROLE_EMPRESA, roles: [ROLE_EMPRESA], companyId: company.id, status: 'active',
    passwordHash: hashPassword(temporaryPassword), mustChangePassword: true,
    startDate: '', notesAdmin: '', createdAt: nowIso(),
  });
  const savedCompany = await store.update('companies', company.id, { loginUserId: loginUser.id });
  await sendTemplateEmail(loginEmail, 'Acesso da empresa parceira — PSI Social', 'Seu acesso à PSI Social foi criado', [
    `Olá${parsed.hrName ? `, ${parsed.hrName.split(' ')[0]}` : ''}.`,
    `O acesso da ${parsed.name} ao painel leve da PSI Social foi criado pelo administrador.`,
    `Login: ${loginEmail}. A senha temporária será informada pelo administrador por canal seguro; no primeiro acesso, o sistema pedirá a troca.`,
    'No painel, a empresa cadastra funcionários e acompanha somente nome, quantidade de sessões e valor do subsídio. Conteúdo clínico nunca é compartilhado.',
  ], 'company_login_created', company.id, { ctaLabel: 'Entrar na PSI Social', ctaUrl: `${APP_URL}/#entrar` });
  await audit(req.user, 'company_created', `${company.id}:${company.model}`);
  res.status(201).json({ company: companySummary(savedCompany), companyCode: parsed.codeEnabled ? code : null, loginEmail, message: 'Empresa cadastrada com login próprio. Informe a senha temporária ao RH por canal seguro; ela deverá ser trocada no primeiro acesso.' });
}));
app.get('/api/admin/companies/:id', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const [memberships, users, invoices, reports, appointments, financeEntries] = await Promise.all([
    store.all('company_memberships'), store.all('users'), store.all('company_invoices'),
    store.all('company_reports'), store.all('appointments'), store.all('finance_entries'),
  ]);
  const usersById = new Map(users.map(u=>[u.id,u]));
  const members = memberships.filter(m=>m.companyId===company.id)
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(m=>({
      id:m.id, userId:m.userId, name:usersById.get(m.userId)?.name || 'Funcionário',
      email:usersById.get(m.userId)?.email || '', status:m.status, consentAt:m.consentAt || null,
      createdAt:m.createdAt, deactivatedAt:m.deactivatedAt || null,
      usageWeek: corporateUsage(appointments, m.userId, new Date()).week,
      usageMonth: corporateUsage(appointments, m.userId, new Date()).month,
    }));
  const companyInvoices = invoices.filter(i=>i.companyId===company.id)
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(i=>{
      const entry = financeEntries.find(e=>e.id===i.financeEntryId);
      return { ...publicCompanyInvoice(i), status: entry?.status === 'paid' ? 'paid' : entry?.status === 'cancelled' ? 'cancelled' : i.status, financeStatus: entry?.status || null };
    });
  res.json({
    company: { ...companySummary(company, memberships, invoices, reports), monthSubsidy: companyMonthSubsidy(appointments, company.id, new Date()) },
    members, invoices: companyInvoices,
    reports: reports.filter(r=>r.companyId===company.id).sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).slice(0,20),
    canManage: isAdministradorGeral(req.user),
  });
}));
app.patch('/api/admin/companies/:id', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const parsed = parseCompanyInput(req.body || {}, company);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const companies = await store.all('companies');
  if (parsed.cnpj && companies.some(c => c.id !== company.id && c.cnpj === parsed.cnpj && (c.status || 'active') === 'active')) {
    return res.status(409).json({ error: 'Já existe outra empresa ativa com este CNPJ.' });
  }
  const updated = await store.update('companies', company.id, parsed);
  await audit(req.user, 'company_updated', company.id);
  res.json({ company: companySummary(updated), message: 'Empresa atualizada. O novo modelo vale para novos agendamentos; consultas já marcadas mantêm os valores combinados.' });
}));
app.post('/api/admin/companies/:id/status', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const status = cleanText((req.body || {}).status, 20);
  if (!['active','inactive'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  const updated = await store.update('companies', company.id, { status, statusChangedAt: nowIso(), statusChangedBy: req.user.id });
  if (company.loginUserId) {
    await store.update('users', company.loginUserId, { status: status === 'active' ? 'active' : 'inactive' }).catch(()=>null);
    if (status !== 'active') await invalidateUserSessions(company.loginUserId).catch(()=>null);
  }
  await audit(req.user, status === 'active' ? 'company_activated' : 'company_deactivated', company.id);
  res.json({ company: companySummary(updated), message: status === 'active' ? 'Empresa reativada.' : 'Empresa desativada. Novos agendamentos pelo convênio e benefício de familiares ficam inativos; consultas confirmadas continuam valendo.' });
}));
app.post('/api/admin/companies/:id/reset-login-password', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company || !company.loginUserId) return res.status(404).json({ error: 'Login da empresa não encontrado.' });
  const temporaryPassword = String((req.body || {}).temporaryPassword || '');
  const passwordError = validateNewPassword(temporaryPassword);
  if (passwordError) return res.status(400).json({ error: `Senha temporária: ${passwordError}` });
  await store.update('users', company.loginUserId, {
    passwordHash: hashPassword(temporaryPassword), mustChangePassword: true, passwordChangedAt: nowIso(),
  });
  await invalidateUserSessions(company.loginUserId);
  await audit(req.user, 'company_login_password_reset', company.id);
  res.json({ message: 'Senha temporária redefinida. Informe ao RH por canal seguro; a troca será exigida no próximo acesso.' });
}));
app.post('/api/admin/companies/:id/rotate-code', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const code = await uniqueCompanyCode();
  const updated = await store.update('companies', company.id, {
    codeHash: companyCodeHash(code), codeHint: `••••${code.slice(-2)}`, codeRotatedAt: nowIso(),
  });
  await audit(req.user, 'company_code_rotated', company.id);
  res.json({ company: companySummary(updated), companyCode: code, message: 'Código trocado. Quem já está vinculado continua vinculado; entregue o novo código somente ao RH.' });
}));
app.post('/api/admin/companies/:id/members/:membershipId/status', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const membership = await store.get('company_memberships', req.params.membershipId).catch(() => null);
  if (!membership || membership.companyId !== req.params.id) return res.status(404).json({ error: 'Vínculo não encontrado.' });
  const status = cleanText((req.body || {}).status, 20);
  if (!['active','inactive'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  if (status === 'active') {
    if (membership.status === 'active') return res.json({ member: companyEmployeeSummary(membership), message: 'Funcionário já está ativo no convênio.' });
    if (membership.status !== 'inactive') return res.status(409).json({ error: 'Funcionário ainda não aceitou o convite e o consentimento.' });
    const [company, user] = await Promise.all([store.get('companies', membership.companyId), store.get('users', membership.userId)]);
    if (!company || (company.status || 'active') !== 'active' || !user || (user.status || 'active') === 'inactive') {
      return res.status(409).json({ error: 'Empresa ou funcionário inativo. Regularize antes de reenviar o convite.' });
    }
    const pending = await store.update('company_memberships', membership.id, {
      status: 'pending_invite', consentAt: null, consentVersion: COMPANY_CONSENT_VERSION,
      deactivatedAt: null, deactivatedBy: null, deactivationReason: null,
    });
    const updated = await sendCompanyEmployeeInvite(company, pending, user, req.user);
    await audit(req.user, 'company_member_reinvite_sent', `${membership.id}:${membership.companyId}`);
    return res.json({ member: companyEmployeeSummary(updated), message: 'Novo convite enviado. O benefício só reativa após novo consentimento do funcionário.' });
  }
  const updated = await store.update('company_memberships', membership.id, {
    status: 'inactive', deactivatedAt: nowIso(), deactivatedBy: req.user.id,
    deactivationReason: 'admin', inviteTokenHash: null,
  });
  await audit(req.user, 'company_member_deactivated', `${membership.id}:${membership.companyId}`);
  res.json({ member: companyEmployeeSummary(updated), message: 'Funcionário desativado no convênio. Familiares vinculados perdem o benefício enquanto estiver inativo.' });
}));
app.post('/api/admin/companies/:id/report', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const body = req.body || {};
  let periodStart = cleanText(body.periodStart, 10); let periodEnd = cleanText(body.periodEnd, 10);
  if (!periodStart || !periodEnd) {
    const currentWeek = clinicWeekRange(new Date());
    periodEnd = addDaysToKey(currentWeek.start, -1);
    periodStart = addDaysToKey(periodEnd, -6);
  }
  if (!parseDateKey(periodStart) || !parseDateKey(periodEnd) || periodStart > periodEnd) return res.status(400).json({ error: 'Informe um período válido.' });
  const out = await sendCompanyReport(company, periodStart, periodEnd, req.user, { force: body.force === true });
  res.json({ ...out, message: out.skipped ? 'Nenhuma utilização no período; nenhum relatório foi enviado.' : out.reused ? 'Relatório deste período já tinha sido enviado; nada foi duplicado. Use reenviar se precisar.' : `Relatório enviado para ${company.hrEmail}.` });
}));
app.post('/api/admin/companies/:id/invoice', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const company = await store.get('companies', req.params.id).catch(() => null);
  if (!company) return res.status(404).json({ error: 'Empresa não encontrada.' });
  const body = req.body || {};
  const today = clinicDayKey(new Date());
  const [y,m,d] = today.split('-').map(Number);
  let periodStart = cleanText(body.periodStart, 10); let periodEnd = cleanText(body.periodEnd, 10);
  if (!periodStart || !periodEnd) {
    periodStart = `${y}-${String(m).padStart(2,'0')}-${d <= 15 ? '01' : '16'}`;
    periodEnd = today;
  }
  if (!parseDateKey(periodStart) || !parseDateKey(periodEnd) || periodStart > periodEnd) return res.status(400).json({ error: 'Informe um período válido.' });
  const out = await generateCompanyInvoice(company, periodStart, periodEnd, req.user, { dueDays: 7, kind: 'manual' });
  if (!out.invoice) return res.json({ ...out, message: 'Nenhum subsídio faturável no período. Nenhuma fatura foi criada.' });
  res.status(out.reused ? 200 : 201).json({ ...out, invoice: publicCompanyInvoice(out.invoice), message: out.reused ? 'Fatura deste período já existia; nada foi duplicado.' : `Fatura de ${fmtBRL(out.invoice.amount)} gerada, com vencimento em ${fmtDayKeyBr(out.invoice.dueDate)}, e enviada ao RH.` });
}));
app.post('/api/admin/companies/run-jobs', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const out = await runCompanyBillingJobs(req.user);
  await audit(req.user, 'company_jobs_run', `reports=${out.reports};invoices=${out.invoices}`);
  res.json({ ...out, message: `Rotina de empresas processada: ${out.reports} relatório(s) e ${out.invoices} fatura(s) gerados${out.skippedNoUsage ? `; ${out.skippedNoUsage} período(s) sem utilização, sem envio` : ''}.` });
}));


/* Disponibilidade sob demanda: calendário pede um dia ou um mês por vez,
   então datas de até ~12 meses não pesam no carregamento inicial. */
app.get('/api/availability/day', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('availability') }), wrap(async (req, res) => {
  await expireHolds();
  const parsed = parseDateKey(req.query.date);
  if (!parsed) return res.status(400).json({ error: 'Informe uma data válida (AAAA-MM-DD).' });
  const viewer = await currentUser(req).catch(() => null);
  const ctx = await availabilityContext(req.query.psychologistId || null, null, { includePaused: Boolean(viewer && hasAnyRole(viewer, ['administrador_geral','administrativo','recepcao','psicologo'])) });
  if (!ctx.psych) return res.status(400).json({ error: 'Escolha uma psicóloga/o disponível.' });
  const day = dayAvailability(ctx, parsed.key);
  res.json({
    ...day,
    morning: day.slots.filter(x => clinicDateParts(new Date(x)).hour < 12),
    afternoon: day.slots.filter(x => clinicDateParts(new Date(x)).hour >= 12),
    nextAvailableDate: day.slots.length ? null : nextAvailableDate(ctx, addDaysToKey(parsed.key, 1)),
    psychologist: { id: ctx.psych.id, name: ctx.psych.name, crp: ctx.psych.crp || '' },
    bookingWindow: ctx.window,
  });
}));
app.get('/api/availability/month', rateLimit({ windowMs: 60e3, max: 120, keyFn: ipKey('availability') }), wrap(async (req, res) => {
  await expireHolds();
  const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return res.status(400).json({ error: 'Informe um mês válido (AAAA-MM).' });
  const viewer = await currentUser(req).catch(() => null);
  const ctx = await availabilityContext(req.query.psychologistId || null, null, { includePaused: Boolean(viewer && hasAnyRole(viewer, ['administrador_geral','administrativo','recepcao','psicologo'])) });
  if (!ctx.psych) return res.status(400).json({ error: 'Escolha uma psicóloga/o disponível.' });
  const year = Number(m[1]); const month = Number(m[2]);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = {};
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${m[1]}-${m[2]}-${String(d).padStart(2, '0')}`;
    const day = dayAvailability(ctx, key);
    days[key] = { reason: day.reason, slots: day.slots.length };
  }
  res.json({ month: `${m[1]}-${m[2]}`, days, bookingWindow: ctx.window });
}));

/* ---------- Agendamento visitante (poucos cliques) ----------
   Visitante escolhe atendimento/data/hora e informa só nome,
   e-mail e telefone (CPF não é pedido). A cotação não cria nada; o cadastro pendente,
   a trava de 10 minutos e o checkout só nascem no Continuar pagamento.
   Senha só depois do pagamento, pelo link de ativação por e-mail. */
function normalizeBrPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length > 11) digits = digits.slice(2);
  if (![10, 11].includes(digits.length)) return '';
  if (/^(\d)\1+$/.test(digits)) return '';
  return digits;
}
async function guestVerificationState(email, code) {
  const invites = await store.all('invites');
  const rows = invites.filter(i => i.purpose === 'guest_booking' && i.email === email && !i.usedAt && new Date(i.expiresAt) > new Date())
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const row = rows[0] || null;
  if (!code) return { row, verified: Boolean(row?.verifiedUntil && new Date(row.verifiedUntil) > new Date()) };
  if (!row || Number(row.attempts || 0) >= 5) return { row, verified: false };
  const ok = row.codeHash === sha(`guest-booking:${email}:${String(code).replace(/\D/g,'')}`);
  if (!ok) { await store.update('invites', row.id, { attempts: Number(row.attempts || 0) + 1 }); return { row, verified: false }; }
  const updated = await store.update('invites', row.id, { verifiedUntil: new Date(Date.now() + 15*60e3).toISOString() });
  return { row: updated, verified: true };
}
async function sendGuestVerificationCode(email) {
  const invites = await store.all('invites');
  const recent = invites.filter(i => i.purpose === 'guest_booking' && i.email === email && !i.usedAt && new Date(i.expiresAt) > new Date())
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (recent && Date.now() - new Date(recent.createdAt).getTime() < 60e3) return recent;
  const code = String(crypto.randomInt(100000, 1000000));
  const row = await store.insert('invites', {
    id: uid('inv'), purpose: 'guest_booking', email,
    codeHash: sha(`guest-booking:${email}:${code}`), attempts: 0,
    expiresAt: new Date(Date.now() + 15*60e3).toISOString(), createdAt: nowIso(),
  });
  await sendTemplateEmail(email, 'Código para continuar seu agendamento — PSI Social', 'Confirme seu e-mail', [
    `Seu código de verificação é ${code}.`,
    'Ele vale por 15 minutos e serve apenas para continuar o agendamento iniciado no site.',
    'Se você não iniciou um agendamento, ignore este e-mail.',
  ], 'guest_booking_verification', row.id);
  return row;
}
async function resolveGuestBooking(body) {
  const name = cleanText(body.name, 160);
  const email = cleanEmail(body.email);
  const phone = normalizeBrPhone(body.phone);
  if (name.trim().split(/\s+/).filter(Boolean).length < 2 || /[<>&]/.test(name)) return { status: 400, error: 'Informe seu nome completo, sem símbolos especiais.' };
  if (!isEmail(email)) return { status: 400, error: 'Informe um e-mail válido. É nele que você recebe a confirmação e o link para definir sua senha.' };
  if (!phone) return { status: 400, error: 'Informe um telefone/WhatsApp válido com DDD.' };
  if (body.termsAccepted !== true) return { status: 400, error: 'Aceite os Termos e a política de privacidade para continuar.' };
  const service = cleanText(body.service, 80);
  const slotDate = new Date(body.slot);
  if (!SERVICES.includes(service)) return { status: 400, error: 'Escolha um atendimento válido.' };
  if (isNaN(slotDate) || slotDate <= new Date()) return { status: 400, error: 'Escolha um horário futuro.' };
  const psychologists = await psychologistProfiles();
  const psychologist = body.psychologistId ? psychologists.find(u => u.id === body.psychologistId) : psychologists[0];
  if (!psychologist) return { status: 400, error: 'Escolha uma psicóloga/o disponível.' };
  if (!sanitizeSpecialties(psychologist.specialties).includes(service)) return { status: 400, error: 'Este atendimento não está disponível com a profissional escolhida.' };
  const users = await store.all('users');
  const existing = users.find(u => String(u.email || '').toLowerCase() === email) || null;
  if (existing) {
    if (!hasRole(existing, 'cliente') || hasAnyRole(existing, STAFF_ROLES) || ['inactive','archived'].includes(existing.status || '')) {
      return { status: 409, code: 'ACCOUNT_REVIEW', error: 'Não foi possível continuar com estes dados. Entre na sua conta ou fale com a clínica pelo WhatsApp.' };
    }
    const verification = await guestVerificationState(email, body.verificationCode);
    if (!verification.verified) {
      if (!body.verificationCode) await sendGuestVerificationCode(email);
      return { status: 401, code: 'EMAIL_VERIFICATION_REQUIRED', verificationRequired: true,
        error: body.verificationCode ? 'Código inválido ou expirado. Confira o e-mail e tente novamente.' : 'Enviamos um código de verificação para este e-mail. Informe o código para continuar.' };
    }
  }
  const packageRequested = cleanText(body.bookingPackage || body.packageType || '', 40);
  if (packageRequested && packageRequested !== BIWEEKLY_PACKAGE.id) {
    return { status: 400, error: 'Pacote inválido.' };
  }
  const isPackage = packageRequested === BIWEEKLY_PACKAGE.id;
  let secondSlotDate = null;
  if (isPackage) {
    const second = resolveBiweeklySecondSlot(slotDate, body.secondSlot);
    if (second.error) return { status: 400, error: second.error };
    secondSlotDate = second.second;
  }
  const appointments = await store.all('appointments');
  const hasHistory = existing
    ? appointments.some(a => a.clientId === existing.id && ['confirmed', 'completed'].includes(a.status))
    : false;
  const isFirst = !hasHistory;
  const price = isPackage ? BIWEEKLY_PACKAGE.price : isFirst ? PRICES.first : PRICES.follow;
  const dueNow = isPackage ? BIWEEKLY_PACKAGE.price : isFirst ? PRICES.first : PRICES.deposit;
  const slotDates = isPackage ? [slotDate, secondSlotDate] : [slotDate];
  return { name, email, phone, service, slotDate, slotDates, psychologist, existing, isFirst, price, dueNow, isPackage };
}
function guestBookingSummary(resolved) {
  const apptSummary = (slotDate, index) => ({
    service: resolved.service, slot: slotDate.toISOString(), status: 'held',
    psychologistName: resolved.psychologist.name, psychologistCrp: resolved.psychologist.crp || '',
    price: resolved.isPackage ? BIWEEKLY_PACKAGE.perAppointment : resolved.price,
    remainingDue: resolved.isPackage ? 0 : resolved.price - resolved.dueNow,
    holdExpiresAt: null, // cotação não trava: trava nasce no Continuar pagamento
    ...(resolved.isPackage ? { packageIndex: index + 1, packageOccurrences: BIWEEKLY_PACKAGE.appointments } : {}),
  });
  return {
    kind: resolved.isPackage ? 'biweekly_package' : 'appointment',
    title: resolved.isPackage ? 'Pacote quinzenal PSI Social (2 consultas)' : resolved.isFirst ? 'Primeira consulta PSI Social' : 'Consulta PSI Social',
    amount: resolved.dueNow,
    appointment: apptSummary(resolved.slotDate, 0),
    ...(resolved.isPackage ? {
      appointments: resolved.slotDates.map(apptSummary),
      package: { ...BIWEEKLY_PACKAGE },
    } : {}),
  };
}
async function guestSlotsAvailable(resolved) {
  for (const slotDate of resolved.slotDates) {
    if (!(await isSlotAvailable(slotDate, resolved.psychologist.id))) return slotDate;
  }
  return null;
}
app.post('/api/public/booking/quote',
  rateLimit({ windowMs: 3600e3, max: 30, keyFn: ipKey('guest-quote') }),
  rateLimit({ windowMs: 3600e3, max: 20, keyFn: (req) => `guest-quote-id:${cleanEmail((req.body || {}).email)}` }),
  wrap(async (req, res) => {
  await expireHolds();
  const settings = await getSettings();
  if (settings.acceptNewBookings === false) return res.status(403).json({ error: 'Novos agendamentos estão temporariamente fechados pela clínica.' });
  const resolved = await resolveGuestBooking(req.body || {});
  if (resolved.error) return res.status(resolved.status || 400).json({ error: resolved.error, code: resolved.code || null });
  const unavailableSlot = await guestSlotsAvailable(resolved);
  if (unavailableSlot) {
    return res.status(409).json({
      error: resolved.isPackage
        ? `O horário de ${fmtDateTimeBr(unavailableSlot.toISOString())} não está disponível para o pacote quinzenal (a segunda consulta é 15 dias depois, em horário livre escolhido por você). Escolha outro horário; nada foi reservado.`
        : 'Este horário não está mais disponível. Escolha outro dia ou horário no calendário.',
      code: 'SLOT_UNAVAILABLE',
    });
  }
  res.json({ summary: guestBookingSummary(resolved), price: resolved.price, dueNow: resolved.dueNow, remainingDue: resolved.price - resolved.dueNow });
}));
app.post('/api/public/booking/checkout',
  rateLimit({ windowMs: 3600e3, max: 20, keyFn: ipKey('guest-checkout') }),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `guest-checkout-id:${cleanEmail((req.body || {}).email)}` }),
  wrap(async (req, res) => {
  await expireHolds();
  const settings = await getSettings();
  if (settings.acceptNewBookings === false) return res.status(403).json({ error: 'Novos agendamentos estão temporariamente fechados pela clínica.' });
  const resolved = await resolveGuestBooking(req.body || {});
  if (resolved.error) return res.status(resolved.status || 400).json({ error: resolved.error, code: resolved.code || null });
  // Validar horário/hold ANTES de criar conta pendente: slot que caiu
  // não deixa cadastro órfão nem aceite de termos gravado à toa.
  const appointments = await store.all('appointments');
  const payments = await store.all('payments');
  const heldList = resolved.existing ? appointments
    .filter(a => a.clientId === resolved.existing.id && a.status === 'held' && new Date(a.holdExpiresAt) > new Date())
    .sort((a, b) => String(a.slot).localeCompare(String(b.slot))) : [];
  const held = heldList[0] || null;
  const heldSlots = heldList.map(a => a.slot).sort();
  const wantedSlots = resolved.slotDates.map(d => d.toISOString()).sort();
  const sameHeld = held && heldSlots.length === wantedSlots.length
    && heldSlots.every((slot, i) => slot === wantedSlots[i])
    && heldList.every(a => a.service === resolved.service && a.psychologistId === resolved.psychologist.id)
    && Boolean(held.packageId) === resolved.isPackage;
  if (!sameHeld) {
    const unavailableSlot = await guestSlotsAvailable(resolved);
    if (unavailableSlot) {
      return res.status(409).json({
        error: resolved.isPackage
          ? `O horário de ${fmtDateTimeBr(unavailableSlot.toISOString())} não está disponível para o pacote quinzenal (a segunda consulta é 15 dias depois, em horário livre escolhido por você). Escolha outro horário; nada foi reservado.`
          : 'Este horário não está mais disponível. Escolha outro dia ou horário no calendário.',
        code: 'SLOT_UNAVAILABLE',
      });
    }
  }
  let user = resolved.existing;
  if (!user) {
    user = await store.insert('users', {
      id: uid('usr'), name: resolved.name, email: resolved.email, phone: resolved.phone, cpf: '',
      role: 'cliente', roles: ['cliente'], status: 'pending', guestBooking: true,
      termsAcceptedAt: nowIso(), termsVersion: TERMS_VERSION, startDate: '', notesAdmin: '', createdAt: nowIso(),
    });
    await audit(user, 'guest_booking_account_pending', 'created_at_checkout');
  } else {
    // Visitante verificado nunca altera telefone/CPF/status existente.
    user = await store.update('users', user.id, { termsAcceptedAt: nowIso(), termsVersion: TERMS_VERSION });
  }
  if (held) {
    const heldPayment = payments.find(p => paymentCoversAppointment(p, held.id) && p.status === 'pending');
    if (!sameHeld) {
      return res.status(409).json({
        error: `Você já tem um horário reservado até ${fmtDateTimeBr(held.holdExpiresAt)}. Conclua esse pagamento ou aguarde a reserva expirar para escolher outro horário.`,
        code: 'EXISTING_HOLD',
      });
    }
    if (heldPayment) {
      const checkout = await createMpCheckoutForPayment(user, heldPayment);
      if (!checkout.ok) return res.status(checkout.status || 502).json({ error: checkout.error, appointment: clientAppointment(held), appointments: heldList.map(clientAppointment), payment: clientPayment(heldPayment), reused: true });
      return res.json({ appointment: clientAppointment(held), appointments: heldList.map(clientAppointment), payment: clientPayment(checkout.payment || heldPayment), initPoint: checkout.initPoint, reused: true, summary: await paymentCheckoutSummary(checkout.payment || heldPayment) });
    }
  }
  const packageId = resolved.isPackage ? uid('pkg') : null;
  const holdExpiresAt = paymentWaitExpiresAt();
  const createdAppts = [];
  try {
    for (let index = 0; index < resolved.slotDates.length; index++) {
      createdAppts.push(await store.insert('appointments', {
        id: uid('apt'), clientId: user.id, clientName: user.name, psychologistId: resolved.psychologist.id,
        psychologistName: resolved.psychologist.name, psychologistCrp: resolved.psychologist.crp || '',
        service: resolved.service, slot: resolved.slotDates[index].toISOString(), status: 'held',
        holdExpiresAt, psychologistDecision: 'pending', needsReassignment: false,
        paymentMethod: 'mercadopago', isFirst: resolved.isFirst && index === 0,
        price: resolved.isPackage ? BIWEEKLY_PACKAGE.perAppointment : resolved.price, paidAmount: 0,
        remainingDue: resolved.isPackage ? BIWEEKLY_PACKAGE.perAppointment : resolved.price - resolved.dueNow,
        sessionLink: '', guestBooking: true, createdAt: nowIso(),
        ...(resolved.isPackage ? {
          packageId, packageType: BIWEEKLY_PACKAGE.id, packageIndex: index + 1,
          packageOccurrences: BIWEEKLY_PACKAGE.appointments, packagePrice: BIWEEKLY_PACKAGE.price,
        } : {}),
      }));
    }
  } catch (err) {
    for (const created of createdAppts) await store.remove('appointments', created.id).catch(() => null);
    throw err;
  }
  const appt = createdAppts[0];
  const payment = await store.insert('payments', {
    id: uid('pay'), userId: user.id, appointmentId: appt.id,
    ...(resolved.isPackage ? {
      appointmentIds: createdAppts.map(a => a.id), packageId, type: 'biweekly_package',
      allocations: createdAppts.map(a => ({ appointmentId: a.id, amount: BIWEEKLY_PACKAGE.perAppointment })),
    } : {}),
    amount: resolved.dueNow, status: 'pending',
    description: resolved.isPackage ? 'Pacote quinzenal PSI Social (2 consultas)' : resolved.isFirst ? 'Primeira consulta PSI Social' : 'Entrada de consulta PSI Social',
    externalReference: appt.id, createdAt: nowIso(),
  });
  await audit(user, 'guest_appointment_held', createdAppts.map(a => a.id).join(','));
  await queueAbandonedCheckoutEmail({ name: user.name, email: user.email }).catch(() => null);
  await sendTemplateEmail(user.email, resolved.isPackage ? 'Horários reservados — PSI Social' : 'Horário reservado — PSI Social', 'Pré-marcação recebida', [
    `Olá, ${user.name.split(' ')[0]}.`,
    ...(resolved.isPackage
      ? [`Pacote quinzenal: 2 consultas por ${fmtBRL(BIWEEKLY_PACKAGE.price)}, pagas de uma vez.`,
        ...createdAppts.flatMap((a, i) => appointmentLines(a, [`Consulta ${i + 1} de 2 do pacote quinzenal.`])),
        'Os dois horários ficaram reservados por 10 minutos enquanto o pagamento é concluído. As consultas só são confirmadas após a confirmação do pagamento. Não pague duas vezes; em caso de dúvida, fale com a clínica.',
        'Após o pagamento confirmado, você recebe por e-mail o link para definir sua senha e acessar suas consultas.']
      : appointmentLines(appt, [
        'Seu horário ficou reservado por 10 minutos enquanto o pagamento é concluído.',
        'A consulta só é confirmada após a confirmação do pagamento. Não pague duas vezes; em caso de dúvida, fale com a clínica.',
        'Após o pagamento confirmado, você recebe por e-mail o link para definir sua senha e acessar sua consulta.',
      ])),
  ], 'appointment_held', appt.id);
  const checkout = await createMpCheckoutForPayment(user, payment);
  if (!checkout.ok) {
    return res.status(checkout.status || 502).json({ error: checkout.error, appointment: clientAppointment(appt), appointments: createdAppts.map(clientAppointment), payment: clientPayment(payment), summary: guestBookingSummary(resolved) });
  }
  res.status(201).json({ appointment: clientAppointment(appt), appointments: createdAppts.map(clientAppointment), payment: clientPayment(checkout.payment || payment), initPoint: checkout.initPoint, summary: await paymentCheckoutSummary(checkout.payment || payment) });
}));

app.post('/api/appointments', requireAuth(['cliente']),
  rateLimit({ windowMs: 3600e3, max: 20, keyFn: (req) => `appt-create:${req.user.id}` }),
  wrap(async (req, res) => {
  await expireHolds();
  const { service, slot, useCredit, psychologistId } = req.body || {};
  const bookingChannel = cleanText((req.body || {}).bookingChannel || '', 30).toLowerCase();
  const packageRequested = cleanText((req.body || {}).bookingPackage || (req.body || {}).packageType || '', 40);
  if (packageRequested && packageRequested !== BIWEEKLY_PACKAGE.id) return res.status(400).json({ error: 'Pacote inválido.' });
  const isPackage = packageRequested === BIWEEKLY_PACKAGE.id;
  const recurrence = parseBiweeklyRecurrence(req.body || {});
  if (recurrence.error) return res.status(400).json({ error: recurrence.error });
  if (bookingChannel && !['corporate','family'].includes(bookingChannel)) return res.status(400).json({ error: 'Forma de agendamento inválida.' });
  if (bookingChannel && useCredit === true) return res.status(400).json({ error: 'Escolha uma forma de agendamento: crédito de plano ou convênio/familiar.' });
  if (isPackage && (bookingChannel || useCredit === true || recurrence.occurrences > 1)) return res.status(400).json({ error: 'Escolha uma forma de agendamento: pacote quinzenal, crédito de plano ou convênio/familiar.' });
  if (recurrence.occurrences > 1 && useCredit !== true) return res.status(400).json({ error: 'Repetir a cada 15 dias pelo site usa créditos do plano (1 crédito por consulta), ou escolha o pacote quinzenal de 2 consultas.' });
  const settings = await getSettings();
  if (settings.acceptNewBookings === false) return res.status(403).json({ error: 'Novos agendamentos estão temporariamente fechados pela clínica.' });
  const psychologists = await psychologistProfiles();
  const psychologist = psychologistId ? psychologists.find(u => u.id === psychologistId) : psychologists[0];
  if (!psychologist) return res.status(400).json({ error: 'Escolha uma psicóloga/o disponível.' });
  if (!sanitizeSpecialties(psychologist.specialties).includes(service)) return res.status(400).json({ error: 'Este atendimento não está disponível com a profissional escolhida.' });
  if (!SERVICES.includes(service)) return res.status(400).json({ error: 'Escolha um atendimento válido.' });
  const slotDate = new Date(slot);
  if (isNaN(slotDate) || slotDate <= new Date()) return res.status(400).json({ error: 'Escolha um horário futuro.' });
  let packageSecondDate = null;
  if (isPackage) {
    const second = resolveBiweeklySecondSlot(slotDate, (req.body || {}).secondSlot);
    if (second.error) return res.status(400).json({ error: second.error });
    packageSecondDate = second.second;
  }
  const seriesSlots = isPackage ? [slotDate, packageSecondDate] : biweeklySlots(slotDate, recurrence.occurrences);
  for (const seriesSlot of seriesSlots) {
    if (!(await isSlotAvailable(seriesSlot, psychologist.id))) return res.status(409).json({ error: isPackage
      ? `O horário de ${fmtDateTimeBr(seriesSlot.toISOString())} não está disponível para o pacote quinzenal (a segunda consulta é 15 dias depois, em horário livre escolhido por você). Nenhuma consulta foi criada; escolha outro horário.`
      : `O horário de ${fmtDateTimeBr(seriesSlot.toISOString())} não está disponível. Nenhuma consulta da série foi criada; escolha outro dia ou horário.` });
  }

  const appointments = await store.all('appointments');
  const slotStart = slotDate.getTime();
  const ownOverlap = appointments.some(a => a.clientId === req.user.id
    && (a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > new Date()))
    && seriesSlots.some(seriesSlot => Math.abs(new Date(a.slot).getTime() - seriesSlot.getTime()) < 50*60e3));
  if (ownOverlap) return res.status(409).json({ error: 'Você já tem uma consulta neste horário. Escolha outro horário.' });
  const existingHoldEarly = appointments.find(a => a.clientId === req.user.id && a.status === 'held'
    && new Date(a.holdExpiresAt) > new Date());
  if (existingHoldEarly) {
    return res.status(409).json({
      error: `Você já tem um horário reservado até ${fmtDateTimeBr(existingHoldEarly.holdExpiresAt)}. Conclua esse pagamento ou aguarde a reserva expirar para escolher outro horário.`,
      code: 'EXISTING_HOLD',
    });
  }
  const hasHistory = appointments.some(a => a.clientId === req.user.id && ['confirmed', 'completed'].includes(a.status));
  const isFirst = !hasHistory;
  const price = isFirst ? PRICES.first : PRICES.follow;

  if (isPackage) {
    const packageId = uid('pkg');
    const holdExpiresAt = paymentWaitExpiresAt();
    const createdAppts = [];
    try {
      for (let index = 0; index < seriesSlots.length; index++) {
        createdAppts.push(await store.insert('appointments', {
          id: uid('apt'), clientId: req.user.id, clientName: req.user.name,
          psychologistId: psychologist.id, psychologistName: psychologist.name, psychologistCrp: psychologist.crp || '',
          service, slot: seriesSlots[index].toISOString(), status: 'held', holdExpiresAt,
          psychologistDecision: 'pending', needsReassignment: false,
          paymentMethod: 'mercadopago', isFirst: isFirst && index === 0,
          price: BIWEEKLY_PACKAGE.perAppointment, paidAmount: 0,
          remainingDue: BIWEEKLY_PACKAGE.perAppointment, sessionLink: '', createdAt: nowIso(),
          packageId, packageType: BIWEEKLY_PACKAGE.id, packageIndex: index + 1,
          packageOccurrences: BIWEEKLY_PACKAGE.appointments, packagePrice: BIWEEKLY_PACKAGE.price,
        }));
      }
    } catch (err) {
      for (const created of createdAppts) await store.remove('appointments', created.id).catch(() => null);
      throw err;
    }
    const payment = await store.insert('payments', {
      id: uid('pay'), userId: req.user.id, appointmentId: createdAppts[0].id,
      appointmentIds: createdAppts.map(a => a.id), packageId, type: 'biweekly_package',
      allocations: createdAppts.map(a => ({ appointmentId: a.id, amount: BIWEEKLY_PACKAGE.perAppointment })),
      amount: BIWEEKLY_PACKAGE.price, status: 'pending',
      description: 'Pacote quinzenal PSI Social (2 consultas)',
      externalReference: createdAppts[0].id, createdAt: nowIso(),
    });
    await audit(req.user, 'biweekly_package_held', createdAppts.map(a => a.id).join(','));
    await queueAbandonedCheckoutEmail({ name: req.user.name, email: req.user.email }).catch(() => null);
    await sendTemplateEmail(req.user.email, 'Horários reservados — PSI Social', 'Pré-marcação recebida', [
      `Olá, ${req.user.name.split(' ')[0]}.`,
      `Pacote quinzenal: 2 consultas por ${fmtBRL(BIWEEKLY_PACKAGE.price)}, pagas de uma vez.`,
      ...createdAppts.flatMap((a, i) => appointmentLines(a, [`Consulta ${i + 1} de 2 do pacote quinzenal.`])),
      'Os dois horários ficaram reservados por 10 minutos enquanto o pagamento é concluído. As consultas só são confirmadas após a confirmação do pagamento. Não pague duas vezes; em caso de dúvida, fale com a clínica.',
    ], 'appointment_held', createdAppts[0].id);
    return res.status(201).json({
      appointment: clientAppointment(createdAppts[0]), appointments: createdAppts.map(clientAppointment),
      payment: clientPayment(payment),
      message: 'Pacote quinzenal reservado por 10 minutos. Conclua o pagamento de R$ 200 para confirmar as duas consultas.',
    });
  }

  if (bookingChannel) {
    let corporate = null; let familyBenefit = null; let channelPrice = 0; let dueNowChannel = 0;
    if (bookingChannel === 'corporate') {
      const { membership, company } = await activeCompanyMembershipForUser(req.user.id);
      if (!membership || !company) return res.status(403).json({ error: 'Seu vínculo com a empresa não está ativo. Confira em Minha conta ou fale com o RH.' });
      const usage = corporateUsage(appointments, req.user.id, slotDate);
      if (usage.week >= 1) return res.status(409).json({ error: 'Limite do convênio: 1 consulta por semana. Escolha uma data na próxima semana ou agende fora do convênio.' });
      if (usage.month >= 4) return res.status(409).json({ error: 'Limite do convênio: 4 consultas por mês. Escolha uma data no próximo mês ou agende fora do convênio.' });
      const model = CORPORATE_MODELS[company.model];
      if (company.monthlyCap !== null && company.monthlyCap !== undefined
        && companyMonthSubsidy(appointments, company.id, slotDate) + model.companyAmount > Number(company.monthlyCap)) {
        return res.status(409).json({ error: 'O teto mensal de subsídio da empresa foi atingido para este mês. Fale com o RH ou agende fora do convênio.' });
      }
      channelPrice = CORPORATE_PRICE;
      dueNowChannel = model.employeeAmount;
      corporate = {
        companyId: company.id, companyName: company.name, membershipId: membership.id,
        model: company.model, total: CORPORATE_PRICE,
        employeeAmount: model.employeeAmount, companyAmount: model.companyAmount,
        consentVersion: membership.consentVersion || COMPANY_CONSENT_VERSION,
        chargeCompany: model.companyAmount > 0, invoiceId: null,
      };
    } else {
      const benefit = await activeFamilyBenefitForUser(req.user.id);
      if (!benefit.link) return res.status(403).json({ error: 'Seu benefício de familiar não está ativo. Ele depende do vínculo ativo do funcionário com a empresa.' });
      channelPrice = FAMILY_PRICE;
      dueNowChannel = FAMILY_PRICE;
      familyBenefit = {
        linkId: benefit.link.id, sponsorUserId: benefit.link.sponsorUserId,
        companyId: benefit.company.id, price: FAMILY_PRICE,
      };
    }
    const confirmedWithoutPayment = dueNowChannel <= 0;
    const appt = await store.insert('appointments', {
      id: uid('apt'), clientId: req.user.id, clientName: req.user.name,
      psychologistId: psychologist.id, psychologistName: psychologist.name, psychologistCrp: psychologist.crp || '',
      service, slot: slotDate.toISOString(),
      status: confirmedWithoutPayment ? 'confirmed' : 'held',
      holdExpiresAt: confirmedWithoutPayment ? null : paymentWaitExpiresAt(),
      psychologistDecision: 'pending', needsReassignment: false,
      paymentMethod: confirmedWithoutPayment ? 'corporate' : 'mercadopago',
      isFirst, price: channelPrice, paidAmount: 0,
      remainingDue: dueNowChannel, sessionLink: '', createdAt: nowIso(),
      bookingChannel, corporate, familyBenefit,
    });
    await audit(req.user, bookingChannel === 'corporate' ? 'corporate_appointment_created' : 'family_appointment_created', appt.id);
    if (confirmedWithoutPayment) {
      await sendTemplateEmail(req.user.email, 'Consulta confirmada — PSI Social', 'Consulta confirmada', [
        `Olá, ${req.user.name.split(' ')[0]}.`,
        ...appointmentLines(appt, [
          `Consulta pelo convênio com ${corporate.companyName}. Valor total ${fmtBRL(CORPORATE_PRICE)}, subsidiado integralmente pela empresa; nada a pagar por você.`,
          'Limite do convênio: 1 consulta por semana e 4 por mês. Falta ou cancelamento com menos de 24h conta no limite e gera cobrança do subsídio à empresa.',
          'O link da sessão será enviado entre 24h e 2h antes.',
        ]),
      ], 'corporate_appointment_confirmed', appt.id);
      await createInternalNotifications({ userIds: [psychologist.id], type: 'novo_agendamento', title: 'Novo agendamento', body: `${req.user.name} · ${service} · ${fmtDateTimeBr(appt.slot)}. Já está na sua agenda/lista; Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: appt.id, sender: req.user }).catch(() => null);
      await notifyAdmin('Novo agendamento pelo convênio — PSI Social', 'Novo agendamento', [
        `Cliente: ${req.user.name} (${req.user.email}).`,
        ...appointmentLines(appt, [`Convênio ${corporate.companyName}: subsídio integral de ${fmtBRL(corporate.companyAmount)}.`]),
      ], 'admin_new_appointment', appt.id);
      return res.status(201).json({ appointment: clientAppointment(appt), message: 'Consulta confirmada pelo convênio. Nada a pagar por você.' });
    }
    const payment = await store.insert('payments', {
      id: uid('pay'), userId: req.user.id, appointmentId: appt.id, amount: dueNowChannel, status: 'pending',
      description: bookingChannel === 'corporate' ? 'Consulta pelo convênio da empresa — PSI Social' : 'Consulta de familiar vinculado — PSI Social',
      externalReference: appt.id, createdAt: nowIso(),
      bookingChannel, companyId: corporate?.companyId || null,
    });
    await sendTemplateEmail(req.user.email, 'Horário reservado — PSI Social', 'Pré-marcação recebida', [
      `Olá, ${req.user.name.split(' ')[0]}.`,
      ...appointmentLines(appt, [
        bookingChannel === 'corporate'
          ? `Consulta pelo convênio com ${corporate.companyName}: valor total ${fmtBRL(CORPORATE_PRICE)}; sua parte é ${fmtBRL(dueNowChannel)}${corporate.companyAmount ? ` e o subsídio da empresa é ${fmtBRL(corporate.companyAmount)}` : ''}.`
          : `Consulta de familiar vinculado: ${fmtBRL(FAMILY_PRICE)}, sem subsídio da empresa.`,
        'Seu horário ficou reservado por 10 minutos enquanto o pagamento é concluído.',
        'A consulta só é confirmada após a confirmação do pagamento. Não pague duas vezes; em caso de dúvida, fale com a clínica.',
      ]),
    ], 'appointment_held', appt.id);
    return res.status(201).json({ appointment: clientAppointment(appt), payment: clientPayment(payment), message: 'Horário reservado por 10 minutos. Conclua o pagamento para confirmar.' });
  }

  if (useCredit === true) {
    const userPlans = await store.all('user_plans');
    const activePlans = userPlans.filter(p => p.userId === req.user.id && p.status === 'active' && p.creditsRemaining > 0)
      .sort((a,b)=>new Date(a.expiresAt)-new Date(b.expiresAt));
    // Aloca 1 crédito por consulta, respeitando a validade de cada plano
    // na data daquela consulta. Sem créditos para a série inteira, nada cria.
    const allocation = []; const remainingByPlan = new Map(activePlans.map(p => [p.id, p.creditsRemaining]));
    for (const seriesSlot of seriesSlots) {
      const plan = activePlans.find(p => remainingByPlan.get(p.id) > 0 && new Date(p.expiresAt) > seriesSlot);
      if (!plan) return res.status(400).json({ error: `Créditos insuficientes ou vencidos para ${recurrence.occurrences} consultas a cada 15 dias. Nenhuma consulta foi criada e nenhum crédito foi usado.` });
      remainingByPlan.set(plan.id, remainingByPlan.get(plan.id) - 1);
      allocation.push(plan);
    }
    const recurrenceGroupId = recurrence.occurrences > 1 ? uid('rec') : null;
    const createdAppts = [];
    try {
      for (let index = 0; index < seriesSlots.length; index++) {
        const seriesSlot = seriesSlots[index]; const plan = allocation[index];
        const apptPrice = index === 0 ? price : PRICES.follow;
        const appt = await store.insert('appointments', {
          id: uid('apt'), clientId: req.user.id, clientName: req.user.name, psychologistId: psychologist.id, psychologistName: psychologist.name, psychologistCrp: psychologist.crp || '', service, slot: seriesSlot.toISOString(),
          status: 'confirmed', paymentMethod: 'credit', userPlanId: plan.id, price: apptPrice, paidAmount: apptPrice, remainingDue: 0, psychologistDecision: 'pending', needsReassignment: false,
          recurrenceGroupId, recurrenceIntervalDays: recurrence.occurrences > 1 ? 15 : null,
          recurrenceIndex: recurrence.occurrences > 1 ? index + 1 : null,
          recurrenceOccurrences: recurrence.occurrences > 1 ? recurrence.occurrences : null,
          sessionLink: '', createdAt: nowIso(),
        });
        createdAppts.push(appt);
      }
      for (const plan of activePlans) {
        const used = plan.creditsRemaining - remainingByPlan.get(plan.id);
        if (used > 0) await store.update('user_plans', plan.id, { creditsRemaining: remainingByPlan.get(plan.id) });
      }
      for (let index = 0; index < createdAppts.length; index++) {
        await insertLedgerOnce(`crd_use_${createdAppts[index].id}`, { userId: req.user.id, userPlanId: allocation[index].id, appointmentId: createdAppts[index].id, delta: -1, reason: `Consulta ${service} em ${createdAppts[index].slot}` });
      }
    } catch (err) {
      for (const appt of createdAppts) await store.remove('appointments', appt.id).catch(() => null);
      for (const plan of activePlans) await store.update('user_plans', plan.id, { creditsRemaining: plan.creditsRemaining }).catch(() => null);
      throw err;
    }
    const appt = createdAppts[0];
    await audit(req.user, 'appointment_credit', `${appt.id}:occurrences=${recurrence.occurrences}`);
    await sendTemplateEmail(req.user.email, 'Consulta confirmada — PSI Social', 'Consulta confirmada', [
      `Olá, ${req.user.name.split(' ')[0]}.`,
      ...appointmentLines(appt, [
        recurrence.occurrences > 1 ? `${recurrence.occurrences} consultas confirmadas a cada 15 dias, usando ${recurrence.occurrences} créditos: ${createdAppts.map(a => fmtDateTimeBr(a.slot)).join('; ')}.` : 'Consulta confirmada com crédito do seu plano.',
        'O link da sessão será enviado entre 24h e 2h antes de cada consulta.',
      ]),
    ], 'appointment_confirmed_credit', appt.id);
    await createInternalNotifications({ userIds: [psychologist.id], type: 'novo_agendamento', title: 'Novo agendamento', body: `${req.user.name} · ${service} · ${fmtDateTimeBr(appt.slot)}${recurrence.occurrences > 1 ? ` · repete a cada 15 dias (${recurrence.occurrences} consultas)` : ''}. Já está na sua agenda/lista; Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: appt.id, sender: req.user }).catch(() => null);
    await notifyAdmin('Novo agendamento confirmado — PSI Social', 'Novo agendamento', [
      `Cliente: ${req.user.name} (${req.user.email}).`,
      ...appointmentLines(appt, [recurrence.occurrences > 1 ? `Confirmado com ${recurrence.occurrences} créditos, a cada 15 dias.` : 'Confirmado com crédito de plano.']),
    ], 'admin_new_appointment', appt.id);
    return res.status(201).json({ appointment: clientAppointment(appt), appointments: createdAppts.map(clientAppointment), recurrence: recurrence.occurrences > 1 ? { intervalDays: 15, occurrences: recurrence.occurrences, creditsUsed: recurrence.occurrences } : null, message: recurrence.occurrences > 1 ? `${recurrence.occurrences} consultas confirmadas a cada 15 dias com ${recurrence.occurrences} créditos.` : 'Consulta confirmada com crédito.' });
  }

  const existingHold = appointments.find(a => a.clientId === req.user.id && a.status === 'held'
    && new Date(a.holdExpiresAt) > new Date());
  if (existingHold) {
    return res.status(409).json({
      error: `Você já tem um horário reservado até ${fmtDateTimeBr(existingHold.holdExpiresAt)}. Conclua esse pagamento ou aguarde a reserva expirar para escolher outro horário.`,
      code: 'EXISTING_HOLD',
    });
  }
  const dueNow = isFirst ? PRICES.first : PRICES.deposit;
  const appt = await store.insert('appointments', {
    id: uid('apt'), clientId: req.user.id, clientName: req.user.name, psychologistId: psychologist.id, psychologistName: psychologist.name, psychologistCrp: psychologist.crp || '', service, slot: slotDate.toISOString(),
    status: 'held', holdExpiresAt: paymentWaitExpiresAt(), psychologistDecision: 'pending', needsReassignment: false,
    paymentMethod: 'mercadopago', isFirst, price, paidAmount: 0, remainingDue: price - dueNow,
    sessionLink: '', createdAt: nowIso(),
  });
  const payment = await store.insert('payments', {
    id: uid('pay'), userId: req.user.id, appointmentId: appt.id, amount: dueNow, status: 'pending',
    description: isFirst ? 'Primeira consulta PSI Social' : 'Entrada de consulta PSI Social',
    externalReference: appt.id, createdAt: nowIso(),
  });
  await audit(req.user, 'appointment_held', appt.id);
  await queueAbandonedCheckoutEmail({ name: req.user.name, email: req.user.email }).catch(() => null);
  await sendTemplateEmail(req.user.email, 'Horário reservado — PSI Social', 'Pré-marcação recebida', [
    `Olá, ${req.user.name.split(' ')[0]}.`,
    ...appointmentLines(appt, [
      'Seu horário ficou reservado por 10 minutos enquanto o pagamento é concluído.',
      'A consulta só é confirmada após a confirmação do pagamento. Não pague duas vezes; em caso de dúvida, fale com a clínica.',
    ]),
  ], 'appointment_held', appt.id);
  res.status(201).json({ appointment: clientAppointment(appt), payment: clientPayment(payment), message: 'Horário reservado por 10 minutos. Conclua o pagamento para confirmar.' });
}));
app.post('/api/appointments/:id/balance-payment', requireAuth(['cliente']), rateLimit({ windowMs: 3600e3, max: 20, keyFn: (req) => `balance-pay:${req.user.id}` }), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt || appt.clientId !== req.user.id) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.status !== 'confirmed' || !(appt.remainingDue > 0)) return res.status(400).json({ error: 'Não há saldo restante para esta consulta.' });
  const existing = (await store.all('payments')).filter(p => p.appointmentId === appt.id && p.status === 'pending' && Math.abs(p.amount - appt.remainingDue) < 0.01).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
  if (existing) return res.json({ payment: clientPayment(existing), reused: true });
  const payment = await store.insert('payments', { id: uid('pay'), userId: req.user.id, appointmentId: appt.id, amount: appt.remainingDue, status: 'pending', description: 'Saldo restante de consulta PSI Social', externalReference: appt.id, createdAt: nowIso() });
  await audit(req.user, 'appointment_balance_payment_created', appt.id);
  res.status(201).json({ payment: clientPayment(payment) });
}));
app.post('/api/appointments/:id/cancel', requireAuth(['cliente', 'administrador_geral', 'recepcao']), wrap(async (req, res) => {
  let appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.clientId !== req.user.id && !hasAnyRole(req.user, ['administrador_geral','recepcao'])) return res.status(403).json({ error: 'Sem acesso.' });
  if (new Date(appt.slot) <= new Date() && appt.status === 'confirmed') return res.status(400).json({ error: 'Consulta já realizada não pode ser cancelada aqui.' });
  if (!['held', 'confirmed'].includes(appt.status)) return res.status(400).json({ error: 'Esta consulta não pode ser cancelada.' });
  if (!(await reconcileAppointmentPaymentsForCancel(appt.id))) return res.status(409).json({ error: 'Não foi possível confirmar no Mercado Pago se há pagamento aprovado. Aguarde alguns minutos e tente cancelar novamente; nada foi cancelado.', code: 'PAYMENT_RECONCILING' });
  appt = await store.get('appointments', appt.id) || appt;
  const hoursUntil = (new Date(appt.slot) - Date.now()) / 3600e3;
  const daysSinceBooking = (Date.now() - new Date(appt.createdAt)) / 864e5;
  let refund = 0; let policy = '';
  const clinicInitiated = appt.clientId !== req.user.id;
  let corporatePatch = null;
  if (appt.corporate) {
    if (clinicInitiated || hoursUntil >= 24) {
      refund = appt.paidAmount || 0;
      corporatePatch = { ...appt.corporate, chargeCompany: false, cancelledWithoutCharge: true };
      policy = clinicInitiated
        ? 'Cancelamento pela clínica: reembolso integral da parte do funcionário e sem cobrança de subsídio à empresa.'
        : 'Cancelamento do convênio com pelo menos 24h: reembolso integral da parte do funcionário, sem cobrança de subsídio e sem contar no limite.';
    } else {
      refund = 0;
      corporatePatch = { ...appt.corporate, chargeCompany: Number(appt.corporate.companyAmount || 0) > 0, lateCancellation: true };
      policy = 'Cancelamento do convênio com menos de 24h: sem reembolso da parte do funcionário, conta no limite e o subsídio é cobrado da empresa.';
    }
  } else if (appt.familyBenefit) {
    if (clinicInitiated || hoursUntil >= 24) {
      refund = appt.paidAmount || 0;
      policy = clinicInitiated ? 'Cancelamento pela clínica: reembolso integral.' : 'Cancelamento de familiar com pelo menos 24h: reembolso integral.';
    } else {
      refund = 0;
      policy = 'Cancelamento de familiar com menos de 24h ou falta: sem reembolso.';
    }
  } else if (clinicInitiated && appt.paymentMethod === 'credit' && appt.status === 'confirmed') {
    const returned = await returnCreditToPlan(appt, 'Crédito devolvido: cancelamento pela clínica');
    policy = returned
      ? 'Cancelamento pela clínica: crédito devolvido ao plano.'
      : 'Cancelamento pela clínica registrado. O crédito não pôde ser devolvido automaticamente; fale com a clínica.';
  } else if (clinicInitiated && appt.paidAmount > 0) {
    refund = appt.paidAmount; policy = 'Cancelamento pela clínica: reembolso integral do valor pago.';
  } else if (appt.status === 'held' && !(appt.paidAmount > 0)) {
    policy = appt.packageId
      ? 'Reserva do pacote quinzenal cancelada e os dois horários liberados. Nenhum pagamento tinha sido confirmado.'
      : 'Reserva cancelada e horário liberado. Nenhum pagamento tinha sido confirmado.';
  } else if (appt.paymentMethod === 'credit') {
    if (hoursUntil >= 24) {
      const returned = await returnCreditToPlan(appt, 'Crédito devolvido por cancelamento com antecedência');
      policy = returned
        ? 'Crédito devolvido ao seu plano.'
        : 'Cancelamento registrado. O crédito não pôde ser devolvido automaticamente; fale com a clínica.';
    } else policy = 'Cancelamento com menos de 24h: crédito consumido.';
  } else if (daysSinceBooking <= 7 && hoursUntil > 0) {
    refund = appt.paidAmount || 0; policy = 'Arrependimento em até 7 dias da contratação e antes da sessão: reembolso integral do valor pago.';
  } else if (hoursUntil > 72) {
    refund = Math.max(0, (appt.paidAmount || 0) - Math.round(appt.price * 0.20)); policy = 'Cancelamento com mais de 72h: retenção de 20% do valor total.';
  } else if (hoursUntil >= 24) {
    refund = Math.max(0, (appt.paidAmount || 0) - Math.round(appt.price * 0.30)); policy = 'Cancelamento entre 72h e 24h: retenção de 30% do valor total.';
  } else {
    refund = 0; policy = 'Cancelamento com menos de 24h ou falta: sem reembolso do valor já pago.';
  }
  if (appt.packageId && appt.status === 'confirmed') {
    policy += ' Pacote quinzenal: o cancelamento vale só para esta consulta (valor de R$ 100); a outra consulta do pacote continua confirmada.';
  }
  const updated = await store.update('appointments', appt.id, {
    status: 'cancelled', remainingDue: 0, cancelledAt: nowIso(), cancelledBy: req.user.id, cancelledByRole: req.user.role,
    refundAmount: refund, cancelPolicy: policy,
    refundExecutedAmount: roundMoney(appt.refundExecutedAmount || 0),
    refundStatus: refund > 0 ? (roundMoney(appt.refundExecutedAmount || 0) >= refund ? 'refunded' : 'pending') : 'none',
    ...(corporatePatch ? { corporate: corporatePatch } : {}),
  });
  // Pacote ainda não pago: cancelar uma reserva cancela o pacote inteiro
  // (as duas reservas + pagamento único). Depois de pago, só esta consulta.
  const cancelledPackageAppts = [updated];
  if (appt.packageId && appt.status === 'held' && !(appt.paidAmount > 0)) {
    const mates = (await store.all('appointments'))
      .filter(a => a.packageId === appt.packageId && a.id !== appt.id && a.status === 'held');
    for (const mate of mates) {
      cancelledPackageAppts.push(await store.update('appointments', mate.id, {
        status: 'cancelled', remainingDue: 0, cancelledAt: nowIso(), cancelledBy: req.user.id,
        cancelledByRole: req.user.role, refundAmount: 0, refundStatus: 'none', cancelPolicy: policy,
      }));
    }
  }
  // Pagamento pendente da reserva também é cancelado: não sobra checkout nem
  // cobrança pendente depois que o horário foi liberado.
  const linkedPayments = (await store.all('payments')).filter(p => paymentCoversAppointment(p, appt.id) && p.status === 'pending');
  for (const payment of linkedPayments) {
    await store.update('payments', payment.id, { status: 'cancelled', remainingDue: 0, cancelledAt: nowIso(), cancelReason: 'appointment_cancelled' });
  }
  if (updated.manual) await syncAppointmentReceivable(updated, req.user);
  await audit(req.user, 'appointment_cancelled', `${appt.id} refund=${refund} payments_cancelled=${linkedPayments.length}`);
  const client = await store.get('users', appt.clientId).catch(() => null);
  if (client && client.email) {
    await sendTemplateEmail(client.email, 'Consulta cancelada — PSI Social', 'Cancelamento registrado', [
      `Olá, ${client.name.split(' ')[0]}.`,
      ...appointmentLines(updated, [`Política aplicada: ${policy}`]),
    ], 'appointment_cancelled', appt.id);
  }
  if (appt.psychologistId && appt.psychologistId !== req.user.id) await createInternalNotifications({ userIds: [appt.psychologistId], type: 'consulta_cancelada', title: 'Consulta cancelada', body: `${client?.name || 'Paciente'} · ${fmtDateTimeBr(appt.slot)}. ${policy}`, tab: 'psychAgenda', relatedId: appt.id, sender: req.user }).catch(() => null);
  await notifyAdmin('Consulta cancelada — PSI Social', 'Cancelamento de consulta', [
    client ? `Cliente: ${client.name} (${client.email}).` : '',
    ...appointmentLines(updated, [`Política aplicada: ${policy}`]),
  ], 'admin_appointment_cancelled', appt.id);
  res.json({ appointment: clientAppointment(updated), appointments: cancelledPackageAppts.map(clientAppointment), refund, policy });
}));
app.post('/api/appointments/:id/reschedule', requireAuth(['cliente', 'administrador_geral', 'recepcao']), wrap(async (req, res) => {
  await expireHolds();
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.clientId !== req.user.id && !hasAnyRole(req.user, ['administrador_geral','recepcao'])) return res.status(403).json({ error: 'Sem acesso.' });
  if (!['confirmed', 'held'].includes(appt.status)) return res.status(400).json({ error: 'Somente consulta reservada ou confirmada pode ser remarcada.' });
  if (new Date(appt.slot) <= new Date()) return res.status(400).json({ error: 'Consulta já realizada ou vencida não pode ser remarcada.' });
  if (!hasAnyRole(req.user, ['administrador_geral','recepcao']) && (new Date(appt.slot) - Date.now()) < 24 * 3600e3) return res.status(400).json({ error: 'Remarcação pelo cliente só até 24 horas antes. Fale com a clínica.' });
  const slotDate = new Date((req.body || {}).slot);
  if (isNaN(slotDate) || slotDate <= new Date()) return res.status(400).json({ error: 'Escolha um novo horário futuro.' });
  if (slotDate.toISOString() === new Date(appt.slot).toISOString()) return res.status(400).json({ error: 'Escolha um horário diferente do atual.' });
  if (!appt.psychologistId) return res.status(409).json({ error: 'Esta consulta está sem profissional atribuída. Fale com a clínica para reatribuir antes de remarcar.', code: 'NEEDS_REASSIGNMENT' });
  // Pacote quinzenal ainda não pago: remarcar desloca as duas consultas
  // juntas, mantendo os 15 dias. Depois de pago, remarcação é por consulta.
  const packageMates = appt.packageId && appt.status === 'held'
    ? (await store.all('appointments')).filter(a => a.packageId === appt.packageId && a.status === 'held')
      .sort((a, b) => String(a.slot).localeCompare(String(b.slot)))
    : [appt];
  // Desloca o pacote não pago por dias inteiros: mantém os 15 dias entre
  // as datas e o horário escolhido de cada consulta (podem ser diferentes).
  const rescheduleDayDelta = Math.round((Date.parse(clinicDayKey(slotDate)) - Date.parse(clinicDayKey(appt.slot))) / 86400e3);
  const rescheduleTargets = packageMates.map(a => ({
    appt: a,
    slotDate: a.id === appt.id ? slotDate : new Date(new Date(a.slot).getTime() + rescheduleDayDelta * 86400e3),
  }));
  const excludeIds = packageMates.map(a => a.id);
  for (const target of rescheduleTargets) {
    if (!(await isSlotAvailable(target.slotDate, appt.psychologistId, excludeIds))) {
      return res.status(409).json({ error: packageMates.length > 1
        ? `O horário de ${fmtDateTimeBr(target.slotDate.toISOString())} não está disponível para remarcar o pacote quinzenal (as duas consultas se deslocam juntas, mantendo 15 dias). Escolha outro dia ou horário; nada foi remarcado.`
        : 'Este horário não está disponível. Escolha outro dia ou horário no calendário.' });
    }
  }
  const ownOverlap = (await store.all('appointments')).some(a => !excludeIds.includes(a.id) && a.clientId === appt.clientId
    && (a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > new Date()))
    && rescheduleTargets.some(t => Math.abs(new Date(a.slot).getTime() - t.slotDate.getTime()) < 50*60e3));
  if (ownOverlap) return res.status(409).json({ error: 'Este cliente já tem uma consulta neste horário. Escolha outro horário.' });
  if (appt.corporate) {
    const allAppts = await store.all('appointments');
    const usage = corporateUsage(allAppts, appt.clientId, slotDate, appt.id);
    if (usage.week >= 1) return res.status(409).json({ error: 'Limite do convênio: já há 1 consulta nesta semana. Escolha outra semana.' });
    if (usage.month >= 4) return res.status(409).json({ error: 'Limite do convênio: já há 4 consultas neste mês. Escolha outro mês.' });
    const company = await store.get('companies', appt.corporate.companyId).catch(() => null);
    if (company && company.monthlyCap !== null && company.monthlyCap !== undefined
      && companyMonthSubsidy(allAppts, company.id, slotDate, appt.id) + Number(appt.corporate.companyAmount || 0) > Number(company.monthlyCap)) {
      return res.status(409).json({ error: 'O teto mensal de subsídio da empresa seria ultrapassado neste mês. Escolha outro mês ou fale com o RH.' });
    }
  }
  if (appt.paymentMethod === 'credit' && appt.userPlanId) {
    const plan = await store.get('user_plans', appt.userPlanId).catch(() => null);
    if (plan && new Date(plan.expiresAt) <= slotDate) return res.status(400).json({ error: `O crédito deste plano vale até ${fmtDateTimeBr(plan.expiresAt)}. Escolha um horário dentro da validade ou fale com a clínica.` });
  }
  if (appt.status === 'held' && (appt.holdRenewals || 0) >= 2) return res.status(400).json({ error: 'Esta reserva já foi remarcada 2 vezes. Conclua o pagamento ou fale com a clínica.' });
  const oldSlot = appt.slot;
  const newHoldExpiresAt = appt.status === 'held' ? paymentWaitExpiresAt() : appt.holdExpiresAt;
  const updatedList = [];
  for (const target of rescheduleTargets) {
    updatedList.push(await store.update('appointments', target.appt.id, { psychologistDecision: 'pending', psychologistDecisionAt: null, psychologistDecisionBy: null, needsReassignment: false, holdRenewals: target.appt.status === 'held' ? (target.appt.holdRenewals || 0) + 1 : (target.appt.holdRenewals || 0),
      slot: target.slotDate.toISOString(), sessionLink: '', rescheduledAt: nowIso(), previousSlot: target.appt.slot, rescheduleCount: (target.appt.rescheduleCount || 0) + 1, rescheduleHistory: [...(target.appt.rescheduleHistory || []), { from: target.appt.slot, to: target.slotDate.toISOString(), at: nowIso(), by: req.user.id }], holdExpiresAt: newHoldExpiresAt,
    }));
  }
  const updated = updatedList.find(a => a.id === appt.id) || updatedList[0];
  if (updated.manual) await syncAppointmentReceivable(updated, req.user);
  await audit(req.user, 'appointment_rescheduled', appt.id);
  const client = await store.get('users', appt.clientId).catch(() => null);
  if (client && client.email) {
    await sendTemplateEmail(client.email, updatedList.length > 1 ? 'Consultas remarcadas — PSI Social' : 'Consulta remarcada — PSI Social', 'Remarcação confirmada', [
      `Olá, ${client.name.split(' ')[0]}.`,
      `Horário anterior: ${fmtDateTimeBr(oldSlot)}.`,
      ...(updatedList.length > 1
        ? ['Pacote quinzenal ainda não pago: as duas consultas foram deslocadas juntas, mantendo 15 dias entre elas.',
          ...updatedList.flatMap((a, i) => appointmentLines(a, [`Consulta ${i + 1} de 2 do pacote quinzenal.`]))]
        : appointmentLines(updated, [appt.packageId
          ? 'Novo horário registrado só para esta consulta do pacote quinzenal; a outra não muda. O link da sessão será enviado entre 24h e 2h antes.'
          : 'Novo horário registrado. O link da sessão será enviado entre 24h e 2h antes.'])),
    ], 'appointment_rescheduled', appt.id);
  }
  if (updated.psychologistId && updated.psychologistId !== req.user.id) await createInternalNotifications({ userIds: [updated.psychologistId], type: 'novo_agendamento', title: 'Consulta remarcada', body: `${client?.name || 'Paciente'} · novo horário ${fmtDateTimeBr(updated.slot)}. Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: updated.id, sender: req.user }).catch(() => null);
  await notifyAdmin('Consulta remarcada — PSI Social', 'Remarcação de consulta', [
    client ? `Cliente: ${client.name} (${client.email}).` : '',
    `Horário anterior: ${fmtDateTimeBr(oldSlot)}.`,
    ...appointmentLines(updated),
  ], 'admin_appointment_rescheduled', appt.id);
  res.json({ appointment: clientAppointment(updated), appointments: updatedList.map(clientAppointment), message: updatedList.length > 1 ? 'Pacote quinzenal remarcado: as duas consultas foram deslocadas juntas.' : 'Consulta remarcada.' });
}));
/* ---------- Produto de teste interno (desligado por padrão) ---------- */
const requireTestProductEnabled = (req, res, next) => TEST_PRODUCT_ENABLED
  ? next()
  : res.status(404).json({ error: 'Produto de teste desativado.', code: 'TEST_PRODUCT_DISABLED' });
app.get('/api/test-product/status', requireAuth(['administrador_geral']), requireTestProductEnabled, wrap(async (req, res) => {
  const payments = (await store.all('payments'))
    .filter(p => p.userId === req.user.id && isTestPayment(p))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ product: { type: TEST_PRODUCT.type, amount: TEST_PRODUCT.amount, description: TEST_PRODUCT.description }, latest: publicTestPayment(payments[0]), payments: payments.slice(0, 10).map(publicTestPayment) });
}));
app.post('/api/test-product/purchase', requireAuth(['administrador_geral']), requireTestProductEnabled, wrap(async (req, res) => {
  await expireHolds();
  // Reaproveita teste pendente recente do próprio usuário para não duplicar cobranças por clique repetido.
  const existing = (await store.all('payments'))
    .filter(p => p.userId === req.user.id && isTestPayment(p) && p.status === 'pending')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (existing) return res.json({ payment: publicTestPayment(existing), reused: true, message: 'Teste pendente reaproveitado. Conclua o pagamento ou toque em verificar; não pague duas vezes.' });
  const payment = await store.insert('payments', {
    id: uid('pay'), userId: req.user.id, type: TEST_PRODUCT.type, amount: TEST_PRODUCT.amount,
    status: 'pending', description: TEST_PRODUCT.description, createdAt: nowIso(),
  });
  await audit(req.user, 'test_payment_created', payment.id);
  res.status(201).json({ payment: publicTestPayment(payment), message: 'Produto de teste interno criado. Ele não libera consulta nem créditos.' });
}));

app.post('/api/plans/purchase', requireAuth(['cliente']), rateLimit({ windowMs: 3600e3, max: 20, keyFn: (req) => `plan-purchase:${req.user.id}` }), wrap(async (req, res) => {
  const plan = PLANS.find(p => p.id === (req.body || {}).planId);
  if (!plan) return res.status(400).json({ error: 'Plano inválido.' });
  await expireHolds();
  const allPayments = await store.all('payments');
  const pendingUps = (await store.all('user_plans'))
    .filter(u => u.userId === req.user.id && u.planId === plan.id && u.status === 'pending')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const freshUps = pendingUps.filter(u => (Date.now() - new Date(u.createdAt)) < PAYMENT_WAIT_MS);
  for (const stale of pendingUps.filter(u => !freshUps.includes(u))) {
    const stalePays = allPayments.filter(pay2 => pay2.userPlanId === stale.id && pay2.status !== 'paid');
    // Nunca apagar plano que chegou ao checkout sem reconciliar no MP:
    // aprovado com webhook atrasado confirma em vez de sumir.
    if (await reconcilePaymentsBeforeExpire(stalePays) !== 'clear') {
      return res.status(409).json({ error: 'Estamos verificando um pagamento anterior deste plano no Mercado Pago. Aguarde alguns minutos e confira em Pagamentos e créditos; não pague de novo.', code: 'PLAN_RECONCILING' });
    }
    for (const stalePay of stalePays) await store.remove('payments', stalePay.id);
    await store.remove('user_plans', stale.id);
  }
  if (freshUps.length) {
    const keep = freshUps[0];
    let pay = allPayments.find(pay2 => pay2.userPlanId === keep.id && pay2.status === 'pending');
    if (!pay) {
      pay = await store.insert('payments', {
        id: uid('pay'), userId: req.user.id, userPlanId: keep.id, amount: plan.price, status: 'pending',
        description: `Plano ${plan.name} PSI Social (${plan.credits} consultas)`, externalReference: keep.id, createdAt: nowIso(),
      });
    }
    for (const extra of freshUps.slice(1)) {
      const extraPays = allPayments.filter(pay2 => pay2.userPlanId === extra.id && pay2.status === 'pending');
      if (extraPays.every(pay2 => !paymentReachedCheckout(pay2))) {
        for (const extraPay of extraPays) await store.remove('payments', extraPay.id);
        await store.remove('user_plans', extra.id);
      }
    }
    return res.json({ userPlan: clientUserPlan(keep), payment: clientPayment(pay), reused: true, message: 'Você já tem este plano aguardando pagamento. Continue pelo pagamento pendente; não pague duas vezes.' });
  }
  const up = await store.insert('user_plans', {
    id: uid('upl'), userId: req.user.id, planId: plan.id, planName: plan.name, status: 'pending',
    creditsTotal: 0, creditsRemaining: 0, price: plan.price, createdAt: nowIso(),
  });
  const payment = await store.insert('payments', {
    id: uid('pay'), userId: req.user.id, userPlanId: up.id, amount: plan.price, status: 'pending',
    description: `Plano ${plan.name} PSI Social (${plan.credits} consultas)`, externalReference: up.id, createdAt: nowIso(),
  });
  await audit(req.user, 'plan_purchase_started', plan.id);
  // Sem e-mail/aviso/A Receber aqui: pedido só vira cobrança quando o
  // checkout é gerado no Continuar pagamento (createMpCheckoutForPayment).
  res.status(201).json({ userPlan: clientUserPlan(up), payment: clientPayment(payment), message: 'Créditos liberados após a confirmação do pagamento. Parcelamento em até 10x pode ter acréscimo do Mercado Pago/cartão, por conta do cliente; confira o total final antes de pagar.' });
}));

/* ---------- Mercado Pago ---------- */
/* Gera preferência Checkout Pro para um pagamento pendente. Reusado pelo
   cliente logado e pelo agendamento manual (link enviado ao paciente).
   Retorna { ok, initPoint, preferenceId, mercadoPagoMode } ou
   { ok:false, status, error, diagnosticCode, mercadoPago }. */

async function paymentCheckoutSummary(payment) {
  const summary = {
    kind: isBiweeklyPackagePayment(payment) ? 'biweekly_package' : payment.userPlanId ? 'plan' : payment.appointmentId ? 'appointment' : isTestPayment(payment) ? 'test' : 'payment',
    title: payment.description || 'Pagamento PSI Social',
    amount: roundMoney(payment.amount),
    currency: 'BRL',
    methods: ['Pix', 'Cartão de crédito', 'Cartão de débito'],
    installmentsMax: payment.userPlanId ? 10 : 1,
    installmentNote: 'No cartão de crédito, o parcelamento em até 10x pode ter acréscimo do Mercado Pago/cartão, por conta do cliente. Confira o total final antes de confirmar.',
    returnNote: 'Após pagar, você retorna automaticamente para a PSI Social e a confirmação também é verificada pelo sistema.',
  };
  if (paymentAppointmentIds(payment).length) {
    const appts = (await Promise.all(paymentAppointmentIds(payment)
      .map(id => store.get('appointments', id).catch(() => null)))).filter(Boolean)
      .sort((a, b) => String(a.slot).localeCompare(String(b.slot)));
    const appt = appts[0] || null;
    if (appt) {
      const apptSummary = (a) => ({
        service: a.service || '', slot: a.slot || null, status: a.status || '',
        psychologistName: a.psychologistName || PSYCHOLOGIST.name,
        psychologistCrp: a.psychologistCrp || PSYCHOLOGIST.crp,
        price: roundMoney(a.price), remainingDue: roundMoney(a.remainingDue),
        holdExpiresAt: a.status === 'held' ? (a.holdExpiresAt || null) : null,
        packageIndex: a.packageIndex || null, packageOccurrences: a.packageOccurrences || null,
      });
      summary.appointment = apptSummary(appt);
      if (isBiweeklyPackagePayment(payment)) {
        summary.appointments = appts.map(apptSummary);
        summary.package = { ...BIWEEKLY_PACKAGE };
        summary.holdNote = 'Os dois horários estão travados por 10 minutos enquanto o pagamento é concluído. As duas consultas só são confirmadas após a confirmação do pagamento de R$ 200.';
      } else {
        summary.holdNote = appt.status === 'held'
          ? 'Seu horário está travado por 10 minutos enquanto o pagamento é concluído. A consulta só é confirmada após a confirmação do pagamento.'
          : 'Consulta já reservada na PSI Social. Conclua o saldo para deixar tudo certo antes da sessão.';
      }
    }
  }
  if (payment.userPlanId) {
    const up = await store.get('user_plans', payment.userPlanId).catch(() => null);
    const plan = PLANS.find(p => p.id === (up && up.planId));
    if (plan) summary.plan = { name: plan.name, credits: plan.credits, validityLabel: plan.validityLabel, price: plan.price };
    summary.holdNote = 'Os créditos do plano são liberados somente após a confirmação do pagamento.';
  }
  return summary;
}
async function paymentOperationExpiresAt(payment) {
  if (payment.appointmentId) {
    const appt = await store.get('appointments', payment.appointmentId).catch(() => null);
    if (appt && appt.status === 'held' && appt.holdExpiresAt) return new Date(appt.holdExpiresAt);
  }
  if (payment.userPlanId) {
    const up = await store.get('user_plans', payment.userPlanId).catch(() => null);
    if (up && up.createdAt) return new Date(new Date(up.createdAt).getTime() + PAYMENT_WAIT_MS);
  }
  if (payment.checkoutCreatedAt) return new Date(new Date(payment.checkoutCreatedAt).getTime() + PAYMENT_WAIT_MS);
  return new Date(Date.now() + PAYMENT_WAIT_MS);
}
async function createMpCheckoutForPayment(actor, payment) {
  // Reuso: mesmo link pagável enquanto a operação vive (visitante/manual/
  // cliente), sem multiplicar preferências do mesmo pagamento.
  if (hasCurrentMpCheckout(payment) && payment.checkoutCreatedAt) {
    const expiresAt = payment.preferenceExpiresAt ? new Date(payment.preferenceExpiresAt) : await paymentOperationExpiresAt(payment);
    if (expiresAt.getTime() - Date.now() > 30e3) {
      return { ok: true, initPoint: payment.initPoint, preferenceId: payment.preferenceId, reused: true, payment };
    }
  }
  if (!MP_TOKEN) {
    return { ok: false, status: 503, error: 'O pagamento online está temporariamente indisponível. Fale com a clínica pelo WhatsApp.', diagnosticCode: 'MP_0_NOT_CONFIGURED' };
  }
  const amount = roundMoney(payment.amount);
  if (isTestPayment(payment) && amount !== TEST_PRODUCT.amount) {
    return { ok: false, status: 422, error: 'Valor do pagamento de teste divergente. Fale com a administração.' };
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    const info = mpErrorInfo(0, { error: 'invalid_amount', message: 'Valor do pagamento inválido.' });
    await logMpError(actor, 'mercado_pago_checkout_error', payment.id, info);
    return { ok: false, status: 422, error: 'Não foi possível gerar o link de pagamento agora. Tente novamente em instantes ou fale com a clínica pelo WhatsApp.', diagnosticCode: info.diagnosticCode };
  }
  // Revalida valor contra plano/saldo atual antes de gerar cobrança.
  if (payment.userPlanId) {
    const up = await store.get('user_plans', payment.userPlanId).catch(() => null);
    const plan = PLANS.find(pl => pl.id === (up && up.planId));
    if (!plan || Math.abs(amount - plan.price) > 0.01) {
      return { ok: false, status: 409, error: 'Valor do plano divergente do catálogo atual. Fale com a clínica antes de pagar.' };
    }
  }
  if (isBiweeklyPackagePayment(payment)) {
    const appts = await Promise.all(paymentAppointmentIds(payment).map(id => store.get('appointments', id).catch(() => null)));
    if (appts.length !== BIWEEKLY_PACKAGE.appointments || appts.some(a => !a || !['held', 'confirmed'].includes(a.status))
      || Math.abs(amount - BIWEEKLY_PACKAGE.price) > 0.01) {
      return { ok: false, status: 409, error: 'Pacote quinzenal divergente (consultas/valor). Fale com a clínica antes de pagar.' };
    }
  } else if (payment.appointmentId) {
    const appt = await store.get('appointments', payment.appointmentId).catch(() => null);
    if (appt && appt.status === 'confirmed' && amount > roundMoney(appt.remainingDue || 0) + 0.01) {
      return { ok: false, status: 409, error: 'Valor maior que o saldo restante desta consulta. Fale com a clínica antes de pagar.' };
    }
  }
  const now = new Date();
  const operationExpiresAt = await paymentOperationExpiresAt(payment);
  if (operationExpiresAt.getTime() <= now.getTime() + 15e3) {
    return { ok: false, status: 409, error: 'A espera de 10 minutos desta operação expirou. Agende novamente para gerar um novo pagamento.' };
  }
  const returnToken = crypto.randomBytes(24).toString('base64url');
  const preference = {
    items: [{
      id: payment.id,
      title: cleanText(payment.description || 'PSI Social', 256),
      description: cleanText(payment.description || 'PSI Social', 256),
      quantity: 1,
      currency_id: 'BRL',
      unit_price: amount,
    }],
    external_reference: payment.id,
    metadata: { payment_id: payment.id, source: 'psi_social', type: payment.type || (payment.manual ? 'manual_appointment' : 'service'), checkout_version: MP_CHECKOUT_PREFERENCE_VERSION },
    payment_methods: {
      // Sem boleto/lotérica (ticket). Pix (bank_transfer) e cartões de
      // crédito/débito continuam disponíveis no Checkout Pro.
      excluded_payment_types: [{ id: 'ticket' }], // account_money NÃO pode ser excluído: MP retorna 400 bad_request
      excluded_payment_methods: [{ id: 'bolbradesco' }, { id: 'pec' }],
      installments: payment.userPlanId ? 10 : 1, // parcelamento é regra de plano; avulsa/saldo à vista
      default_installments: 1,
    },
    expires: true,
    expiration_date_from: mpDateTimeSaoPaulo(now),
    expiration_date_to: mpDateTimeSaoPaulo(operationExpiresAt),
  };
  // Sem payer de propósito: o Mercado Pago identifica o comprador no
  // Checkout Pro. Enviar nome/e-mail da PSI Social pode divergir da conta
  // MP logada/recebedora e desabilitar Pix/cartão. A conciliação continua
  // por external_reference + metadata + webhook.
  // back_urls/auto_return/notification_url só com APP_URL HTTPS pública.
  if (/^https:\/\//i.test(APP_URL)) {
    const returnQuery = `pagamento=retorno&pid=${encodeURIComponent(payment.id)}&rt=${encodeURIComponent(returnToken)}`;
    preference.back_urls = {
      success: `${APP_URL}/?${returnQuery}&resultado=sucesso`,
      failure: `${APP_URL}/?${returnQuery}&resultado=falha`,
      pending: `${APP_URL}/?${returnQuery}&resultado=pendente`,
    };
    preference.auto_return = 'approved';
    preference.notification_url = `${APP_URL}${MP_WEBHOOK_PATH}`;
  }
  const { status, body } = await mpFetch('/checkout/preferences', {
    method: 'POST',
    body: JSON.stringify(preference),
  });
  // Produção usa init_point. sandbox_init_point só é aceito com token de teste.
  const initPoint = mpTokenMode() === 'test'
    ? (body.sandbox_init_point || body.init_point)
    : body.init_point;
  if (status < 200 || status >= 300 || !body.id || !initPoint) {
    const info = (status >= 200 && status < 300)
      ? mpErrorInfo(status, { error: 'missing_init_point', message: 'Mercado Pago não retornou link de checkout utilizável para o modo do token configurado.' })
      : mpErrorInfo(status, body, 'Mercado Pago recusou a criação da preferência de pagamento.');
    const safe = await logMpError(actor, 'mercado_pago_checkout_error', payment.id, info);
    await store.update('payments', payment.id, {
      checkoutError: { ...safe, at: nowIso() },
      checkoutErrorAt: nowIso(),
    }).catch(() => null);
    return {
      ok: false, status: 502,
      error: 'Não foi possível gerar o link de pagamento agora. Tente novamente em instantes. Não pague por outro meio sem falar com a clínica.',
    };
  }
  const updatedPayment = await store.update('payments', payment.id, {
    preferenceId: body.id,
    initPoint,
    checkoutError: null,
    checkoutErrorAt: null,
    checkoutCreatedAt: payment.checkoutCreatedAt || nowIso(),
    preferenceCreatedAt: nowIso(),
    preferenceExpiresAt: operationExpiresAt.toISOString(),
    checkoutPreferenceVersion: MP_CHECKOUT_PREFERENCE_VERSION,
    returnTokenHash: sha(returnToken),
    mpLinkIssuedAt: nowIso(),
  });
  await audit(actor, 'mercado_pago_checkout_created', `${payment.id}:preference=${body.id}:mode=${mpTokenMode()}`);
  if (!payment.checkoutCreatedAt && funnelEligiblePayment(payment)) await recordFunnelEvent('checkouts', `payment:${payment.id}`).catch(() => null);
  return { ok: true, initPoint, preferenceId: body.id, mercadoPagoMode: mpTokenMode(), payment: updatedPayment };
}
/* Retorno do Checkout Pro: visitante/cliente verifica sem login com token
   de uso vinculado ao pagamento; estado real vem da API do Mercado Pago. */
app.post('/api/public/payment-return',
  rateLimit({ windowMs: 3600e3, max: 60, keyFn: ipKey('payment-return') }),
  wrap(async (req, res) => {
    const paymentId = cleanText((req.body || {}).paymentId, 80);
    const token = String((req.body || {}).token || '');
    await expireHolds();
    const payment = paymentId ? await store.get('payments', paymentId).catch(() => null) : null;
    const storedHash = Buffer.from(String(payment?.returnTokenHash || ''), 'hex');
    const tokenOk = Boolean(payment && token && storedHash.length === 32
      && crypto.timingSafeEqual(Buffer.from(sha(token), 'hex'), storedHash));
    if (!payment) {
      // Operação expirou e sumiu: se o MP aprovou, alerta órfão em vez
      // de 404 genérico (mesmo cuidado do /payments/:id/check).
      if (MP_TOKEN && paymentId) {
        const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(paymentId)}`);
        const found = status >= 200 && status < 300 ? (body.results || []).find(x => x.status === 'approved') : null;
        if (found) {
          await alertOrphanMpPayment(found.id, paymentId, found.transaction_amount, 'mercadopago-return-expired');
          return res.json({ confirmed: false, status: 'expired', code: 'PAYMENT_EXPIRED_ORPHAN', message: 'Este pagamento foi aprovado depois que a reserva expirou. Não pague de novo: a clínica foi avisada e vai resolver com você.' });
        }
      }
      return res.status(404).json({ error: 'Retorno de pagamento não reconhecido. Confira seu e-mail ou fale com a clínica; não pague duas vezes.' });
    }
    if (!tokenOk) return res.status(404).json({ error: 'Retorno de pagamento não reconhecido. Confira seu e-mail ou fale com a clínica; não pague duas vezes.' });
    if (payment.status === 'paid') return res.json({ confirmed: true, status: 'paid', message: 'Pagamento confirmado. Confira a confirmação no seu e-mail.' });
    if (!MP_TOKEN) return res.json({ confirmed: false, status: payment.status, message: 'Pagamento ainda em verificação. Confira seu e-mail em alguns minutos; não pague duas vezes.' });
    const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
    const found = status >= 200 && status < 300 ? (body.results || []).find(x => x.status === 'approved'
      && (!x.currency_id || x.currency_id === 'BRL')
      && Math.abs(Number(x.transaction_amount) - payment.amount) <= 0.01
      && ['bank_transfer','credit_card','debit_card','account_money'].includes(x.payment_type_id || 'bank_transfer')) : null;
    if (!found) return res.json({ confirmed: false, status: payment.status, message: 'Pagamento ainda não localizado/aprovado. Não pague duas vezes; confira seu e-mail em alguns minutos.' });
    await confirmPayment(payment, 'mercadopago-return', { mpPaymentId: found.id, mpStatus: found.status, mpDateApproved: found.date_approved || null });
    return res.json({ confirmed: true, status: 'paid', message: 'Pagamento confirmado. Confira a confirmação e o link para criar sua senha no seu e-mail.' });
  }));
app.post('/api/payments/:id/checkout', requireAuth(['cliente', 'administrador_geral']), rateLimit({ windowMs: 3600e3, max: 30, keyFn: (req) => `pay-checkout:${req.user.id}` }), wrap(async (req, res) => {
  await expireHolds();
  const payment = await store.get('payments', req.params.id);
  if (!payment || payment.userId !== req.user.id) return res.status(404).json({ error: 'Pagamento não encontrado.' });
  if (payment.status === 'paid') return res.json({ alreadyPaid: true });
  if (isTestPayment(payment) && !TEST_PRODUCT_ENABLED) return res.status(404).json({ error: 'Produto de teste desativado.', code: 'TEST_PRODUCT_DISABLED' });
  if (payment.status !== 'pending') return res.status(409).json({ error: 'Este pagamento não está mais pendente e não pode ser pago. Fale com a clínica.' });
  if (paymentAppointmentIds(payment).length) {
    await expireHolds();
    const appts = await Promise.all(paymentAppointmentIds(payment).map(id => store.get('appointments', id).catch(() => null)));
    if (appts.some(a => !a || ['cancelled','expired','completed','no_show'].includes(a.status))) return res.status(409).json({ error: 'Esta consulta não está mais ativa; o pagamento foi bloqueado. Fale com a clínica.' });
  }
  if (payment.userPlanId) {
    const up = await store.get('user_plans', payment.userPlanId);
    if (!up || up.status !== 'pending') return res.status(409).json({ error: 'Este plano não está aguardando pagamento. Fale com a clínica.' });
  }
  const prefDeadline = payment.preferenceExpiresAt ? new Date(payment.preferenceExpiresAt).getTime()
    : payment.checkoutCreatedAt ? new Date(payment.checkoutCreatedAt).getTime() + PAYMENT_WAIT_MS : 0;
  if (hasCurrentMpCheckout(payment) && prefDeadline - Date.now() > 30e3) {
    return res.json({ initPoint: payment.initPoint, preferenceId: payment.preferenceId, reused: true, summary: await paymentCheckoutSummary(payment) });
  }
  const result = await createMpCheckoutForPayment(req.user, payment);
  if (!result.ok) {
    return res.status(result.status || 502).json({ error: result.error });
  }
  res.json({ initPoint: result.initPoint, preferenceId: result.preferenceId, mercadoPagoMode: result.mercadoPagoMode, summary: await paymentCheckoutSummary(result.payment || payment) });
}));
app.post('/api/payments/:id/check', requireAuth(['cliente', 'administrador_geral', 'administrativo', 'recepcao']), rateLimit({ windowMs: 3600e3, max: 60, keyFn: (req) => `pay-check:${req.user.id}` }), wrap(async (req, res) => {
  await expireHolds();
  const payment = await store.get('payments', req.params.id);
  if (!payment) {
    // Operação expirou (10 min) e sumiu; se o MP aprovou mesmo assim,
    // alerta órfão para a clínica em vez de 404 silencioso.
    if (MP_TOKEN) {
      const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(req.params.id)}`);
      const found = status >= 200 && status < 300 ? (body.results || []).find(x => x.status === 'approved') : null;
      if (found) {
        await alertOrphanMpPayment(found.id, req.params.id, found.transaction_amount, 'mercadopago-check-expired');
        return res.status(409).json({
          code: 'PAYMENT_EXPIRED_ORPHAN', confirmed: false,
          error: 'Este pagamento foi aprovado depois que a reserva expirou (espera de 10 minutos). Não pague de novo: a clínica foi avisada e vai resolver com você.',
        });
      }
    }
    return res.status(404).json({ error: 'Pagamento não encontrado. Se a espera de 10 minutos passou, a operação expirou; agende novamente.' });
  }
  if (payment.userId !== req.user.id && !hasAnyRole(req.user, ['administrador_geral','administrativo','recepcao'])) return res.status(403).json({ error: 'Sem acesso.' });
  if (payment.status === 'paid' && payment.mpPaymentId) return res.json({ payment: clientPayment(payment), confirmed: true });
  // Pago sem ID do MP (manual/outra via): ainda consulta o MP para
  // detectar duplicidade se o link também foi pago.
  if (!MP_TOKEN) return res.status(503).json({ error: 'Verificação de pagamento temporariamente indisponível. Não pague duas vezes; fale com a clínica.' });
  const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
  if (status < 200 || status >= 300) {
    const info = mpErrorInfo(status, body, 'Não foi possível consultar o pagamento no Mercado Pago.');
    await logMpError(req.user, 'mercado_pago_check_error', payment.id, info);
    return res.status(502).json({
      error: 'Não foi possível verificar o pagamento agora. Aguarde alguns minutos e tente de novo; não pague duas vezes.',
    });
  }
  const found = (body.results || []).find(p => p.status === 'approved'
    && ['bank_transfer','credit_card','debit_card','account_money'].includes(p.payment_type_id || 'bank_transfer'));
  if (!found) return res.json({ payment: clientPayment(payment), confirmed: false, message: 'Pagamento ainda não localizado/aprovado. Não pague duas vezes; aguarde e verifique novamente.' });
  if ((isTestPayment(payment) && found.currency_id !== 'BRL') || (found.currency_id && found.currency_id !== 'BRL')) return res.json({ payment: clientPayment(payment), confirmed: false, message: 'Moeda divergente localizada. Fale com a clínica antes de qualquer novo pagamento.' });
  if (Math.abs(Number(found.transaction_amount) - payment.amount) > (isTestPayment(payment) ? 0.001 : 0.01)
    && !(payment.convertedFromPending && Math.abs(Number(found.transaction_amount) - roundMoney(payment.originalAmount ?? payment.amount)) <= 0.01)) return res.json({ payment: clientPayment(payment), confirmed: false, message: 'Valor divergente localizado. Fale com a clínica antes de qualquer novo pagamento.' });
  const confirmed = await confirmPayment(payment, 'mercadopago-check', {
    mpPaymentId: found.id, mpStatus: found.status, mpDateApproved: found.date_approved || null, mpAmount: found.transaction_amount, mpBody: found,
  });
  res.json({ payment: clientPayment(confirmed), confirmed: confirmed.status === 'paid' && !confirmed.needsRefundReview,
    ...(confirmed.needsRefundReview ? { message: 'Pagamento duplicado detectado. A clínica foi avisada para verificar o reembolso; não pague de novo.' } : {}) });
}));
/* Pagamento aprovado depois que a operação expirou (10 min) e sumiu:
   não recria consulta/plano/financeiro; alerta a clínica uma única vez
   por pagamento do Mercado Pago para reembolso/aproveitamento manual. */
async function alertOrphanMpPayment(mpPaymentId, externalReference, amount, source) {
  const key = `${mpPaymentId}:${externalReference || ''}`;
  const audits = await store.all('audit_log');
  if (audits.some(a => a.action === 'payment_orphan_mp' && String(a.detail || '').startsWith(key))) return false;
  await audit(null, 'payment_orphan_mp', `${key};amount=${roundMoney(amount)};via=${source}`);
  const lines = [
    `Pagamento aprovado no Mercado Pago (${mpPaymentId}) de ${fmtBRL(amount)} chegou depois que a operação expirou (espera de 10 minutos) e já tinha sido removida.`,
    'Nenhuma consulta, plano ou lançamento foi recriado automaticamente. Verifique no Mercado Pago e reembolse ou combine o aproveitamento com a pessoa.',
  ];
  await notifyAdmin('Pagamento aprovado após expiração (órfão) — PSI Social', 'Pagamento órfão', lines, 'admin_payment_orphan', String(mpPaymentId)).catch(() => null);
  await createInternalNotifications({
    roles: ['administrador_geral', 'administrativo'], type: 'pagamento_orfao',
    title: 'Pagamento aprovado após expiração', body: lines[0], tab: 'finance', relatedId: String(mpPaymentId),
  }).catch(() => null);
  return true;
}
async function confirmMercadoPagoPaymentById(mpPaymentId, source) {
  const { status, body } = await mpFetch(`/v1/payments/${encodeURIComponent(mpPaymentId)}`);
  if (status < 200 || status >= 300) {
    const info = mpErrorInfo(status, body, 'Não foi possível consultar o pagamento informado pelo webhook.');
    await logMpError(null, 'mercado_pago_webhook_error', null, info);
    return 'transient';
  }
  if (!body.external_reference) return false;
  if (String(body.external_reference).startsWith('boleto_test:')) {
    // Boleto de teste R$ 5: sem consulta/plano/financeiro para baixar.
    await audit(null, 'boleto_test_mp_status', `${body.id}:${body.status || ''}:amount=${roundMoney(body.transaction_amount)}`);
    return true;
  }
  if (String(body.external_reference).startsWith('company_invoice:')) {
    const invoiceId = String(body.external_reference).slice('company_invoice:'.length);
    const invoice = await store.get('company_invoices', invoiceId).catch(() => null);
    if (!invoice) return false;
    if (body.status === 'approved'
      && Math.abs(Number(body.transaction_amount) - Number(invoice.amount)) <= 0.01
      && ['ticket', 'bank_transfer', 'account_money'].includes(body.payment_type_id || 'ticket')) {
      await settleCompanyInvoice(invoice, body, source);
      return true;
    }
    if (['refunded', 'charged_back', 'in_mediation'].includes(body.status)) {
      await audit(null, 'company_invoice_mp_status_alert', `${invoice.id}:${body.id}:${body.status}`);
      await notifyAdmin('Estorno/contestação em fatura de empresa — PSI Social', 'Verificar fatura de empresa',
        [`A fatura ${invoice.id} mudou para ${body.status} no Mercado Pago (${body.id}). Nada foi alterado automaticamente; verifique no Financeiro.`],
        'admin_company_invoice_status', invoice.id).catch(() => null);
      return true;
    }
    if (body.status && body.status !== invoice.mpStatus) {
      await store.update('company_invoices', invoice.id, { mpStatus: body.status }).catch(() => null);
    }
    return false;
  }
  const payment = await store.get('payments', body.external_reference);
  if (['refunded', 'charged_back', 'in_mediation'].includes(body.status)) {
    // Estorno/contestação externo: flag financeira + aviso, sem mexer em
    // crédito/consulta automaticamente (decisão humana com contexto).
    const key = `${body.id}:${body.status}`;
    const audits = await store.all('audit_log');
    if (!audits.some(a => a.action === 'payment_mp_status_alert' && String(a.detail || '').startsWith(key))) {
      await audit(null, 'payment_mp_status_alert', `${key};payment=${body.external_reference};amount=${roundMoney(body.transaction_amount)}`);
      await notifyAdmin('Estorno/contestação no Mercado Pago — PSI Social', 'Verificar pagamento', [
        `Pagamento ${body.external_reference} mudou para ${body.status} no Mercado Pago (${body.id}). Receita, créditos e consulta NÃO foram alterados automaticamente; verifique e decida o ajuste.`,
      ], 'admin_payment_status', String(body.external_reference)).catch(() => null);
      await createInternalNotifications({ roles: ['administrador_geral', 'administrativo'], type: 'pagamento_estorno', title: 'Estorno/contestação no Mercado Pago', body: `Pagamento ${body.external_reference}: ${body.status}. Verifique no Financeiro.`, tab: 'finance', relatedId: String(body.external_reference) }).catch(() => null);
    }
    if (payment) {
      // Evento financeiro datado: subtrai do fluxo/DRE/saldo como reembolso
      // até resolução humana. Valor incremental: o que já foi reembolsado
      // pelo nosso fluxo (refundedAmount) não conta de novo.
      const gross = body.status === 'refunded'
        ? roundMoney(body.transaction_amount_refunded ?? body.transaction_amount ?? payment.amount)
        : roundMoney(body.transaction_amount ?? payment.amount);
      const incremental = roundMoney(Math.max(0, gross - roundMoney(payment.refundedAmount || 0)));
      const events = reversalEventsOf(payment).map(e => ({ ...e }));
      const evKey = `${body.id}:${body.status}`;
      const existingEv = events.find(e => e.id === evKey);
      if (incremental > 0) {
        if (existingEv) {
          if (incremental > roundMoney(existingEv.amount)) existingEv.amount = incremental;
          if (existingEv.resolution === 'restored') { existingEv.resolution = null; existingEv.resolvedAt = null; }
        } else {
          events.push({ id: evKey, type: body.status, amount: incremental,
            date: body.date_last_updated || body.date_created || nowIso(),
            mpPaymentId: String(body.id), resolvedAt: null, resolution: null });
        }
      }
      await store.update('payments', payment.id, {
        mpStatus: body.status, needsRefundReview: true, mpReversalEvents: events,
      }).catch(() => null);
      // Congela uso até decisão humana: crédito de plano estornado não
      // pode ser gasto; consulta fica sinalizada em revisão.
      if (payment.userPlanId) {
        const up = await store.get('user_plans', payment.userPlanId).catch(() => null);
        if (up && up.status === 'active') await store.update('user_plans', up.id, { status: 'review', reviewReason: body.status, reviewAt: nowIso() }).catch(() => null);
      }
      if (payment.appointmentId) {
        await store.update('appointments', payment.appointmentId, { paymentReview: body.status, paymentReviewAt: nowIso() }).catch(() => null);
      }
    }
    return true;
  }
  if (body.status !== 'approved') return false;
  if (!payment) {
    await alertOrphanMpPayment(body.id, body.external_reference, body.transaction_amount, source);
    return false;
  }
  const typeOk = ['bank_transfer','credit_card','debit_card','account_money'].includes(body.payment_type_id || 'bank_transfer');
  const currencyOk = !body.currency_id || body.currency_id === 'BRL';
  const amountOk = Math.abs(Number(body.transaction_amount) - payment.amount) <= (isTestPayment(payment) ? 0.001 : 0.01)
    || (payment.convertedFromPending && Math.abs(Number(body.transaction_amount) - roundMoney(payment.originalAmount ?? payment.amount)) <= 0.01);
  if (!typeOk || !currencyOk || !amountOk) {
    await audit(null, 'payment_mp_mismatch', `${payment.id}:${body.id}:type=${body.payment_type_id || ''}:currency=${body.currency_id || ''}:amount=${roundMoney(body.transaction_amount)}`);
    await notifyAdmin('Pagamento Mercado Pago divergente — PSI Social', 'Pagamento divergente', [`Pagamento ${payment.id} aprovado no MP (${body.id}) com tipo/moeda/valor divergente. Não foi confirmado automaticamente; verifique antes de qualquer reembolso.`], 'admin_payment_mismatch', payment.id).catch(() => null);
    await store.update('payments', payment.id, { needsRefundReview: true }).catch(() => null);
    return false;
  }
  await confirmPayment(payment, source, {
    mpPaymentId: body.id, mpStatus: body.status, mpDateApproved: body.date_approved || null, mpAmount: body.transaction_amount, mpBody: body,
  });
  return true;
}
/* Assinatura do webhook do Mercado Pago (x-signature: ts=...,v1=...).
   Manifesto assinado com HMAC-SHA256 usando o segredo do painel:
   id:<data.id>;request-id:<x-request-id>;ts:<ts>;
   data.id alfanumérico entra em minúsculas, conforme a documentação do MP. */
function mpWebhookSignatureDataId(req) {
  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const value = req.query['data.id'] || (payload.data && payload.data.id) || req.query.id || '';
  return value === null || value === undefined ? '' : String(value).trim();
}
function verifyMpWebhookSignature(req) {
  const dataId = mpWebhookSignatureDataId(req);
  if (!MP_WEBHOOK_SECRET) return { configured: false, ok: true, dataId, reason: 'secret_not_configured' };
  const signatureHeader = String(req.headers['x-signature'] || '').trim();
  const requestId = String(req.headers['x-request-id'] || '').trim();
  const parts = {};
  for (const piece of signatureHeader.split(',')) {
    const i = piece.indexOf('=');
    if (i > 0) parts[piece.slice(0, i).trim().toLowerCase()] = piece.slice(i + 1).trim();
  }
  const ts = String(parts.ts || '').trim();
  const v1 = String(parts.v1 || '').trim().toLowerCase();
  if (!dataId) return { configured: true, ok: false, dataId, reason: 'missing_data_id' };
  if (!requestId) return { configured: true, ok: false, dataId, reason: 'missing_x_request_id' };
  if (!ts || !/^\d+$/.test(ts)) return { configured: true, ok: false, dataId, reason: 'missing_or_invalid_ts' };
  if (!/^[a-f0-9]{64}$/.test(v1)) return { configured: true, ok: false, dataId, reason: 'missing_or_invalid_v1' };
  const tsMs = Number(ts) > 1e12 ? Number(ts) : Number(ts) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 10 * 60e3) {
    return { configured: true, ok: false, dataId, reason: 'stale_ts' };
  }
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const expected = crypto.createHmac('sha256', MP_WEBHOOK_SECRET).update(manifest).digest('hex');
  const ok = crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(v1, 'hex'));
  return { configured: true, ok, dataId, reason: ok ? 'valid' : 'signature_mismatch' };
}
async function mercadoPagoWebhookHandler(req, res) {
  try {
    const signature = verifyMpWebhookSignature(req);
    if (signature.configured && !signature.ok) {
      // Nunca registrar segredo, assinatura recebida nem manifesto.
      console.warn(`[mercado-pago] webhook rejeitado: assinatura inválida (${signature.reason})`);
      await audit(null, 'mercado_pago_webhook_signature_invalid', signature.reason);
      return res.status(401).json({ error: 'Assinatura do webhook inválida.' });
    }
    if (!signature.configured) {
      if (IS_PRODUCTION) {
        // Segredo confirmado na Hostinger: produção falha fechado sem ele.
        console.warn('[mercado-pago] webhook rejeitado: segredo não configurado em produção');
        await audit(null, 'mercado_pago_webhook_secret_missing', 'production');
        return res.status(401).json({ error: 'Webhook não configurado.' });
      }
      console.warn('[mercado-pago] webhook sem validação de assinatura (dev): MERCADO_PAGO_WEBHOOK_SECRET não configurado');
      await audit(null, 'mercado_pago_webhook_unsigned_compat', signature.dataId ? `dataId=${signature.dataId}` : 'sem data.id');
    }
    if (!MP_TOKEN) return res.json({ received: true, configured: false });
    const payload = req.body && typeof req.body === 'object' ? req.body : {};
    const type = cleanText(payload.type || payload.topic || req.query.type || req.query.topic || '', 60).toLowerCase();
    const resourceId = signature.dataId || payload.id;
    if (!resourceId) return res.json({ received: true });

    if (type === 'merchant_order' || type === 'order') {
      const { status, body } = await mpFetch(`/merchant_orders/${encodeURIComponent(resourceId)}`);
      if (status < 200 || status >= 300) {
        const info = mpErrorInfo(status, body, 'Não foi possível consultar a ordem informada pelo webhook.');
        await logMpError(null, 'mercado_pago_webhook_error', null, info);
        return res.status(502).json({ received: false, retry: true });
      } else {
        const approved = (body.payments || []).filter(p => p.status === 'approved');
        for (const mpPayment of approved) {
          if (await confirmMercadoPagoPaymentById(mpPayment.id, 'mercadopago-webhook-order') === 'transient') return res.status(502).json({ received: false, retry: true });
        }
      }
    } else {
      // payment / payment.created / IPN sem type: data.id é o ID do pagamento.
      if (await confirmMercadoPagoPaymentById(resourceId, 'mercadopago-webhook') === 'transient') return res.status(502).json({ received: false, retry: true });
    }
  } catch (err) {
    const info = mpErrorInfo(0, { error: 'webhook_internal_error', message: err && err.message ? err.message : 'Erro interno no webhook.' });
    await logMpError(null, 'mercado_pago_webhook_error', null, info).catch(() => null);
    return res.status(502).json({ received: false, retry: true });
  }
  return res.json({ received: true });
}
// Rota configurada no painel do Mercado Pago + alias antigo, nas duas rotas.
app.post([MP_WEBHOOK_PATH, MP_WEBHOOK_LEGACY_PATH],
  rateLimit({ windowMs: 60e3, max: 300, keyFn: ipKey('mp-webhook') }), wrap(mercadoPagoWebhookHandler));
app.get([MP_WEBHOOK_PATH, MP_WEBHOOK_LEGACY_PATH],
  rateLimit({ windowMs: 60e3, max: 300, keyFn: ipKey('mp-webhook') }), wrap(mercadoPagoWebhookHandler));

/* Notificações internas por perfil/usuário (sem conteúdo clínico). */
async function createInternalNotifications({ roles = [], userIds = [], type, title, body = '', tab = 'overview', relatedId = null, excludeUserId = null, sender = null, broadcastId = null, includePending = false }) {
  const users = await store.all('users');
  const recipients = users.filter(u => ((u.status || 'active') === 'active' || (includePending && u.status === 'pending'))
    && u.id !== excludeUserId
    && (userIds.includes(u.id) || (roles.length && hasAnyRole(u, roles))));
  const created = [];
  for (const user of recipients) {
    created.push(await store.insert('notifications', {
      id: uid('ntf'), userId: user.id, type, title, body, tab, relatedId,
      senderId: sender ? sender.id : null, senderName: sender ? sender.name : '', senderRole: sender ? userRoles(sender).join('+') : '', broadcastId,
      readAt: null, createdAt: nowIso(),
    }));
  }
  return created;
}
function notificationSummary(n) {
  return { id: n.id, type: n.type, title: n.title, body: n.body || '', tab: n.tab || 'overview', relatedId: n.relatedId || null, senderId: n.senderId || null, senderName: n.senderName || '', senderRole: n.senderRole || '', broadcastId: n.broadcastId || null, recipientId: n.userId, readAt: n.readAt || null, createdAt: n.createdAt };
}
async function notificationsForUser(userId, limit = 30, page = 1) {
  const list = (await store.all('notifications'))
    .filter(n => n.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const lim = Math.min(100, Math.max(1, Number(limit) || 30));
  const pg = Math.max(1, Number(page) || 1);
  const total = list.length;
  return {
    unread: list.filter(n => !n.readAt).length,
    items: list.slice((pg - 1) * lim, pg * lim).map(notificationSummary),
    pagination: { page: pg, limit: lim, total, pages: Math.max(1, Math.ceil(total / lim)), totalPages: Math.max(1, Math.ceil(total / lim)), hasNext: pg * lim < total, hasPrev: pg > 1 },
  };
}
app.get('/api/notifications', requireAuth(STAFF_ROLES), wrap(async (req, res) => {
  res.json(await notificationsForUser(req.user.id, req.query.limit || 30, req.query.page || 1));
}));
app.post('/api/notifications/:id/read', requireAuth(STAFF_ROLES), wrap(async (req, res) => {
  const n = await store.get('notifications', req.params.id);
  if (!n || n.userId !== req.user.id) return res.status(404).json({ error: 'Notificação não encontrada.' });
  const updated = n.readAt ? n : await store.update('notifications', n.id, { readAt: nowIso() });
  res.json({ notification: notificationSummary(updated), ...(await notificationsForUser(req.user.id, 50)) });
}));
app.post('/api/notifications/read-all', requireAuth(STAFF_ROLES), wrap(async (req, res) => {
  const list = (await store.all('notifications')).filter(n => n.userId === req.user.id && !n.readAt);
  for (const n of list) await store.update('notifications', n.id, { readAt: nowIso() });
  res.json({ ok: true, marked: list.length, ...(await notificationsForUser(req.user.id, 50)) });
}));

/* RH: enviar notificação interna para um funcionário ou todos e listar envios. */
app.get('/api/rh/notifications', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const [notifications, users] = await Promise.all([store.all('notifications'), store.all('users')]);
  const usersById = new Map(users.map(u => [u.id, u]));
  const sentAll = notifications.filter(n => (n.type === 'rh_message' || n.type === 'rh') && (n.senderId === req.user.id || isAdministradorGeral(req.user)))
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const rhPage = Math.max(1, Number(req.query.page) || 1);
  const rhLimit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const sent = sentAll.slice((rhPage - 1) * rhLimit, rhPage * rhLimit)
    .map(n => ({ ...notificationSummary(n), recipientName: usersById.get(n.userId)?.name || '', recipientRoles: usersById.get(n.userId) ? userRoles(usersById.get(n.userId)) : [] }));
  const broadcastMap = new Map();
  for (const n of sentAll) {
    const key = n.broadcastId || n.id;
    const g = broadcastMap.get(key) || { broadcastId: key, title: n.title, body: n.body || '', senderName: n.senderName || '', createdAt: n.createdAt, recipients: 0, read: 0 };
    g.recipients += 1; if (n.readAt) g.read += 1;
    if (String(n.createdAt) > String(g.createdAt)) g.createdAt = n.createdAt;
    broadcastMap.set(key, g);
  }
  const broadcasts = [...broadcastMap.values()].sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  const employees = users.filter(u => hasAnyRole(u, STAFF_ROLES) && (u.status || 'active') !== 'inactive')
    .sort((a,b)=>a.name.localeCompare(b.name)).map(u => ({ id: u.id, name: u.name, email: u.email, roles: userRoles(u), roleLabel: roleLabelsFor(u).join(' + ') }));
  res.json({ sent, broadcasts, employees, unread: sentAll.filter(n=>!n.readAt).length, pagination: { page: rhPage, limit: rhLimit, total: sentAll.length, pages: Math.max(1, Math.ceil(sentAll.length / rhLimit)) } });
}));
app.post('/api/rh/notifications', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const body = req.body || {};
  const title = cleanText(body.title || '', 160);
  const text = cleanText(body.body || body.message || '', 1000);
  if (title.length < 3 || !text) return res.status(400).json({ error: 'Informe título e mensagem da notificação.' });
  const all = body.all === true || body.recipientId === 'all' || body.userId === 'all';
  let userIds = [];
  if (!all) {
    const recipientId = cleanText(body.recipientId || body.userId || body.employeeId || '', 80);
    const recipient = recipientId ? await store.get('users', recipientId) : null;
    if (!recipient || !hasAnyRole(recipient, STAFF_ROLES)) return res.status(400).json({ error: 'Escolha um funcionário válido ou envie para todos.' });
    if ((recipient.status || 'active') !== 'active') return res.status(409).json({ error: 'Este funcionário não está ativo e não receberia a notificação.' });
    userIds = [recipient.id];
  }
  const broadcastId = uid('bc');
  const created = await createInternalNotifications({
    roles: all ? STAFF_ROLES : [], userIds, type: 'rh_message', title, body: text,
    tab: 'overview', relatedId: broadcastId, sender: req.user, broadcastId, excludeUserId: req.user.id,
  });
  await audit(req.user, 'rh_notification_sent', `${broadcastId}:recipients=${created.length}:all=${all}`);
  if (!created.length) return res.status(409).json({ error: 'Nenhum funcionário ativo para receber.' });
  res.status(201).json({ ok: true, broadcastId, recipients: created.length, message: `Notificação enviada para ${created.length} funcionário(s).` });
}));

/* Arquivos do paciente: administrativo x clínico.
   - Clínico: somente psicóloga/o atribuída/o (nem administrador geral).
   - Administrativo: psicóloga/o atribuída/o e administrador geral.
   Recepção/administrativo não acessam arquivos do paciente. */
const FILE_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain'];
function decodeUpload(body) {
  const filename = cleanText(body.filename || body.name || '', 180).replace(/[\r\n\\/:*?"<>|]/g, '_');
  const mimeType = cleanText(body.mimeType || body.type || '', 80).toLowerCase();
  const raw = String(body.contentBase64 || body.data || '').replace(/^data:[^;]+;base64,/, '');
  if (!filename) return { error: 'Informe o nome do arquivo.' };
  if (!FILE_MIME_TYPES.includes(mimeType)) return { error: 'Tipo não permitido. Use PDF, PNG, JPG, WEBP ou TXT.' };
  if (!raw || !/^[A-Za-z0-9+/=]+$/.test(raw)) return { error: 'Arquivo inválido.' };
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length) return { error: 'Arquivo vazio.' };
  if (buffer.length > 2 * 1024 * 1024) return { error: 'Arquivo maior que 2 MB.' };
  const head = buffer.subarray(0, 12);
  const validMagic = mimeType === 'application/pdf' ? head.toString('latin1').startsWith('%PDF')
    : mimeType === 'image/png' ? head[0] === 0x89 && head[1] === 0x50
      : mimeType === 'image/jpeg' ? head[0] === 0xff && head[1] === 0xd8
        : mimeType === 'image/webp' ? head.toString('latin1').startsWith('RIFF') && head.toString('latin1', 8, 12) === 'WEBP'
          : !buffer.includes(0);
  if (!validMagic) return { error: 'O conteúdo não confere com o tipo informado.' };
  const extByMime = { 'application/pdf': ['.pdf'], 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/webp': ['.webp'], 'text/plain': ['.txt'] };
  const lowerName = filename.toLowerCase();
  if (!extByMime[mimeType].some(ext => lowerName.endsWith(ext))) {
    return { error: 'A extensão do arquivo não confere com o tipo informado.' };
  }
  return { filename, mimeType, buffer, contentBase64: buffer.toString('base64'), size: buffer.length };
}
async function patientFileAccess(actor, patientId, category) {
  const patient = await store.get('users', patientId);
  if (!patient || !hasRole(patient, 'cliente')) return { error: 'Paciente não encontrado.', status: 404 };
  const appointments = await store.all('appointments');
  const assigned = hasRole(actor, 'psicologo') && (
    patient.assignedPsychologistId === actor.id
    || appointments.some(a => a.clientId === patient.id && a.psychologistId === actor.id
      && ['confirmed','completed','no_show'].includes(a.status)));
  if (category === 'clinical') {
    if (!assigned) return { error: 'Arquivo clínico: somente a psicóloga/o atribuída/o acessa.', status: 403 };
  } else if (!assigned && !isAdministradorGeral(actor)) {
    return { error: 'Arquivo administrativo: somente psicóloga/o atribuída/o ou administrador geral.', status: 403 };
  }
  return { patient, assigned };
}
function patientFileSummary(file) {
  return {
    id: file.id, patientId: file.patientId, category: file.category,
    filename: file.filename, mimeType: file.mimeType, size: file.size,
    description: file.description || '',
    uploadedByRole: file.uploadedByRole || '', createdAt: file.createdAt,
  };
}
app.get('/api/patients/:id/files', requireAuth(['administrador_geral', 'psicologo']), wrap(async (req, res) => {
  const patient = await store.get('users', req.params.id);
  if (!patient || !hasRole(patient, 'cliente')) return res.status(404).json({ error: 'Paciente não encontrado.' });
  const files = (await store.all('patient_files')).filter(f => f.patientId === patient.id && !f.deletedAt);
  const visible = [];
  for (const file of files) {
    const access = await patientFileAccess(req.user, patient.id, file.category);
    if (!access.error) visible.push(patientFileSummary(file));
  }
  if (!visible.length) {
    const access = await patientFileAccess(req.user, patient.id, 'administrative');
    if (access.error) return res.status(access.status).json({ error: access.error, code: 'PERMISSION_DENIED' });
  }
  res.json({ files: visible.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) });
}));
app.post('/api/patients/:id/files', requireAuth(['administrador_geral', 'psicologo']), rateLimit({ windowMs: 3600e3, max: 30, keyFn: (req) => `upload:${req.user.id}` }), wrap(async (req, res) => {
  const category = cleanText((req.body || {}).category || '', 30);
  if (!['administrative', 'clinical'].includes(category)) return res.status(400).json({ error: 'Categoria inválida: administrative ou clinical.' });
  const access = await patientFileAccess(req.user, req.params.id, category);
  if (access.error) return res.status(access.status).json({ error: access.error, code: 'PERMISSION_DENIED' });
  const upload = decodeUpload(req.body || {});
  if (upload.error) return res.status(400).json({ error: upload.error });
  const existingBytes = (await store.all('patient_files')).filter(f => f.patientId === req.params.id)
    .reduce((sum, f) => sum + (f.size || 0), 0);
  if (existingBytes + upload.size > 50 * 1024 * 1024) return res.status(413).json({ error: 'Limite de arquivos deste paciente atingido (50 MB).' });
  const file = await store.insert('patient_files', {
    id: uid('file'), patientId: req.params.id, category,
    filename: upload.filename, mimeType: upload.mimeType, size: upload.size,
    contentBase64: upload.contentBase64,
    description: cleanText((req.body || {}).description || '', 300),
    uploadedBy: req.user.id, uploadedByRole: userRoles(req.user).join('+'),
    createdAt: nowIso(),
  });
  await audit(req.user, 'patient_file_uploaded', `${file.id}:patient=${req.params.id}:category=${category}`);
  res.status(201).json({ file: patientFileSummary(file), message: 'Arquivo salvo com acesso restrito.' });
}));
app.get('/api/patient-files/:id/download', requireAuth(['administrador_geral', 'psicologo']), wrap(async (req, res) => {
  const file = await store.get('patient_files', req.params.id);
  if (!file || file.deletedAt) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  const access = await patientFileAccess(req.user, file.patientId, file.category);
  if (access.error) return res.status(access.status).json({ error: access.error, code: 'PERMISSION_DENIED' });
  await audit(req.user, 'patient_file_downloaded', `${file.id}:category=${file.category}`);
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(file.contentBase64, 'base64'));
}));
app.delete('/api/patient-files/:id', requireAuth(['administrador_geral', 'psicologo']), wrap(async (req, res) => {
  const file = await store.get('patient_files', req.params.id);
  if (!file) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  const access = await patientFileAccess(req.user, file.patientId, file.category);
  if (access.error) return res.status(access.status).json({ error: access.error, code: 'PERMISSION_DENIED' });
  if (file.category === 'clinical') {
    const reason = cleanText((req.body || {}).reason || '', 300);
    if (reason.length < 5) return res.status(400).json({ error: 'Informe o motivo para arquivar o arquivo clínico.' });
    await store.update('patient_files', file.id, { deletedAt: nowIso(), deletedBy: req.user.id, deletionReason: reason, contentBase64: '' });
    await audit(req.user, 'patient_clinical_file_archived', `${file.id}:patient=${file.patientId}`);
    return res.json({ ok: true, message: 'Arquivo clínico arquivado com motivo registrado.' });
  }
  await store.remove('patient_files', file.id);
  await audit(req.user, 'patient_file_deleted', `${file.id}:patient=${file.patientId}:category=${file.category}`);
  res.json({ ok: true, message: 'Arquivo excluído.' });
}));


/* Arquivos de funcionário: somente administrador geral/RH. */
function employeeFileSummary(file) {
  return { id: file.id, employeeId: file.employeeId, filename: file.filename, mimeType: file.mimeType,
    size: file.size, description: file.description || '', observations: file.observations || '',
    uploadedBy: file.uploadedBy, uploadedByName: file.uploadedByName || '', createdAt: file.createdAt };
}
async function loadEmployeeForHr(req, res) {
  const employee = await store.get('users', req.params.id);
  if (!employee || !hasAnyRole(employee, STAFF_ROLES)) { res.status(404).json({ error: 'Funcionário não encontrado.' }); return null; }
  if (!isAdministradorGeral(req.user) && hasRole(employee, 'administrador_geral')) {
    res.status(403).json({ error: 'RH não acessa arquivos do administrador geral.', code: 'PERMISSION_DENIED' }); return null;
  }
  return employee;
}
app.get('/api/admin/staff/:id/files', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const employee = await loadEmployeeForHr(req, res); if (!employee) return;
  const files = (await store.all('employee_files')).filter(f => f.employeeId === employee.id)
    .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).map(employeeFileSummary);
  res.json({ employee: { id: employee.id, name: employee.name }, files });
}));
app.post('/api/admin/staff/:id/files', requireAuth(['administrador_geral', 'rh']), rateLimit({ windowMs: 3600e3, max: 30, keyFn: (req) => `upload:${req.user.id}` }), wrap(async (req, res) => {
  const employee = await loadEmployeeForHr(req, res); if (!employee) return;
  const upload = decodeUpload(req.body || {});
  if (upload.error) return res.status(400).json({ error: upload.error });
  const existingBytes = (await store.all('employee_files')).filter(f => f.employeeId === employee.id)
    .reduce((sum, f) => sum + (f.size || 0), 0);
  if (existingBytes + upload.size > 50 * 1024 * 1024) return res.status(413).json({ error: 'Limite de arquivos deste funcionário atingido (50 MB).' });
  const file = await store.insert('employee_files', {
    id: uid('efile'), employeeId: employee.id, filename: upload.filename, mimeType: upload.mimeType,
    size: upload.size, contentBase64: upload.contentBase64,
    description: cleanText((req.body || {}).description || '', 300),
    observations: cleanText((req.body || {}).observations || (req.body || {}).notes || '', 500),
    uploadedBy: req.user.id, uploadedByName: req.user.name, createdAt: nowIso(),
  });
  await audit(req.user, 'employee_file_uploaded', `${file.id}:employee=${employee.id}`);
  res.status(201).json({ file: employeeFileSummary(file), message: 'Arquivo do funcionário salvo com acesso restrito.' });
}));
app.get('/api/employee-files/:id/download', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const file = await store.get('employee_files', req.params.id);
  if (!file) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  req.params.id = file.employeeId;
  const employee = await loadEmployeeForHr(req, res); if (!employee) return;
  await audit(req.user, 'employee_file_downloaded', file.id);
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(file.contentBase64, 'base64'));
}));
app.delete('/api/employee-files/:id', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const file = await store.get('employee_files', req.params.id);
  if (!file) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  req.params.id = file.employeeId;
  const employee = await loadEmployeeForHr(req, res); if (!employee) return;
  await store.remove('employee_files', file.id);
  await audit(req.user, 'employee_file_deleted', file.id);
  res.json({ ok: true, message: 'Arquivo do funcionário excluído.' });
}));

/* ---------- Psicóloga ---------- */
app.get('/api/psychologist/overview', requireAuth(['psicologo']), wrap(async (req, res) => {
  const [appointments, notes, users, payments, scheduleRequests] = await Promise.all([
    store.all('appointments'), store.all('clinical_notes'), store.all('users'), store.all('payments'),
    store.all('schedule_change_requests'),
  ]);
  const usersById = new Map(users.map(u => [u.id, u]));
  const ownAppointments = appointments
    .filter(a => a.psychologistId === req.user.id && ['confirmed', 'held', 'completed', 'no_show'].includes(a.status))
    .sort((a, b) => a.slot.localeCompare(b.slot));
  // Busca/filtros/paginação da agenda (lista prática em escala).
  const q = cleanText(req.query.q || '', 120);
  const statusFilter = cleanText(req.query.status || '', 30);
  const dateFilter = parseDateKey(req.query.date) ? req.query.date : '';
  const range = cleanText(req.query.range || '', 20); // today|tomorrow|week|upcoming|past|all
  const todayKey = clinicDayKey(new Date());
  const tomorrowKey = addDaysToKey(todayKey, 1);
  const weekEndKey = addDaysToKey(todayKey, 7);
  const nowMs = Date.now();
  let filtered = ownAppointments;
  if (range === 'today') filtered = filtered.filter(a => clinicDayKey(a.slot) === todayKey);
  else if (range === 'tomorrow') filtered = filtered.filter(a => clinicDayKey(a.slot) === tomorrowKey);
  else if (range === 'week') filtered = filtered.filter(a => { const k = clinicDayKey(a.slot); return k >= todayKey && k <= weekEndKey; });
  else if (range === 'upcoming') filtered = filtered.filter(a => new Date(a.slot).getTime() >= nowMs - 3600e3);
  else if (range === 'past') filtered = filtered.filter(a => new Date(a.slot).getTime() < nowMs - 3600e3).sort((a, b) => b.slot.localeCompare(a.slot));
  if (dateFilter) filtered = filtered.filter(a => clinicDayKey(a.slot) === dateFilter);
  if (statusFilter) filtered = filtered.filter(a => a.status === statusFilter);
  if (q) filtered = filtered.filter(a => matchesQuery(q, [a.clientName, a.service, a.clientEmail, a.clientPhone]));
  const paging = parsePagination(req.query, '', 20);
  const paginated = paging.has || hasListParams(req.query, ['q', 'status', 'date', 'range']);
  const pageResult = paginated ? paginateList(filtered, paging)
    : { items: filtered, pagination: { total: filtered.length, page: 1, limit: filtered.length, totalPages: 1, hasNext: false, hasPrev: false } };
  const upcomingAll = ownAppointments.filter(a => new Date(a.slot).getTime() >= nowMs - 3600e3);
  const ownNotes = notes.filter(n => n.psychologistId === req.user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const notesPaging = parsePagination(req.query, 'notes', 20);
  const notesResult = (notesPaging.has || paginated) ? paginateList(ownNotes, notesPaging)
    : { items: ownNotes, pagination: { total: ownNotes.length, page: 1, limit: ownNotes.length, totalPages: 1, hasNext: false, hasPrev: false } };
  res.json({
    appointments: pageResult.items.map(a => teamAppointmentSummary(a, req.user)),
    pagination: pageResult.pagination,
    total: pageResult.pagination.total,
    summary: {
      today: ownAppointments.filter(a => clinicDayKey(a.slot) === todayKey).length,
      tomorrow: ownAppointments.filter(a => clinicDayKey(a.slot) === tomorrowKey).length,
      week: ownAppointments.filter(a => { const k = clinicDayKey(a.slot); return k >= todayKey && k <= weekEndKey; }).length,
      upcoming: upcomingAll.length,
      past: ownAppointments.length - upcomingAll.length,
      withoutLink: upcomingAll.filter(a => ['confirmed', 'held'].includes(a.status) && !a.sessionLink).length,
      nextAppointment: (() => { const n = upcomingAll.find(a => ['confirmed', 'held'].includes(a.status)) || upcomingAll[0] || null; return n ? teamAppointmentSummary(n, req.user) : null; })(),
      notes: ownNotes.length,
    },
    // Contagem de consultas por dia do mês pedido (calendário da agenda).
    dayCounts: (() => {
      const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
      if (!m) return {};
      const counts = {};
      for (const a of ownAppointments) {
        const k = clinicDayKey(a.slot);
        if (k.startsWith(`${m[1]}-${m[2]}-`)) counts[k] = (counts[k] || 0) + 1;
      }
      return counts;
    })(),
    // Agenda manual da própria psicóloga + pacientes manuais da carteira dela.
    // Com paginação ativa, estas listas auxiliares não são necessárias na
    // tela da agenda (pacientes manuais têm endpoint próprio paginado).
    manualAppointments: paginated ? [] : ownAppointments.filter(a => a.manual)
      .map(a => teamAppointmentSummary(a, req.user)),
    manualPatients: paginated ? [] : users.filter(isManualPatient)
      .filter(p => canAccessManualPatient(req.user, p, appointments))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(p => manualPatientSummary(p, appointments, payments, req.user)),
    notes: notesResult.items.map(n => {
      const na = appointments.find(a => a.id === n.appointmentId);
      return { ...n, clientName: na ? (na.clientName || '') : '', service: na ? (na.service || '') : '', slot: na ? na.slot : null };
    }),
    notesPagination: notesResult.pagination,
    notifications: await notificationsForUser(req.user.id),
    scheduleChangeRequests: scheduleRequests
      .filter(r => r.psychologistId === req.user.id)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 50)
      .map(r => scheduleChangeRequestSummary(r, appointments, users)),
  });
}));
app.post('/api/psychologist/appointments/:id', requireAuth(['psicologo']), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.psychologistId !== req.user.id) return res.status(403).json({ error: 'Esta consulta não está atribuída a você.' });
  const { sessionLink, attendance } = req.body || {};
  const patch = {};
  if (attendance !== undefined && !['completed', 'no_show'].includes(attendance)) {
    return res.status(400).json({ error: 'Presença aceita: completed ou no_show.' });
  }
  if (['completed', 'no_show'].includes(attendance) && appt.status !== 'confirmed') {
    return res.status(409).json({ error: 'Presença/falta só em consulta reservada/confirmada; consulta encerrada não é reaberta por aqui.' });
  }
  if (typeof sessionLink === 'string' && sessionLink.trim()
      && (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date())) {
    return res.status(409).json({ error: 'Link da sessão só em consulta ativa futura.' });
  }
  if (typeof sessionLink === 'string') {
    const link = sessionLink.trim();
    if (link && !/^https:\/\/[^\s]+$/i.test(link)) return res.status(400).json({ error: 'O link da sessão deve ser um endereço https:// válido.' });
    patch.sessionLink = link.slice(0, 500);
  }
  if (['completed', 'no_show'].includes(attendance)) {
    if (new Date(appt.slot) > new Date()) return res.status(400).json({ error: 'Presença/falta só pode ser registrada a partir do horário da consulta.' });
    patch.status = attendance;
    patch.attendanceRecordedAt = nowIso(); patch.attendanceRecordedBy = req.user.id; patch.attendancePreviousStatus = appt.status;
  }
  const updated = await store.update('appointments', appt.id, patch);
  await audit(req.user, 'psychologist_appointment_update', appt.id);
  if (patch.sessionLink && patch.sessionLink !== appt.sessionLink) {
    const client = await store.get('users', appt.clientId).catch(() => null);
    if (client && client.email) {
      await sendTemplateEmail(client.email, 'Link da sua sessão — PSI Social', 'Link da sessão online', [
        `Olá, ${client.name.split(' ')[0]}.`,
        ...appointmentLines(updated),
        `Link da sessão: ${patch.sessionLink}`,
        'Entre em ambiente reservado, com boa conexão, alguns minutos antes do horário.',
      ], 'session_link', appt.id);
    }
  }
  res.json({ appointment: teamAppointmentSummary(updated, req.user) });
}));

app.post('/api/psychologist/appointments/:id/decision', requireAuth(['psicologo']), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.psychologistId !== req.user.id) return res.status(403).json({ error: 'Esta consulta não está atribuída a você.', code: 'PERMISSION_DENIED' });
  if (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date()) {
    return res.status(409).json({ error: 'Somente consulta futura reservada/confirmada pode ser aceita ou recusada.' });
  }
  const raw = cleanText((req.body || {}).decision || '', 20).toLowerCase();
  const decision = ['accept','accepted','aceitar','aceito'].includes(raw) ? 'accepted'
    : ['reject','rejected','recusar','rejeitar','rejeitado'].includes(raw) ? 'rejected' : '';
  if (!decision) return res.status(400).json({ error: 'Informe decision=accept ou decision=reject.' });
  const current = appt.psychologistDecision || 'pending';
  if (current === decision) return res.json({ appointment: teamAppointmentSummary(appt, req.user), idempotent: true, message: decision === 'accepted' ? 'Consulta já estava aceita.' : 'Consulta já estava recusada.' });
  if (current !== 'pending') return res.status(409).json({ error: 'Esta consulta já foi processada pela psicóloga/o.' });
  const updated = await store.update('appointments', appt.id, {
    psychologistDecision: decision, psychologistDecisionAt: nowIso(), psychologistDecisionBy: req.user.id,
    psychologistDecisionNote: cleanText((req.body || {}).note || '', 500),
    needsReassignment: decision === 'rejected',
    sessionLink: decision === 'rejected' ? '' : (appt.sessionLink || ''),
  });
  await audit(req.user, decision === 'accepted' ? 'psychologist_appointment_accepted' : 'psychologist_appointment_rejected', appt.id);
  await createInternalNotifications({
    roles: ['administrador_geral', 'administrativo', 'recepcao'], excludeUserId: req.user.id,
    type: decision === 'accepted' ? 'agendamento_aceito' : 'agendamento_rejeitado',
    title: decision === 'accepted' ? 'Agendamento aceito (psicóloga/o confirmou que viu)' : 'Agendamento recusado — reatribuir',
    body: `${appt.clientName} · ${appt.service} · ${fmtDateTimeBr(appt.slot)}${decision === 'rejected' ? '. Recepção deve cancelar ou reatribuir; horário continua bloqueado até a providência.' : ''}`,
    tab: 'appointments', relatedId: appt.id, sender: req.user,
  });
  res.json({ appointment: teamAppointmentSummary(updated, req.user), message: decision === 'accepted' ? 'Agendamento aceito.' : 'Agendamento recusado. A recepção foi notificada para cancelar ou reatribuir.' });
}));
app.post('/api/psychologist/notes', requireAuth(['psicologo']), wrap(async (req, res) => {
  const { appointmentId, text } = req.body || {};
  const cleanNote = String(text || '').trim();
  if (!appointmentId || cleanNote.length < 2) return res.status(400).json({ error: 'Informe a consulta e o texto da anotação.' });
  const appt = await store.get('appointments', appointmentId);
  if (!appt || appt.psychologistId !== req.user.id) return res.status(403).json({ error: 'Anotação permitida somente em consulta atribuída a você.' });
  if (!['confirmed','completed','no_show'].includes(appt.status) || new Date(appt.slot) > new Date()) {
    return res.status(409).json({ error: 'Anotação de sessão só em consulta confirmada a partir do horário, realizada ou com falta registrada.' });
  }
  const note = await store.insert('clinical_notes', {
    id: uid('note'), appointmentId, patientId: appt.clientId, psychologistId: req.user.id,
    type: 'session', text: cleanNote.slice(0, 10000), createdAt: nowIso(),
  });
  await audit(req.user, 'clinical_note_created', appointmentId); // sem conteúdo no log
  res.status(201).json({ note });
}));

/* Solicitação de alteração de horário pela psicóloga: ela não remarca
   direto por este fluxo; recepção/administrativo/administrador geral
   aprovam ou recusam. Quem solicitou não decide a própria solicitação,
   mesmo se também tiver perfil de recepção/administrativo. */
function scheduleChangeRequestSummary(request, appointments = [], users = []) {
  const appt = appointments.find(a => a.id === request.appointmentId) || null;
  const psych = users.find(u => u.id === request.psychologistId) || null;
  return {
    id: request.id, appointmentId: request.appointmentId,
    psychologistId: request.psychologistId,
    psychologistName: psych ? psych.name : (request.psychologistName || ''),
    clientId: appt ? appt.clientId : request.clientId || null,
    clientName: appt ? appt.clientName : request.clientName || '',
    service: appt ? appt.service : request.service || '',
    currentSlot: request.currentSlot, requestedSlot: request.requestedSlot,
    reason: request.reason || '', status: request.status,
    decisionNote: request.decisionNote || '',
    decidedBy: request.decidedBy || null, decidedByRole: request.decidedByRole || null,
    decidedAt: request.decidedAt || null,
    patientContactStatus: request.patientContactStatus || (request.status === 'approved' ? 'pending' : null),
    patientContactBy: request.patientContactBy || null,
    patientContactAt: request.patientContactAt || null,
    patientContactNote: request.patientContactNote || '',
    createdAt: request.createdAt, updatedAt: request.updatedAt || null,
  };
}
app.post('/api/psychologist/schedule-change-requests', requireAuth(['psicologo']), wrap(async (req, res) => {
  await expireHolds();
  const body = req.body || {};
  const appointmentId = cleanText(body.appointmentId || '', 80);
  const appt = appointmentId ? await store.get('appointments', appointmentId) : null;
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (appt.psychologistId !== req.user.id) {
    return res.status(403).json({ error: 'Você só solicita alteração de consultas atribuídas a você.', code: 'PERMISSION_DENIED' });
  }
  if (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date()) {
    return res.status(400).json({ error: 'Somente consulta futura reservada/confirmada pode ter alteração solicitada.' });
  }
  if (appt.psychologistDecision !== 'accepted') {
    return res.status(409).json({ error: 'Aceite o agendamento antes de solicitar reagendamento. Se não puder atender, recuse para a recepção reatribuir.', code: 'APPOINTMENT_NOT_ACCEPTED' });
  }
  const requestedSlot = new Date(body.requestedSlot || body.slot || '');
  if (isNaN(requestedSlot) || requestedSlot <= new Date()) {
    return res.status(400).json({ error: 'Informe um novo horário futuro válido.' });
  }
  if (requestedSlot.toISOString() === new Date(appt.slot).toISOString()) {
    return res.status(400).json({ error: 'O novo horário deve ser diferente do atual.' });
  }
  if (isClinicClosedSlot(requestedSlot)) {
    return res.status(409).json({ error: 'A clínica está fechada neste dia. Escolha outra data.', code: 'CLINIC_CLOSED_DATE' });
  }
  if (!(await isSlotAvailable(requestedSlot, appt.psychologistId, appt.id))) {
    return res.status(409).json({ error: 'Este horário não está disponível na sua agenda. Escolha outro.' });
  }
  const patientOverlapReq = (await store.all('appointments')).some(a => a.id !== appt.id
    && a.clientId === appt.clientId
    && (a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > new Date()))
    && Math.abs(new Date(a.slot).getTime() - requestedSlot.getTime()) < 50*60e3);
  if (patientOverlapReq) {
    return res.status(409).json({ error: 'Este paciente já tem outra consulta neste horário. Escolha outro.' });
  }
  const existing = (await store.all('schedule_change_requests'))
    .find(r => r.appointmentId === appt.id && r.status === 'pending');
  if (existing) {
    return res.status(409).json({ error: 'Já existe uma solicitação pendente para esta consulta.', code: 'SCHEDULE_REQUEST_PENDING', requestId: existing.id });
  }
  const request = await store.insert('schedule_change_requests', {
    id: uid('scr'), appointmentId: appt.id, psychologistId: req.user.id,
    psychologistName: req.user.name, clientId: appt.clientId, clientName: appt.clientName,
    service: appt.service, currentSlot: appt.slot, requestedSlot: requestedSlot.toISOString(),
    reason: cleanText(body.reason || '', 500), status: 'pending',
    createdAt: nowIso(), decidedBy: null, decidedByRole: null, decidedAt: null, decisionNote: '', patientContactStatus: null, patientContactBy: null, patientContactAt: null, patientContactNote: '',
  });
  await audit(req.user, 'schedule_change_requested', `${request.id}:appointment=${appt.id}`);
  await createInternalNotifications({
    roles: ['administrador_geral', 'administrativo', 'recepcao'], excludeUserId: req.user.id,
    type: 'reagendamento_solicitado', title: 'Solicitação de reagendamento',
    body: `${req.user.name} solicitou remarcar ${appt.clientName}: ${fmtDateTimeBr(appt.slot)} → ${fmtDateTimeBr(request.requestedSlot)}.${request.reason ? ' Motivo: ' + request.reason : ''} Só vale após autorização da recepção.`,
    tab: 'overview', relatedId: request.id,
  });
  await notifyAdmin('Solicitação de alteração de horário — PSI Social', 'Alteração de horário aguardando aprovação', [
    `Psicóloga/o: ${req.user.name}.`,
    `Paciente: ${appt.clientName}.`,
    `Horário atual: ${fmtDateTimeBr(appt.slot)}.`,
    `Horário solicitado: ${fmtDateTimeBr(request.requestedSlot)}.`,
    request.reason ? `Motivo administrativo: ${request.reason}` : '',
    'Aprove ou recuse no painel (recepção, administrativo ou administrador geral).',
  ], 'admin_schedule_change_request', request.id);
  const [appointments, users] = await Promise.all([store.all('appointments'), store.all('users')]);
  res.status(201).json({
    request: scheduleChangeRequestSummary(request, appointments, users),
    message: 'Solicitação enviada. A consulta continua no horário atual até a aprovação.',
  });
}));
app.get('/api/schedule-change-requests', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const [requests, appointments, users] = await Promise.all([
    store.all('schedule_change_requests'), store.all('appointments'), store.all('users'),
  ]);
  const status = cleanText(req.query.status || '', 30);
  let list = [...requests].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  // Psicóloga (mesmo multi-perfil) só lista as próprias neste endpoint;
  // aprovadores sem perfil psicóloga veem a fila da clínica.
  if (hasRole(req.user, 'psicologo') && !hasAnyRole(req.user, ['administrador_geral', 'administrativo', 'recepcao'])) {
    list = list.filter(r => r.psychologistId === req.user.id);
  }
  if (status) list = list.filter(r => r.status === status);
  res.json({ requests: list.slice(0, 100).map(r => scheduleChangeRequestSummary(r, appointments, users)) });
}));
app.post('/api/schedule-change-requests/:id/decision', requireAuth(['administrador_geral', 'administrativo', 'recepcao']), wrap(async (req, res) => {
  await expireHolds();
  const request = await store.get('schedule_change_requests', req.params.id);
  if (!request) return res.status(404).json({ error: 'Solicitação não encontrada.' });
  if (request.status !== 'pending') {
    return res.status(409).json({ error: 'Esta solicitação já foi decidida.', code: 'SCHEDULE_REQUEST_DECIDED' });
  }
  if (request.psychologistId === req.user.id) {
    return res.status(403).json({ error: 'Quem solicitou não pode aprovar/recusar a própria solicitação.', code: 'PERMISSION_DENIED' });
  }
  const decision = cleanText((req.body || {}).decision || '', 20).toLowerCase();
  if (!['approve', 'approved', 'aprovar', 'reject', 'rejected', 'recusar'].includes(decision)) {
    return res.status(400).json({ error: 'Informe decision=approve ou decision=reject.' });
  }
  const approved = ['approve', 'approved', 'aprovar'].includes(decision);
  const note = cleanText((req.body || {}).note || '', 500);
  const appt = await store.get('appointments', request.appointmentId);
  if (!appt) return res.status(404).json({ error: 'Consulta da solicitação não encontrada.' });
  let updatedAppt = appt;
  if (approved) {
    if (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date()) {
      return res.status(409).json({ error: 'A consulta não está mais futura/reservada; solicitação não pode ser aprovada.' });
    }
    if (new Date(appt.slot).toISOString() !== new Date(request.currentSlot).toISOString()
        || appt.psychologistId !== request.psychologistId) {
      return res.status(409).json({ error: 'Solicitação obsoleta: a consulta já foi remarcada ou transferida depois do pedido. Recuse e peça nova solicitação se ainda precisar.', code: 'SCHEDULE_REQUEST_STALE' });
    }
    const patientOverlap = (await store.all('appointments')).some(a => a.id !== appt.id
      && a.clientId === appt.clientId
      && (a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > new Date()))
      && Math.abs(new Date(a.slot).getTime() - new Date(request.requestedSlot).getTime()) < 50*60e3);
    if (patientOverlap) {
      return res.status(409).json({ error: 'O paciente já tem outra consulta no horário solicitado. Recuse ou peça nova solicitação.' });
    }
    const requestedSlot = new Date(request.requestedSlot);
    if (isClinicClosedSlot(requestedSlot) || !(await isSlotAvailable(requestedSlot, appt.psychologistId, appt.id))) {
      return res.status(409).json({ error: 'O horário solicitado não está mais disponível. Recuse ou peça nova solicitação.' });
    }
    const oldSlot = appt.slot;
    updatedAppt = await store.update('appointments', appt.id, {
      slot: requestedSlot.toISOString(), sessionLink: '',
      rescheduledAt: nowIso(), previousSlot: oldSlot,
      rescheduleCount: (appt.rescheduleCount || 0) + 1,
      rescheduleHistory: [...(appt.rescheduleHistory || []), {
        from: oldSlot, to: requestedSlot.toISOString(), at: nowIso(),
        by: req.user.id, scheduleChangeRequestId: request.id,
      }],
      holdExpiresAt: appt.status === 'held' ? paymentWaitExpiresAt() : appt.holdExpiresAt,
    });
  }
  const updatedRequest = await store.update('schedule_change_requests', request.id, {
    status: approved ? 'approved' : 'rejected',
    patientContactStatus: approved ? 'pending' : null,
    decisionNote: note, decidedBy: req.user.id,
    decidedByRole: userRoles(req.user).join('+'), decidedAt: nowIso(),
  });
  await audit(req.user, approved ? 'schedule_change_approved' : 'schedule_change_rejected',
    `${request.id}:appointment=${appt.id}`);
  await createInternalNotifications({
    userIds: [request.psychologistId], excludeUserId: req.user.id,
    type: approved ? 'reagendamento_aceito' : 'reagendamento_rejeitado',
    title: approved ? 'Alteração de horário aprovada' : 'Alteração de horário recusada',
    body: `${appt.clientName}: ${fmtDateTimeBr(request.currentSlot)} → ${fmtDateTimeBr(request.requestedSlot)}.${note ? ' ' + note : ''}`,
    tab: 'psychAgenda', relatedId: request.id,
  });
  const [client, psych] = await Promise.all([
    store.get('users', appt.clientId).catch(() => null),
    store.get('users', request.psychologistId).catch(() => null),
  ]);
  if (approved && client && client.email) {
    await sendTemplateEmail(client.email, 'Consulta remarcada — PSI Social', 'Remarcação confirmada', [
      `Olá, ${client.name.split(' ')[0]}.`,
      `Horário anterior: ${fmtDateTimeBr(request.currentSlot)}.`,
      ...appointmentLines(updatedAppt, ['Novo horário registrado. O link da sessão será enviado entre 24h e 2h antes.']),
    ], 'appointment_rescheduled', appt.id);
  }
  if (psych && isEmail(psych.email) && !String(psych.email).endsWith('@psisocial.local')) {
    await sendTemplateEmail(psych.email,
      approved ? 'Alteração de horário aprovada — PSI Social' : 'Alteração de horário recusada — PSI Social',
      approved ? 'Solicitação aprovada' : 'Solicitação recusada',
      [
        `Olá, ${psych.name.split(' ')[0]}.`,
        `Paciente: ${appt.clientName}.`,
        `Horário atual: ${fmtDateTimeBr(appt.slot)}.`,
        `Horário solicitado: ${fmtDateTimeBr(request.requestedSlot)}.`,
        approved ? 'A consulta foi remarcada e o paciente foi avisado por e-mail.' : 'A consulta permanece no horário atual.',
        note ? `Observação administrativa: ${note}` : '',
      ], approved ? 'schedule_change_approved' : 'schedule_change_rejected', request.id);
  }
  const [appointments, users] = await Promise.all([store.all('appointments'), store.all('users')]);
  res.json({
    request: scheduleChangeRequestSummary(updatedRequest, appointments, users),
    appointment: teamAppointmentSummary(updatedAppt, req.user),
    message: approved ? 'Alteração aprovada e consulta remarcada.' : 'Solicitação recusada; consulta mantida.',
  });
}));


/* Recepção registra contato com o paciente após autorizar reagendamento. */
app.post('/api/schedule-change-requests/:id/patient-contact', requireAuth(['administrador_geral', 'administrativo', 'recepcao']), wrap(async (req, res) => {
  const request = await store.get('schedule_change_requests', req.params.id);
  if (!request) return res.status(404).json({ error: 'Solicitação não encontrada.' });
  if (request.status !== 'approved') return res.status(409).json({ error: 'Contato com paciente só após a recepção autorizar o reagendamento.' });
  const raw = cleanText((req.body || {}).status || '', 20).toLowerCase();
  const status = ['done','feito','contatado'].includes(raw) ? 'done' : ['pending','pendente'].includes(raw) ? 'pending' : '';
  if (!status) return res.status(400).json({ error: 'Informe status=done ou status=pending.' });
  const updated = await store.update('schedule_change_requests', request.id, {
    patientContactStatus: status,
    patientContactBy: status === 'done' ? req.user.id : (request.patientContactBy || null),
    patientContactAt: status === 'done' ? nowIso() : (request.patientContactAt || null),
    patientContactNote: cleanText((req.body || {}).note || request.patientContactNote || '', 500),
  });
  await audit(req.user, status === 'done' ? 'schedule_patient_contact_done' : 'schedule_patient_contact_pending', request.id);
  const [appointments, users] = await Promise.all([store.all('appointments'), store.all('users')]);
  res.json({ request: scheduleChangeRequestSummary(updated, appointments, users),
    message: status === 'done' ? 'Contato com o paciente registrado como feito.' : 'Contato com o paciente marcado como pendente.' });
}));

/* ---------- Pacientes manuais (sem login/senha) ----------
   Paciente manual é um registro de cliente sem senha (status 'manual',
   manual=true): não faz login, não recebe convite e só ganha acesso se
   depois se cadastrar com o mesmo e-mail (vínculo no /api/auth/register,
   preservando consultas/pagamentos). Observações são administrativas
   (adminNotes), nunca anotações clínicas — prontuário continua só da
   psicóloga atribuída e admin/financeiro nunca o recebem.
   Permissões: administrador geral e recepção cadastram/agendam/marcam pago;
   psicóloga somente pacientes dela e na própria agenda; administrativo lê
   agenda/pacientes e gera link de pagamento, sem cadastrar/agendar/marcar pago. */
function isManualPatient(user) {
  return Boolean(user && hasRole(user, 'cliente')
    && (user.manual === true || user.manualOrigin === true || user.status === 'manual'));
}
function manualPatientStatus(patient) {
  if (!patient) return null;
  if (patient.status === 'archived') return 'archived';
  if (patient.passwordHash) return 'linked';
  return 'active';
}
/* Clientes unificados: site e manual são o mesmo cadastro (usuário com
   papel cliente). Origem é só um selo discreto; manual vinculado que
   depois criou login continua um cliente só, sem duplicar na lista. */
const clientOrigin = (user) => (user && (user.manualOrigin === true || user.manual === true || user.status === 'manual'
  || (user.status === 'archived' && !user.passwordHash))) ? 'manual' : 'site';
const clientArchived = (user) => Boolean(user && user.status === 'archived' && !user.passwordHash);
function clientUnifiedStatus(user) {
  if (clientArchived(user)) return 'archived';
  if (user && (user.active === false || user.status === 'inactive')) return 'inactive';
  if (user && user.passwordHash && clientOrigin(user) === 'manual') return 'linked';
  return 'active';
}
/* Deduplicação visual de registros vinculados (mesmo e-mail ou CPF):
   agrupa sem apagar registros; o principal é quem tem login, depois
   ativo, depois mais consultas. Agenda/financeiro dos demais somam. */
function groupDuplicateClients(users) {
  const groups = []; const byKey = new Map();
  for (const u of users) {
    const email = String(u.email || '').trim().toLowerCase();
    const cpf = cpfDigits(u.cpf);
    const keys = [email && `e:${email}`, cpf.length === 11 && `c:${cpf}`].filter(Boolean);
    let group = keys.map(k => byKey.get(k)).find(Boolean);
    if (!group) { group = []; groups.push(group); }
    group.push(u);
    for (const k of keys) byKey.set(k, group);
  }
  return groups;
}
const duplicateClientIds = (users, user) => {
  const group = groupDuplicateClients(users).find(g => g.some(u => u.id === user.id)) || [user];
  return group.map(u => u.id);
};
function canAccessClientRecord(actor, patient, appointments = []) {
  if (!actor || !patient) return false;
  if (hasAnyRole(actor, ['administrador_geral', 'recepcao'])) return true;
  if (!hasRole(actor, 'psicologo')) return false;
  return patient.createdBy === actor.id
    || patient.assignedPsychologistId === actor.id
    || appointments.some(a => a.clientId === patient.id && a.psychologistId === actor.id);
}
/* Multi-perfil: recepção+psicóloga enxerga pacientes como recepção
   (administrativo), mas prontuário continua só das consultas atribuídas. */
const isPsychologistOnly = (u) => hasRole(u, 'psicologo')
  && !hasAnyRole(u, ['administrador_geral', 'administrativo', 'recepcao']);
const isPsychologistWithoutReception = (u) => hasRole(u, 'psicologo')
  && !hasAnyRole(u, ['administrador_geral', 'recepcao']);
function canAccessManualPatient(actor, patient, appointments = []) {
  if (!actor || !patient) return false;
  if (hasAnyRole(actor, ['administrador_geral', 'administrativo', 'recepcao'])) return true;
  if (!hasRole(actor, 'psicologo')) return false;
  return patient.createdBy === actor.id
    || patient.assignedPsychologistId === actor.id
    || appointments.some(a => a.clientId === patient.id && a.psychologistId === actor.id);
}
function manualPatientSummary(patient, appointments = [], payments = [], actor = null, opts = {}) {
  const own = appointments.filter(a => a.clientId === patient.id);
  // Psicóloga sem recepção/admin: valores só das consultas dela.
  const psychScoped = Boolean(actor && isPsychologistOnly(actor));
  const scopedApptIds = psychScoped
    ? new Set(own.filter(a => a.psychologistId === actor.id).map(a => a.id)) : null;
  const visiblePayments = psychScoped
    ? payments.filter(pay => pay.appointmentId && scopedApptIds.has(pay.appointmentId)) : payments;
  const now = new Date();
  const upcoming = own.filter(a => ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > now)
    .sort((a, b) => a.slot.localeCompare(b.slot));
  // Lista telefônica: só nome/CPF mascarado/telefone/e-mail (+ metadados
  // operacionais). CPF completo, nascimento, endereço e observações só no
  // detalhe, e só para admin/psicóloga com acesso ao paciente.
  const ownPatient = Boolean(actor && (patient.createdBy === actor.id
    || patient.assignedPsychologistId === actor.id
    || own.some(a => a.psychologistId === actor.id)));
  const detail = Boolean(opts.detail) && actor
    && (hasRole(actor, 'administrador_geral') || (hasRole(actor, 'psicologo') && ownPatient));
  return {
    id: patient.id, name: patient.name, email: patient.email || '', phone: patient.phone || '',
    ...(detail ? {
      cpf: formatCpf(patient.cpf), birthDate: patient.birthDate || '', age: ageFromBirthDate(patient.birthDate),
      address: patient.address || formatAddressParts(patient.addressParts || {}),
      addressParts: patient.addressParts || {},
      adminNotes: patient.adminNotes || patient.notesAdmin || '',
      observations: patient.adminNotes || patient.notesAdmin || '',
    } : {}),
    active: patient.active !== false && manualPatientStatus(patient) !== 'archived',
    age: detail ? ageFromBirthDate(patient.birthDate) : null,
    stats: {
      totalAppointments: own.length,
      completed: own.filter(a=>a.status==='completed').length,
      noShows: own.filter(a=>a.status==='no_show').length,
      cancelled: own.filter(a=>a.status==='cancelled').length,
      upcoming: upcoming.length,
      totalPaid: roundMoney(visiblePayments.filter(pay => pay.userId === patient.id && pay.status === 'paid' && !isTestPayment(pay)).reduce((sum,pay)=>sum+pay.amount,0)),
      pendingAmount: roundMoney(own.filter(a => ['confirmed','held'].includes(a.status)).reduce((sum,a)=>sum+(a.remainingDue||0),0)),
      lastAppointmentAt: own.length ? [...own].sort((a,b)=>String(b.slot).localeCompare(String(a.slot)))[0].slot : null,
    },
    manual: true, origin: 'manual', hasLogin: Boolean(patient.passwordHash),
    linked: Boolean(patient.passwordHash), linkedAt: patient.linkedAt || null,
    patientStatus: manualPatientStatus(patient),
    status: manualPatientStatus(patient) === 'archived' ? 'archived' : 'manual',
    archived: manualPatientStatus(patient) === 'archived',
    archivedAt: patient.archivedAt || null,
    assignedPsychologistId: patient.assignedPsychologistId || null,
    assignedPsychologistName: patient.assignedPsychologistName || '',
    createdBy: patient.createdBy || null, createdByRole: patient.createdByRole || null,
    createdAt: patient.createdAt, updatedAt: patient.updatedAt || null,
    appointmentsCount: own.length, upcomingCount: upcoming.length,
    nextAppointmentAt: upcoming[0] ? upcoming[0].slot : null,
    totalPaid: roundMoney(visiblePayments.filter(p => p.userId === patient.id && p.status === 'paid' && !isTestPayment(p)).reduce((s, p) => s + p.amount, 0)),
    pendingAmount: roundMoney(own.filter(a => a.manual && ['confirmed', 'held'].includes(a.status)).reduce((s, a) => s + (a.remainingDue || 0), 0)),
  };
}
function manualPaymentSummary(payment) {
  if (!payment) return null;
  return {
    id: payment.id, amount: roundMoney(payment.amount), status: payment.status,
    description: payment.description || '', paidAt: payment.paidAt || null,
    source: payment.source || null, method: payment.method || payment.paymentMethod || null,
    mpPaymentId: payment.mpPaymentId || null,
    initPoint: payment.status === 'pending' && hasCurrentMpCheckout(payment) ? payment.initPoint : null,
    preferenceId: hasCurrentMpCheckout(payment) ? (payment.preferenceId || null) : null, createdAt: payment.createdAt,
  };
}
function manualAppointmentSummary(appt, patient = null, payments = [], actor = null) {
  const linkedPayments = payments.filter(p => p.appointmentId === appt.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const pendingPayment = linkedPayments.filter(p => p.status === 'pending')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  const isFinance = Boolean(actor && hasRole(actor, 'administrativo') && !hasAnyRole(actor, ['administrador_geral', 'recepcao']) && !(hasRole(actor, 'psicologo') && appt.psychologistId === actor.id));
  return {
    id: appt.id, manual: true,
    patientId: appt.clientId, clientId: appt.clientId,
    patient: patient ? {
      id: patient.id, name: patient.name, email: patient.email || '', phone: patient.phone || '',
      hasLogin: Boolean(patient.passwordHash), patientStatus: manualPatientStatus(patient),
    } : { id: appt.clientId, name: appt.clientName || '', email: appt.clientEmail || '', phone: appt.clientPhone || '' },
    clientName: appt.clientName || (patient && patient.name) || '',
    clientEmail: appt.clientEmail || (patient && patient.email) || '',
    clientPhone: appt.clientPhone || (patient && patient.phone) || '',
    psychologistId: appt.psychologistId || null,
    psychologistName: appt.psychologistName || '', psychologistCrp: appt.psychologistCrp || '',
    service: appt.service, slot: appt.slot, status: appt.status,
    psychologistDecision: appt.psychologistDecision || 'pending', psychologistDecisionAt: appt.psychologistDecisionAt || null,
    needsReassignment: Boolean(appt.needsReassignment), paidOnSpot: Boolean(appt.paidOnSpot), observations: isFinance ? '' : (appt.observations || appt.adminNotes || ''),
    price: roundMoney(appt.price || 0), customPrice: appt.customPrice !== false,
    paidAmount: roundMoney(appt.paidAmount || 0), remainingDue: roundMoney(appt.remainingDue || 0),
    paymentStatus: appt.paymentStatus || (appt.remainingDue > 0 ? 'pending' : 'paid'),
    paymentMethod: appt.paymentMethod || null, paidAt: appt.paidAt || null,
    manualPayment: appt.manualPayment ? {
      amount: roundMoney(appt.manualPayment.amount || 0), date: appt.manualPayment.date || null,
      method: appt.manualPayment.method || null, paymentId: appt.manualPayment.paymentId || null,
    } : null,
    // Histórico filtrado: só fato administrativo, nunca a nota livre.
    paymentHistory: (Array.isArray(appt.paymentHistory) ? appt.paymentHistory : []).map(h => ({
      action: h.action || null, amount: roundMoney(h.amount || 0), date: h.date || null,
      method: h.method || null, at: h.at || null, actorRole: h.actorRole || null,
      paymentId: h.paymentId || null, previousPaymentStatus: h.previousPaymentStatus || null,
      undoneAt: h.undoneAt || null,
    })),
    ...(isFinance ? {} : { sessionLink: appt.sessionLink || '', adminNotes: appt.adminNotes || '' }),
    refundAmount: roundMoney(appt.refundAmount || 0),
    refundStatus: appt.refundStatus || null,
    payments: linkedPayments.map(manualPaymentSummary),
    paymentLink: pendingPayment && hasCurrentMpCheckout(pendingPayment) ? pendingPayment.initPoint : null,
    pendingPaymentId: pendingPayment ? pendingPayment.id : null,
    createdBy: appt.createdBy || null, createdByRole: appt.createdByRole || null,
    createdAt: appt.createdAt, updatedAt: appt.updatedAt || null,
  };
}
/* Serializer da equipe: allowlist operacional. Nunca devolve observações,
   notas administrativas, histórico de pagamento, motivo de cancelamento,
   nota de decisão, paymentReview nem campos internos do Mercado Pago. */
function teamAppointmentSummary(appt, actor = null) {
  if (!appt) return null;
  return {
    id: appt.id, manual: Boolean(appt.manual),
    patientId: appt.clientId, clientId: appt.clientId,
    clientName: appt.clientName || '', clientEmail: appt.clientEmail || '', clientPhone: appt.clientPhone || '',
    psychologistId: appt.psychologistId || null,
    psychologistName: appt.psychologistName || '', psychologistCrp: appt.psychologistCrp || '',
    service: appt.service, slot: appt.slot, status: appt.status,
    psychologistDecision: appt.psychologistDecision || 'pending',
    psychologistDecisionAt: appt.psychologistDecisionAt || null,
    needsReassignment: Boolean(appt.needsReassignment),
    price: roundMoney(appt.price || 0), paidAmount: roundMoney(appt.paidAmount || 0),
    remainingDue: roundMoney(appt.remainingDue || 0),
    paymentStatus: appt.paymentStatus || (appt.remainingDue > 0 ? 'pending' : 'paid'),
    paymentMethod: appt.paymentMethod || null, paidAt: appt.paidAt || null,
    sessionLink: appt.sessionLink || '',
    holdExpiresAt: appt.holdExpiresAt || null,
    refundAmount: roundMoney(appt.refundAmount || 0), refundStatus: appt.refundStatus || null,
    refundPendingAmount: refundRemainingAmount(appt),
    rescheduleCount: appt.rescheduleCount || 0,
    createdAt: appt.createdAt, updatedAt: appt.updatedAt || null,
  };
}
function teamPaymentSummary(payment, usersById = null) {
  if (!payment) return null;
  const current = paymentWithCurrentCheckout(payment);
  const client = usersById ? usersById.get(payment.userId) : null;
  return {
    id: payment.id, userId: payment.userId || null, appointmentId: payment.appointmentId || null,
    userPlanId: payment.userPlanId || null, planId: payment.planId || null,
    clientName: client ? client.name : '',
    type: payment.type || null, amount: roundMoney(payment.amount), status: payment.status,
    description: payment.description || '', source: payment.source || null,
    method: payment.method || payment.paymentMethod || null,
    mpPaymentId: payment.mpPaymentId || null, mpStatus: payment.mpStatus || null,
    mpFeeAmount: payment.mpFeeAmount ?? null, mpNetAmount: payment.mpNetAmount ?? null,
    refundedAmount: roundMoney(payment.refundedAmount || 0),
    refundStatus: payment.refundStatus || null,
    convertedFromPending: Boolean(payment.convertedFromPending),
    initPoint: current.initPoint || null, preferenceId: current.preferenceId || null,
    needsRefundReview: Boolean(payment.needsRefundReview),
    reversalEvents: reversalEventsOf(payment).map(reversalEventSummary),
    activeReversalAmount: activeReversalAmount(payment),
    paidAt: payment.paidAt || null, createdAt: payment.createdAt, updatedAt: payment.updatedAt || null,
  };
}
function planRefundSuggestion(plan) {
  if (planExpired(plan)) return { amount: 0, basis: 'validade encerrada' };
  const price = roundMoney(plan.price || 0);
  if (!(price > 0)) return { amount: 0, basis: 'sem valor pago registrado' };
  const total = Number(plan.creditsTotal || 0);
  const remaining = Number(plan.creditsRemaining || 0);
  const start = new Date(plan.activatedAt || plan.createdAt || '').getTime();
  if (Number.isFinite(start) && Date.now() - start <= 7 * 86400e3 && remaining >= total) {
    return { amount: price, basis: 'integral (contratação há até 7 dias, sem crédito usado)' };
  }
  if (total > 0) return { amount: roundMoney(price * remaining / total), basis: `proporcional a ${remaining} de ${total} créditos restantes` };
  return { amount: 0, basis: 'sem créditos restantes' };
}
function teamPlanSummary(plan, usersById = null) {
  if (!plan) return null;
  const client = usersById ? usersById.get(plan.userId) : null;
  return {
    id: plan.id, userId: plan.userId || null, planId: plan.planId || null,
    clientName: client ? client.name : '',
    planName: plan.planName || '', status: effectivePlanStatus(plan),
    creditsTotal: plan.creditsTotal || 0, creditsRemaining: plan.creditsRemaining || 0,
    price: roundMoney(plan.price || 0), expiresAt: plan.expiresAt || null,
    activatedAt: plan.activatedAt || null,
    refundSuggestion: ['active', 'review'].includes(effectivePlanStatus(plan)) ? planRefundSuggestion(plan) : null,
    cancelledAt: plan.cancelledAt || null,
    createdAt: plan.createdAt, updatedAt: plan.updatedAt || null,
  };
}
function unifiedAppointmentSummary(appt, patient = null, payments = [], actor = null) {
  if (appt.manual) return manualAppointmentSummary(appt, patient, payments, actor);
  const linkedPayments = payments.filter(pay => paymentCoversAppointment(pay, appt.id))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const paidPayment = linkedPayments.filter(pay => pay.status === 'paid').slice(-1)[0] || null;
  const remaining = roundMoney(appt.remainingDue || 0);
  return {
    id: appt.id, manual: false, patientId: appt.clientId, clientId: appt.clientId,
    clientName: appt.clientName || (patient && patient.name) || '',
    psychologistId: appt.psychologistId || null,
    psychologistName: appt.psychologistName || '', psychologistCrp: appt.psychologistCrp || '',
    service: appt.service, slot: appt.slot, status: appt.status,
    psychologistDecision: appt.psychologistDecision || 'pending',
    price: roundMoney(appt.price || 0),
    paidAmount: roundMoney(Math.max(0, (appt.price || 0) - remaining)),
    remainingDue: remaining,
    paymentStatus: remaining > 0 ? 'pending' : 'paid',
    paymentMethod: paidPayment ? (paidPayment.method || paidPayment.paymentMethod || 'mercadopago') : null,
    paidAt: paidPayment ? (paidPayment.paidAt || null) : null,
    sessionLink: appt.sessionLink || '',
    packageId: appt.packageId || null, packageType: appt.packageType || null,
    packageIndex: appt.packageIndex || null, packageOccurrences: appt.packageOccurrences || null,
    refundAmount: roundMoney(appt.refundAmount || 0), refundStatus: appt.refundStatus || null,
    payments: linkedPayments.map(manualPaymentSummary),
    createdAt: appt.createdAt, updatedAt: appt.updatedAt || null,
  };
}
function unifiedClientSummary(patient, appointments = [], payments = [], actor = null, opts = {}) {
  const base = manualPatientSummary(patient, appointments, payments, actor, opts);
  const origin = clientOrigin(patient);
  return {
    ...base,
    manual: origin === 'manual', origin,
    unifiedStatus: clientUnifiedStatus(patient),
    status: clientArchived(patient) ? 'archived' : (patient.status || 'active'),
    patientStatus: origin === 'manual' ? manualPatientStatus(patient) : clientUnifiedStatus(patient),
    archived: clientArchived(patient),
    active: patient.active !== false && !clientArchived(patient) && patient.status !== 'inactive',
    pendingAmount: roundMoney(appointments.filter(a => a.clientId === patient.id
      && ['confirmed', 'held'].includes(a.status)).reduce((sum, a) => sum + (a.remainingDue || 0), 0)),
  };
}
function normalizeManualPaymentStatus(value, fallback = 'pending') {
  const raw = cleanText(value ?? '', 40).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s-]+/g, '_');
  if (!raw) return fallback;
  if (['paid', 'pago', 'already_paid', 'ja_pago'].includes(raw)) return 'paid';
  if (['pending', 'unpaid', 'nao_pago', 'pendente'].includes(raw)) return 'pending';
  if (['pay_later', 'pagar_depois', 'later'].includes(raw)) return 'pay_later';
  if (['courtesy', 'cortesia', 'free', 'gratis'].includes(raw)) return 'courtesy';
  if (['partially_paid', 'parcial'].includes(raw)) return 'partially_paid';
  return null;
}
function normalizePaymentMethod(value) {
  const raw = cleanText(value ?? '', 40).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s-]+/g, '_');
  if (!raw) return '';
  const map = {
    pix: 'pix', cash: 'dinheiro', dinheiro: 'dinheiro', especie: 'dinheiro',
    debit_card: 'cartao_debito', cartao_debito: 'cartao_debito', debito: 'cartao_debito',
    credit_card: 'cartao_credito', cartao_credito: 'cartao_credito', credito: 'cartao_credito', card: 'cartao_credito', cartao: 'cartao_credito',
    transfer: 'transferencia', transferencia: 'transferencia', ted: 'transferencia', doc: 'transferencia',
    boleto: 'boleto', cheque: 'cheque', check: 'cheque',
    mercadopago: 'mercadopago', mercado_pago: 'mercadopago', mp: 'mercadopago',
    manual: 'manual', courtesy: 'courtesy', cortesia: 'courtesy', other: 'outro', outro: 'outro',
  };
  return map[raw] || 'outro';
}
function parseManualPaidDate(body) {
  const raw = body.paidAt ?? body.date ?? body.paymentDate ?? body.paidDate;
  if (raw === undefined || raw === null || raw === '') return { date: nowIso() };
  const text = String(raw).trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  let date;
  if (dateOnly) {
    // Meio-dia em São Paulo: a data de caixa não muda de mês por fuso.
    date = clinicWallTimeToUtc(Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 12, 0);
  } else {
    date = new Date(text);
  }
  if (isNaN(date)) return { error: 'Informe uma data de pagamento válida (AAAA-MM-DD ou ISO).' };
  if (date.getTime() > Date.now() + 5 * 60e3 && !dateOnly) return { error: 'A data de pagamento não pode estar no futuro.' };
  if (dateOnly && clinicDayKey(date) > clinicDayKey(new Date())) return { error: 'A data de pagamento não pode estar no futuro.' };
  return { date: date.toISOString() };
}
function parseManualSlot(body) {
  const raw = body.slot ?? body.startAt ?? body.datetime ?? body.dateTime;
  if (raw) {
    const date = new Date(raw);
    return isNaN(date) ? null : date;
  }
  const dateKey = parseDateKey(body.date || body.day);
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(String(body.time || body.hour || '').trim());
  if (dateKey && timeMatch) {
    const hour = Number(timeMatch[1]); const minute = Number(timeMatch[2]);
    if (hour > 23 || minute > 59) return null;
    return clinicWallTimeToUtc(dateKey.year, dateKey.month, dateKey.day, hour, minute);
  }
  return null;
}
async function findManualPsychologist(id) {
  if (!id) return null;
  const user = await store.get('users', id);
  return user && hasRole(user, 'psicologo') && (user.status || 'active') === 'active' && normalizeCrp(user.crp) ? user : null;
}
function clinicClosedSlotError(slotDate) {
  if (isClinicClosedSlot(slotDate)) return { error: 'A clínica está fechada neste dia (véspera de feriado). Escolha outra data.', code: 'CLINIC_CLOSED_DATE' };
  const parts = clinicDateParts(slotDate);
  if (isHoliday(parts.month, parts.day)) return { error: 'A clínica está fechada neste feriado. Escolha outra data.', code: 'CLINIC_HOLIDAY' };
  return null;
}
async function findManualAppointmentConflict({ psychologistId, patientId, slotDate, excludeId = null }) {
  await expireHolds();
  const start = slotDate.getTime();
  const end = start + 50 * 60e3;
  const appointments = await store.all('appointments');
  const overlaps = (a) => {
    const aStart = new Date(a.slot).getTime();
    return Number.isFinite(aStart) && start < aStart + 50 * 60e3 && aStart < end;
  };
  const active = appointments.filter(a => a.id !== excludeId
    && (a.status === 'confirmed' || (a.status === 'held' && new Date(a.holdExpiresAt) > new Date())));
  const psychConflict = active.find(a => a.psychologistId === psychologistId && overlaps(a));
  if (psychConflict) return { type: 'psicologo', appointment: psychConflict };
  const patientConflict = patientId ? active.find(a => a.clientId === patientId && overlaps(a)) : null;
  if (patientConflict) return { type: 'patient', appointment: patientConflict };
  return null;
}
function manualPaymentStatusLines(appt, paymentLink) {
  if (appt.paymentStatus === 'paid') {
    return [`Pagamento: registrado como pago (${fmtBRL(appt.paidAmount)}${appt.paidAt ? ` em ${fmtDateTimeBr(appt.paidAt)}` : ''}).`];
  }
  if (appt.paymentStatus === 'courtesy') return ['Pagamento: consulta em cortesia, sem cobrança.'];
  if (appt.paymentStatus === 'pay_later') {
    return [
      `Pagamento: combinado para depois, no valor de ${fmtBRL(appt.remainingDue)}.`,
      ...(paymentLink ? [`Se preferir pagar online, use este link do Mercado Pago (válido por 10 minutos): ${paymentLink}`] : []),
    ];
  }
  return [
    `Pagamento pendente: ${fmtBRL(appt.remainingDue)}.`,
    ...(paymentLink
      ? [`Pague online pelo Mercado Pago neste link (válido por 10 minutos; se expirar, peça um novo à clínica): ${paymentLink}`]
      : ['A clínica enviará as orientações de pagamento. Não pague por outro meio sem confirmar com a clínica.']),
  ];
}
async function sendManualAppointmentEmail(patient, appt, { paymentLink = null, kind = 'confirmation' } = {}) {
  if (!patient || !isEmail(patient.email)) return null;
  const titles = {
    confirmation: ['Consulta agendada — PSI Social', 'Sua consulta foi agendada'],
    updated: ['Consulta atualizada — PSI Social', 'Sua consulta foi atualizada'],
    payment_link: ['Link de pagamento da sua consulta — PSI Social', 'Link de pagamento'],
    cancelled: ['Consulta cancelada — PSI Social', 'Cancelamento registrado'],
  };
  const [subject, title] = titles[kind] || titles.confirmation;
  return sendTemplateEmail(patient.email, subject, title, [
    `Olá, ${patient.name.split(' ')[0]}.`,
    kind === 'cancelled'
      ? 'Sua consulta abaixo foi cancelada pela clínica. Se precisar remarcar, fale com a clínica.'
      : 'Segue o registro da sua consulta online na PSI Social.',
    ...appointmentLines(appt),
    ...(kind === 'cancelled' ? [] : manualPaymentStatusLines(appt, paymentLink)),
    ...(kind !== 'cancelled' && appt.sessionLink ? [`Link da sessão: ${appt.sessionLink}`] : []),
    ...(kind !== 'cancelled' && !appt.sessionLink ? ['O link da sessão será enviado entre 24h e 2h antes do horário.'] : []),
    ...(!patient.passwordHash && kind !== 'cancelled'
      ? ['Se quiser acompanhar suas consultas online, cadastre-se no site com este mesmo e-mail: sua conta será vinculada a este cadastro.']
      : []),
  ], kind === 'payment_link' ? 'manual_payment_link' : `manual_appointment_${kind}`, appt.id);
}
async function cancelPendingManualPayments(appointmentId, reason) {
  const payments = await store.all('payments');
  const pending = payments.filter(p => p.appointmentId === appointmentId && p.status === 'pending');
  for (const payment of pending) {
    await store.update('payments', payment.id, {
      status: 'cancelled', cancelledAt: nowIso(), cancelReason: reason, initPoint: null, preferenceId: null,
    });
  }
  return pending.length;
}
async function ensurePendingManualPayment(appt, patient) {
  if (!(appt.remainingDue > 0) || appt.status === 'cancelled') return null;
  const payments = await store.all('payments');
  const pending = payments.filter(p => p.appointmentId === appt.id && p.status === 'pending')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const exact = pending.find(p => Math.abs(roundMoney(p.amount) - roundMoney(appt.remainingDue)) < 0.005);
  for (const payment of pending) {
    if (!exact || payment.id !== exact.id) {
      await store.update('payments', payment.id, {
        status: 'cancelled', cancelledAt: nowIso(), cancelReason: 'manual_amount_changed', initPoint: null, preferenceId: null,
      });
    }
  }
  if (exact) return exact;
  return store.insert('payments', {
    id: uid('pay'), userId: patient.id, appointmentId: appt.id,
    amount: roundMoney(appt.remainingDue), status: 'pending', manual: true,
    description: `Consulta de ${appt.service} — PSI Social`,
    externalReference: appt.id, createdAt: nowIso(),
  });
}


/* Conta a receber automática do agendamento manual (referência Clinica),
   como espelho financeiro do appointment. O caixa realizado continua nos
   payments para não duplicar receita; o relatório exclui estes espelhos
   do fluxo/DRE e usa a conta somente em A receber. */
async function syncAppointmentReceivable(appt, actor = null, { forceAmount = false } = {}) {
  if (!appt || !appt.manual) return null;
  const entries = (await store.all('finance_entries'))
    .filter(e => e.appointmentId === appt.id && e.type === 'revenue')
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  for (const e of entries) {
    if (e.observations) await store.update('finance_entries', e.id, { observations: '', updatedAt: nowIso() });
  }
  const pendingEntries = entries.filter(e => e.status === 'pending');
  // Dedupe legado: vários espelhos pendentes da mesma consulta viram um só.
  for (const extra of pendingEntries.slice(1)) {
    await store.update('finance_entries', extra.id, {
      status: 'cancelled', settledAt: null, cancelledAt: nowIso(),
      cancelledReason: 'duplicate_receivable', updatedAt: nowIso(),
    });
  }
  const existingPending = pendingEntries[0] || null;
  if (appt.status === 'cancelled' || appt.paymentStatus === 'courtesy' || !(appt.price > 0)) {
    if (existingPending) {
      await store.update('finance_entries', existingPending.id, { status: 'cancelled', settledAt: null, updatedAt: nowIso() });
      return { ...existingPending, status: 'cancelled' };
    }
    return null;
  }
  const remaining = roundMoney(appt.remainingDue || 0);
  if (remaining > 0) {
    if (existingPending) {
      // Só valor/status/vencimento; descrição/categoria/observação editadas
      // manualmente nunca são sobrescritas, e nota administrativa da
      // consulta nunca é copiada para o lançamento.
      const patch = { status: 'pending', settledAt: null, updatedAt: nowIso() };
      // v102: edição explícita do valor da consulta manda no espelho,
      // mesmo se o lançamento já tinha sido editado à mão no financeiro.
      if (!existingPending.manualEditedAmount || forceAmount) {
        patch.amount = remaining;
        if (forceAmount) patch.manualEditedAmount = false;
      }
      if (!existingPending.manualEditedDueDate) {
        patch.date = clinicDayKey(appt.slot); patch.dueDate = clinicDayKey(appt.slot);
      }
      if (existingPending.observations) patch.observations = '';
      return store.update('finance_entries', existingPending.id, patch);
    }
    return store.insert('finance_entries', {
      id: uid('fin'), type: 'revenue', appointmentId: appt.id, clientId: appt.clientId,
      psychologistId: appt.psychologistId || null,
      description: `Consulta ${appt.service} · ${appt.clientName || 'paciente'}`,
      category: 'Consultas', amount: remaining,
      date: clinicDayKey(appt.slot), dueDate: clinicDayKey(appt.slot),
      status: 'pending', settledAt: null,
      paymentMethod: appt.paymentMethod || null, method: appt.paymentMethod || null,
      observations: '', source: 'appointment_receivable',
      createdBy: actor ? actor.id : (appt.createdBy || null),
      createdAt: nowIso(), updatedAt: nowIso(),
    });
  }
  // Quitado: baixa o espelho pendente pelo valor que ele tinha (saldo),
  // sem inflar para o preço cheio nem tocar em edição manual.
  const target = existingPending || entries.filter(e => e.status === 'paid').slice(-1)[0] || null;
  if (!target) return null;
  if (target.status === 'paid') return target;
  return store.update('finance_entries', target.id, {
    status: 'paid', settledAt: appt.paidAt || nowIso(),
    paymentMethod: appt.paymentMethod || target.paymentMethod || null,
    method: appt.paymentMethod || target.method || null,
    ...(target.observations ? { observations: '' } : {}),
    updatedAt: nowIso(),
  });
}
/* v101 backfill: consulta manual confirmada/futura não paga SEMPRE gera
   conta a receber. Legados podem ter remainingDue zerado/ausente mesmo com
   paymentStatus pendente (criados antes do espelho financeiro ou por
   edição antiga): repara o saldo a partir de preço - pago e sincroniza o
   espelho. Idempotente: syncAppointmentReceivable dedupe por consulta e
   ensurePendingManualPayment reaproveita o pagamento pendente exato.
   Pago/cortesia/cancelada nunca são tocados. */
function manualUnpaidAmount(appt) {
  if (!appt || !appt.manual) return 0;
  if (!['pending', 'pay_later', 'partially_paid'].includes(appt.paymentStatus)) return 0;
  const derived = roundMoney(Math.max(0, roundMoney(appt.price || 0) - roundMoney(appt.paidAmount || 0)));
  return Math.max(roundMoney(appt.remainingDue || 0), derived);
}
let manualReceivableBackfillAt = 0;
async function backfillManualReceivables(actor = null, { force = false } = {}) {
  const nowMs = Date.now();
  if (!force && nowMs - manualReceivableBackfillAt < 10 * 60e3) return { skipped: true, repaired: 0, synced: 0 };
  manualReceivableBackfillAt = nowMs;
  const appointments = await store.all('appointments');
  const entries = await store.all('finance_entries');
  const pendingEntryAppts = new Set(entries.filter(e => e.appointmentId && e.type === 'revenue' && e.status === 'pending').map(e => e.appointmentId));
  let repaired = 0; let synced = 0;
  for (const appt of appointments) {
    if (!appt.manual || !['confirmed', 'completed', 'no_show'].includes(appt.status)) continue;
    const unpaid = manualUnpaidAmount(appt);
    if (!(unpaid > 0)) continue;
    let current = appt;
    if (Math.abs(roundMoney(appt.remainingDue || 0) - unpaid) >= 0.005) {
      current = await store.update('appointments', appt.id, { remainingDue: unpaid, updatedAt: nowIso() });
      repaired++;
    }
    if (!pendingEntryAppts.has(appt.id)) {
      await syncAppointmentReceivable(current, actor);
      synced++;
    }
    const patient = await store.get('users', appt.clientId).catch(() => null);
    if (patient) await ensurePendingManualPayment(current, patient).catch(() => null);
  }
  if (repaired || synced) {
    await audit(actor, 'manual_receivables_backfill', `repaired=${repaired};synced=${synced}`).catch(() => null);
  }
  return { skipped: false, repaired, synced };
}
/* ----- Pacientes manuais: CRUD/arquivar ----- */
app.get('/api/manual-patients', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const [users, appointments, payments] = await Promise.all([
    store.all('users'), store.all('appointments'), store.all('payments'),
  ]);
  const status = cleanText(req.query.status || 'all', 20).toLowerCase();
  const q = cleanText(req.query.q || '', 120).toLowerCase();
  let patients = users.filter(isManualPatient);
  if (isPsychologistOnly(req.user)) {
    patients = patients.filter(p => canAccessManualPatient(req.user, p, appointments));
  }
  if (['active', 'archived', 'linked'].includes(status)) {
    patients = patients.filter(p => manualPatientStatus(p) === status);
  } else if (!['1', 'true', 'yes'].includes(String(req.query.includeArchived || '').toLowerCase())) {
    // Lista ativa por padrão: arquivado não volta para a tela após arquivar.
    // A UI pede includeArchived=1 somente ao marcar “Mostrar arquivados”.
    patients = patients.filter(p => manualPatientStatus(p) !== 'archived');
  }
  if (q) {
    patients = patients.filter(p => matchesQuery(q, [p.name, p.email, p.phone]));
  }
  patients.sort((a, b) => a.name.localeCompare(b.name));
  const paging = parsePagination(req.query, '', 20);
  const paginated = paging.has || hasListParams(req.query, ['q', 'status']);
  const pageResult = paginated ? paginateList(patients, paging)
    : { items: patients, pagination: { total: patients.length, page: 1, limit: patients.length, totalPages: 1, hasNext: false, hasPrev: false } };
  // Consultas recentes só dos pacientes da página (evita 1 requisição por
  // paciente no front e não carrega o histórico inteiro de todo mundo).
  const includeAppointments = ['1', 'true', 'yes'].includes(String(req.query.includeAppointments || '').toLowerCase());
  const apptsByClient = new Map();
  if (includeAppointments) {
    const pageIds = new Set(pageResult.items.map(p => p.id));
    for (const a of appointments) {
      if (!pageIds.has(a.clientId)) continue;
      if (!apptsByClient.has(a.clientId)) apptsByClient.set(a.clientId, []);
      apptsByClient.get(a.clientId).push(a);
    }
  }
  res.json({
    patients: pageResult.items.map(p => ({
      ...manualPatientSummary(p, appointments, payments, req.user),
      ...(includeAppointments ? {
        appointments: (apptsByClient.get(p.id) || [])
          .sort((a, b) => String(b.slot).localeCompare(String(a.slot))).slice(0, 10)
          .map(a => manualAppointmentSummary(a, p, payments, req.user)),
      } : {}),
    })),
    pagination: pageResult.pagination,
    total: pageResult.pagination.total,
    // Equipe agenda manual mesmo com captação pública pausada (bookable=false).
    psychologists: users.filter(u => hasRole(u, 'psicologo') && (u.status || 'active') === 'active' && normalizeCrp(u.crp))
      .map(u => ({ id: u.id, name: u.name, crp: u.crp, specialties: sanitizeSpecialties(u.specialties), bookable: u.bookable !== false })),
    permissions: {
      canCreate: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
      canEdit: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
      canSchedule: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
      canMarkPaid: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
      readOnly: hasRole(req.user, 'administrativo') && !hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
    },
  });
}));
app.post('/api/manual-patients', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const body = req.body || {};
  const name = cleanText(body.name, 160);
  const email = cleanEmail(body.email || '');
  const phone = cleanText(body.phone || '', 40);
  const adminNotes = ''; // cadastro de paciente: só nome, telefone e e-mail
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome do paciente.' });
  if (email && !isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido ou deixe em branco.' });
  const identity = patientIdentity({ cpf: body.cpf });
  if (identity.error) return res.status(400).json({ error: identity.error });
  const users = await store.all('users');
  if (identity.cpf && users.some(u => cpfDigits(u.cpf) === identity.cpf)) {
    return res.status(409).json({ error: 'Já existe um paciente/cliente com este CPF. Edite o cadastro existente.', code: 'CPF_ALREADY_REGISTERED' });
  }
  if (email) {
    const existing = users.find(u => String(u.email || '').toLowerCase() === email);
    if (existing) {
      return res.status(409).json({
        error: isManualPatient(existing) && !existing.passwordHash
          ? 'Já existe um paciente manual com este e-mail. Edite o cadastro existente.'
          : 'Já existe uma conta com este e-mail. Agende para a conta existente em vez de criar paciente manual duplicado.',
        code: 'EMAIL_ALREADY_REGISTERED', existingUserId: existing.id, existingRole: primaryRole(existing), existingRoles: userRoles(existing),
      });
    }
  }
  let assigned = null;
  if (isPsychologistWithoutReception(req.user)) assigned = req.user;
  else if (body.assignedPsychologistId || body.psychologistId) {
    assigned = await findManualPsychologist(body.assignedPsychologistId || body.psychologistId);
    if (!assigned) return res.status(400).json({ error: 'Psicóloga/o atribuída(o) inválida(o) ou inativa(o).' });
  }
  const patient = await store.insert('users', {
    id: uid('usr'), name, email, phone, cpf: identity.cpf, birthDate: identity.birthDate, address: identity.address, addressParts: identity.addressParts, active: body.active === undefined ? true : Boolean(body.active), role: 'cliente', roles: ['cliente'],
    status: 'manual', manual: true, manualOrigin: true,
    passwordHash: '', mustChangePassword: false,
    adminNotes, notesAdmin: adminNotes,
    assignedPsychologistId: assigned ? assigned.id : null,
    assignedPsychologistName: assigned ? assigned.name : '',
    createdBy: req.user.id, createdByRole: req.user.role,
    createdAt: nowIso(), lastLoginAt: null, linkedAt: null, archivedAt: null,
  });
  await audit(req.user, 'manual_patient_created', patient.id); // sem nome/e-mail/notas
  res.status(201).json({
    patient: manualPatientSummary(patient, [], [], req.user, { detail: true }),
    message: 'Paciente manual cadastrado, sem login/senha. Ele só ganha acesso se depois se cadastrar com o mesmo e-mail.',
  });
}));
async function loadManualPatientForActor(req, res, { write = false } = {}) {
  const patient = await store.get('users', req.params.id);
  if (!patient || !isManualPatient(patient)) {
    res.status(404).json({ error: 'Paciente manual não encontrado.' });
    return null;
  }
  const appointments = await store.all('appointments');
  if (!canAccessManualPatient(req.user, patient, appointments)) {
    res.status(403).json({ error: 'Você não tem acesso a este paciente.' });
    return null;
  }
  // Multi-perfil seguro: administrativo+psicóloga lê como administrativo,
  // mas só altera pacientes da própria carteira de psicóloga.
  if (write && !hasAnyRole(req.user, ['administrador_geral', 'recepcao'])) {
    const own = patient.createdBy === req.user.id
      || patient.assignedPsychologistId === req.user.id
      || appointments.some(a => a.clientId === patient.id && a.psychologistId === req.user.id);
    if (!hasRole(req.user, 'psicologo') || !own) {
      res.status(403).json({ error: 'Você só altera pacientes atribuídos a você.', code: 'PERMISSION_DENIED' });
      return null;
    }
  }
  return { patient, appointments };
}
app.get('/api/manual-patients/:id', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualPatientForActor(req, res);
  if (!loaded) return;
  const { patient, appointments } = loaded;
  const payments = await store.all('payments');
  let own = appointments.filter(a => a.clientId === patient.id);
  if (isPsychologistOnly(req.user)) own = own.filter(a => a.psychologistId === req.user.id);
  res.json({
    patient: manualPatientSummary(patient, appointments, payments, req.user, { detail: true }),
    appointments: own.sort((a, b) => a.slot.localeCompare(b.slot))
      .map(a => manualAppointmentSummary(a, patient, payments, req.user)),
    payments: payments.filter(p => p.userId === patient.id
        && (!isPsychologistOnly(req.user) || own.some(a => a.id === p.appointmentId)))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map(manualPaymentSummary),
    history: own.sort((a,b)=>String(b.slot).localeCompare(String(a.slot))).map(a => manualAppointmentSummary(a, patient, payments, req.user)),
    files: await (async () => {
      const allFiles = (await store.all('patient_files')).filter(f => f.patientId === patient.id && !f.deletedAt);
      const visible = [];
      for (const file of allFiles) {
        const access = await patientFileAccess(req.user, patient.id, file.category);
        if (!access.error) visible.push(patientFileSummary(file));
      }
      return visible.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
    })(),
    // Sem anotações clínicas: prontuário é só da psicóloga atribuída.
  });
}));
app.patch('/api/manual-patients/:id', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualPatientForActor(req, res, { write: true });
  if (!loaded) return;
  const { patient } = loaded;
  const body = req.body || {};
  // Cadastro de paciente é só nome/telefone/e-mail. Nascimento,
  // endereço e observações antigos ficam preservados no banco/detalhe,
  // mas não são pedidos nem alterados por este formulário.
  const ownPatient = patient.createdBy === req.user.id
    || patient.assignedPsychologistId === req.user.id
    || loaded.appointments.some(a => a.clientId === patient.id && a.psychologistId === req.user.id);
  const hasDetail = hasRole(req.user, 'administrador_geral') || (hasRole(req.user, 'psicologo') && ownPatient);
  if (!cpfDigits(body.cpf)) body.cpf = patient.cpf || ''; // CPF não é mais pedido; legado preservado
  const name = body.name === undefined ? patient.name : cleanText(body.name, 160);
  const email = body.email === undefined ? (patient.email || '') : cleanEmail(body.email || '');
  const phone = body.phone === undefined ? (patient.phone || '') : cleanText(body.phone || '', 40);
  const adminNotes = patient.adminNotes || patient.notesAdmin || '';
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome do paciente.' });
  if (email && !isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido ou deixe em branco.' });
  const identity = patientIdentity({ cpf: body.cpf }, patient);
  if (identity.error) return res.status(400).json({ error: identity.error });
  if (identity.cpf && identity.cpf !== cpfDigits(patient.cpf)) {
    const users = await store.all('users');
    if (users.some(u => u.id !== patient.id && cpfDigits(u.cpf) === identity.cpf)) {
      return res.status(409).json({ error: 'Já existe outro paciente/cliente com este CPF.', code: 'CPF_ALREADY_REGISTERED' });
    }
  }
  if (patient.passwordHash && isPsychologistWithoutReception(req.user)
    && (name !== patient.name || email !== (patient.email || ''))) {
    return res.status(403).json({ error: 'Paciente já vinculado a uma conta: nome/e-mail de acesso só o administrador altera.' });
  }
  if (email && email !== (patient.email || '')) {
    const users = await store.all('users');
    const existing = users.find(u => u.id !== patient.id && String(u.email || '').toLowerCase() === email);
    if (existing) {
      return res.status(409).json({
        error: 'Já existe outra conta/paciente com este e-mail.',
        code: 'EMAIL_ALREADY_REGISTERED', existingUserId: existing.id,
      });
    }
  }
  const nextActive = body.active === undefined ? patient.active !== false : Boolean(body.active);
  const patch = { name, email, phone, cpf: identity.cpf, birthDate: identity.birthDate, address: identity.address, addressParts: identity.addressParts, active: nextActive, adminNotes, notesAdmin: adminNotes };
  if (body.active !== undefined && patient.passwordHash) {
    patch.status = nextActive ? 'active' : 'inactive';
  }
  if (body.assignedPsychologistId !== undefined || body.psychologistId !== undefined) {
    if (!hasAnyRole(req.user, ['administrador_geral', 'recepcao'])) return res.status(403).json({ error: 'Somente administrador geral ou recepção altera a psicóloga atribuída.' });
    const assignedId = body.assignedPsychologistId ?? body.psychologistId;
    if (!assignedId) {
      patch.assignedPsychologistId = null; patch.assignedPsychologistName = '';
    } else {
      const assigned = await findManualPsychologist(assignedId);
      if (!assigned) return res.status(400).json({ error: 'Psicóloga/o atribuída(o) inválida(o) ou inativa(o).' });
      if (assigned.id === req.user.id && hasRole(req.user, 'administrador_geral') && patient.assignedPsychologistId !== req.user.id) {
        return res.status(403).json({ error: 'Administrador geral não pode se autoatribuir paciente para acessar prontuário. Peça a atribuição a outra pessoa autorizada.' });
      }
      patch.assignedPsychologistId = assigned.id; patch.assignedPsychologistName = assigned.name;
    }
  }
  const updated = await store.update('users', patient.id, patch);
  if (body.active !== undefined && !nextActive) await invalidateUserSessions(patient.id);
  // Mantém a agenda futura coerente com nome/e-mail/telefone novos.
  const appointments = await store.all('appointments');
  for (const appt of appointments.filter(a => a.clientId === patient.id && a.manual
    && ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > new Date())) {
    await store.update('appointments', appt.id, { clientName: name, clientEmail: email, clientPhone: phone });
  }
  await audit(req.user, 'manual_patient_updated', patient.id);
  const [allAppointments, payments] = await Promise.all([store.all('appointments'), store.all('payments')]);
  res.json({
    patient: manualPatientSummary(updated, allAppointments, payments, req.user, { detail: true }),
    message: 'Paciente manual atualizado.',
  });
}));
app.post('/api/manual-patients/:id/archive', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualPatientForActor(req, res, { write: true });
  if (!loaded) return;
  const { patient, appointments } = loaded;
  if (patient.passwordHash) {
    return res.status(409).json({ error: 'Paciente já vinculado a uma conta com login não é arquivado por aqui.' });
  }
  if (patient.status === 'archived') {
    const payments = await store.all('payments');
    return res.json({ patient: manualPatientSummary(patient, appointments, payments, req.user), idempotent: true, message: 'Paciente já estava arquivado.' });
  }
  const future = appointments.filter(a => a.clientId === patient.id
    && ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > new Date());
  if (future.length && (req.body || {}).confirm !== true) {
    return res.status(409).json({
      error: `Este paciente tem ${future.length} consulta(s) futura(s). Arquivar não cancela consultas; confirme para arquivar mesmo assim.`,
      code: 'MANUAL_PATIENT_HAS_FUTURE_APPOINTMENTS', futureAppointments: future.length,
    });
  }
  const updated = await store.update('users', patient.id, {
    status: 'archived', archivedAt: nowIso(), archivedBy: req.user.id,
  });
  await audit(req.user, 'manual_patient_archived', patient.id);
  const payments = await store.all('payments');
  res.json({
    patient: manualPatientSummary(updated, appointments, payments, req.user),
    message: 'Paciente manual arquivado. Consultas e histórico foram mantidos.',
  });
}));
app.post('/api/manual-patients/:id/unarchive', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualPatientForActor(req, res, { write: true });
  if (!loaded) return;
  const { patient, appointments } = loaded;
  if (patient.passwordHash) {
    return res.status(409).json({ error: 'Paciente vinculado a conta com login não precisa ser desarquivado por aqui.' });
  }
  const updated = patient.status === 'archived'
    ? await store.update('users', patient.id, { status: 'manual', archivedAt: null, archivedBy: null })
    : patient;
  if (patient.status === 'archived') await audit(req.user, 'manual_patient_unarchived', patient.id);
  const payments = await store.all('payments');
  res.json({
    patient: manualPatientSummary(updated, appointments, payments, req.user),
    idempotent: patient.status !== 'archived',
    message: 'Paciente manual ativo novamente.',
  });
}));

/* ----- Clientes da psicóloga (site + manual, mesma ficha) -----
   Somente clientes atribuídos: consulta com ela, atribuição direta ou
   cadastro criado por ela. Consultas/pagamentos devolvidos são só os
   dela; prontuário continua nas rotas próprias da psicóloga. */
app.get('/api/psychologist/patients', requireAuth(['psicologo']), wrap(async (req, res) => {
  const [users, appointments, payments, userPlans] = await Promise.all([
    store.all('users'), store.all('appointments'), store.all('payments'), store.all('user_plans'),
  ]);
  const now = new Date();
  const ownAppts = appointments.filter(a => a.psychologistId === req.user.id);
  const assignedIds = new Set(ownAppts.map(a => a.clientId));
  let clients = users.map(withNormalizedRoles).filter(u => hasRole(u, 'cliente') && !hasAnyRole(u, STAFF_ROLES)
    && (assignedIds.has(u.id) || u.assignedPsychologistId === req.user.id || u.createdBy === req.user.id));
  // Deduplica visualmente registros vinculados (mesmo e-mail/CPF).
  clients = groupDuplicateClients(clients).map(group => [...group].sort((a, b) =>
    Number(Boolean(b.passwordHash)) - Number(Boolean(a.passwordHash))
    || Number(clientArchived(a)) - Number(clientArchived(b)))[0]);
  const origin = cleanText(req.query.origin || '', 20).toLowerCase();
  const status = cleanText(req.query.status || '', 20).toLowerCase();
  const q = cleanText(req.query.q || '', 120);
  if (['site', 'manual'].includes(origin)) clients = clients.filter(u => clientOrigin(u) === origin);
  if (status === 'archived') clients = clients.filter(u => clientArchived(u));
  else if (status === 'inactive') clients = clients.filter(u => clientUnifiedStatus(u) === 'inactive');
  else if (status === 'active') clients = clients.filter(u => ['active', 'linked'].includes(clientUnifiedStatus(u)));
  else if (status !== 'all') clients = clients.filter(u => !clientArchived(u));
  if (q) clients = clients.filter(u => matchesQuery(q, [u.name, u.email, u.phone]));
  clients.sort((a, b) => a.name.localeCompare(b.name));
  const paging = parsePagination(req.query, '', 20);
  const pageResult = paginateList(clients, paging);
  res.json({
    patients: pageResult.items.map(u => ({
      ...unifiedClientSummary(u, ownAppts, payments, req.user),
      creditsRemaining: userPlans.filter(plan => plan.userId === u.id && plan.status === 'active'
        && new Date(plan.expiresAt) > now).reduce((sum, plan) => sum + (plan.creditsRemaining || 0), 0),
      appointments: ownAppts.filter(a => a.clientId === u.id)
        .sort((a, b) => String(b.slot).localeCompare(String(a.slot))).slice(0, 10)
        .map(a => unifiedAppointmentSummary(a, u, payments, req.user)),
    })),
    pagination: pageResult.pagination, total: pageResult.pagination.total,
    permissions: { canCreate: true, canEdit: true, canSchedule: true, canMarkPaid: true, readOnly: false },
  });
}));

/* ----- Agendamento manual + marcar/desfazer pago ----- */

function parseBiweeklyRecurrence(body = {}) {
  const raw = String(body.recurrence || body.repeat || '').toLowerCase();
  const requested = ['biweekly','quinzenal','every_15_days','15_days'].includes(raw)
    || body.recurrenceOccurrences !== undefined || body.occurrences !== undefined;
  if (!requested) return { occurrences: 1 };
  const occurrences = Number(body.recurrenceOccurrences ?? body.occurrences ?? 4);
  if (!Number.isInteger(occurrences) || occurrences < 2 || occurrences > 12) {
    return { error: 'Para repetir a cada 15 dias, escolha de 2 a 12 consultas.' };
  }
  return { occurrences, intervalDays: 15 };
}
const biweeklySlots = (first, occurrences) => Array.from({ length: occurrences }, (_, i) => new Date(first.getTime() + i * 15 * 86400e3));
async function createManualAppointment(req, res, patientIdFromPath = null) {
  const body = req.body || {};
  const patientId = patientIdFromPath || body.patientId || body.manualPatientId || body.clientId;
  if (!patientId) return res.status(400).json({ error: 'Escolha o paciente.' });
  const patient = await store.get('users', patientId);
  if (!patient || !hasRole(patient, 'cliente')) return res.status(404).json({ error: 'Paciente não encontrado.' });
  const appointments = await store.all('appointments');
  const isManual = isManualPatient(patient);
  if (isPsychologistWithoutReception(req.user)
    && !(isManual ? canAccessManualPatient(req.user, patient, appointments)
      : appointments.some(a => a.clientId === patient.id && a.psychologistId === req.user.id))) {
    return res.status(403).json({ error: 'Você só agenda para pacientes da sua carteira/agenda.' });
  }
  if (isManual && patient.status === 'archived') {
    return res.status(409).json({ error: 'Paciente arquivado. Desarquive antes de agendar.', code: 'MANUAL_PATIENT_ARCHIVED' });
  }
  if (patient.active === false || patient.status === 'inactive') {
    return res.status(409).json({ error: 'Paciente inativo. Reative a ficha antes de agendar.', code: 'PATIENT_INACTIVE' });
  }
  let psychologist = null;
  if (isPsychologistWithoutReception(req.user)) {
    if (body.psychologistId && body.psychologistId !== req.user.id) {
      return res.status(403).json({ error: 'Psicóloga só agenda na própria agenda.' });
    }
    if (!normalizeCrp(req.user.crp)) return res.status(400).json({ error: 'Seu perfil de psicóloga/o está sem CRP válido. Peça ao administrador para corrigir antes de agendar.' });
    psychologist = req.user;
  } else {
    const psychId = body.psychologistId || patient.assignedPsychologistId || null;
    psychologist = psychId ? await findManualPsychologist(psychId) : null;
    if (!psychologist) return res.status(400).json({ error: 'Escolha uma psicóloga/o válida(o) e ativa(o) para esta consulta.' });
  }
  const service = cleanText(body.service || '', 60);
  if (!SERVICES.includes(service)) return res.status(400).json({ error: 'Escolha um atendimento válido.' });
  if (!sanitizeSpecialties(psychologist.specialties).includes(service)) {
    return res.status(400).json({ error: 'Este atendimento não está disponível com a profissional escolhida.' });
  }
  const slotDate = parseManualSlot(body);
  if (!slotDate) return res.status(400).json({ error: 'Informe data/horário válidos (slot ISO ou date AAAA-MM-DD + time HH:MM).' });
  const manualSpecificTime = body.manualSpecificTime === true
    || !HOURS.includes(clinicDateParts(slotDate).hour)
    || clinicDateParts(slotDate).minute !== 0;
  const closedErr = clinicClosedSlotError(slotDate);
  if (closedErr) return res.status(409).json(closedErr);
  const paymentStatus = normalizeManualPaymentStatus(
    body.paymentStatus ?? (body.alreadyPaid === true || body.isPaid === true || body.paid === true ? 'paid'
      : body.alreadyPaid === false || body.isPaid === false || body.paid === false ? 'pending' : undefined),
    'pending',
  );
  if (!paymentStatus || paymentStatus === 'partially_paid') {
    return res.status(400).json({ error: 'Status de pagamento inválido. Use paid, pending, pay_later ou courtesy.' });
  }
  const hasHistory = appointments.some(a => a.clientId === patient.id && ['confirmed', 'completed'].includes(a.status));
  const rawPrice = body.price ?? body.customPrice ?? body.amount ?? body.value;
  const price = rawPrice === undefined || rawPrice === null || rawPrice === ''
    ? (paymentStatus === 'courtesy' ? 0 : (hasHistory ? PRICES.follow : PRICES.first))
    : roundMoney(rawPrice);
  if (!Number.isFinite(price) || price < 0 || price > 100000) {
    return res.status(400).json({ error: 'Informe um valor interno válido (0 ou positivo).' });
  }
  if (paymentStatus !== 'courtesy' && price <= 0) {
    return res.status(400).json({ error: 'Para pago/pendente/pagar depois, informe valor maior que zero (ou use cortesia).' });
  }
  const sessionLink = cleanText(body.sessionLink || '', 500);
  if (sessionLink && !/^https:\/\/[^\s]+$/i.test(sessionLink)) {
    return res.status(400).json({ error: 'O link da sessão deve ser um endereço https:// válido.' });
  }
  const recurrence = parseBiweeklyRecurrence(body);
  if (recurrence.error) return res.status(400).json({ error: recurrence.error });
  const seriesSlots = biweeklySlots(slotDate, recurrence.occurrences);
  // Valida a série inteira antes de criar qualquer consulta: conflito ou
  // fechamento numa data futura não deixa série pela metade.
  for (const seriesSlot of seriesSlots) {
    const err = clinicClosedSlotError(seriesSlot);
    if (err) return res.status(409).json({ ...err, error: `${err.error} Data da série: ${fmtDateTimeBr(seriesSlot.toISOString())}. Nenhuma consulta da série foi criada.` });
    const conflict = await findManualAppointmentConflict({ psychologistId: psychologist.id, patientId: patient.id, slotDate: seriesSlot });
    if (conflict) return res.status(409).json({
      error: `${conflict.type === 'psicologo' ? 'Horário ocupado na agenda desta psicóloga' : 'Este paciente já tem consulta sobreposta'} em ${fmtDateTimeBr(seriesSlot.toISOString())}. Nenhuma consulta da série foi criada; escolha outro dia/horário.`,
      code: 'APPOINTMENT_CONFLICT', conflictType: conflict.type, conflictingAppointmentId: conflict.appointment.id,
      conflictSlot: seriesSlot.toISOString(),
    });
  }
  const paidDate = paymentStatus === 'paid' ? parseManualPaidDate(body) : { date: null };
  if (paidDate.error) return res.status(400).json({ error: paidDate.error });
  const method = normalizePaymentMethod(body.paymentMethod ?? body.method ?? '');
  const paymentNote = cleanText(body.paymentNote ?? body.note ?? '', 500);
  const recurrenceGroupId = recurrence.occurrences > 1 ? uid('rec') : null;
  const createdAppts = []; const createdPayments = []; const receivables = [];
  for (let index = 0; index < seriesSlots.length; index++) {
    const seriesSlot = seriesSlots[index];
    const appt = await store.insert('appointments', {
      id: uid('apt'), clientId: patient.id, clientName: patient.name,
      clientEmail: patient.email || '', clientPhone: patient.phone || '',
      manual: true, manualPatient: isManual, manualSpecificTime, source: 'manual',
      psychologistId: psychologist.id, psychologistName: psychologist.name,
      psychologistCrp: psychologist.crp || '', service, slot: seriesSlot.toISOString(),
      status: 'confirmed', psychologistDecision: psychologist.id === req.user.id ? 'accepted' : 'pending', psychologistDecisionAt: psychologist.id === req.user.id ? nowIso() : null,
      paidOnSpot: paymentStatus === 'paid', observations: cleanText(body.observations ?? body.adminNotes ?? body.notes ?? '', 1000),
      paymentMethod: paymentStatus === 'courtesy' ? 'courtesy' : (method || 'manual'),
      paymentStatus, price, customPrice: true,
      paidAmount: paymentStatus === 'paid' ? price : 0,
      remainingDue: ['pending', 'pay_later'].includes(paymentStatus) ? price : 0,
      paidAt: paymentStatus === 'paid' ? paidDate.date : null,
      recurrenceGroupId, recurrenceIntervalDays: recurrence.occurrences > 1 ? 15 : null,
      recurrenceIndex: recurrence.occurrences > 1 ? index + 1 : null,
      recurrenceOccurrences: recurrence.occurrences > 1 ? recurrence.occurrences : null,
      manualPayment: paymentStatus === 'paid' ? { amount: price, date: paidDate.date, method: method || 'manual', note: paymentNote, markedBy: req.user.id, markedByRole: req.user.role, markedAt: nowIso() } : null,
      paymentHistory: [{ action: paymentStatus === 'paid' ? 'marked_paid' : paymentStatus === 'courtesy' ? 'courtesy' : 'payment_pending', amount: paymentStatus === 'paid' ? price : 0, date: paymentStatus === 'paid' ? paidDate.date : nowIso(), method: paymentStatus === 'courtesy' ? 'courtesy' : (method || 'manual'), note: paymentNote, actorId: req.user.id, actorRole: req.user.role, at: nowIso(), previousPaymentStatus: null }],
      sessionLink: index === 0 ? sessionLink : '', adminNotes: cleanText(body.adminNotes ?? body.notes ?? '', 1000),
      createdBy: req.user.id, createdByRole: req.user.role, createdAt: nowIso(),
    });
    createdAppts.push(appt);
    receivables.push(await syncAppointmentReceivable(appt, req.user));
    let payment = null;
    if (paymentStatus === 'paid') {
      payment = await store.insert('payments', { id: uid('pay'), userId: patient.id, appointmentId: appt.id, amount: price, status: 'paid', paidAt: paidDate.date, source: 'manual_marked_paid', manual: true, method: method || 'manual', paymentMethod: method || 'manual', markedBy: req.user.id, markedByRole: req.user.role, markedAt: nowIso(), description: `Consulta de ${service} — PSI Social`, externalReference: appt.id, createdAt: nowIso() });
    } else if (['pending', 'pay_later'].includes(paymentStatus)) {
      payment = await ensurePendingManualPayment(appt, patient);
    }
    createdPayments.push(payment);
  }
  const appt = createdAppts[0];
  let payment = createdPayments[0];
  const receivable = receivables[0];
  if (psychologist.id !== req.user.id) await createInternalNotifications({ userIds: [psychologist.id], type: 'novo_agendamento', title: 'Novo agendamento', body: `${patient.name} · ${service} · ${fmtDateTimeBr(appt.slot)}${recurrence.occurrences > 1 ? ` · repete a cada 15 dias (${recurrence.occurrences} consultas)` : ''}. Já está na sua agenda/lista; Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: appt.id, sender: req.user });
  // Link automático só da primeira consulta da série: um checkout por vez,
  // sem mandar vários links/cobranças de uma vez. As demais ficam pendentes
  // no financeiro e ganham link próprio quando a equipe gerar.
  let paymentLink = null; let paymentLinkError = null;
  if (payment && ['pending', 'pay_later'].includes(paymentStatus) && isEmail(patient.email) && price > 0
    && body.generatePaymentLink !== false && body.sendPaymentLink !== false) {
    const checkout = await createMpCheckoutForPayment(req.user, payment);
    if (checkout.ok) { paymentLink = checkout.initPoint; payment = checkout.payment || payment; createdPayments[0] = payment; }
    else paymentLinkError = { error: checkout.error, diagnosticCode: checkout.diagnosticCode || null };
  }
  let emailRecord = null;
  if (isEmail(patient.email) && body.sendEmail !== false) {
    emailRecord = await sendManualAppointmentEmail(patient, appt, { paymentLink, kind: 'confirmation' });
  }
  if (isPsychologistWithoutReception(req.user)) {
    await notifyAdmin('Agendamento manual criado — PSI Social', 'Agendamento manual', [
      `Paciente: ${patient.name}${patient.email ? ` (${patient.email})` : ' (sem e-mail)'}.`,
      ...appointmentLines(appt),
      ...(recurrence.occurrences > 1 ? [`Série quinzenal: ${createdAppts.map(a => fmtDateTimeBr(a.slot)).join('; ')}.`] : []),
      `Pagamento: ${paymentStatus} · valor interno ${fmtBRL(price)} por consulta.`,
    ], 'admin_manual_appointment', appt.id);
  }
  await audit(req.user, 'manual_appointment_created', `${appt.id}:patient=${patient.id}:psych=${psychologist.id}:payment=${paymentStatus}:price=${price}:occurrences=${recurrence.occurrences}:slot=${appt.slot}:manualSpecificTime=${manualSpecificTime}`);
  const payments = await store.all('payments');
  return res.status(201).json({
    appointment: manualAppointmentSummary(appt, patient, payments, req.user),
    appointments: createdAppts.map(a => manualAppointmentSummary(a, patient, payments, req.user)),
    recurrence: recurrence.occurrences > 1 ? { intervalDays: 15, occurrences: recurrence.occurrences, groupId: recurrenceGroupId, slots: createdAppts.map(a => a.slot), pricePerAppointment: price, totalPrice: roundMoney(price * recurrence.occurrences) } : null,
    patient: manualPatientSummary(patient, [...appointments, ...createdAppts], payments, req.user),
    payment: manualPaymentSummary(payment), payments: createdPayments.map(x => manualPaymentSummary(x)),
    receivable: receivable ? { id: receivable.id, amount: receivable.amount, status: receivable.status, dueDate: receivable.dueDate } : null,
    paymentLink, paymentLinkError, emailed: Boolean(emailRecord),
    emailStatus: emailRecord ? emailRecord.status : (isEmail(patient.email) ? 'not_sent' : 'no_email'),
    message: recurrence.occurrences > 1
      ? `${recurrence.occurrences} consultas agendadas a cada 15 dias (${fmtBRL(price)} por consulta). Horários bloqueados na agenda pública.`
      : paymentStatus === 'paid' ? 'Consulta manual agendada e registrada como paga; horário bloqueado na agenda pública.'
      : paymentStatus === 'courtesy' ? 'Consulta manual agendada em cortesia; horário bloqueado na agenda pública.'
      : 'Consulta manual agendada com pagamento pendente; horário bloqueado na agenda pública.',
  });
}
app.post('/api/manual-appointments', requireAuth(['administrador_geral', 'recepcao', 'psicologo']),
  wrap(async (req, res) => createManualAppointment(req, res)));
app.post('/api/manual-patients/:id/appointments', requireAuth(['administrador_geral', 'recepcao', 'psicologo']),
  wrap(async (req, res) => createManualAppointment(req, res, req.params.id)));
async function loadManualAppointmentForActor(req, res, { write = false } = {}) {
  const appt = await store.get('appointments', req.params.id);
  if (!appt || !appt.manual) {
    res.status(404).json({ error: 'Consulta manual não encontrada.' });
    return null;
  }
  if (isPsychologistOnly(req.user) && appt.psychologistId !== req.user.id) {
    res.status(403).json({ error: 'Esta consulta não está na sua agenda.' });
    return null;
  }
  if (write && !hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo'])) {
    res.status(403).json({ error: 'Você não tem permissão para alterar esta consulta.' });
    return null;
  }
  if (write && !hasAnyRole(req.user, ['administrador_geral', 'recepcao'])
    && appt.psychologistId !== req.user.id) {
    res.status(403).json({ error: 'Você só altera consultas da sua agenda.', code: 'PERMISSION_DENIED' });
    return null;
  }
  const patient = await store.get('users', appt.clientId).catch(() => null);
  return { appt, patient };
}
app.get('/api/manual-appointments', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  await expireHolds();
  const [appointments, users, payments] = await Promise.all([
    store.all('appointments'), store.all('users'), store.all('payments'),
  ]);
  const usersById = new Map(users.map(u => [u.id, u]));
  let list = appointments.filter(a => a.manual);
  if (isPsychologistOnly(req.user)) list = list.filter(a => a.psychologistId === req.user.id);
  const { from, to, psychologistId, patientId, paymentStatus, status, q } = req.query;
  const fromDate = from ? new Date(from) : null;
  const toDate = to ? new Date(to) : null;
  if ((from && isNaN(fromDate)) || (to && isNaN(toDate))) {
    return res.status(400).json({ error: 'Período inválido: informe datas válidas em from/to.' });
  }
  if (fromDate) list = list.filter(a => a.slot >= fromDate.toISOString());
  if (toDate) list = list.filter(a => a.slot <= toDate.toISOString());
  if (psychologistId && !isPsychologistOnly(req.user)) list = list.filter(a => a.psychologistId === psychologistId);
  if (patientId) list = list.filter(a => a.clientId === patientId);
  if (paymentStatus) list = list.filter(a => (a.paymentStatus || '') === paymentStatus);
  if (status) list = list.filter(a => a.status === status);
  if (q) {
    const needle = cleanText(q, 120).toLowerCase();
    list = list.filter(a => `${a.clientName || ''} ${a.clientEmail || ''} ${a.service}`.toLowerCase().includes(needle));
  }
  list.sort((a, b) => a.slot.localeCompare(b.slot));
  const paging = parsePagination(req.query, '', 50);
  const pageResult = paginateList(list, { page: paging.page, limit: Math.min(100, paging.limit) });
  res.json({
    appointments: pageResult.items.map(a => manualAppointmentSummary(a, usersById.get(a.clientId), payments, req.user)),
    pagination: pageResult.pagination,
    total: pageResult.pagination.total,
    summary: {
      total: list.length,
      upcoming: list.filter(a => a.status === 'confirmed' && new Date(a.slot) > new Date()).length,
      pendingAmount: roundMoney(list.filter(a => a.status === 'confirmed').reduce((s, a) => s + (a.remainingDue || 0), 0)),
      paidAmount: roundMoney(list.reduce((s, a) => s + (a.paidAmount || 0), 0)),
    },
  });
}));
app.get('/api/manual-appointments/:id', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res);
  if (!loaded) return;
  const payments = await store.all('payments');
  res.json({
    appointment: manualAppointmentSummary(loaded.appt, loaded.patient, payments, req.user),
    patient: loaded.patient && isManualPatient(loaded.patient)
      ? manualPatientSummary(loaded.patient, await store.all('appointments'), payments, req.user) : null,
  });
}));
app.patch('/api/manual-appointments/:id', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res, { write: true });
  if (!loaded) return;
  let { appt } = loaded;
  const { patient } = loaded;
  const body = req.body || {};
  if (appt.status === 'cancelled' && Object.keys(body).some(k => k !== 'adminNotes' && k !== 'notes')) {
    return res.status(409).json({ error: 'Consulta cancelada não pode ser editada (somente observações administrativas).' });
  }
  // v102: realizada/falta só aceita correção de valor (admin/recepção)
  // e observações — horário/profissional/status continuam travados.
  if (['completed', 'no_show'].includes(appt.status)
      && Object.keys(body).some(k => !['adminNotes', 'notes', 'price', 'customPrice', 'amount', 'value', 'sendEmail'].includes(k))) {
    return res.status(409).json({ error: 'Consulta já realizada/falta registrada não pode ser editada (somente valor e observações administrativas).' });
  }
  const patch = {};
  const changed = [];
  let psychologist = await findManualPsychologist(appt.psychologistId);
  if (body.psychologistId !== undefined && body.psychologistId !== appt.psychologistId) {
    if (!hasAnyRole(req.user, ['administrador_geral', 'recepcao'])) return res.status(403).json({ error: 'Somente administrador geral ou recepção transfere a consulta para outra psicóloga.' });
    psychologist = await findManualPsychologist(body.psychologistId);
    if (!psychologist) return res.status(400).json({ error: 'Psicóloga/o inválida(o) ou inativa(o).' });
    patch.psychologistId = psychologist.id;
    patch.psychologistName = psychologist.name;
    patch.psychologistCrp = psychologist.crp || '';
    changed.push('psicologo');
  }
  if (body.service !== undefined && body.service !== appt.service) {
    if (!SERVICES.includes(body.service)) return res.status(400).json({ error: 'Escolha um atendimento válido.' });
    if (psychologist && !sanitizeSpecialties(psychologist.specialties).includes(body.service)) {
      return res.status(400).json({ error: 'Este atendimento não está disponível com a profissional escolhida.' });
    }
    patch.service = body.service; changed.push('service');
  }
  const slotDate = (body.slot !== undefined || body.date !== undefined || body.startAt !== undefined)
    ? parseManualSlot(body) : null;
  if ((body.slot !== undefined || body.date !== undefined || body.startAt !== undefined) && !slotDate) {
    return res.status(400).json({ error: 'Informe data/horário válidos.' });
  }
  if (slotDate && slotDate.toISOString() !== appt.slot) {
    const closedErr = clinicClosedSlotError(slotDate);
    if (closedErr) return res.status(409).json(closedErr);
    patch.slot = slotDate.toISOString();
    patch.manualSpecificTime = body.manualSpecificTime === true
      || !HOURS.includes(clinicDateParts(slotDate).hour)
      || clinicDateParts(slotDate).minute !== 0;
    changed.push('slot');
  }
  if (changed.includes('slot') || changed.includes('psicologo')) {
    const conflict = await findManualAppointmentConflict({
      psychologistId: patch.psychologistId || appt.psychologistId,
      patientId: appt.clientId,
      slotDate: slotDate || new Date(appt.slot),
      excludeId: appt.id,
    });
    if (conflict) {
      return res.status(409).json({
        error: 'Horário ocupado (sessão de 50 minutos). Escolha outro horário.',
        code: 'APPOINTMENT_CONFLICT', conflictType: conflict.type,
        conflictingAppointmentId: conflict.appointment.id,
      });
    }
  }
  if (body.sessionLink !== undefined) {
    const link = cleanText(body.sessionLink || '', 500);
    if (link && !/^https:\/\/[^\s]+$/i.test(link)) {
      return res.status(400).json({ error: 'O link da sessão deve ser um endereço https:// válido.' });
    }
    if (link !== (appt.sessionLink || '')) { patch.sessionLink = link; changed.push('sessionLink'); }
  }
  if (body.adminNotes !== undefined || body.notes !== undefined) {
    patch.adminNotes = cleanText(body.adminNotes ?? body.notes ?? '', 1000);
    changed.push('adminNotes');
  }
  if (body.attendance !== undefined || body.status !== undefined) {
    const nextStatus = body.attendance || body.status;
    if (!['completed', 'no_show', 'confirmed'].includes(nextStatus)) {
      return res.status(400).json({ error: 'Use /cancel para cancelar; status aceitos aqui: confirmed, completed, no_show.' });
    }
    if (['completed', 'no_show'].includes(nextStatus) && new Date(patch.slot || appt.slot) > new Date()) {
      return res.status(400).json({ error: 'Presença/falta só pode ser registrada a partir do horário da consulta.' });
    }
    if (['completed','no_show'].includes(nextStatus) && appt.status !== 'confirmed') {
      return res.status(409).json({ error: 'Presença/falta só em consulta confirmada.' });
    }
    if (nextStatus === 'confirmed' && !['confirmed', 'held'].includes(appt.status)) {
      return res.status(409).json({ error: 'Consulta encerrada não volta para confirmada por aqui.' });
    }
    patch.status = nextStatus; patch.attendanceRecordedAt = nowIso(); patch.attendanceRecordedBy = req.user.id; patch.attendancePreviousStatus = appt.status; changed.push('status');
  }
  // Valor/status de pagamento (pago somente via mark-paid, p/ auditoria/caixa).
  const rawPrice = body.price ?? body.customPrice ?? body.amount ?? body.value;
  let nextPaymentStatus = appt.paymentStatus || 'pending';
  if (body.paymentStatus !== undefined) {
    const normalized = normalizeManualPaymentStatus(body.paymentStatus, null);
    if (!normalized || normalized === 'partially_paid') {
      return res.status(400).json({ error: 'Status de pagamento inválido. Use pending, pay_later ou courtesy aqui; pago é via mark-paid.' });
    }
    if (normalized === 'paid') {
      return res.status(400).json({
        error: 'Para registrar como pago use POST /api/manual-appointments/:id/mark-paid (data, valor, forma e auditoria).',
        code: 'USE_MARK_PAID',
      });
    }
    nextPaymentStatus = normalized;
  }
  let priceChange = null;
  if (rawPrice !== undefined || body.paymentStatus !== undefined) {
    // v102: valor da consulta só administrador geral/recepção altera.
    if (!hasAnyRole(req.user, ['administrador_geral', 'recepcao'])) {
      return res.status(403).json({ error: 'Somente administrador geral ou recepção altera o valor da consulta.', code: 'PERMISSION_DENIED' });
    }
    const price = rawPrice === undefined ? roundMoney(appt.price || 0) : roundMoney(rawPrice);
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      return res.status(400).json({ error: 'Informe um valor interno válido.' });
    }
    const paidAmount = roundMoney(appt.paidAmount || 0);
    if (nextPaymentStatus === 'courtesy' && paidAmount > 0) {
      return res.status(422).json({ error: 'Consulta com valor já pago não vira cortesia. Reduza o valor para gerar o reembolso pendente ou desfaça a marcação antes.' });
    }
    if (nextPaymentStatus !== 'courtesy' && price <= 0 && paidAmount <= 0) {
      return res.status(400).json({ error: 'Informe valor maior que zero ou use cortesia.' });
    }
    // v102: valor novo menor que o já pago NÃO altera o pagamento
    // realizado (caixa intacto): o excedente vira reembolso pendente
    // em Financeiro → Reembolsos/A pagar, executável pela tela própria.
    const refundExecuted = refundExecutedAmount(appt);
    const refundDueTotal = nextPaymentStatus === 'courtesy' ? refundExecuted
      : Math.max(refundExecuted, roundMoney(paidAmount - price));
    const refundPending = roundMoney(Math.max(0, refundDueTotal - refundExecuted));
    patch.price = price;
    patch.customPrice = true;
    patch.paymentStatus = nextPaymentStatus === 'courtesy' ? 'courtesy'
      : roundMoney(price - paidAmount) <= 0 ? 'paid'
        : paidAmount > 0 ? 'partially_paid' : nextPaymentStatus;
    patch.remainingDue = nextPaymentStatus === 'courtesy' ? 0 : roundMoney(Math.max(0, price - paidAmount));
    patch.refundAmount = refundDueTotal;
    patch.refundExecutedAmount = refundExecuted;
    patch.refundStatus = refundPending > 0 ? 'pending'
      : refundDueTotal > 0 ? 'refunded' : 'none';
    if (refundPending > 0) {
      patch.refundReason = 'manual_price_reduction';
      patch.refundPolicy = 'Valor da consulta reduzido abaixo do já pago: diferença a devolver ao paciente, a executar em Financeiro → Reembolsos.';
      patch.refundDueAt = patch.refundDueAt || appt.refundDueAt || nowIso();
      patch.refundUpdatedAt = nowIso();
    }
    priceChange = {
      from: roundMoney(appt.price || 0), to: price, paidAmount,
      remainingDue: patch.remainingDue, refundPending,
    };
    changed.push('price/paymentStatus');
  }
  const previousPsychologistId = appt.psychologistId;
  if (changed.includes('psicologo') || changed.includes('slot')) {
    // Nova profissional/horário: confirmação anterior não vale, link antigo sai.
    if (body.sessionLink === undefined) patch.sessionLink = '';
    patch.psychologistDecision = 'pending';
    patch.psychologistDecisionAt = null; patch.psychologistDecisionBy = null;
    patch.needsReassignment = false;
  }
  appt = await store.update('appointments', appt.id, patch) || appt;
  if ((changed.includes('psicologo') || changed.includes('slot')) && appt.psychologistId
      && appt.psychologistId !== req.user.id) {
    await createInternalNotifications({
      userIds: [appt.psychologistId], excludeUserId: req.user.id,
      type: 'novo_agendamento',
      title: changed.includes('psicologo') ? 'Consulta atribuída a você' : 'Consulta remarcada',
      body: `${appt.clientName || 'Paciente'} · ${appt.service} · ${fmtDateTimeBr(appt.slot)}. Aceitar confirma que você viu.`,
      tab: 'psychAgenda', relatedId: appt.id, sender: req.user,
    }).catch(() => null);
  }
  if (changed.includes('psicologo') && previousPsychologistId
      && previousPsychologistId !== appt.psychologistId && previousPsychologistId !== req.user.id) {
    await createInternalNotifications({
      userIds: [previousPsychologistId], excludeUserId: req.user.id,
      type: 'consulta_transferida', title: 'Consulta transferida',
      body: `${appt.clientName || 'Paciente'} · ${fmtDateTimeBr(appt.slot)} foi transferida para outra profissional.`,
      tab: 'psychAgenda', relatedId: appt.id, sender: req.user,
    }).catch(() => null);
  }
  if (changed.includes('price/paymentStatus')) {
    if (appt.paymentStatus === 'courtesy' || !(appt.remainingDue > 0)) {
      await cancelPendingManualPayments(appt.id, 'manual_payment_status_changed');
    } else if (patient) {
      await ensurePendingManualPayment(appt, patient); // link antigo é invalidado se o valor mudou
    }
  }
  await syncAppointmentReceivable(appt, req.user, { forceAmount: Boolean(priceChange) });
  await audit(req.user, 'manual_appointment_updated',
    `${appt.id}:${changed.join(',') || 'sem-mudanca'}`
    + (priceChange ? `:price=${priceChange.from}->${priceChange.to};paid=${priceChange.paidAmount};remaining=${priceChange.remainingDue};refundPending=${priceChange.refundPending}` : ''));
  let emailRecord = null;
  if (patient && isEmail(patient.email) && body.sendEmail !== false
    && (changed.includes('slot') || changed.includes('sessionLink') || changed.includes('psicologo'))) {
    emailRecord = await sendManualAppointmentEmail(patient, appt, { kind: 'updated' });
  }
  const payments = await store.all('payments');
  const refundPendingNow = priceChange ? priceChange.refundPending : refundRemainingAmount(appt);
  res.json({
    appointment: manualAppointmentSummary(appt, patient, payments, req.user),
    emailed: Boolean(emailRecord), emailStatus: emailRecord ? emailRecord.status : null,
    priceChange,
    refundPendingAmount: refundPendingNow,
    warning: refundPendingNow > 0
      ? `Atenção: o paciente já pagou ${fmtBRL(priceChange ? priceChange.paidAmount : appt.paidAmount)} e o novo valor é ${fmtBRL(appt.price)}. O pagamento realizado não foi alterado; ${fmtBRL(refundPendingNow)} ficaram como reembolso pendente em Financeiro → Reembolsos (contas a pagar).`
      : null,
    message: priceChange
      ? `Valor atualizado para ${fmtBRL(priceChange.to)}. Contas a receber e saldo sincronizados${priceChange.remainingDue > 0 ? ` (restam ${fmtBRL(priceChange.remainingDue)})` : ''}.`
      : 'Consulta manual atualizada.',
  });
}));
app.post('/api/manual-appointments/:id/cancel', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res, { write: true });
  if (!loaded) return;
  let { appt } = loaded; const { patient } = loaded;
  if (appt.status !== 'cancelled' && !(await reconcileAppointmentPaymentsForCancel(appt.id))) return res.status(409).json({ error: 'Não foi possível confirmar no Mercado Pago se há pagamento aprovado. Nada foi cancelado.', code: 'PAYMENT_RECONCILING' });
  appt = await store.get('appointments', appt.id) || appt;
  const paymentsBefore = await store.all('payments');
  if (appt.status === 'cancelled') {
    return res.json({
      appointment: manualAppointmentSummary(appt, patient, paymentsBefore, req.user),
      idempotent: true, message: 'Consulta já estava cancelada.',
    });
  }
  if (!['confirmed', 'held'].includes(appt.status)) {
    return res.status(409).json({ error: 'Somente consulta confirmada/reservada pode ser cancelada.' });
  }
  const body = req.body || {};
  const refundAmount = body.refundAmount === undefined
    ? roundMoney(appt.paidAmount || 0) : roundMoney(body.refundAmount);
  if (!Number.isFinite(refundAmount) || refundAmount < 0 || refundAmount > roundMoney(appt.paidAmount || 0)) {
    return res.status(422).json({ error: 'Reembolso deve ficar entre zero e o valor já pago.' });
  }
  const updated = await store.update('appointments', appt.id, {
    status: 'cancelled', remainingDue: 0, cancelledAt: nowIso(),
    cancelledBy: req.user.id, cancelledByRole: req.user.role,
    cancelReason: cleanText(body.reason || '', 500),
    refundAmount,
    refundExecutedAmount: roundMoney(appt.refundExecutedAmount || 0),
    refundStatus: refundAmount > 0 ? 'pending' : 'none',
    cancelPolicy: body.refundAmount === undefined
      ? 'Cancelamento manual pela clínica: reembolso integral do valor pago, a executar em Financeiro → Reembolsos.'
      : 'Cancelamento manual com valor de reembolso definido pela clínica, a executar em Financeiro → Reembolsos.',
  });
  await cancelPendingManualPayments(appt.id, 'manual_appointment_cancelled');
  await syncAppointmentReceivable(updated, req.user);
  await audit(req.user, 'manual_appointment_cancelled', `${appt.id}:refund=${refundAmount}`);
  let emailRecord = null;
  if (patient && isEmail(patient.email) && body.sendEmail !== false) {
    emailRecord = await sendManualAppointmentEmail(patient, updated, { kind: 'cancelled' });
  }
  if (appt.psychologistId && appt.psychologistId !== req.user.id) {
    await createInternalNotifications({
      userIds: [appt.psychologistId], excludeUserId: req.user.id,
      type: 'consulta_cancelada', title: 'Consulta cancelada',
      body: `${patient ? patient.name : (appt.clientName || 'Paciente')} · ${fmtDateTimeBr(appt.slot)} foi cancelada pela clínica.`,
      tab: 'psychAgenda', relatedId: appt.id, sender: req.user,
    }).catch(() => null);
  }
  if (isPsychologistWithoutReception(req.user)) {
    await notifyAdmin('Consulta manual cancelada — PSI Social', 'Cancelamento manual', [
      patient ? `Paciente: ${patient.name}.` : '',
      ...appointmentLines(updated),
      refundAmount > 0 ? `Reembolso pendente: ${fmtBRL(refundAmount)}.` : '',
    ], 'admin_manual_appointment_cancelled', appt.id);
  }
  const payments = await store.all('payments');
  res.json({
    appointment: manualAppointmentSummary(updated, patient, payments, req.user),
    emailed: Boolean(emailRecord),
    message: refundAmount > 0
      ? `Consulta cancelada. Reembolso de ${fmtBRL(refundAmount)} ficou pendente em Financeiro.`
      : 'Consulta cancelada e horário liberado.',
  });
}));
app.post('/api/manual-appointments/:id/payment-link', requireAuth(['administrador_geral', 'administrativo', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res);
  if (!loaded) return;
  const { appt, patient } = loaded;
  if (appt.status === 'cancelled') return res.status(409).json({ error: 'Consulta cancelada não gera link de pagamento.' });
  if (!(appt.remainingDue > 0) || appt.paymentStatus === 'courtesy') {
    return res.status(409).json({ error: 'Não há valor pendente para gerar link.', code: 'NO_PENDING_AMOUNT' });
  }
  if (!patient) return res.status(404).json({ error: 'Paciente não encontrado.' });
  const payment = await ensurePendingManualPayment(appt, patient);
  const checkout = await createMpCheckoutForPayment(req.user, payment);
  if (!checkout.ok) {
    return res.status(checkout.status || 502).json({
      error: checkout.error, diagnosticCode: checkout.diagnosticCode || null,
      mercadoPago: checkout.mercadoPago || null,
    });
  }
  let emailRecord = null;
  const sendEmail = (req.body || {}).sendEmail !== false;
  if (sendEmail && isEmail(patient.email)) {
    emailRecord = await sendManualAppointmentEmail(patient, appt, {
      paymentLink: checkout.initPoint, kind: 'payment_link',
    });
  }
  await audit(req.user, 'manual_payment_link_created', `${appt.id}:payment=${payment.id}:emailed=${Boolean(emailRecord)}`);
  const payments = await store.all('payments');
  res.json({
    appointment: manualAppointmentSummary(appt, patient, payments, req.user),
    payment: manualPaymentSummary(checkout.payment || payment),
    paymentLink: checkout.initPoint, initPoint: checkout.initPoint,
    preferenceId: checkout.preferenceId, mercadoPagoMode: checkout.mercadoPagoMode,
    emailed: Boolean(emailRecord),
    emailStatus: emailRecord ? emailRecord.status : (isEmail(patient.email) ? 'not_sent' : 'no_email'),
    message: emailRecord
      ? 'Link de pagamento gerado e enviado ao paciente por e-mail (válido por 10 minutos).'
      : 'Link de pagamento gerado (válido por 10 minutos). Envie ao paciente pelo canal combinado.',
  });
}));
/* Marcar pago: entra no fluxo de caixa/financeiro como pagamento pago
   (revenuePaid/overview), com data/valor/forma e auditoria. */
app.post('/api/manual-appointments/:id/mark-paid', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res, { write: true });
  if (!loaded) return;
  let { appt } = loaded;
  const { patient } = loaded;
  if (!patient) return res.status(404).json({ error: 'Paciente não encontrado.' });
  if (appt.status === 'cancelled') return res.status(409).json({ error: 'Consulta cancelada não pode ser marcada como paga.' });
  const body = req.body || {};
  const markIdempotencyKey = cleanText(body.idempotencyKey || '', 120);
  const paymentsBefore = await store.all('payments');
  if (markIdempotencyKey && (Array.isArray(appt.paymentHistory) ? appt.paymentHistory : [])
    .some(h => h.action === 'marked_paid' && h.idempotencyKey === markIdempotencyKey && !h.undoneAt)) {
    return res.json({
      appointment: manualAppointmentSummary(appt, patient, paymentsBefore, req.user),
      idempotent: true, message: 'Este pagamento já tinha sido registrado com a mesma chave. Nada foi lançado de novo.',
    });
  }
  const remainingBefore = roundMoney(appt.remainingDue ?? Math.max(0, (appt.price || 0) - (appt.paidAmount || 0)));
  if (remainingBefore <= 0 && appt.paymentStatus !== 'courtesy') {
    return res.json({
      appointment: manualAppointmentSummary(appt, patient, paymentsBefore, req.user),
      idempotent: true, message: 'Consulta já estava registrada como paga. Nada foi lançado de novo.',
    });
  }
  let price = roundMoney(appt.price || 0);
  if (appt.paymentStatus === 'courtesy' && price <= 0) {
    if (body.amount === undefined) {
      return res.status(409).json({ error: 'Consulta em cortesia sem valor. Informe amount para converter em paga.' });
    }
    price = roundMoney(body.amount);
  }
  const amount = body.amount === undefined || body.amount === null || body.amount === ''
    ? (appt.paymentStatus === 'courtesy' ? price : remainingBefore)
    : roundMoney(body.amount);
  const remaining = appt.paymentStatus === 'courtesy' ? price : remainingBefore;
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Informe um valor pago positivo.' });
  }
  if (amount > remaining + 0.001) {
    return res.status(422).json({ error: `Valor maior que o pendente (${fmtBRL(remaining)}).` });
  }
  const paidDate = parseManualPaidDate(body);
  if (paidDate.error) return res.status(400).json({ error: paidDate.error });
  const method = normalizePaymentMethod(body.paymentMethod ?? body.method ?? '') || 'manual';
  const note = cleanText(body.note ?? body.paymentNote ?? '', 500);
  const previousPaymentStatus = appt.paymentStatus || 'pending';
  const linkedPayments = paymentsBefore.filter(p => p.appointmentId === appt.id);
  const pendingPayment = linkedPayments.filter(p => p.status === 'pending')
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
  let paidPayment = null;
  if (pendingPayment) {
    // Converte a cobrança pendente em paga (total ou parcial): webhook
    // posterior do mesmo valor confirma o mesmo dinheiro, sem duplicidade
    // falsa. No parcial, o restante ganha novo pendente logo abaixo.
    paidPayment = await store.update('payments', pendingPayment.id, {
      amount, originalAmount: roundMoney(pendingPayment.amount),
      status: 'paid', paidAt: paidDate.date, source: 'manual_marked_paid',
      manual: true, method, paymentMethod: method,
      markedBy: req.user.id, markedByRole: req.user.role, markedAt: nowIso(),
      convertedFromPending: true, initPoint: null, preferenceId: null,
      ...(markIdempotencyKey ? { markIdempotencyKey } : {}),
    });
  } else {
    paidPayment = await store.insert('payments', {
      id: uid('pay'), userId: patient.id, appointmentId: appt.id, amount,
      status: 'paid', paidAt: paidDate.date, source: 'manual_marked_paid',
      manual: true, method, paymentMethod: method,
      markedBy: req.user.id, markedByRole: req.user.role, markedAt: nowIso(),
      description: `Consulta de ${appt.service} — PSI Social`,
      externalReference: appt.id, createdAt: nowIso(),
      ...(markIdempotencyKey ? { markIdempotencyKey } : {}),
    });
  }
  const newPaidAmount = roundMoney((appt.paidAmount || 0) + amount);
  const newRemaining = roundMoney(Math.max(0, price - newPaidAmount));
  const historyEntry = {
    action: 'marked_paid', amount, date: paidDate.date, method, note,
    actorId: req.user.id, actorRole: req.user.role, at: nowIso(),
    paymentId: paidPayment.id, previousPaymentStatus,
    ...(markIdempotencyKey ? { idempotencyKey: markIdempotencyKey } : {}),
  };
  appt = await store.update('appointments', appt.id, {
    price, paidAmount: newPaidAmount, remainingDue: newRemaining,
    paymentStatus: newRemaining <= 0 ? 'paid' : 'partially_paid',
    paymentMethod: method,
    paidAt: newRemaining <= 0 ? paidDate.date : (appt.paidAt || null),
    manualPayment: {
      amount, date: paidDate.date, method, note,
      markedBy: req.user.id, markedByRole: req.user.role, markedAt: nowIso(),
      paymentId: paidPayment.id,
    },
    paymentHistory: [...(Array.isArray(appt.paymentHistory) ? appt.paymentHistory : []), historyEntry],
  }) || appt;
  if (newRemaining > 0) await ensurePendingManualPayment(appt, patient);
  await syncAppointmentReceivable(appt, req.user);
  await audit(req.user, 'manual_appointment_marked_paid',
    `${appt.id}:amount=${amount}:date=${paidDate.date.slice(0, 10)}:method=${method}:remaining=${newRemaining}`);
  let emailRecord = null;
  if (isEmail(patient.email) && body.sendEmail !== false) {
    emailRecord = await sendTemplateEmail(patient.email,
      'Pagamento registrado — PSI Social', 'Pagamento da sua consulta registrado', [
        `Olá, ${patient.name.split(' ')[0]}.`,
        `Registramos o pagamento de ${fmtBRL(amount)} referente à consulta abaixo, com data de ${fmtDateTimeBr(paidDate.date)}.`,
        ...appointmentLines(appt),
        newRemaining > 0
          ? `Ainda resta ${fmtBRL(newRemaining)} pendente.`
          : 'Com isso, o pagamento desta consulta está concluído.',
        'Se você não reconhecer este registro, fale com a clínica.',
      ], 'manual_payment_marked_paid', appt.id);
  }
  if (isPsychologistWithoutReception(req.user)) {
    await notifyAdmin('Pagamento manual registrado — PSI Social', 'Consulta marcada como paga', [
      `Paciente: ${patient.name}.`,
      ...appointmentLines(appt),
      `Valor: ${fmtBRL(amount)} · data ${paidDate.date.slice(0, 10)} · forma ${method}.`,
      newRemaining > 0 ? `Restante pendente: ${fmtBRL(newRemaining)}.` : 'Consulta quitada.',
    ], 'admin_manual_payment_marked_paid', appt.id);
  }
  const payments = await store.all('payments');
  res.json({
    appointment: manualAppointmentSummary(appt, patient, payments, req.user),
    payment: manualPaymentSummary(paidPayment),
    idempotent: false,
    emailed: Boolean(emailRecord),
    message: newRemaining > 0
      ? `Pagamento parcial de ${fmtBRL(amount)} registrado no financeiro. Restam ${fmtBRL(newRemaining)}.`
      : `Consulta marcada como paga (${fmtBRL(amount)}) e lançada no financeiro.`,
  });
}));
/* Desfazer marcação: estorna somente lançamento manual (pagamento real do
   MP se trata por reembolso), reabre pendência e registra auditoria. */
app.post('/api/manual-appointments/:id/unmark-paid', requireAuth(['administrador_geral', 'psicologo']), wrap(async (req, res) => {
  const loaded = await loadManualAppointmentForActor(req, res, { write: true });
  if (!loaded) return;
  let { appt } = loaded;
  const { patient } = loaded;
  if (!patient) return res.status(404).json({ error: 'Paciente não encontrado.' });
  const body = req.body || {};
  const paymentsBefore = await store.all('payments');
  if (appt.status === 'cancelled') {
    return res.status(409).json({ error: 'Consulta cancelada: a marcação de pago não é desfeita aqui. Trate pelo fluxo de reembolso em Financeiro.', code: 'UNMARK_CANCELLED' });
  }
  const refundInvolved = roundMoney(appt.refundAmount || 0) > 0
    || roundMoney(appt.refundExecutedAmount || 0) > 0
    || paymentsBefore.some(pay => pay.appointmentId === appt.id
      && (roundMoney(pay.refundedAmount || 0) > 0 || activeReversalAmount(pay) > 0));
  if (refundInvolved) {
    return res.status(409).json({ error: 'Há reembolso/estorno envolvido nesta consulta: desfazer a marcação bagunçaria o financeiro. Trate em Financeiro → Reembolsos.', code: 'UNMARK_REFUND_INVOLVED' });
  }
  if (!(roundMoney(appt.paidAmount || 0) > 0)) {
    return res.json({
      appointment: manualAppointmentSummary(appt, patient, paymentsBefore, req.user),
      idempotent: true, message: 'Consulta não estava marcada como paga. Nada foi desfeito.',
    });
  }
  const manualPaidPayments = paymentsBefore
    .filter(p => p.appointmentId === appt.id && p.status === 'paid' && p.source === 'manual_marked_paid')
    .sort((a, b) => String(b.markedAt || b.paidAt || b.createdAt).localeCompare(String(a.markedAt || a.paidAt || a.createdAt)));
  if (!manualPaidPayments.length) {
    return res.status(409).json({
      error: 'O pagamento desta consulta não foi uma marcação manual (ex.: Mercado Pago). Para devolver, use o fluxo de reembolso em Financeiro.',
      code: 'PAYMENT_NOT_MANUAL',
    });
  }
  const history = Array.isArray(appt.paymentHistory) ? appt.paymentHistory : [];
  const lastMark = [...history].reverse().find(h => h.action === 'marked_paid' && !h.undoneAt);
  const manualPaidTotal = roundMoney(manualPaidPayments.reduce((s, p) => s + p.amount, 0));
  const amount = body.amount === undefined || body.amount === null || body.amount === ''
    ? roundMoney(Math.min(lastMark ? lastMark.amount : manualPaidPayments[0].amount, manualPaidTotal))
    : roundMoney(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Informe um valor positivo para desfazer.' });
  }
  if (amount > manualPaidTotal + 0.001 || amount > roundMoney(appt.paidAmount || 0) + 0.001) {
    return res.status(422).json({ error: `Valor maior que o lançado manualmente (${fmtBRL(manualPaidTotal)}).` });
  }
  const reason = cleanText(body.reason ?? body.note ?? '', 500);
  if (reason.length < 3) {
    return res.status(400).json({ error: 'Informe o motivo de desfazer a marcação (fica na auditoria).', code: 'UNMARK_REASON_REQUIRED' });
  }
  let left = amount;
  const undonePaymentIds = [];
  for (const payment of manualPaidPayments) {
    if (left <= 0) break;
    const alloc = roundMoney(Math.min(roundMoney(payment.amount), left));
    if (alloc <= 0) continue;
    undonePaymentIds.push(payment.id);
    if (alloc >= roundMoney(payment.amount) - 0.001) {
      if (payment.convertedFromPending) {
        // Reabre a cobrança pendente original (link novo precisa ser gerado).
        await store.update('payments', payment.id, {
          amount: roundMoney(payment.originalAmount ?? alloc), status: 'pending', paidAt: null, source: null,
          method: null, paymentMethod: null, convertedFromPending: false,
          initPoint: null, preferenceId: null,
          unmarkedAt: nowIso(), unmarkedBy: req.user.id, unmarkReason: reason,
        });
      } else {
        await store.update('payments', payment.id, {
          status: 'voided', voidedAt: nowIso(), voidedBy: req.user.id,
          voidReason: reason || 'manual_payment_unmarked',
        });
      }
    } else {
      await store.update('payments', payment.id, { amount: roundMoney(payment.amount - alloc) });
    }
    left = roundMoney(left - alloc);
  }
  const newPaidAmount = roundMoney(Math.max(0, (appt.paidAmount || 0) - amount));
  const newRemaining = roundMoney(Math.max(0, (appt.price || 0) - newPaidAmount));
  const restoredStatus = newPaidAmount > 0 ? 'partially_paid'
    : lastMark && ['pay_later', 'pending'].includes(lastMark.previousPaymentStatus)
      ? lastMark.previousPaymentStatus : 'pending';
  const nextHistory = history.map(h => (lastMark && h === lastMark
    ? { ...h, undoneAt: nowIso(), undoneBy: req.user.id } : h));
  nextHistory.push({
    action: 'unmarked_paid', amount, date: nowIso(), method: null, note: reason,
    actorId: req.user.id, actorRole: req.user.role, at: nowIso(),
    paymentIds: undonePaymentIds,
  });
  appt = await store.update('appointments', appt.id, {
    paidAmount: newPaidAmount, remainingDue: newRemaining,
    paymentStatus: newRemaining <= 0 ? 'paid' : restoredStatus,
    paidAt: newRemaining <= 0 ? appt.paidAt : null,
    manualPayment: null,
    paymentHistory: nextHistory,
  }) || appt;
  if (newRemaining > 0 && appt.status !== 'cancelled') {
    await ensurePendingManualPayment(appt, patient);
  }
  await syncAppointmentReceivable(appt, req.user);
  await audit(req.user, 'manual_appointment_unmarked_paid',
    `${appt.id}:amount=${amount}:remaining=${newRemaining}:reason=${reason.slice(0, 160)}`);
  let emailRecord = null;
  if (body.notifyPatient === true && isEmail(patient.email)) {
    emailRecord = await sendTemplateEmail(patient.email,
      'Registro de pagamento ajustado — PSI Social', 'Ajuste no registro de pagamento', [
        `Olá, ${patient.name.split(' ')[0]}.`,
        `A clínica ajustou o registro de pagamento da consulta abaixo, desfazendo o lançamento de ${fmtBRL(amount)}.`,
        ...appointmentLines(appt),
        newRemaining > 0 ? `Valor pendente atual: ${fmtBRL(newRemaining)}.` : '',
        'Em caso de dúvida, fale com a clínica.',
      ], 'manual_payment_unmarked_paid', appt.id);
  }
  if (isPsychologistWithoutReception(req.user)) {
    await notifyAdmin('Marcação de pago desfeita — PSI Social', 'Pagamento manual desfeito', [
      `Paciente: ${patient.name}.`,
      ...appointmentLines(appt),
      `Valor desfeito: ${fmtBRL(amount)}. Pendente atual: ${fmtBRL(newRemaining)}.`,
      reason ? `Motivo informado: ${reason}` : '',
    ], 'admin_manual_payment_unmarked_paid', appt.id);
  }
  const payments = await store.all('payments');
  res.json({
    appointment: manualAppointmentSummary(appt, patient, payments, req.user),
    idempotent: false, undoneAmount: amount,
    emailed: Boolean(emailRecord),
    message: `Marcação de pago desfeita (${fmtBRL(amount)}). Pendente atual: ${fmtBRL(newRemaining)}.`,
  });
}));

/* ---------- Admin / equipe ---------- */
/* RH nunca cria, edita, desativa,
   convida ou rebaixa administrador geral, nem altera a própria conta.
   Exclusão definitiva e senha manual continuam só do administrador geral. */
function staffManagementDenial(actor, { target = null, nextRole = null, nextRoles = null, action = 'gerenciar' } = {}) {
  if (!actor) return 'Faça login para continuar.';
  if (isAdministradorGeral(actor)) return null;
  if (!isRh(actor)) return `Sem permissão: seus perfis (${roleLabelsFor(actor).join(' + ')}) não podem ${action} funcionários. Gestão de funcionários é do RH/administrador geral.`;
  const requestedRoles = normalizeRoles(nextRoles || nextRole || []);
  if (requestedRoles.includes(ROLE_ADMINISTRADOR_GERAL)) {
    return 'RH não pode criar nem promover administrador geral.';
  }
  if (target && hasRole(target, ROLE_ADMINISTRADOR_GERAL)) {
    return 'RH não pode alterar, desativar ou convidar administrador geral.';
  }
  if (target && target.id === actor.id) {
    return 'RH não pode alterar a própria conta por Equipe.';
  }
  return null;
}
function sanitizeStaffSummaryForActor(summary, actor) {
  if (!summary || isAdministradorGeral(actor)) return summary;
  const out = { ...summary };
  const targetRoles = out.roles || [out.role];
  if (targetRoles.includes('administrador_geral') || out.id === actor.id) {
    delete out.cpf; delete out.birthDate; delete out.address; delete out.addressParts;
    delete out.notesAdmin; delete out.adminNotes; delete out.employeeNotes; delete out.salary;
  }
  delete out.revenueSharePercent;
  delete out.activationEmailError;
  if (!isRh(actor)) {
    delete out.notesAdmin; delete out.adminNotes; delete out.employeeNotes;
    delete out.cpf; delete out.birthDate; delete out.address; delete out.addressParts; delete out.salary;
  }
  return out;
}
function validateStaffPayload(body, existing = null) {
  const requested = body.roles !== undefined ? body.roles
    : body.role !== undefined ? body.role
      : existing ? userRoles(existing) : [];
  const roles = normalizeRoles(requested).filter(r => STAFF_ROLES.includes(r));
  if (!roles.length) return { error: 'Escolha pelo menos um perfil de equipe para o funcionário. Para tirar da equipe, desative o cadastro.' };
  if (existing && hasRole(existing, 'cliente') && !roles.includes('cliente')) roles.push('cliente');
  const role = roles[0];
  const name = cleanText(body.name ?? existing?.name, 160);
  const email = cleanEmail(body.email ?? existing?.email);
  if (name.length < 3) return { error: 'Informe o nome completo.' };
  if (!isEmail(email)) return { error: 'Informe um e-mail válido.' };
  const status = cleanText(body.status ?? existing?.status ?? 'pending', 20);
  if (!['active', 'pending', 'inactive'].includes(status)) return { error: 'Status inválido.' };
  const admissionDate = cleanText(body.admissionDate ?? body.startDate ?? existing?.admissionDate ?? existing?.startDate ?? '', 10);
  const terminationDate = cleanText(body.terminationDate ?? existing?.terminationDate ?? '', 10);
  for (const [value, label] of [[admissionDate, 'admissão'], [terminationDate, 'desligamento']]) {
    if (value && !parseDateKey(value)) return { error: `Data de ${label} inválida.` };
  }
  if (admissionDate && terminationDate && terminationDate < admissionDate) return { error: 'Data de desligamento não pode ser anterior à admissão.' };
  const identity = patientIdentity(body, existing || {}, { allowCpf: true });
  if (identity.error) return { error: identity.error };
  const active = body.active === undefined ? (existing ? existing.active !== false && status !== 'inactive' : status !== 'inactive') : Boolean(body.active);
  const finalStatus = !active ? 'inactive' : status === 'inactive' ? (existing?.passwordHash ? 'active' : 'pending') : status;
  const employeeNotes = cleanText(body.employeeNotes ?? body.observations ?? body.notesAdmin ?? existing?.employeeNotes ?? existing?.notesAdmin ?? '', 1000);
  const salaryRaw = body.salary ?? existing?.salary;
  const salary = salaryRaw === '' || salaryRaw === null || salaryRaw === undefined ? null : Number(String(salaryRaw).replace(',', '.'));
  if (salary !== null && (!Number.isFinite(salary) || salary < 0 || salary > 1000000)) return { error: 'Salário deve ser um valor maior ou igual a zero.' };
  const data = {
    name, email, role, roles, status: finalStatus, startDate: admissionDate, admissionDate, terminationDate, active,
    phone: cleanText(body.phone ?? existing?.phone ?? '', 40),
    cpf: identity.cpf, birthDate: identity.birthDate, address: identity.address, addressParts: identity.addressParts,
    notesAdmin: employeeNotes, employeeNotes, salary: salary === null ? null : roundMoney(salary),
  };
  if (roles.includes('psicologo')) {
    const crp = normalizeCrp(body.crp ?? existing?.crp);
    if (!crp) return { error: 'Perfil psicóloga/o exige CRP válido no formato 04/87168, atendimentos e disponibilidade.' };
    if (Array.isArray(body.specialties) && !body.specialties.some(x => SERVICES.includes(cleanText(x, 60)))) return { error: 'Perfil psicóloga/o exige pelo menos um atendimento.' };
    if (body.availability && ((body.availability.days !== undefined && !Array.isArray(body.availability.days)) || (body.availability.hours !== undefined && !Array.isArray(body.availability.hours)))) return { error: 'Disponibilidade inválida: dias e horários devem ser listas.' };
    if (body.availability && Array.isArray(body.availability.days) && !body.availability.days.length) return { error: 'Perfil psicóloga/o exige disponibilidade em pelo menos um dia útil.' };
    if (body.availability && Array.isArray(body.availability.hours) && !body.availability.hours.length) return { error: 'Perfil psicóloga/o exige pelo menos um horário de disponibilidade.' };
    const shareRaw = body.revenueSharePercent ?? existing?.revenueSharePercent;
    const share = shareRaw === '' || shareRaw === null || shareRaw === undefined ? null : Number(shareRaw);
    if (share !== null && (!Number.isFinite(share) || share < 0 || share > 100)) return { error: 'Percentual de repasse deve ficar entre 0 e 100.' };
    const avail = sanitizeAvailability(body.availability ?? existing?.availability);
    if (!avail.days.length || !avail.hours.length) return { error: 'Perfil psicóloga/o exige disponibilidade em dia útil e horário válidos.' };
    Object.assign(data, {
      crp, specialties: sanitizeSpecialties(body.specialties ?? existing?.specialties),
      bio: cleanText(body.bio ?? existing?.bio ?? '', 600),
      availability: avail,
      revenueSharePercent: share,
      bookable: body.bookable === undefined ? (existing?.bookable !== false) : Boolean(body.bookable),
    });
  } else {
    Object.assign(data, { crp: '', specialties: [], bio: '', availability: sanitizeAvailability(), revenueSharePercent: null, bookable: false });
  }
  return { data };
}
function parseManualPassword(body, { required = false } = {}) {
  const password = String(body.password ?? body.newPassword ?? '');
  const confirm = String(body.confirmPassword ?? body.confirmNewPassword ?? '');
  if (!password && !confirm) return required ? { error: 'Defina a senha inicial do funcionário.' } : { password: null };
  if (password !== confirm) return { error: 'A confirmação não confere com a senha definida.' };
  const err = validateNewPassword(password);
  if (err) return { error: err.replace('A nova senha', 'A senha') };
  return { password, mustChangePassword: true }; // servidor sempre força troca no 1º acesso
}

async function futureAppointmentsOfPsychologist(userId) {
  const appointments = await store.all('appointments');
  return appointments.filter(a => a.psychologistId === userId
    && ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > new Date());
}
async function activeAdminCount(excludeId = null) {
  const users = await store.all('users');
  return users.filter(u => hasRole(u, 'administrador_geral') && (u.status || 'active') === 'active' && u.id !== excludeId).length;
}
/* Detalhe do cliente: CPF completo/nascimento/endereço só para admin.
   Recepção vê o básico administrativo, sem identidade completa. */
app.get('/api/admin/clients/:id', requireAuth(['administrador_geral', 'recepcao', 'psicologo']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasRole(user, 'cliente')) return res.status(404).json({ error: 'Cliente não encontrado.' });
  const [users, appointments, payments, files] = await Promise.all([store.all('users'), store.all('appointments'), store.all('payments'), store.all('patient_files')]);
  if (!canAccessClientRecord(req.user, user, appointments)) {
    return res.status(403).json({ error: 'Você só acessa clientes atribuídos a você.', code: 'PERMISSION_DENIED' });
  }
  // Registros vinculados (mesmo e-mail/CPF) aparecem numa ficha só,
  // sem apagar nenhum registro nem perder agenda/financeiro.
  const linkedIds = duplicateClientIds(users.filter(u => hasRole(u, 'cliente')), user);
  const psychOnly = isPsychologistOnly(req.user);
  let own = appointments.filter(a => linkedIds.includes(a.clientId));
  if (psychOnly) own = own.filter(a => a.psychologistId === req.user.id);
  own.sort((a,b)=>String(b.slot).localeCompare(String(a.slot)));
  const ownPayments = payments.filter(pay => linkedIds.includes(pay.userId) && !isTestPayment(pay)
    && (!psychOnly || own.some(a => a.id === pay.appointmentId)));
  const visibleFiles = [];
  for (const file of files.filter(f => linkedIds.includes(f.patientId))) {
    const access = await patientFileAccess(req.user, file.patientId, file.category);
    if (!access.error) visibleFiles.push(patientFileSummary(file));
  }
  const origin = clientOrigin(user);
  res.json({
    client: {
      ...publicUser(user, {
        admin: isAdministradorGeral(req.user),
        patientDetail: isAdministradorGeral(req.user) || isPsychologistOnly(req.user),
      }),
      manual: origin === 'manual', origin, hasLogin: Boolean(user.passwordHash),
      linked: Boolean(user.passwordHash), linkedRecordIds: linkedIds,
      duplicateCount: linkedIds.length,
      unifiedStatus: clientUnifiedStatus(user), archived: clientArchived(user),
      active: user.active !== false && !clientArchived(user) && user.status !== 'inactive',
      assignedPsychologistId: user.assignedPsychologistId || null,
      assignedPsychologistName: user.assignedPsychologistName || '',
      stats: {
        totalAppointments: own.length, total: own.length,
        completed: own.filter(a=>a.status==='completed').length,
        noShows: own.filter(a=>a.status==='no_show').length,
        cancelled: own.filter(a=>a.status==='cancelled').length,
        upcoming: own.filter(a=>['confirmed','held'].includes(a.status) && new Date(a.slot)>new Date()).length,
        totalPaid: roundMoney(ownPayments.filter(pay=>pay.status==='paid').reduce((sum,pay)=>sum+pay.amount,0)),
        pendingAmount: roundMoney(own.filter(a=>['confirmed','held'].includes(a.status)).reduce((sum,a)=>sum+(a.remainingDue||0),0)),
        pending: roundMoney(own.filter(a=>['confirmed','held'].includes(a.status)).reduce((sum,a)=>sum+(a.remainingDue||0),0)),
        lastAppointmentAt: own[0]?.slot || null,
      },
    },
    appointments: own.map(a => unifiedAppointmentSummary(a, user, payments, req.user)),
    history: own.map(a => unifiedAppointmentSummary(a, user, payments, req.user)),
    payments: ownPayments.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))).map(manualPaymentSummary),
    files: visibleFiles.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))),
    permissions: {
      canEdit: hasAnyRole(req.user, ['administrador_geral', 'recepcao'])
        || (origin === 'manual' && hasRole(req.user, 'psicologo')),
      canSchedule: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']) && !clientArchived(user),
      canArchive: origin === 'manual' && !user.passwordHash
        && hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
      canFiles: hasAnyRole(req.user, ['administrador_geral', 'psicologo']),
      canMarkPaid: hasAnyRole(req.user, ['administrador_geral', 'recepcao', 'psicologo']),
    },
  });
}));
app.patch('/api/admin/clients/:id', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasRole(user, 'cliente')) return res.status(404).json({ error: 'Cliente não encontrado.' });
  const body = req.body || {};
  const name = body.name === undefined ? user.name : cleanText(body.name, 160);
  const phone = body.phone === undefined ? (user.phone || '') : cleanText(body.phone || '', 40);
  const email = body.email === undefined ? (user.email || '') : cleanEmail(body.email || '');
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome completo do cliente.' });
  if (email && !isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido ou deixe em branco.' });
  if (user.passwordHash && email !== (user.email || '') && !isAdministradorGeral(req.user)) {
    return res.status(403).json({ error: 'E-mail de acesso de conta com login só o administrador geral altera.', code: 'PERMISSION_DENIED' });
  }
  // Só nome/telefone/e-mail são editáveis do cliente; nascimento,
  // endereço e observações legados são preservados sem serem pedidos.
  // Recepção não recebe CPF completo: campo vazio preserva o salvo.
  if (!cpfDigits(body.cpf)) body.cpf = user.cpf || ''; // CPF não é mais pedido; legado preservado
  const identity = patientIdentity({ cpf: body.cpf }, user);
  if (identity.error) return res.status(400).json({ error: identity.error });
  const users = await store.all('users');
  // v102: registros vinculados da mesma pessoa (mesmo e-mail/CPF) não
  // são "outra conta" — editar nome/telefone mantendo o e-mail tem
  // que salvar. Conflito só com quem está fora do grupo vinculado.
  const linkedIds = duplicateClientIds(users.filter(u => hasRole(u, 'cliente')), user);
  if (identity.cpf && users.some(u => !linkedIds.includes(u.id) && cpfDigits(u.cpf) === identity.cpf)) {
    return res.status(409).json({ error: 'Já existe outro paciente/cliente com este CPF.', code: 'CPF_ALREADY_REGISTERED' });
  }
  if (email && users.some(u => !linkedIds.includes(u.id) && String(u.email || '').toLowerCase() === email)) {
    return res.status(409).json({ error: 'Já existe outra conta/paciente com este e-mail.', code: 'EMAIL_ALREADY_REGISTERED' });
  }
  const adminNotes = user.adminNotes || user.notesAdmin || '';
  const nextActive = body.active === undefined ? user.active !== false : Boolean(body.active);
  const updated = await store.update('users', user.id, {
    name, phone, email, cpf: identity.cpf, birthDate: identity.birthDate, address: identity.address,
    addressParts: identity.addressParts, active: nextActive,
    // "Cliente ativo = não" bloqueia de verdade: status acompanha e
    // sessões caem; reativar devolve o acesso (manual volta a manual).
    ...(body.active === undefined ? {} : nextActive
      ? { status: user.passwordHash ? 'active' : (user.status === 'archived' ? 'archived' : 'manual') }
      : { status: user.passwordHash ? 'inactive' : user.status }),
    adminNotes, notesAdmin: adminNotes,
  });
  if (body.active !== undefined && !nextActive) await invalidateUserSessions(user.id);
  await audit(req.user, 'client_updated', user.id);
  res.json({
    client: { ...publicUser(updated, { admin: isAdministradorGeral(req.user), patientDetail: isAdministradorGeral(req.user) }), manual: isManualPatient(updated), hasLogin: Boolean(updated.passwordHash) },
    message: 'Ficha do cliente atualizada.',
  });
}));
app.get('/api/admin/overview', requireAuth(['administrador_geral', 'administrativo', 'rh', 'recepcao']), wrap(async (req, res) => {
  await expireHolds();
  await backfillManualReceivables(req.user).catch(() => null);
  const [users, appointments, payments, userPlans, auditLog, invites, financeEntries, settings, emailQueue, scheduleRequests, waitlistEntries] = await Promise.all([
    store.all('users'), store.all('appointments'), store.all('payments'), store.all('user_plans'), store.all('audit_log'), store.all('invites'), store.all('finance_entries'), getSettings(), store.all('email_queue'),
    store.all('schedule_change_requests'), store.all('waitlist_entries'),
  ]);
  const role = primaryRole(req.user);
  const roles = userRoles(req.user);
  const canAdminGeral = roles.includes('administrador_geral');
  const canAdministrativo = roles.includes('administrativo');
  const canRecepcao = roles.includes('recepcao');
  const canRh = roles.includes('rh');
  const canFinanceRole = canAdminGeral || canAdministrativo;
  const normalizedUsers = users.map(withNormalizedRoles);
  const usersById = new Map(normalizedUsers.map(u => [u.id, u]));
  const paid = payments.filter(p => p.status === 'paid' && !isTestPayment(p));
  const pending = payments.filter(p => p.status === 'pending' && !isTestPayment(p) && paymentReachedCheckout(p));
  const testPayments = payments.filter(isTestPayment);
  const now = new Date();
  const todayKey = clinicDayKey(now);
  const monthKey = clinicMonthKey(now);
  const staff = normalizedUsers.filter(u => hasAnyRole(u, STAFF_ROLES));
  const clientsRaw = normalizedUsers.filter(u => hasRole(u, 'cliente') && !hasAnyRole(u, STAFF_ROLES));
  const apptCountByClient = new Map(); const upcomingByClient = new Map();
  for (const a of appointments) {
    apptCountByClient.set(a.clientId, (apptCountByClient.get(a.clientId) || 0) + 1);
    if (['confirmed','held'].includes(a.status) && new Date(a.slot) > now) {
      upcomingByClient.set(a.clientId, (upcomingByClient.get(a.clientId) || 0) + 1);
    }
  }
  const creditsByClient = new Map();
  for (const plan of userPlans) {
    if (plan.status === 'active' && new Date(plan.expiresAt) > now) {
      creditsByClient.set(plan.userId, (creditsByClient.get(plan.userId) || 0) + (plan.creditsRemaining || 0));
    }
  }
  const paidByClient = new Map(); const pendingByClient = new Map(); const nextByClient = new Map();
  for (const pay of payments) {
    if (isTestPayment(pay)) continue;
    if (pay.status === 'paid') paidByClient.set(pay.userId, (paidByClient.get(pay.userId) || 0) + pay.amount);
    if (pay.status === 'pending' && paymentReachedCheckout(pay)) pendingByClient.set(pay.userId, (pendingByClient.get(pay.userId) || 0) + pay.amount);
  }
  for (const a of appointments) {
    if (['confirmed','held'].includes(a.status) && new Date(a.slot) > now) {
      const cur = nextByClient.get(a.clientId);
      if (!cur || a.slot < cur) nextByClient.set(a.clientId, a.slot);
    }
  }
  // Lista única de clientes (site + manual), deduplicada visualmente
  // quando há registros vinculados pelo mesmo e-mail/CPF.
  const clients = groupDuplicateClients(clientsRaw).map(group => {
    const u = [...group].sort((a, b) =>
      Number(Boolean(b.passwordHash)) - Number(Boolean(a.passwordHash))
      || Number(clientArchived(a)) - Number(clientArchived(b))
      || (apptCountByClient.get(b.id) || 0) - (apptCountByClient.get(a.id) || 0))[0];
    const ids = group.map(x => x.id);
    const sumBy = (map) => ids.reduce((sum, id) => sum + (map.get(id) || 0), 0);
    const nextSlots = ids.map(id => nextByClient.get(id)).filter(Boolean).sort();
    const origin = group.some(x => clientOrigin(x) === 'manual') && !u.passwordHash ? 'manual'
      : clientOrigin(u);
    return {
      ...publicUser(u),
      manual: origin === 'manual', origin,
      hasLogin: Boolean(u.passwordHash), linked: Boolean(u.passwordHash),
      linkedRecordIds: ids, duplicateCount: ids.length,
      patientStatus: origin === 'manual' ? manualPatientStatus(u) : clientUnifiedStatus(u),
      unifiedStatus: clientUnifiedStatus(u), archived: clientArchived(u),
      active: u.active !== false && !clientArchived(u) && u.status !== 'inactive',
      assignedPsychologistId: u.assignedPsychologistId || null,
      assignedPsychologistName: u.assignedPsychologistName || '',
      appointmentsCount: sumBy(apptCountByClient),
      upcomingCount: sumBy(upcomingByClient),
      creditsRemaining: sumBy(creditsByClient),
      totalPaid: canFinanceRole ? roundMoney(sumBy(paidByClient)) : 0,
      pendingAmount: roundMoney(sumBy(pendingByClient)),
      nextAppointmentAt: nextSlots[0] || null,
    };
  });
  const alerts = [];
  if (pending.length) alerts.push({ type: 'payment', level: 'warning', title: `${pending.length} pagamento(s) pendente(s)`, detail: `${pending.reduce((s,p)=>s+p.amount,0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} aguardando confirmação.`, tab: 'finance' });
  const refundReviewPayments = payments.filter(pay => pay.needsRefundReview);
  if (refundReviewPayments.length && canFinanceRole) alerts.push({ type: 'refund_review', level: 'danger', title: `${refundReviewPayments.length} pagamento(s) para revisão de reembolso`, detail: 'Duplicidade, órfão, divergência ou estorno/contestação aguardando decisão no Financeiro.', tab: 'finance' });
  const heldSoon = appointments.filter(a => a.status === 'held' && new Date(a.holdExpiresAt) - now < PAYMENT_WAIT_MS && new Date(a.holdExpiresAt) > now);
  if (heldSoon.length) alerts.push({ type: 'hold', level: 'warning', title: `${heldSoon.length} reserva(s) expirando em até 10 min`, detail: 'Confira se o pagamento foi concluído antes de liberar o horário.', tab: 'appointments' });
  const unassigned = appointments.filter(a => ['confirmed','held'].includes(a.status) && !a.psychologistId);
  if (unassigned.length) alerts.push({ type: 'unassigned', level: 'danger', title: `${unassigned.length} consulta(s) sem psicóloga/o atribuída(o)`, detail: 'Atribua uma profissional na Agenda para ela ver a consulta e registrar anotações.', tab: 'appointments' });
  const pendingStaff = staff.filter(u => (u.status || 'active') === 'pending');
  if (pendingStaff.length) alerts.push({ type: 'staff', level: 'info', title: `${pendingStaff.length} funcionário(s) aguardando ativação`, detail: 'Eles receberam um link por e-mail para criar a própria senha. Reenvie o link em Equipe se necessário.', tab: 'team' });
  const noLink = appointments.filter(a => a.status === 'confirmed' && !a.sessionLink && new Date(a.slot) - now < 24 * 3600e3 && new Date(a.slot) > now);
  if (noLink.length) alerts.push({ type: 'session_link', level: 'warning', title: `${noLink.length} consulta(s) nas próximas 24h sem link`, detail: 'A psicóloga deve enviar o link entre 24h e 2h antes.', tab: 'appointments' });
  if (!MP_TOKEN) alerts.push({ type: 'mercadopago', level: 'info', title: 'Mercado Pago aguardando token', detail: 'Pagamentos reais ainda não estão ativos neste ambiente.', tab: 'settings' });
  const pendingScheduleRequests = scheduleRequests.filter(r => r.status === 'pending' && r.psychologistId !== req.user.id);
  if (pendingScheduleRequests.length && (canAdminGeral || canAdministrativo || canRecepcao)) {
    alerts.push({ type: 'schedule_change', level: 'warning', title: `${pendingScheduleRequests.length} solicitação(ões) de alteração de horário`, detail: 'Aprove ou recuse na Visão geral do painel.', tab: 'overview' });
  }
  const waitingList = waitlistEntries.filter(e => (e.status || 'waiting') === 'waiting');
  if (waitingList.length && (canAdminGeral || canRecepcao)) {
    alerts.push({ type: 'waitlist', level: 'info', title: `${waitingList.length} pessoa(s) na lista de espera`, detail: 'Confira contatos e horários preferidos na Visão geral.', tab: 'overview' });
  }
  const refundsPending = appointments.filter(a => refundRemainingAmount(a) > 0); // cancelamento ou redução de valor abaixo do pago (v102)
  if (refundsPending.length && canFinanceRole) alerts.push({ type: 'refund', level: 'danger', title: `${refundsPending.length} reembolso(s) pendente(s)`, detail: `${fmtBRL(refundsPending.reduce((s,a)=>s+refundRemainingAmount(a),0))} aguardando execução (Mercado Pago ou registro manual) em Financeiro → Reembolsos.`, tab: 'finance' });
  const canSeeAppointments = canAdminGeral || canRecepcao;
  const manualAppointmentsAll = appointments.filter(a => a.manual);
  const manualPendingUpcoming = manualAppointmentsAll.filter(a => a.status === 'confirmed'
    && a.remainingDue > 0 && new Date(a.slot) > now);
  if (manualPendingUpcoming.length && canFinanceRole) alerts.push({ type: 'manual_payment', level: 'warning', title: `${manualPendingUpcoming.length} consulta(s) manual(is) com pagamento pendente`, detail: `${fmtBRL(manualPendingUpcoming.reduce((s,a)=>s+(a.remainingDue||0),0))} a receber de agendamentos manuais futuros.`, tab: 'finance' });
  const financeStats = canFinanceRole ? {} : { revenuePaid: 0, revenueMonth: 0, paymentsPending: 0, paymentsPendingAmount: 0, manualRevenue: 0, manualExpenses: 0, testPaymentsPaid: 0, testPaymentsPending: 0, testPaymentsAmount: 0, refundsPending: 0, refundsPendingAmount: 0, refundsExecutedAmount: 0, manualPaidAmount: 0,
    // Recepção usa o agregado no KPI de Clientes; RH não recebe valor.
    ...(canRecepcao ? {} : { manualPendingAmount: 0 }) };
  // RH: só equipe/notificações — sem estatísticas clínicas nem de clientes.
  const rhStats = (canRh && !canAdminGeral && !canAdministrativo && !canRecepcao) ? {
    clients: 0, appointmentsToday: 0, appointmentsUpcoming: 0, appointmentsConfirmed: 0,
    appointmentsHeld: 0, completed: 0, noShows: 0, activePlans: 0, creditsOutstanding: 0,
    manualPatients: 0, manualPatientsArchived: 0, manualAppointmentsUpcoming: 0, manualPendingAmount: 0,
  } : {};
  const canSeeFinance = canFinanceRole;
  /* Escala: com ?view=<aba> a resposta traz só as listas daquela tela,
     paginadas/buscáveis (page/limit/q/status/date com prefixo por lista,
     ex.: appointmentsPage, clientsQ, paymentsStatus). Sem view, mantém o
     comportamento antigo (todas as listas) para compatibilidade. */
  const view = cleanText(req.query.view || '', 30);
  const scoped = Boolean(view);
  const listPage = (prefix, list, defaultLimit = 25) => {
    const paging = parsePagination(req.query, prefix, defaultLimit);
    if (!scoped && !paging.has) {
      return { items: list, pagination: { total: list.length, page: 1, limit: list.length, totalPages: 1, hasNext: false, hasPrev: false } };
    }
    return paginateList(list, paging);
  };
  const qOf = (prefix) => cleanText(req.query[prefix + 'Q'] || '', 120);
  const statusOf = (prefix) => cleanText(req.query[prefix + 'Status'] || '', 30);
  const dateOf = (prefix) => (parseDateKey(req.query[prefix + 'Date']) ? req.query[prefix + 'Date'] : '');

  let appointmentsList = canSeeAppointments ? [...appointments].sort((a, b) => a.slot.localeCompare(b.slot)) : [];
  let appointmentsFilter = null;
  if (scoped && view === 'appointments') {
    // Padrão (v57): só o dia atual. Nunca a lista inteira: o período é
    // hoje, próximos 7/30 dias ou data/período escolhido, sempre paginado.
    const q = qOf('appointments'); const st = statusOf('appointments'); const dt = dateOf('appointments');
    const psychId = cleanText(req.query.appointmentsPsychologistId || '', 80);
    // v102: filtro por pessoa (botão "Ver agendamentos" da ficha):
    // só consultas dela — incluindo registros vinculados (mesmo
    // e-mail/CPF) — em todas as datas/status, salvo filtro explícito.
    const clientId = cleanText(req.query.appointmentsClientId || '', 80);
    const clientUser = clientId
      ? normalizedUsers.find(u => u.id === clientId && hasRole(u, 'cliente') && !hasAnyRole(u, STAFF_ROLES))
      : null;
    const clientIds = clientId
      ? (clientUser ? duplicateClientIds(normalizedUsers.filter(u => hasRole(u, 'cliente')), clientUser) : [])
      : null;
    let range = cleanText(req.query.appointmentsRange || '', 20).toLowerCase();
    let from = parseDateKey(req.query.appointmentsFrom) ? req.query.appointmentsFrom : '';
    let to = parseDateKey(req.query.appointmentsTo) ? req.query.appointmentsTo : '';
    if (dt && !range) { range = 'custom'; from = dt; to = dt; }
    if (!['today', 'next7', 'next30', 'custom', 'all'].includes(range)) range = clientId ? 'all' : 'today';
    // "Todas as datas" só com filtro de pessoa; sem pessoa volta p/ hoje.
    if (range === 'all' && !clientId) range = 'today';
    if (range === 'today') { from = todayKey; to = todayKey; }
    else if (range === 'next7') { from = todayKey; to = addDaysToKey(todayKey, 6); }
    else if (range === 'next30') { from = todayKey; to = addDaysToKey(todayKey, 29); }
    else if (range === 'all') { from = ''; to = ''; }
    else { if (!from) from = todayKey; if (!to) to = from; if (to < from) [from, to] = [to, from]; }
    if (range !== 'all') {
      appointmentsList = appointmentsList.filter(a => { const k = clinicDayKey(a.slot); return k >= from && k <= to; });
    }
    if (clientIds) {
      appointmentsList = appointmentsList.filter(a => clientIds.includes(a.clientId));
      // Pessoa: próximas primeiro (crescente), depois histórico recente.
      const nowMs = now.getTime();
      appointmentsList.sort((a, b) => {
        const aFuture = new Date(a.slot).getTime() >= nowMs;
        const bFuture = new Date(b.slot).getTime() >= nowMs;
        if (aFuture !== bFuture) return aFuture ? -1 : 1;
        return aFuture ? a.slot.localeCompare(b.slot) : b.slot.localeCompare(a.slot);
      });
    }
    if (st) appointmentsList = appointmentsList.filter(a => a.status === st);
    if (psychId) appointmentsList = appointmentsList.filter(a => a.psychologistId === psychId);
    if (q) appointmentsList = appointmentsList.filter(a => matchesQuery(q, [a.clientName, a.service, a.psychologistName, a.clientEmail, a.clientPhone]));
    appointmentsFilter = { range, from: from || null, to: to || null, today: todayKey,
      clientId: clientId || null, clientName: clientUser ? clientUser.name : null };
  }
  const appointmentsResult = listPage('appointments', appointmentsList, 20);

  let clientsList = (canAdminGeral || canRecepcao) ? [...clients].sort((a, b) => a.name.localeCompare(b.name)) : [];
  if (scoped && view === 'clients') {
    const q = qOf('clients');
    const origin = cleanText(req.query.clientsOrigin || '', 20).toLowerCase();
    const status = cleanText(req.query.clientsStatus || '', 20).toLowerCase();
    if (['site', 'manual'].includes(origin)) clientsList = clientsList.filter(c => c.origin === origin);
    if (status === 'archived') clientsList = clientsList.filter(c => c.archived);
    else if (status === 'inactive') clientsList = clientsList.filter(c => c.unifiedStatus === 'inactive');
    else if (status === 'active') clientsList = clientsList.filter(c => ['active', 'linked'].includes(c.unifiedStatus));
    else if (status !== 'all') clientsList = clientsList.filter(c => !c.archived);
    if (q) clientsList = clientsList.filter(c => matchesQuery(q, [c.name, c.email, c.phone]));
  }
  const clientsResultRaw = listPage('clients', clientsList, 25);
  const clientsResult = { pagination: clientsResultRaw.pagination, items: clientsResultRaw.items };

  const wantFinanceLists = canSeeFinance && (!scoped || view === 'finance');
  let paymentsList = wantFinanceLists ? payments.map(pay => teamPaymentSummary(pay, usersById)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : [];
  if (scoped && view === 'finance') {
    const q = qOf('payments'); const st = statusOf('payments');
    if (st === 'review') paymentsList = paymentsList.filter(pay => pay.needsRefundReview);
    else if (st) paymentsList = paymentsList.filter(pay => pay.status === st);
    if (q) paymentsList = paymentsList.filter(pay => matchesQuery(q, [pay.description, pay.type, pay.clientName, pay.mpPaymentId]));
  }
  const paymentsResult = listPage('payments', paymentsList, 25);
  let userPlansList = wantFinanceLists ? userPlans.map(plan => teamPlanSummary(plan, usersById)) : [];
  if (scoped && view === 'finance') {
    const q = qOf('userPlans'); const st = statusOf('userPlans');
    if (st) userPlansList = userPlansList.filter(plan => plan.status === st);
    if (q) userPlansList = userPlansList.filter(plan => matchesQuery(q, [plan.planName, plan.status, plan.clientName]));
  }
  const userPlansResult = listPage('userPlans', userPlansList, 25);
  let financeEntriesList = wantFinanceLists ? [...financeEntries].sort((a,b)=>String(b.date).localeCompare(String(a.date))) : [];
  if (scoped && view === 'finance') {
    const q = qOf('financeEntries'); const st = statusOf('financeEntries');
    const type = cleanText(req.query.financeEntriesType || '', 20);
    if (type) financeEntriesList = financeEntriesList.filter(entry => entry.type === type);
    // Cancelados (exclusão lógica) só aparecem com filtro explícito.
    if (st) financeEntriesList = financeEntriesList.filter(entry => entry.status === st);
    else financeEntriesList = financeEntriesList.filter(entry => entry.status !== 'cancelled');
    if (q) financeEntriesList = financeEntriesList.filter(entry => matchesQuery(q, [entry.description, entry.category, entry.type]));
  } else if (wantFinanceLists) {
    financeEntriesList = financeEntriesList.filter(entry => entry.status !== 'cancelled');
  }
  const financeEntriesResultRaw = listPage('financeEntries', financeEntriesList, 25);
  const financeEntriesResult = {
    pagination: financeEntriesResultRaw.pagination,
    items: financeEntriesResultRaw.items.map(financeEntrySummary),
  };

  let auditList = canAdminGeral ? [...auditLog].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : [];
  if (scoped && view === 'audit') {
    const q = qOf('audit');
    if (q) auditList = auditList.filter(a => matchesQuery(q, [a.actorRole, a.action, a.detail]));
  } else if (!scoped) auditList = auditList.slice(0, 150);
  const auditResult = listPage('audit', auditList, 50);

  // Na tela nova (view) só reembolsos ainda pendentes, mais antigos primeiro,
  // para nenhum pendente ficar escondido atrás de reembolsos já executados.
  const refundsAll = canSeeFinance
    ? appointments.filter(a => (scoped
        ? refundRemainingAmount(a) > 0
        : (a.refundAmount > 0 || refundExecutedAmount(a) > 0)))
      .sort((a, b) => scoped
        ? String(a.cancelledAt || a.createdAt).localeCompare(String(b.cancelledAt || b.createdAt))
        : String(b.cancelledAt || b.createdAt).localeCompare(String(a.cancelledAt || a.createdAt)))
      .map(a => refundSummary(a, payments, usersById))
    : [];
  let refundsList = refundsAll;
  if (scoped && view === 'finance') {
    const q = qOf('refunds');
    if (q) refundsList = refundsList.filter(r => matchesQuery(q, [r.clientName, r.service]));
  }
  const refundsResult = listPage('refunds', refundsList, 25);

  const staffList = canAdminGeral ? staff.map(u => staffSummary(u, invites, emailQueue))
    : canRh ? staff.map(u => sanitizeStaffSummaryForActor(staffSummary(u, invites, emailQueue), req.user))
    : staff.filter(u => hasRole(u, 'psicologo')).map(u => ({ id: u.id, name: u.name, crp: u.crp || '', role: 'psicologo', roles: userRoles(u), status: u.status || 'active', bookable: u.bookable !== false }));
  // Na agenda só precisamos das psicólogas para atribuição; equipe completa
  // só na aba Equipe (ou no modo antigo sem view).
  const staffForView = !scoped || view === 'team' ? staffList
    : staffList.filter(u => hasRole(u, 'psicologo'));
  const manualPatientsAll = (canSeeFinance || canRecepcao)
    ? normalizedUsers.filter(isManualPatient).sort((a, b) => a.name.localeCompare(b.name))
      .map(p => manualPatientSummary(p, appointments, payments, req.user))
    : [];
  const manualAppointmentsAllSorted = (canSeeFinance || canRecepcao)
    ? [...manualAppointmentsAll].sort((a, b) => a.slot.localeCompare(b.slot))
      .map(a => manualAppointmentSummary(a, usersById.get(a.clientId), payments, req.user))
    : [];

  /* Financeiro profissional: fluxo realizado, contas futuras, categorias,
     vencimentos, saúde e DRE simples a partir dos dados reais. */
  const wantFinanceReport = canSeeFinance && (!scoped || view === 'finance');
  const financePeriodDays = [30,90,180,365].includes(Number(req.query.financePeriod)) ? Number(req.query.financePeriod) : 90;
  // Fronteira do período no fuso da clínica (dia civil), não no relógio UTC.
  const periodStartKey = clinicDayKey(new Date(now.getTime() - (financePeriodDays - 1) * 86400e3));
  const dayKeyOf = (v) => clinicDayKey(v);
  const keyOfValue = (v) => {
    if (!v) return '';
    const text = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const d = new Date(text);
    return Number.isFinite(d.getTime()) ? clinicDayKey(d) : '';
  };
  const inPeriod = (v) => { const k = keyOfValue(v); return Boolean(k) && k >= periodStartKey && k <= todayKey; };
  // Realizado pela data de baixa (settledAt); vencimento só p/ A pagar/receber.
  const entryRealizedKey = (e) => keyOfValue(e.settledAt) || keyOfValue(e.date);
  const entryInPeriod = (e) => { const k = entryRealizedKey(e); return Boolean(k) && k >= periodStartKey && k <= todayKey; };
  const entryInMonth = (e, key) => entryRealizedKey(e).slice(0, 7) === key;
  const refundEvents = [
    ...appointments.flatMap(a => {
      const hist = Array.isArray(a.refundHistory) ? a.refundHistory.filter(h => h.amount > 0 && ['completed','partial'].includes(h.status)) : [];
      if (hist.length) return hist.map(h => ({ amount: roundMoney(h.amount), date: h.createdAt || a.refundedAt || a.cancelledAt }));
      const executed = refundExecutedAmount(a);
      return executed > 0 ? [{ amount: executed, date: a.refundedAt || a.lastRefundAt || a.cancelledAt }] : [];
    }),
    // Estorno/contestação/duplicidade do MP: evento datado subtrai como reembolso.
    ...payments.flatMap(pay => activeReversalEvents(pay).map(e => ({ amount: roundMoney(e.amount), date: e.date }))),
  ].filter(x => x.date);
  const operationalEntries = financeEntries.filter(e => !e.appointmentId && e.status !== 'cancelled');
  const feeOf = (pay) => (pay.mpFeeAmount === null || pay.mpFeeAmount === undefined ? null : roundMoney(pay.mpFeeAmount));
  const feesInPeriod = roundMoney(paid.filter(pay => inPeriod(pay.paidAt || pay.createdAt) && feeOf(pay) !== null)
    .reduce((sum, pay) => sum + feeOf(pay), 0));
  const feesTotal = roundMoney(paid.filter(pay => feeOf(pay) !== null).reduce((sum, pay) => sum + feeOf(pay), 0));
  const paidEntries = operationalEntries.filter(e => e.status === 'paid');
  const pendingEntries = operationalEntries.filter(e => e.status === 'pending');
  const cashInPeriod = roundMoney(paid.filter(pay => inPeriod(pay.paidAt || pay.createdAt)).reduce((sum,pay)=>sum+pay.amount,0)
    + paidEntries.filter(e => e.type === 'revenue' && entryInPeriod(e)).reduce((sum,e)=>sum+e.amount,0));
  const cashOutPeriod = roundMoney(paidEntries.filter(e => e.type === 'expense' && entryInPeriod(e)).reduce((sum,e)=>sum+e.amount,0)
    + refundEvents.filter(r => inPeriod(r.date)).reduce((sum,r)=>sum+r.amount,0) + feesInPeriod);
  const monthRows = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 15));
    const key = clinicMonthKey(d);
    const inflow = roundMoney(paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === key).reduce((sum,pay)=>sum+pay.amount,0)
      + paidEntries.filter(e => e.type === 'revenue' && entryInMonth(e, key)).reduce((sum,e)=>sum+e.amount,0));
    const outflow = roundMoney(paidEntries.filter(e => e.type === 'expense' && entryInMonth(e, key)).reduce((sum,e)=>sum+e.amount,0)
      + refundEvents.filter(r => clinicMonthKey(r.date) === key).reduce((sum,r)=>sum+r.amount,0)
      + paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === key && feeOf(pay) !== null).reduce((sum,pay)=>sum+feeOf(pay),0));
    monthRows.push({ month: key, inflow, outflow, net: roundMoney(inflow - outflow) });
  }
  const categoryMap = new Map();
  for (const e of operationalEntries.filter(x => x.type === 'expense' && ['paid','pending'].includes(x.status))) {
    const name = cleanText(e.category, 80) || 'Sem categoria';
    const row = categoryMap.get(name) || { name, paid: 0, pending: 0, total: 0, count: 0 };
    row[e.status === 'paid' ? 'paid' : 'pending'] = roundMoney(row[e.status === 'paid' ? 'paid' : 'pending'] + e.amount);
    row.total = roundMoney(row.total + e.amount); row.count++;
    categoryMap.set(name, row);
  }
  const categories = [...categoryMap.values()].sort((a,b)=>b.total-a.total).slice(0,12);
  const dueState = (date) => {
    const key = String(date || '').slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return 'future';
    if (key < todayKey) return 'overdue';
    const limit = clinicDayKey(new Date(now.getTime() + 7 * 86400e3));
    return key <= limit ? 'due7' : 'future';
  };
  const payableItems = [
    ...pendingEntries.filter(e => e.type === 'expense').map(e => ({ id:e.id, kind:'entry', title:e.description, category:e.category || 'Sem categoria', amount:roundMoney(e.amount), dueDate:e.dueDate || e.date, dueState:dueState(e.dueDate || e.date) })),
    ...refundsPending.map(a => { const due = a.refundDueAt ? dayKeyOf(a.refundDueAt) : addDaysToKey(dayKeyOf(a.cancelledAt || now), 5); return { id:a.id, kind:'refund', title:`Reembolso · ${a.clientName || 'cliente'}`, category:'Reembolsos', amount:roundMoney(refundRemainingAmount(a)), dueDate:due, dueState:dueState(due) }; }),
  ].sort((a,b)=>String(a.dueDate).localeCompare(String(b.dueDate)));
  const appointmentReceivableIds = new Set(financeEntries.filter(e => e.appointmentId && e.type === 'revenue' && e.status === 'pending').map(e => e.appointmentId));
  const receivableItems = [
    ...pending.filter(pay => !appointmentReceivableIds.has(pay.appointmentId)).map(pay => ({ id:pay.id, kind:'payment', title:pay.description || 'Pagamento pendente', category:'Consultas e planos', amount:roundMoney(pay.amount), dueDate:dayKeyOf(pay.createdAt), dueState:dueState(dayKeyOf(pay.createdAt)) })),
    ...manualAppointmentsAll.filter(a => ['confirmed','completed','no_show'].includes(a.status) && manualUnpaidAmount(a) > 0
      && !appointmentReceivableIds.has(a.id)).map(a => ({ id:a.id, kind:'manual', appointmentPrice:roundMoney(a.price||0), appointmentPaidAmount:roundMoney(a.paidAmount||0), title:`Consulta manual · ${a.clientName || 'paciente'}`, category:'Clientes', amount:manualUnpaidAmount(a), dueDate:dayKeyOf(a.slot), dueState:dueState(dayKeyOf(a.slot)) })),
    // Saldo online (R$80) é Contas a Receber desde a confirmação, mesmo
    // antes de o cliente abrir o checkout e mesmo depois da consulta
    // (saldo vencido continua cobrável); dedupe com pagamento pendente
    // que já chegou ao checkout e com lançamento financeiro da consulta.
    ...appointments.filter(a => !a.manual && ['confirmed','completed','no_show'].includes(a.status) && a.remainingDue > 0
      && !appointmentReceivableIds.has(a.id)
      && !pending.some(pay => pay.appointmentId === a.id))
      .map(a => ({ id:a.id, kind:'balance', appointmentPrice:roundMoney(a.price||0), appointmentPaidAmount:roundMoney(a.paidAmount||0), title:`Saldo de consulta · ${a.clientName || 'cliente'}`, category:'Consultas e planos', amount:roundMoney(a.remainingDue || 0), dueDate:dayKeyOf(a.slot), dueState:dueState(dayKeyOf(a.slot)) })),
    ...financeEntries.filter(e => e.type === 'revenue' && e.status === 'pending').map(e => ({ id:e.id, kind:'entry', appointmentId:e.appointmentId || null, appointmentPrice:e.appointmentId ? roundMoney((appointments.find(a=>a.id===e.appointmentId)||{}).price || 0) : null, appointmentPaidAmount:e.appointmentId ? roundMoney((appointments.find(a=>a.id===e.appointmentId)||{}).paidAmount || 0) : null, title:e.description, category:e.category || 'Sem categoria', amount:roundMoney(e.amount), dueDate:e.dueDate || e.date, dueState:dueState(e.dueDate || e.date) })),
  ].sort((a,b)=>String(a.dueDate).localeCompare(String(b.dueDate)));
  const sumItems = (items, state) => roundMoney(items.filter(x => !state || x.dueState === state).reduce((sum,x)=>sum+x.amount,0));
  const drePaidMonth = paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === monthKey);
  const dreRevenue = roundMoney(drePaidMonth.reduce((sum,pay)=>sum+pay.amount,0)
    + paidEntries.filter(e => e.type === 'revenue' && entryInMonth(e, monthKey)).reduce((sum,e)=>sum+e.amount,0));
  const dreFees = roundMoney(drePaidMonth.filter(pay => feeOf(pay) !== null).reduce((sum,pay)=>sum+feeOf(pay),0));
  const dreFeeDataCount = drePaidMonth.filter(pay => feeOf(pay) !== null).length;
  const dreRefunds = roundMoney(refundEvents.filter(r => clinicMonthKey(r.date) === monthKey).reduce((sum,r)=>sum+r.amount,0));
  const dreExpenses = roundMoney(paidEntries.filter(e => e.type === 'expense' && entryInMonth(e, monthKey)).reduce((sum,e)=>sum+e.amount,0));
  const dreResult = roundMoney(dreRevenue - dreFees - dreRefunds - dreExpenses);
  const payableTotal = sumItems(payableItems); const receivableTotal = sumItems(receivableItems);
  const overduePayable = sumItems(payableItems, 'overdue');
  let healthScore = 100;
  if (dreResult < 0) healthScore -= 30;
  if (payableTotal > receivableTotal + Math.max(dreRevenue, 0)) healthScore -= 20;
  if (overduePayable > 0) healthScore -= 20;
  if (sumItems(payableItems, 'due7') > receivableTotal && payableTotal > 0) healthScore -= 10;
  if (dreRevenue > 0 && dreExpenses / dreRevenue > .8) healthScore -= 15;
  healthScore = Math.max(0, Math.min(100, healthScore));
  const revenues12Months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 15));
    const key = clinicMonthKey(d);
    revenues12Months.push({ month: key, revenue: roundMoney(
      paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === key).reduce((sum,pay)=>sum+pay.amount,0)
      + paidEntries.filter(e => e.type === 'revenue' && entryInMonth(e, key)).reduce((sum,e)=>sum+e.amount,0)),
      fees: roundMoney(paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === key && feeOf(pay) !== null).reduce((sum,pay)=>sum+feeOf(pay),0)) });
  }
  const clientRevenue = new Map();
  for (const pay of paid) {
    const client = usersById.get(pay.userId);
    const row = clientRevenue.get(pay.userId) || { clientId: pay.userId, name: client?.name || 'Cliente', amount: 0, payments: 0 };
    row.amount = roundMoney(row.amount + pay.amount); row.payments++; clientRevenue.set(pay.userId, row);
  }
  const topClients = [...clientRevenue.values()].sort((a,b)=>b.amount-a.amount).slice(0,10);
  const psychRevenue = new Map();
  const appointmentsById = new Map(appointments.map(a => [a.id, a]));
  for (const pay of paid) {
    const appt = appointmentsById.get(pay.appointmentId);
    if (!appt?.psychologistId) continue;
    const row = psychRevenue.get(appt.psychologistId) || { psychologistId: appt.psychologistId, name: appt.psychologistName || 'Psicóloga/o', amount: 0, appointments: 0 };
    row.amount = roundMoney(row.amount + pay.amount); row.appointments++; psychRevenue.set(appt.psychologistId, row);
  }
  const revenueByPsychologist = [...psychRevenue.values()].sort((a,b)=>b.amount-a.amount);
  const balance = roundMoney(paid.reduce((sum,pay)=>sum+pay.amount,0)
    + paidEntries.filter(e=>e.type==='revenue').reduce((sum,e)=>sum+e.amount,0)
    - paidEntries.filter(e=>e.type==='expense').reduce((sum,e)=>sum+e.amount,0)
    - refundEvents.reduce((sum,r)=>sum+r.amount,0) - feesTotal);
  const futureEntries = financeEntries.filter(e => e.status === 'pending')
    .sort((a,b)=>String(a.dueDate || a.date).localeCompare(String(b.dueDate || b.date)))
    .slice(0,200).map(e => ({ ...financeEntrySummary(e), dueDate: e.dueDate || e.date }));
  const todayAppointments = appointments.filter(a => clinicDayKey(a.slot) === todayKey)
    .sort((a,b)=>a.slot.localeCompare(b.slot))
    .map(a => ({ id: a.id, slot: a.slot, service: a.service, status: a.status, clientName: a.clientName || '', psychologistName: a.psychologistName || '', price: a.price || 0, paidAmount: a.paidAmount || 0, remainingDue: a.remainingDue || 0 }));
  const financeReport = wantFinanceReport ? {
    periodDays: financePeriodDays,
    cashflow: { inflow: cashInPeriod, outflow: cashOutPeriod, net: roundMoney(cashInPeriod - cashOutPeriod), fees: feesInPeriod, months: monthRows },
    categories,
    payable: { total: payableTotal, overdue: overduePayable, due7: sumItems(payableItems,'due7'), count: payableItems.length, truncated: payableItems.length > 200, items: payableItems.slice(0,200) },
    receivable: { total: receivableTotal, overdue: sumItems(receivableItems,'overdue'), due7: sumItems(receivableItems,'due7'), count: receivableItems.length, truncated: receivableItems.length > 200, items: receivableItems.slice(0,200) },
    dre: { month: monthKey, revenue: dreRevenue, fees: dreFees, netRevenue: roundMoney(dreRevenue - dreFees),
      feeDataCount: dreFeeDataCount, paidCount: drePaidMonth.length,
      refunds: dreRefunds, expenses: dreExpenses, result: dreResult,
      margin: dreRevenue > 0 ? roundMoney((dreResult / dreRevenue) * 100) : null },
    health: { score: healthScore, label: healthScore >= 80 ? 'Saudável' : healthScore >= 55 ? 'Atenção' : 'Crítica',
      projectedNet: roundMoney(receivableTotal - payableTotal) },
    balance, futureEntries, revenues12Months, topClients, revenueByPsychologist,
    todayAppointments, overdue: { payable: overduePayable, receivable: sumItems(receivableItems,'overdue') },
  } : null;
  const inView = (...views) => !scoped || views.includes(view);
  const funnel = (canAdminGeral || canAdministrativo) ? await funnelSummary().catch(() => null) : null;
  // Visão do dono (v151): só números reais das coleções existentes.
  // Enviado != fila; resposta de e-mail de empresa não é rastreada (null).
  const [outreachRows, waConvs, waMsgs] = await Promise.all([
    store.all('company_outreach').catch(() => []),
    store.all('whatsapp_conversations').catch(() => []),
    store.all('whatsapp_messages').catch(() => []),
  ]);
  const weekAgo = new Date(now.getTime() - 7 * 86400e3);
  const prevWeekAgo = new Date(now.getTime() - 14 * 86400e3);
  const inRange = (iso, from, to) => { const t = new Date(iso || 0).getTime(); return t >= from.getTime() && t < to.getTime(); };
  const clientIdsWithAppt = new Map();
  for (const a of [...appointments].sort((x, y) => String(x.slot).localeCompare(String(y.slot)))) {
    if (!clientIdsWithAppt.has(a.clientId)) clientIdsWithAppt.set(a.clientId, a);
  }
  const firstApptsWeek = [...clientIdsWithAppt.values()].filter(a => inRange(a.createdAt || a.slot, weekAgo, now)).length;
  const noNext = clients.filter(c => c.appointmentsCount > 0 && !c.upcomingCount && !c.archived).length;
  const receivablePending = financeEntries.filter(e => e.type === 'revenue' && e.status === 'pending');
  // Séries dos gráficos do dono (v152): só coleções existentes, zero honesto.
  const daySeries = (days, offset, valueOf) => Array.from({ length: days }, (_, i) => {
    const date = addDaysToKey(todayKey, offset + i);
    return { date, value: valueOf(date) };
  });
  const revenueByDay = new Map();
  for (const pay of paid) { const k = clinicDayKey(pay.paidAt || pay.createdAt); revenueByDay.set(k, roundMoney((revenueByDay.get(k) || 0) + pay.amount)); }
  for (const e of paidEntries.filter(x => x.type === 'revenue')) { const k = entryRealizedKey(e); if (k) revenueByDay.set(k, roundMoney((revenueByDay.get(k) || 0) + e.amount)); }
  const apptByDay = (statuses) => { const m = new Map(); for (const a of appointments) { if (!statuses.includes(a.status)) continue; const k = clinicDayKey(a.slot); m.set(k, (m.get(k) || 0) + 1); } return m; };
  const upcomingByDay = apptByDay(['confirmed', 'held']);
  const doneByDay = apptByDay(['completed', 'no_show']);
  const ownerCharts = {
    revenueDaily: daySeries(30, -29, d => revenueByDay.get(d) || 0),
    appointmentsNext7: daySeries(7, 0, d => upcomingByDay.get(d) || 0),
    appointmentsDone30: daySeries(30, -29, d => doneByDay.get(d) || 0),
    newClientsWeekly: Array.from({ length: 8 }, (_, i) => {
      const end = new Date(now.getTime() - (7 - i) * 7 * 86400e3);
      const start = new Date(end.getTime() - 7 * 86400e3);
      return { weekStart: clinicDayKey(start), value: clientsRaw.filter(u => inRange(u.createdAt, start, end)).length };
    }),
    financeMonth: { inflow: dreRevenue, outflow: roundMoney(dreExpenses + dreRefunds) },
    receivableBuckets: {
      overdue: sumItems(receivableItems, 'overdue'),
      due7: sumItems(receivableItems, 'due7'),
      future: sumItems(receivableItems, 'future'),
    },
  };
  const ownerSummary = {
    revenueToday: roundMoney(paid.filter(pay => clinicDayKey(pay.paidAt || pay.createdAt) === todayKey).reduce((sum, pay) => sum + pay.amount, 0)),
    revenueMonth: roundMoney(paid.filter(pay => clinicMonthKey(pay.paidAt || pay.createdAt) === monthKey).reduce((sum, pay) => sum + pay.amount, 0)),
    receivableOverdueAmount: roundMoney(receivablePending.filter(e => (e.dueDate || e.date || '') < todayKey).reduce((sum, e) => sum + e.amount, 0)),
    receivableOverdueCount: receivablePending.filter(e => (e.dueDate || e.date || '') < todayKey).length,
    receivableDueWeekAmount: roundMoney(receivablePending.filter(e => { const d = e.dueDate || e.date || ''; return d >= todayKey && d <= addDaysToKey(todayKey, 7); }).reduce((sum, e) => sum + e.amount, 0)),
    paymentsInReview: payments.filter(pay => pay.needsRefundReview).length,
    newClientsWeek: clientsRaw.filter(u => inRange(u.createdAt, weekAgo, now)).length,
    newClientsPrevWeek: clientsRaw.filter(u => inRange(u.createdAt, prevWeekAgo, weekAgo)).length,
    firstAppointmentsWeek: firstApptsWeek,
    clientsWithoutNext: noNext,
    outreach: {
      sent: outreachRows.filter(r => r.status === 'sent').length,
      sentWeek: outreachRows.filter(r => r.sentAt && inRange(r.sentAt, weekAgo, now)).length,
      queued: outreachRows.filter(r => ['queued', 'sending'].includes(r.status)).length,
      errors: outreachRows.filter(r => r.status === 'error' || r.error).length,
      optedOut: outreachRows.filter(r => r.status === 'opted_out').length,
      replies: null, // respostas ao e-mail de empresas não são rastreadas no sistema
    },
    whatsapp: {
      sentWeek: waMsgs.filter(m => m.direction === 'out' && inRange(m.timestamp || m.createdAt, weekAgo, now)).length,
      receivedWeek: waMsgs.filter(m => m.direction === 'in' && inRange(m.timestamp || m.createdAt, weekAgo, now)).length,
      needsHuman: waConvs.filter(c => c.needsHuman).length,
      unread: waConvs.reduce((sum, c) => sum + (c.unread || 0), 0),
    },
    emailQueuePending: emailQueue.filter(e => ['queued', 'pending', 'sending'].includes(e.status)).length,
    emailQueueFailed: emailQueue.filter(e => ['failed', 'error'].includes(e.status)).length,
    version: APP_VERSION,
    charts: ownerCharts,
  };
  res.json({
    // Admin/equipe NUNCA recebem anotações clínicas aqui.
    role, roles, roleLabel: roleLabelsFor(req.user).join(' + '), permissions: permissionsFor(req.user), roleMatrix: ROLE_MATRIX,
    stats: {
      clients: clients.length,
      appointmentsToday: appointments.filter(a => clinicDayKey(a.slot) === todayKey && ['confirmed','held'].includes(a.status)).length,
      appointmentsUpcoming: appointments.filter(a => ['confirmed','held'].includes(a.status) && new Date(a.slot) > now).length,
      appointmentsConfirmed: appointments.filter(a => a.status === 'confirmed').length,
      appointmentsHeld: appointments.filter(a => a.status === 'held').length,
      completed: appointments.filter(a => a.status === 'completed').length,
      noShows: appointments.filter(a => a.status === 'no_show').length,
      revenuePaid: paid.reduce((s, p) => s + p.amount, 0),
      revenueMonth: paid.filter(p => clinicMonthKey(p.paidAt || p.createdAt) === monthKey).reduce((s,p)=>s+p.amount,0),
      paymentsPending: pending.length,
      paymentsPendingAmount: pending.reduce((s,p)=>s+p.amount,0),
      activePlans: userPlans.filter(p => p.status === 'active' && new Date(p.expiresAt) > now).length,
      creditsOutstanding: userPlans.filter(p => p.status === 'active' && new Date(p.expiresAt) > now).reduce((s,p)=>s+(p.creditsRemaining||0),0),
      staffActive: staff.filter(u => (u.status || 'active') === 'active').length,
      staffPending: pendingStaff.length,
      psychologistsBookable: staff.filter(u => hasRole(u, 'psicologo') && u.bookable !== false && (u.status || 'active') !== 'inactive').length,
      manualRevenue: financeEntries.filter(e => e.type === 'revenue' && !e.appointmentId).reduce((s,e)=>s+e.amount,0),
      manualExpenses: financeEntries.filter(e => e.type === 'expense' && !e.appointmentId).reduce((s,e)=>s+e.amount,0),
      testPaymentsPaid: testPayments.filter(p => p.status === 'paid').length,
      testPaymentsPending: testPayments.filter(p => p.status === 'pending').length,
      testPaymentsAmount: testPayments.filter(p => p.status === 'paid').reduce((s,p)=>s+p.amount,0),
      refundsPending: refundsPending.length,
      refundsPendingAmount: roundMoney(refundsPending.reduce((s,a)=>s+refundRemainingAmount(a),0)),
      refundsExecutedAmount: roundMoney(appointments.reduce((s,a)=>s+refundExecutedAmount(a),0)),
      manualPatients: normalizedUsers.filter(u => isManualPatient(u) && manualPatientStatus(u) === 'active').length,
      manualPatientsArchived: normalizedUsers.filter(u => isManualPatient(u) && manualPatientStatus(u) === 'archived').length,
      manualAppointmentsUpcoming: manualAppointmentsAll.filter(a => a.status === 'confirmed' && new Date(a.slot) > now).length,
      manualPendingAmount: roundMoney(manualPendingUpcoming.reduce((s,a)=>s+(a.remainingDue||0),0)),
      manualPaidAmount: roundMoney(manualAppointmentsAll.reduce((s,a)=>s+(a.paidAmount||0),0)),
      ...financeStats, ...rhStats,
    },
    alerts: alerts.filter(a => {
      if (['payment', 'refund', 'manual_payment'].includes(a.type)) return canFinanceRole;
      if (a.type === 'staff') return canAdminGeral || canRh;
      if (a.type === 'mercadopago') return canAdminGeral;
      if (['hold', 'unassigned', 'session_link'].includes(a.type)) return canAdminGeral || canRecepcao;
      return true;
    }),
    operationToday: canSeeAppointments ? appointments.filter(a => clinicDayKey(a.slot) === todayKey).sort((a,b)=>a.slot.localeCompare(b.slot)).map(a => teamAppointmentSummary(a, req.user)) : [],
    upcoming: canSeeAppointments ? appointments.filter(a => ['confirmed','held'].includes(a.status) && new Date(a.slot) > now).sort((a,b)=>a.slot.localeCompare(b.slot)).slice(0, 12).map(a => teamAppointmentSummary(a, req.user)) : [],
    users: canAdminGeral && !scoped ? normalizedUsers.map(u => publicUser(u, { admin: true })) : [],
    staff: staffForView,
    clients: inView('clients') ? clientsResult.items : [],
    appointments: inView('appointments') ? appointmentsResult.items.map(a => teamAppointmentSummary(a, req.user)) : [],
    appointmentsFilter,
    payments: inView('finance') ? paymentsResult.items : [],
    userPlans: inView('finance') ? userPlansResult.items : [],
    financeEntries: inView('finance') ? financeEntriesResult.items : [],
    auditLog: inView('audit') ? auditResult.items : [],
    financeReport: inView('finance') ? financeReport : null,
    pagination: {
      appointments: appointmentsResult.pagination,
      clients: clientsResult.pagination,
      payments: paymentsResult.pagination,
      userPlans: userPlansResult.pagination,
      financeEntries: financeEntriesResult.pagination,
      audit: auditResult.pagination,
      refunds: refundsResult.pagination,
    },
    settings: canAdminGeral ? settings : { acceptNewBookings: settings.acceptNewBookings !== false },
    // Financeiro também enxerga reembolsos (sem agenda completa nem prontuário).
    refunds: inView('finance', 'overview') ? refundsResult.items : [],
    // Agenda manual para admin/financeiro (financeiro sem link de sessão
    // nem observações administrativas; ninguém recebe nota clínica).
    // Listas manuais completas só no modo antigo; nas telas novas quem
    // lista é /api/manual-patients paginado.
    manualPatients: scoped ? [] : manualPatientsAll,
    manualAppointments: scoped ? [] : manualAppointmentsAllSorted,
    mercadoPagoConfigured: Boolean(MP_TOKEN), mercadoPagoMode: mpTokenMode(),
    mercadoPagoWebhookSecretConfigured: Boolean(MP_WEBHOOK_SECRET),
    reminders: canAdminGeral ? reminderConfig() : null,
    notifications: await notificationsForUser(req.user.id),
    scheduleChangeRequests: (canAdminGeral || canAdministrativo || canRecepcao)
      ? scheduleRequests.filter(r => r.status === 'pending' || (r.status === 'approved' && (r.patientContactStatus || 'pending') !== 'done'))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map(r => scheduleChangeRequestSummary(r, appointments, normalizedUsers))
      : [],
    waitlistEntries: (canAdminGeral || canRecepcao)
      ? [...waitlistEntries].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .slice(0, 100).map(e => waitlistSummary(e, normalizedUsers))
      : [],
    funnel,
    ownerSummary: canFinanceRole || canRecepcao ? ownerSummary : null,
    store: store.kind,
  });
}));
app.get('/api/admin/staff', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const [users, invites, emailQueue] = await Promise.all([store.all('users'), store.all('invites'), store.all('email_queue')]);
  const q = cleanText(req.query.q, 120).toLowerCase();
  const role = req.query.role ? normalizeRole(cleanText(req.query.role, 40)) : '';
  const status = cleanText(req.query.status, 20);
  let staff = users.map(withNormalizedRoles).filter(u => hasAnyRole(u, STAFF_ROLES));
  if (q) staff = staff.filter(u => `${u.name} ${u.email} ${u.crp || ''} ${u.phone || ''}`.toLowerCase().includes(q));
  if (role) staff = staff.filter(u => hasRole(u, role));
  if (status) staff = staff.filter(u => (u.status || 'active') === status);
  const staffSorted = staff.map(u => sanitizeStaffSummaryForActor(staffSummary(u, invites, emailQueue), req.user)).sort((a,b)=>a.name.localeCompare(b.name));
  const staffPaging = parsePagination(req.query, '', 25);
  const staffResult = (staffPaging.has || hasListParams(req.query, ['q', 'role', 'status']))
    ? paginateList(staffSorted, staffPaging)
    : { items: staffSorted, pagination: { total: staffSorted.length, page: 1, limit: staffSorted.length, totalPages: 1, hasNext: false, hasPrev: false } };
  // Funcionário em edição vem sempre, mesmo fora da página atual.
  const editingStaff = req.query.editingId ? staffSorted.find(u => u.id === req.query.editingId) || null : null;
  res.json({ staff: staffResult.items, pagination: staffResult.pagination, total: staffResult.pagination.total, editingStaff, roles: isAdministradorGeral(req.user) ? STAFF_ROLES : STAFF_ROLES.filter(r => r !== ROLE_ADMINISTRADOR_GERAL), roleLabels: ROLE_LABELS, permissions: ROLE_PERMISSIONS, roleMatrix: ROLE_MATRIX, services: SERVICES, hours: HOURS });
}));
app.post('/api/admin/staff', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const body = req.body || {};
  const { data, error } = validateStaffPayload(body);
  if (error) return res.status(400).json({ error });
  const denial = staffManagementDenial(req.user, { nextRoles: data.roles, action: 'criar' });
  if (denial) return res.status(403).json({ error: denial, code: 'PERMISSION_DENIED' });
  if (isRh(req.user) && body.accessMode === 'manual') {
    return res.status(403).json({ error: 'RH cadastra somente por link de e-mail; senha manual é só do administrador geral.', code: 'PERMISSION_DENIED' });
  }
  if (isRh(req.user)) data.revenueSharePercent = null;
  const users = await store.all('users');
  if (users.some(u => u.email === data.email)) return res.status(409).json({ error: 'Já existe uma conta com este e-mail.' });
  if (data.cpf && users.some(u => cpfDigits(u.cpf) === data.cpf)) return res.status(409).json({ error: 'Já existe uma pessoa cadastrada com este CPF.', code: 'CPF_ALREADY_REGISTERED' });
  // Fluxo principal: link seguro por e-mail; o funcionário cria a própria senha.
  // Senha manual continua apenas como contingência secundária explícita.
  const accessMode = body.accessMode === 'manual' ? 'manual' : 'email_link';
  let passwordHash = '';
  let mustChangePassword = false;
  if (accessMode === 'manual') {
    const parsed = parseManualPassword(body, { required: true });
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    passwordHash = hashPassword(parsed.password);
    mustChangePassword = parsed.mustChangePassword;
  }
  const status = data.status === 'inactive' ? 'inactive' : (accessMode === 'manual' ? 'active' : 'pending');
  const user = await store.insert('users', {
    id: uid('usr'), ...data, status, passwordHash, mustChangePassword,
    passwordChangedAt: passwordHash ? nowIso() : null,
    createdAt: nowIso(), createdBy: req.user.id, lastLoginAt: null,
  });
  let invite = null;
  let emailRecord = null;
  if (accessMode === 'email_link' && status !== 'inactive') {
    invite = await makeInvite(req.user, user, 'activation');
    emailRecord = await sendStaffActivationEmail(user, invite);
  } else if (accessMode === 'manual' && status !== 'inactive' && !user.email.endsWith('@psisocial.local')) {
    emailRecord = await sendTemplateEmail(user.email, 'Bem-vinda(o) à equipe PSI Social', 'Conta de equipe criada', [
      `Olá, ${user.name.split(' ')[0]}.`,
      `Sua conta de ${roleLabelsFor(user).join(' + ')} na PSI Social foi criada pelo administrador.`,
      'Entre com seu e-mail e a senha inicial informada pelo administrador por canal seguro. Por segurança, a senha não é enviada neste e-mail.',
      mustChangePassword ? 'No primeiro acesso, o sistema pedirá a troca da senha inicial.' : '',
    ], 'staff_welcome', user.id);
  }
  await audit(req.user, 'staff_created', `${userRoles(user).join('+')}:${user.email}:access=${accessMode}`); // sem senha/token
  const [invites, emailQueue] = await Promise.all([store.all('invites'), store.all('email_queue')]);
  const emailStatus = emailRecord ? emailRecord.status : 'not_sent';
  res.status(201).json({
    staff: sanitizeStaffSummaryForActor(staffSummary(user, invites, emailQueue), req.user),
    invite: publicInviteResult(invite, emailRecord),
    accessMode, emailStatus,
    message: accessMode === 'manual'
      ? (status === 'active'
        ? 'Funcionário criado com senha manual (contingência) e já ativo.'
        : 'Funcionário criado como inativo, com senha manual definida. Reative para liberar o acesso.')
      : status === 'inactive'
        ? 'Funcionário cadastrado como inativo. Nenhum link foi enviado; reative e reenvie o link quando for liberar o acesso.'
        : emailStatus === 'sent' || emailStatus === 'sent_test'
          ? `Funcionário cadastrado. Enviamos um link seguro para ${user.email}; ele cria a própria senha. O link vale por 7 dias.`
          : emailStatus === 'pending'
            ? `Funcionário cadastrado como pendente. O e-mail com o link ficou pendente na fila; confira Configurações → E-mail automático e use Reenviar link se necessário.`
            : `Funcionário cadastrado como pendente, mas o e-mail com o link não foi entregue (${emailRecord?.error || 'erro no envio'}). Corrija o e-mail/configuração e use Reenviar link.`,
  });
}));
app.patch('/api/admin/staff/:id', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const existing = await store.get('users', req.params.id);
  if (!existing || !hasAnyRole(existing, STAFF_ROLES)) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const { data, error } = validateStaffPayload(req.body || {}, existing);
  if (error) return res.status(400).json({ error });
  const denial = staffManagementDenial(req.user, { target: existing, nextRoles: data.roles, action: 'editar' });
  if (denial) return res.status(403).json({ error: denial, code: 'PERMISSION_DENIED' });
  if (isRh(req.user)) data.revenueSharePercent = existing.revenueSharePercent ?? null;
  if (existing.id === req.user.id && (data.roles.join(',') !== userRoles(existing).join(',') || data.status !== (existing.status || 'active'))) {
    return res.status(400).json({ error: 'Você não pode alterar sua própria função ou desativar sua conta.' });
  }
  if (hasRole(existing, 'administrador_geral') && (existing.status || 'active') === 'active'
      && (!data.roles.includes('administrador_geral') || data.status !== 'active')
      && await activeAdminCount(existing.id) === 0) {
    return res.status(400).json({ error: 'Não é possível remover, rebaixar ou desativar o último administrador ativo.' });
  }
  if (hasRole(existing, 'psicologo') && (!data.roles.includes('psicologo') || data.status !== 'active')) {
    const future = await futureAppointmentsOfPsychologist(existing.id);
    if (future.length) {
      return res.status(409).json({
        error: `Esta psicóloga tem ${future.length} consulta(s) futura(s). Transfira ou cancele essas consultas antes de desativar/remover o perfil, para nenhum paciente ficar sem profissional.`,
        code: 'PSYCHOLOGIST_HAS_FUTURE_APPOINTMENTS', futureAppointments: future.length,
      });
    }
  }
  const parsedPassword = parseManualPassword(req.body || {});
  if (parsedPassword.error) return res.status(400).json({ error: parsedPassword.error });
  if (isRh(req.user) && parsedPassword.password) {
    return res.status(403).json({ error: 'RH não define senha manual; use Reenviar link por e-mail.', code: 'PERMISSION_DENIED' });
  }
  const users = await store.all('users');
  if (users.some(u => u.id !== existing.id && u.email === data.email)) return res.status(409).json({ error: 'Já existe outra conta com este e-mail.' });
  if (data.cpf && users.some(u => u.id !== existing.id && cpfDigits(u.cpf) === data.cpf)) return res.status(409).json({ error: 'Já existe outra pessoa cadastrada com este CPF.', code: 'CPF_ALREADY_REGISTERED' });
  const patch = { ...data };
  if (parsedPassword.password) {
    patch.passwordHash = hashPassword(parsedPassword.password);
    patch.passwordChangedAt = nowIso();
    patch.mustChangePassword = parsedPassword.mustChangePassword;
    if (patch.status === 'pending') patch.status = 'active';
  } else if (patch.status === 'active' && !existing.passwordHash) {
    patch.status = 'pending';
  }
  if (existing.passwordHash && data.email !== existing.email && !isAdministradorGeral(req.user)) {
    return res.status(403).json({ error: 'Troca de e-mail de conta ativa só pelo administrador geral.', code: 'PERMISSION_DENIED' });
  }
  const updated = await store.update('users', existing.id, patch);
  if (patch.status !== 'active' || parsedPassword.password || data.email !== existing.email) {
    await invalidateUserSessions(existing.id);
    await invalidateInvites(existing.id, parsedPassword.password ? 'manual_password' : data.email !== existing.email ? 'email_changed' : 'deactivated');
  }
  await audit(req.user, parsedPassword.password ? 'staff_updated_password_reset' : 'staff_updated', `${userRoles(updated).join('+')}:${updated.email}`); // sem senha
  let invite = null; let emailRecord = null;
  const emailChanged = existing.email !== updated.email;
  if (!parsedPassword.password && emailChanged && !updated.passwordHash && (updated.status || 'pending') === 'pending') {
    invite = await makeInvite(req.user, updated, 'activation');
    emailRecord = await sendStaffActivationEmail(updated, invite);
    await audit(req.user, 'staff_activation_link_resent', `${userRoles(updated).join('+')}:${updated.email}:email_changed`);
  }
  const [invites, emailQueue] = await Promise.all([store.all('invites'), store.all('email_queue')]);
  res.json({
    staff: sanitizeStaffSummaryForActor(staffSummary(updated, invites, emailQueue), req.user),
    invite: publicInviteResult(invite, emailRecord),
    emailStatus: emailRecord ? emailRecord.status : undefined,
    message: parsedPassword.password
      ? 'Cadastro atualizado e senha redefinida manualmente. Sessões antigas foram encerradas.'
      : invite
        ? `Cadastro atualizado. Enviamos um novo link de ativação para ${updated.email}; o link anterior foi invalidado.`
        : 'Cadastro atualizado.',
  });
}));
app.post('/api/admin/staff/:id/invite', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasAnyRole(user, STAFF_ROLES)) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const denial = staffManagementDenial(req.user, { target: user, action: 'convidar' });
  if (denial) return res.status(403).json({ error: denial, code: 'PERMISSION_DENIED' });
  if ((user.status || 'active') === 'inactive') return res.status(400).json({ error: 'Reative o funcionário antes de enviar um novo link.' });
  if (!isEmail(user.email) || user.email.endsWith('@psisocial.local')) {
    return res.status(400).json({ error: 'Atualize o e-mail real do funcionário antes de enviar o link de ativação.' });
  }
  const purpose = user.passwordHash ? 'reset' : 'activation';
  const invite = await makeInvite(req.user, user, purpose);
  const emailRecord = await sendStaffActivationEmail(user, invite);
  await audit(req.user, purpose === 'reset' ? 'staff_access_reset_link_sent' : 'staff_activation_link_resent', `${userRoles(user).join('+')}:${user.email}`);
  const [invites, emailQueue] = await Promise.all([store.all('invites'), store.all('email_queue')]);
  const emailStatus = emailRecord ? emailRecord.status : 'not_sent';
  res.status(201).json({
    staff: sanitizeStaffSummaryForActor(staffSummary(user, invites, emailQueue), req.user),
    invite: publicInviteResult(invite, emailRecord),
    emailStatus,
    message: emailStatus === 'sent' || emailStatus === 'sent_test'
      ? (purpose === 'reset'
        ? `Link para criar uma nova senha enviado para ${user.email}. O link anterior foi invalidado e vale por 1 hora.`
        : `Novo link de ativação enviado para ${user.email}. O link anterior foi invalidado e vale por 7 dias.`)
      : emailStatus === 'pending'
        ? 'Novo link gerado, mas o e-mail ficou pendente na fila. Confira Configurações → E-mail automático.'
        : `Novo link gerado, mas o e-mail não foi entregue (${emailRecord?.error || 'erro no envio'}). Corrija a configuração e reenvie.`,
  });
}));
app.post('/api/admin/staff/:id/status', requireAuth(['administrador_geral', 'rh']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasAnyRole(user, STAFF_ROLES)) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const denial = staffManagementDenial(req.user, { target: user, action: 'ativar/desativar' });
  if (denial) return res.status(403).json({ error: denial, code: 'PERMISSION_DENIED' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'Você não pode desativar sua própria conta.' });
  if (hasRole(user, 'administrador_geral') && (user.status || 'active') === 'active'
      && cleanText((req.body || {}).status, 20) !== 'active'
      && await activeAdminCount(user.id) === 0) {
    return res.status(400).json({ error: 'Não é possível desativar o último administrador ativo.' });
  }
  const status = cleanText((req.body || {}).status, 20);
  if (!['active', 'inactive', 'pending'].includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  const nextStatus = status === 'active' && !user.passwordHash ? 'pending' : status;
  if (hasRole(user, 'psicologo') && nextStatus !== 'active') {
    const future = await futureAppointmentsOfPsychologist(user.id);
    if (future.length) {
      return res.status(409).json({
        error: `Esta psicóloga tem ${future.length} consulta(s) futura(s). Transfira ou cancele essas consultas antes de desativar, para nenhum paciente ficar sem profissional.`,
        code: 'PSYCHOLOGIST_HAS_FUTURE_APPOINTMENTS', futureAppointments: future.length,
      });
    }
  }
  const updated = await store.update('users', user.id, { status: nextStatus, active: nextStatus !== 'inactive', terminationDate: nextStatus === 'inactive' ? (user.terminationDate || clinicDayKey(new Date())) : (user.terminationDate || '') });
  if (nextStatus !== 'active') { await invalidateUserSessions(user.id); if (nextStatus === 'inactive') await invalidateInvites(user.id, 'deactivated'); }
  await audit(req.user, 'staff_status_changed', `${user.email}:${nextStatus}`);
  const [invites, emailQueue] = await Promise.all([store.all('invites'), store.all('email_queue')]);
  res.json({ staff: sanitizeStaffSummaryForActor(staffSummary(updated, invites, emailQueue), req.user), message: nextStatus === 'inactive' ? 'Funcionário desativado e sessões encerradas.' : 'Status atualizado.' });
}));
app.post('/api/admin/staff/:id/reset-password', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasAnyRole(user, STAFF_ROLES)) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  const parsed = parseManualPassword(req.body || {}, { required: true });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const updated = await store.update('users', user.id, {
    passwordHash: hashPassword(parsed.password), passwordChangedAt: nowIso(),
    mustChangePassword: parsed.mustChangePassword,
    status: (user.status || 'active') === 'pending' ? 'active' : user.status,
  });
  await invalidateUserSessions(user.id);
  const invites = await store.all('invites');
  for (const inv of invites.filter(i => i.userId === user.id && !i.usedAt)) {
    await store.update('invites', inv.id, { usedAt: nowIso(), invalidatedAt: nowIso(), invalidatedReason: 'manual_password_reset' });
  }
  await audit(req.user, 'staff_password_reset_manual', `${userRoles(updated).join('+')}:${updated.email}`); // sem senha
  res.json({ staff: staffSummary(updated, [], await store.all('email_queue')), message: (user.status || 'active') === 'inactive'
      ? 'Senha redefinida manualmente, mas o funcionário continua inativo: reative para liberar o acesso. Sessões antigas foram encerradas.'
      : 'Senha redefinida manualmente. O funcionário já entra com a nova senha; sessões antigas foram encerradas.' });
}));
app.delete('/api/admin/staff/:id', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const user = await store.get('users', req.params.id);
  if (!user || !hasAnyRole(user, STAFF_ROLES)) return res.status(404).json({ error: 'Funcionário não encontrado.' });
  if (user.id === req.user.id) return res.status(400).json({ error: 'Você não pode excluir sua própria conta.' });
  if (hasRole(user, 'administrador_geral') && await activeAdminCount(user.id) === 0 && (user.status || 'active') === 'active') {
    return res.status(400).json({ error: 'Não é possível excluir o último administrador ativo.' });
  }
  if (hasRole(user, 'administrador_geral')) {
    const users = await store.all('users');
    if (users.filter(u => hasRole(u, 'administrador_geral')).length <= 1) {
      return res.status(400).json({ error: 'Não é possível excluir o último administrador.' });
    }
  }
  const confirmName = cleanText((req.body || {}).confirmName, 160);
  if ((req.body || {}).confirm !== true || confirmName.toLowerCase() !== String(user.name).trim().toLowerCase()) {
    return res.status(400).json({ error: 'Confirmação forte necessária: confirme e digite o nome completo do funcionário.' });
  }
  const anonRef = `deleted_${sha(user.id).slice(0, 16)}`;
  // Consultas/financeiro históricos: manter registro anonimizado, sem dados pessoais.
  for (const a of (await store.all('appointments')).filter(x => x.psychologistId === user.id)) {
    const future = ['confirmed', 'held'].includes(a.status) && new Date(a.slot) > new Date();
    await store.update('appointments', a.id, {
      psychologistId: future ? null : anonRef,
      psychologistName: future ? '' : 'Profissional removida(o)',
      psychologistCrp: '',
      psychologistDeleted: true,
      sessionLink: future ? '' : a.sessionLink,
    });
  }
  for (const pay of (await store.all('payments')).filter(x => x.userId === user.id)) {
    await store.update('payments', pay.id, { userId: anonRef, userDeleted: true });
  }
  for (const entry of (await store.all('finance_entries')).filter(x => x.createdBy === user.id)) {
    await store.update('finance_entries', entry.id, { createdBy: anonRef });
  }
  // Prontuário: preservar registro legal anonimizado; admin nunca recebe conteúdo.
  for (const note of (await store.all('clinical_notes')).filter(x => x.psychologistId === user.id)) {
    await store.update('clinical_notes', note.id, { psychologistId: anonRef, psychologistDeleted: true });
  }
  // Auditoria antiga: anonimizar ator e remover nome/e-mail dos detalhes.
  for (const log of await store.all('audit_log')) {
    const patch = {};
    if (log.actorId === user.id) patch.actorId = anonRef;
    let detail = String(log.detail || '');
    if (user.email) detail = detail.split(user.email).join('[removido]');
    if (user.name) detail = detail.split(user.name).join('[removido]');
    if (detail !== String(log.detail || '')) patch.detail = detail;
    if (Object.keys(patch).length) await store.update('audit_log', log.id, patch);
  }
  for (const r of (await store.all('schedule_change_requests')).filter(x => x.psychologistId === user.id)) {
    await store.update('schedule_change_requests', r.id, {
      psychologistId: anonRef, psychologistName: 'Profissional removida(o)',
      ...(r.status === 'pending' ? { status: 'rejected', decisionNote: 'Profissional removida da equipe.' } : {}),
    });
  }
  for (const u of (await store.all('users')).filter(x => x.assignedPsychologistId === user.id || x.createdBy === user.id)) {
    await store.update('users', u.id, {
      ...(u.assignedPsychologistId === user.id ? { assignedPsychologistId: null, assignedPsychologistName: '' } : {}),
      ...(u.createdBy === user.id ? { createdBy: anonRef } : {}),
    });
  }
  for (const f of (await store.all('patient_files')).filter(x => x.uploadedBy === user.id)) {
    await store.update('patient_files', f.id, { uploadedBy: anonRef });
  }
  for (const n of (await store.all('notifications')).filter(x => x.senderId === user.id)) {
    await store.update('notifications', n.id, { senderId: anonRef, senderName: 'Profissional removida(o)' });
  }
  for (const e of (await store.all('finance_entries')).filter(x => x.psychologistId === user.id)) {
    await store.update('finance_entries', e.id, { psychologistId: anonRef });
  }
  for (const w of (await store.all('waitlist_entries')).filter(x => x.createdBy === user.id || x.psychologistId === user.id)) {
    await store.update('waitlist_entries', w.id, {
      ...(w.createdBy === user.id ? { createdBy: anonRef } : {}),
      ...(w.psychologistId === user.id ? { psychologistId: null, psychologistName: '' } : {}),
    });
  }
  for (const a of (await store.all('appointments')).filter(x => x.createdBy === user.id || x.cancelledBy === user.id)) {
    await store.update('appointments', a.id, {
      ...(a.createdBy === user.id ? { createdBy: anonRef } : {}),
      ...(a.cancelledBy === user.id ? { cancelledBy: anonRef } : {}),
    });
  }
  for (const pay of (await store.all('payments')).filter(x => x.markedBy === user.id)) {
    await store.update('payments', pay.id, { markedBy: anonRef });
  }
  await invalidateUserSessions(user.id);
  for (const inv of (await store.all('invites')).filter(i => i.userId === user.id || i.email === user.email)) {
    await store.remove('invites', inv.id);
  }
  for (const file of (await store.all('employee_files')).filter(x => x.employeeId === user.id)) await store.remove('employee_files', file.id);
  for (const n of (await store.all('notifications')).filter(x => x.userId === user.id)) await store.remove('notifications', n.id);
  await store.remove('users', user.id);
  await audit(req.user, 'staff_deleted_permanent', `${userRoles(user).join('+')}:${anonRef}`); // sem nome/e-mail/senha
  res.json({ ok: true, message: 'Funcionário excluído definitivamente. Acesso, sessões e convites foram removidos; históricos legais/financeiros foram anonimizados.' });
}));
app.patch('/api/admin/appointments/:id' , requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  const body = req.body || {};
  const patch = {};
  const changed = [];
  if (body.psychologistId !== undefined) {
    if (!body.psychologistId) return res.status(400).json({ error: 'Escolha a psicóloga/o.' });
    const psych = await store.get('users', body.psychologistId);
    if (!psych || !hasRole(psych, 'psicologo') || (psych.status || 'active') !== 'active' || !normalizeCrp(psych.crp)) return res.status(400).json({ error: 'Psicóloga/o inválida(o), não ativa(o) ou sem CRP válido.' });
    if (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date()) {
      return res.status(409).json({ error: 'Transferência só em consulta ativa futura.' });
    }
    if (psych.id === req.user.id && hasRole(req.user, 'administrador_geral') && appt.psychologistId !== req.user.id) {
      return res.status(403).json({ error: 'Administrador geral não pode se autoatribuir consulta para acessar prontuário.' });
    }
    if (!sanitizeSpecialties(psych.specialties).includes(appt.service)) {
      return res.status(400).json({ error: 'Este atendimento não está disponível com a profissional escolhida.' });
    }
    if (psych.id !== appt.psychologistId) {
      const conflict = await findManualAppointmentConflict({
        psychologistId: psych.id, patientId: null, slotDate: new Date(appt.slot), excludeId: appt.id,
      });
      if (conflict) return res.status(409).json({ error: 'A profissional escolhida já tem consulta neste horário (sessão de 50 minutos).', code: 'APPOINTMENT_CONFLICT' });
    }
    patch.psychologistId = psych.id; patch.psychologistName = psych.name; patch.psychologistCrp = psych.crp || '';
    // Troca de profissional OU reenvio para a mesma que recusou: volta a pendente.
    if (psych.id !== appt.psychologistId || appt.psychologistDecision === 'rejected') {
      Object.assign(patch, { psychologistDecision: 'pending', psychologistDecisionAt: null, psychologistDecisionBy: null, needsReassignment: false, sessionLink: '', psychNotifiedAt: nowIso() });
    }
    changed.push('psychologist');
  }
  if (body.sessionLink !== undefined) {
    const link = cleanText(body.sessionLink || '', 500);
    if (link && !/^https:\/\/[^\s]+$/i.test(link)) return res.status(400).json({ error: 'O link da sessão deve ser um endereço https:// válido.' });
    if (link && (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date())) {
      return res.status(409).json({ error: 'Link da sessão só em consulta ativa futura.' });
    }
    patch.sessionLink = link; changed.push('sessionLink');
  }
  const attendance = body.attendance || body.status;
  if (attendance !== undefined) {
    if (!['completed', 'no_show', 'confirmed'].includes(attendance)) {
      return res.status(400).json({ error: 'Presença administrativa aceita: confirmed, completed ou no_show.' });
    }
    if (['completed', 'no_show'].includes(attendance) && new Date(appt.slot) > new Date()) {
      return res.status(400).json({ error: 'Presença/falta só pode ser registrada a partir do horário da consulta.' });
    }
    if (['completed', 'no_show'].includes(attendance) && appt.status !== 'confirmed') {
      return res.status(409).json({ error: 'Presença/falta só em consulta reservada/confirmada.' });
    }
    if (attendance === 'confirmed' && !['confirmed', 'held'].includes(appt.status)) {
      return res.status(409).json({ error: 'Consulta encerrada não volta para confirmada por aqui.' });
    }
    patch.status = attendance; patch.attendanceRecordedAt = nowIso(); patch.attendanceRecordedBy = req.user.id; patch.attendancePreviousStatus = appt.status; changed.push('attendance');
  }
  if (!changed.length) return res.status(400).json({ error: 'Informe psicóloga/o, link da sessão ou presença.' });
  const updated = await store.update('appointments', appt.id, patch);
  await audit(req.user, 'admin_appointment_updated', `${appt.id}:${changed.join(',')}`);
  if (changed.includes('psychologist') && (patch.psychologistId !== appt.psychologistId || appt.psychologistDecision === 'rejected')) {
    await createInternalNotifications({ userIds: [patch.psychologistId], type: 'novo_agendamento', title: 'Novo agendamento atribuído', body: `${updated.clientName || 'Paciente'} · ${updated.service || 'Consulta'} · ${fmtDateTimeBr(updated.slot)}. Já está na sua agenda/lista; Aceitar confirma que você viu.`, tab: 'psychAgenda', relatedId: updated.id, sender: req.user }).catch(() => null);
  }
  let emailRecord = null;
  if (patch.sessionLink && patch.sessionLink !== appt.sessionLink && body.sendEmail !== false) {
    const client = await store.get('users', appt.clientId).catch(() => null);
    if (client && client.email) {
      emailRecord = await sendTemplateEmail(client.email, 'Link da sua sessão — PSI Social', 'Link da sessão online', [
        `Olá, ${client.name.split(' ')[0]}.`,
        ...appointmentLines(updated),
        `Link da sessão: ${patch.sessionLink}`,
        'Entre em ambiente reservado, com boa conexão, alguns minutos antes do horário.',
      ], 'session_link', appt.id);
    }
  }
  res.json({
    appointment: teamAppointmentSummary(updated, req.user), emailed: Boolean(emailRecord),
    message: changed.includes('psychologist') ? 'Profissional atribuída à consulta.' : 'Consulta atualizada pela recepção/administração.',
  });
}));
app.post('/api/admin/appointments/:id/session-link', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  const link = cleanText((req.body || {}).sessionLink || '', 500);
  if (!/^https:\/\/[^\s]+$/i.test(link)) return res.status(400).json({ error: 'Informe um link de sessão https:// válido.' });
  if (!['confirmed', 'held'].includes(appt.status) || new Date(appt.slot) <= new Date()) {
    return res.status(409).json({ error: 'Link da sessão só em consulta ativa futura.' });
  }
  const updated = await store.update('appointments', appt.id, { sessionLink: link });
  await audit(req.user, 'session_link_saved_by_reception', appt.id);
  let emailRecord = null;
  if ((req.body || {}).sendEmail !== false) {
    const client = await store.get('users', appt.clientId).catch(() => null);
    if (client && client.email) {
      emailRecord = await sendTemplateEmail(client.email, 'Link da sua sessão — PSI Social', 'Link da sessão online', [
        `Olá, ${client.name.split(' ')[0]}.`,
        ...appointmentLines(updated),
        `Link da sessão: ${link}`,
        'Entre em ambiente reservado, com boa conexão, alguns minutos antes do horário.',
      ], 'session_link', appt.id);
    }
  }
  res.json({ appointment: teamAppointmentSummary(updated, req.user), emailed: Boolean(emailRecord), message: 'Link da sessão salvo e enviado ao cliente.' });
}));
app.post('/api/admin/appointments/:id/reminder', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  if (!['confirmed', 'held'].includes(appt.status)) return res.status(400).json({ error: 'Lembrete somente para consulta reservada/confirmada.' });
  const client = await store.get('users', appt.clientId).catch(() => null);
  if (!client || !isEmail(client.email)) return res.status(400).json({ error: 'Cliente sem e-mail válido para lembrete.' });
  // Cooldown de 10 min por consulta: clique repetido/duplo não vira spam.
  // Vale o carimbo na consulta e, para registros antigos, a fila de e-mail.
  const MANUAL_REMINDER_COOLDOWN_MS = 10 * 60e3;
  const lastManualAt = Math.max(
    new Date(appt.manualReminderLastAt || 0).getTime() || 0,
    ...(await store.all('email_queue'))
      .filter(m => m.type === 'manual_session_reminder'
        && String(m.relatedId || '').startsWith(`${appt.id}:`)
        && ['sent', 'sent_test', 'pending'].includes(m.status))
      .map(m => new Date(m.createdAt).getTime() || 0),
  );
  const cooldownLeftMs = MANUAL_REMINDER_COOLDOWN_MS - (Date.now() - lastManualAt);
  if (lastManualAt && cooldownLeftMs > 0) {
    res.setHeader('Retry-After', String(Math.ceil(cooldownLeftMs / 1000)));
    return res.status(409).json({
      error: `Lembrete já enviado há pouco para esta consulta. Aguarde ${Math.ceil(cooldownLeftMs / 60e3)} minuto(s) para enviar outro.`,
      code: 'REMINDER_COOLDOWN',
    });
  }
  const record = await sendTemplateEmail(client.email, 'Lembrete da sua consulta — PSI Social', 'Lembrete de consulta online', [
    `Olá, ${client.name.split(' ')[0]}.`,
    ...appointmentLines(appt),
    appt.sessionLink ? `Link da sessão: ${appt.sessionLink}` : 'O link da sessão será enviado entre 24h e 2h antes do horário.',
    appt.remainingDue > 0 ? `Há saldo pendente de ${fmtBRL(appt.remainingDue)}; confira na sua área ou fale com a clínica.` : '',
  ], 'manual_session_reminder', `${appt.id}:${nowIso()}`);
  if (record && ['sent', 'sent_test', 'pending'].includes(record.status)) {
    await store.update('appointments', appt.id, { manualReminderLastAt: nowIso() }).catch(() => null);
  }
  await audit(req.user, 'session_reminder_sent_by_reception', appt.id);
  res.json({ ok: true, emailed: Boolean(record), emailStatus: record ? record.status : 'not_sent', message: 'Lembrete enviado ao cliente.' });
}));

/* Lista de espera administrativa (sem conteúdo clínico): recepção e
   administrador geral cadastram/acompanham; ninguém mais acessa. */
function waitlistSummary(entry, users = []) {
  const psych = users.find(u => u.id === entry.psychologistId) || null;
  return {
    id: entry.id, name: entry.name, email: entry.email || '', phone: entry.phone || '',
    service: entry.service || '', psychologistId: entry.psychologistId || null,
    psychologistName: psych ? psych.name : (entry.psychologistName || ''),
    preferredTimes: entry.preferredTimes || '', notes: entry.notes || '',
    status: entry.status || 'waiting', createdBy: entry.createdBy || null,
    createdAt: entry.createdAt, updatedAt: entry.updatedAt || null,
    contactedAt: entry.contactedAt || null,
  };
}
app.get('/api/waitlist', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const [entries, users] = await Promise.all([store.all('waitlist_entries'), store.all('users')]);
  const status = cleanText(req.query.status || '', 30);
  let list = [...entries].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (status) list = list.filter(e => (e.status || 'waiting') === status);
  res.json({ entries: list.slice(0, 200).map(e => waitlistSummary(e, users)) });
}));
app.post('/api/waitlist', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const body = req.body || {};
  const name = cleanText(body.name || '', 160);
  const email = cleanEmail(body.email || '');
  const phone = cleanText(body.phone || '', 40);
  if (name.length < 2) return res.status(400).json({ error: 'Informe o nome para a lista de espera.' });
  if (!email && !phone) return res.status(400).json({ error: 'Informe e-mail ou telefone de contato.' });
  if (email && !isEmail(email)) return res.status(400).json({ error: 'Informe um e-mail válido ou deixe em branco.' });
  const service = cleanText(body.service || '', 60);
  if (service && !SERVICES.includes(service)) return res.status(400).json({ error: 'Escolha um atendimento válido.' });
  let psych = null;
  if (body.psychologistId) {
    psych = await store.get('users', body.psychologistId);
    if (!psych || !hasRole(psych, 'psicologo')) return res.status(400).json({ error: 'Psicóloga/o inválida(o).' });
  }
  const entry = await store.insert('waitlist_entries', {
    id: uid('wait'), name, email, phone, service,
    psychologistId: psych ? psych.id : null, psychologistName: psych ? psych.name : '',
    preferredTimes: cleanText(body.preferredTimes || '', 300),
    notes: cleanText(body.notes || '', 500),
    status: 'waiting', createdBy: req.user.id, createdByRole: userRoles(req.user).join('+'),
    createdAt: nowIso(), contactedAt: null,
  });
  await audit(req.user, 'waitlist_entry_created', entry.id);
  await createInternalNotifications({
    roles: ['administrador_geral', 'recepcao'], excludeUserId: req.user.id,
    type: 'waitlist_entry_created', title: 'Nova pessoa na lista de espera',
    body: `${entry.name}${entry.service ? ' · ' + entry.service : ''}${entry.preferredTimes ? ' · ' + entry.preferredTimes : ''}`,
    tab: 'overview', relatedId: entry.id,
  });
  res.status(201).json({ entry: waitlistSummary(entry, await store.all('users')), message: 'Adicionado à lista de espera.' });
}));
app.patch('/api/waitlist/:id', requireAuth(['administrador_geral', 'recepcao']), wrap(async (req, res) => {
  const entry = await store.get('waitlist_entries', req.params.id);
  if (!entry) return res.status(404).json({ error: 'Registro da lista de espera não encontrado.' });
  const body = req.body || {};
  const status = body.status === undefined ? (entry.status || 'waiting') : cleanText(body.status, 30);
  if (!['waiting', 'contacted', 'scheduled', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Status inválido. Use waiting, contacted, scheduled ou cancelled.' });
  }
  const patch = {
    status,
    ...(body.name !== undefined ? { name: cleanText(body.name, 160) } : {}),
    ...(body.email !== undefined ? { email: cleanEmail(body.email || '') } : {}),
    ...(body.phone !== undefined ? { phone: cleanText(body.phone || '', 40) } : {}),
    ...(body.service !== undefined ? { service: cleanText(body.service || '', 60) } : {}),
    ...(body.preferredTimes !== undefined ? { preferredTimes: cleanText(body.preferredTimes || '', 300) } : {}),
    ...(body.notes !== undefined ? { notes: cleanText(body.notes || '', 500) } : {}),
    contactedAt: status === 'contacted' ? nowIso() : (entry.contactedAt || null),
  };
  if (patch.name !== undefined && patch.name.length < 2) return res.status(400).json({ error: 'Informe o nome.' });
  if (patch.email && !isEmail(patch.email)) return res.status(400).json({ error: 'Informe um e-mail válido.' });
  if (patch.service && !SERVICES.includes(patch.service)) return res.status(400).json({ error: 'Escolha um atendimento válido.' });
  const updated = await store.update('waitlist_entries', entry.id, patch);
  await audit(req.user, 'waitlist_entry_updated', `${entry.id}:${status}`);
  res.json({ entry: waitlistSummary(updated, await store.all('users')), message: 'Lista de espera atualizada.' });
}));
async function settleAppointmentReceivable(entry, actor, method = '') {
  if (!entry?.appointmentId || entry.type !== 'revenue') return entry;
  const appt = await store.get('appointments', entry.appointmentId);
  if (!appt || appt.status === 'cancelled') return entry;
  const patient = await store.get('users', appt.clientId).catch(() => null);
  const remaining = roundMoney(appt.remainingDue || 0);
  if (remaining > 0) {
    // Respeita o valor do lançamento: baixa parcial baixa só aquele valor
    // e o restante continua a receber (novo espelho pendente).
    const amount = roundMoney(Math.min(roundMoney(entry.amount), remaining));
    if (!(amount > 0)) return entry;
    const payments = await store.all('payments');
    const pendingPayment = payments.filter(pay => pay.appointmentId === appt.id && pay.status === 'pending')
      .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    const payMethod = normalizePaymentMethod(method || entry.paymentMethod || appt.paymentMethod || '') || 'manual';
    let paidPayment;
    if (pendingPayment) {
      paidPayment = await store.update('payments', pendingPayment.id, {
        amount, originalAmount: roundMoney(pendingPayment.amount),
        status: 'paid', paidAt: entry.settledAt || nowIso(), source: 'manual_marked_paid', manual: true,
        method: payMethod, paymentMethod: payMethod, markedBy: actor.id, markedByRole: userRoles(actor).join('+'),
        markedAt: nowIso(), convertedFromPending: true, initPoint: null, preferenceId: null,
      });
    } else {
      paidPayment = await store.insert('payments', {
        id: uid('pay'), userId: appt.clientId, appointmentId: appt.id, amount,
        status: 'paid', paidAt: entry.settledAt || nowIso(), source: 'manual_marked_paid', manual: true,
        method: payMethod, paymentMethod: payMethod, markedBy: actor.id,
        markedByRole: userRoles(actor).join('+'), markedAt: nowIso(),
        description: `Consulta ${appt.service} PSI Social (conta a receber)`,
        externalReference: appt.id, createdAt: nowIso(),
      });
    }
    const newRemaining = roundMoney(Math.max(0, remaining - amount));
    const updatedAppt = await store.update('appointments', appt.id, {
      paidAmount: roundMoney((appt.paidAmount || 0) + amount), remainingDue: newRemaining,
      paymentStatus: newRemaining <= 0 ? 'paid' : 'partially_paid',
      paymentMethod: payMethod, paidAt: newRemaining <= 0 ? (entry.settledAt || nowIso()) : (appt.paidAt || null),
      paidOnSpot: newRemaining <= 0,
      paymentHistory: [...(Array.isArray(appt.paymentHistory) ? appt.paymentHistory : []), {
        action: 'marked_paid', amount, date: entry.settledAt || nowIso(), method: payMethod,
        note: 'Baixa pela conta a receber', actorId: actor.id, actorRole: userRoles(actor).join('+'),
        at: nowIso(), paymentId: paidPayment.id,
      }],
    });
    if (newRemaining > 0 && patient) await ensurePendingManualPayment(updatedAppt, patient);
    if (newRemaining <= 0 && patient) await cancelPendingManualPayments(appt.id, 'receivable_settled');
    await syncAppointmentReceivable(updatedAppt, actor);
  }
  return store.get('finance_entries', entry.id);
}
function validateFinanceDates(body, { requireDue = false } = {}) {
  const todayKey = clinicDayKey(new Date());
  const dueRaw = body.dueDate ?? body.date;
  let dueDate = null;
  if (dueRaw !== undefined && dueRaw !== null && dueRaw !== '') {
    if (!parseDateKey(dueRaw)) return { error: 'Data de vencimento inválida (use uma data real AAAA-MM-DD).' };
    dueDate = dueRaw;
  } else if (requireDue) dueDate = todayKey;
  const settledRaw = body.settledDate ?? body.paymentDate ?? body.receiptDate;
  let settledDate = null;
  if (settledRaw !== undefined && settledRaw !== null && settledRaw !== '') {
    if (!parseDateKey(settledRaw)) return { error: 'Data de pagamento/recebimento inválida (use uma data real AAAA-MM-DD).' };
    if (settledRaw > todayKey) return { error: 'A data de pagamento/recebimento não pode estar no futuro.' };
    settledDate = settledRaw;
  }
  return { dueDate, settledDate };
}
app.post('/api/admin/finance-entries', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const body = req.body || {};
  const idempotencyKey = cleanText(body.idempotencyKey || '', 120);
  if (idempotencyKey) {
    const existing = (await store.all('finance_entries'))
      .find(e => e.idempotencyKey === idempotencyKey && e.createdBy === req.user.id);
    if (existing) {
      return res.json({ entry: financeEntrySummary(existing), idempotent: true, message: 'Este lançamento já tinha sido salvo (clique duplo evitado).' });
    }
  }
  const { type, description, category, status } = body;
  if (!['revenue','expense'].includes(type)) return res.status(400).json({ error: 'Informe o tipo: receita ou despesa.' });
  if (!cleanText(description, 200)) return res.status(400).json({ error: 'Informe a descrição do lançamento.' });
  const parsedAmount = parseFinanceAmount(body.amount);
  if (parsedAmount.error) return res.status(400).json({ error: parsedAmount.error });
  if (status !== undefined && status !== null && status !== '' && !['paid','pending'].includes(status)) {
    return res.status(400).json({ error: 'Status inválido. Use pago/recebido ou pendente.' });
  }
  const dates = validateFinanceDates(body, { requireDue: true });
  if (dates.error) return res.status(400).json({ error: dates.error });
  const finalStatus = status === 'pending' ? 'pending' : 'paid';
  const method = normalizePaymentMethod(body.paymentMethod || body.method || '');
  const entry = await store.insert('finance_entries', {
    id: uid('fin'), type, description: cleanText(description, 200), amount: parsedAmount.value,
    date: dates.dueDate, dueDate: dates.dueDate, category: cleanText(category, 80), status: finalStatus,
    settledAt: finalStatus === 'paid'
      ? (dates.settledDate ? clinicWallTimeToUtc(...dates.settledDate.split('-').map(Number), 12, 0).toISOString() : nowIso())
      : null,
    paymentMethod: method || null, method: method || null,
    observations: cleanText(body.observations || body.notes || '', 1000),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    createdBy: req.user.id, createdAt: nowIso(), updatedAt: nowIso(),
  });
  await audit(req.user, 'finance_entry_created', `${entry.id}:${type}:amount=${entry.amount}:status=${finalStatus}:due=${entry.dueDate}`);
  res.status(201).json({ entry: financeEntrySummary(entry) });
}));
app.post('/api/admin/finance-entries/bulk-status', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const body = req.body || {};
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(id => cleanText(id, 80)).filter(Boolean))].slice(0, 100);
  const status = cleanText(body.status || 'paid', 20);
  const type = cleanText(body.type || '', 20);
  if (!ids.length) return res.status(400).json({ error: 'Selecione pelo menos um lançamento.' });
  if (status !== 'paid') return res.status(400).json({ error: 'Baixa em lote aceita somente status=paid.' });
  if (type && !['revenue','expense'].includes(type)) return res.status(400).json({ error: 'Tipo inválido.' });
  // Valida tudo antes de alterar qualquer um.
  const entries = [];
  for (const id of ids) {
    const entry = await store.get('finance_entries', id);
    if (!entry) return res.status(404).json({ error: `Lançamento não encontrado: ${id}` });
    if (type && entry.type !== type) return res.status(400).json({ error: 'Todos os lançamentos selecionados devem ser do mesmo tipo.' });
    if (entry.status === 'cancelled') return res.status(409).json({ error: 'Lançamento cancelado não pode ser baixado.' });
    if (entry.companyInvoiceId) return res.status(409).json({ error: 'Fatura de empresa só baixa pelo pagamento/reconciliação da fatura, não manualmente no financeiro.' });
    entries.push(entry);
  }
  const method = normalizePaymentMethod(body.paymentMethod || body.method || '');
  const updated = []; const changedIds = []; let changedTotal = 0;
  for (const entry of entries) {
    if (entry.status === 'paid') { updated.push(financeEntrySummary(entry)); continue; }
    let next = await store.update('finance_entries', entry.id, {
      status: 'paid', settledAt: nowIso(), paymentMethod: method || entry.paymentMethod || null,
      method: method || entry.method || null, updatedAt: nowIso(),
    });
    if (next.appointmentId) next = await settleAppointmentReceivable(next, req.user, method);
    changedIds.push(entry.id); changedTotal = roundMoney(changedTotal + roundMoney(entry.amount));
    updated.push(financeEntrySummary(next || entry));
  }
  await audit(req.user, 'finance_entries_bulk_paid',
    `changed=${changedIds.length}:total=${changedTotal}:type=${type || 'mixed'}:ids=${changedIds.join(',')}`);
  res.json({ ok: true, updated, count: changedIds.length, skipped: entries.length - changedIds.length,
    message: changedIds.length
      ? `${changedIds.length} lançamento(s) baixado(s) como ${type === 'revenue' ? 'recebido(s)' : 'pago(s)'}.`
      : 'Nenhum lançamento foi alterado (já estavam baixados).' });
}));
app.patch('/api/admin/finance-entries/:id', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const entry = await store.get('finance_entries', req.params.id);
  if (!entry) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  if (entry.companyInvoiceId) return res.status(409).json({ error: 'Lançamento de fatura de empresa não é editado manualmente; use a fatura/reconciliação.' });
  if (entry.status === 'cancelled') {
    return res.status(409).json({ error: 'Lançamento cancelado não pode ser editado nem ressuscitado. Crie um novo lançamento se necessário.', code: 'FINANCE_ENTRY_CANCELLED' });
  }
  const body = req.body || {};
  if (body.type !== undefined && body.type !== entry.type) {
    return res.status(409).json({ error: 'O tipo do lançamento não pode ser alterado. Cancele e crie outro se foi lançado errado.' });
  }
  const patch = {}; const changes = [];
  if (body.description !== undefined) {
    const description = cleanText(body.description, 200);
    if (!description) return res.status(400).json({ error: 'A descrição não pode ficar vazia.' });
    if (description !== entry.description) { patch.description = description; patch.manualEdited = true; changes.push('description'); }
  }
  if (body.category !== undefined) {
    const category = cleanText(body.category, 80);
    if (category !== (entry.category || '')) { patch.category = category; patch.manualEdited = true; changes.push('category'); }
  }
  if (body.amount !== undefined) {
    const parsedAmount = parseFinanceAmount(body.amount);
    if (parsedAmount.error) return res.status(400).json({ error: parsedAmount.error });
    if (parsedAmount.value !== roundMoney(entry.amount)) {
      if (entry.status === 'paid') {
        return res.status(409).json({ error: 'Valor de lançamento já baixado não pode ser alterado. Reabra, corrija e baixe de novo, ou lance um ajuste.' });
      }
      patch.amount = parsedAmount.value; patch.manualEdited = true; patch.manualEditedAmount = true;
      changes.push(`amount:${roundMoney(entry.amount)}->${parsedAmount.value}`);
    }
  }
  const dates = validateFinanceDates(body);
  if (dates.error) return res.status(400).json({ error: dates.error });
  if (dates.dueDate && dates.dueDate !== (entry.dueDate || entry.date)) {
    if (entry.status === 'paid') {
      return res.status(409).json({ error: 'Data de lançamento já baixado não pode ser alterada. Reabra, corrija e baixe de novo.' });
    }
    patch.date = dates.dueDate; patch.dueDate = dates.dueDate;
    patch.manualEdited = true; patch.manualEditedDueDate = true;
    changes.push(`dueDate:${entry.dueDate || entry.date}->${dates.dueDate}`);
  }
  if (body.paymentMethod !== undefined || body.method !== undefined) {
    patch.paymentMethod = normalizePaymentMethod(body.paymentMethod || body.method || '') || null;
    patch.method = patch.paymentMethod; changes.push('paymentMethod');
  }
  if (body.observations !== undefined || body.notes !== undefined) {
    if (entry.appointmentId) return res.status(409).json({ error: 'Conta a receber de consulta não guarda observação livre (sigilo).' });
    patch.observations = cleanText(body.observations ?? body.notes ?? '', 1000);
    patch.manualEdited = true; changes.push('observations');
  }
  if (body.status !== undefined) {
    const status = cleanText(body.status, 20);
    if (!['paid','pending'].includes(status)) return res.status(400).json({ error: 'Status inválido. Use pago/recebido ou pendente.' });
    if (entry.appointmentId && status === 'pending' && entry.status === 'paid') {
      return res.status(409).json({ error: 'Para reabrir conta de consulta, desfaça a marcação de pago no agendamento.' });
    }
    if (status !== entry.status) {
      patch.status = status;
      patch.settledAt = status === 'paid'
        ? (dates.settledDate ? clinicWallTimeToUtc(...dates.settledDate.split('-').map(Number), 12, 0).toISOString() : nowIso())
        : null;
      changes.push(`status:${entry.status}->${status}`);
    }
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Informe ao menos um campo para atualizar.' });
  // v139: corrigir o valor em Contas a Receber corrige também o preço da
  // consulta manual. O valor digitado é o saldo correto a receber/baixar;
  // preço total = já pago + saldo corrigido. Assim baixar no mesmo clique
  // quita sem deixar resíduo nem duplicar receita.
  let correctedAppointment = null;
  if (entry.appointmentId && patch.amount !== undefined) {
    const appt = await store.get('appointments', entry.appointmentId);
    if (!appt || !appt.manual || appt.status === 'cancelled' || appt.paymentStatus === 'courtesy') {
      return res.status(409).json({ error: 'Esta conta não está ligada a uma consulta manual corrigível.' });
    }
    const paidAmount = roundMoney(appt.paidAmount || 0);
    const correctedRemaining = roundMoney(patch.amount);
    const correctedPrice = roundMoney(paidAmount + correctedRemaining);
    correctedAppointment = await store.update('appointments', appt.id, {
      price: correctedPrice, customPrice: true, remainingDue: correctedRemaining,
      paymentStatus: paidAmount > 0 ? 'partially_paid' : (appt.paymentStatus === 'pay_later' ? 'pay_later' : 'pending'),
      refundAmount: Math.max(refundExecutedAmount(appt), 0),
      refundStatus: refundExecutedAmount(appt) > 0 ? 'refunded' : 'none',
      refundReason: null, refundPolicy: null,
      paymentHistory: [...(Array.isArray(appt.paymentHistory) ? appt.paymentHistory : []), {
        action: 'amount_corrected_receivable', fromPrice: roundMoney(appt.price || 0),
        toPrice: correctedPrice, fromRemainingDue: roundMoney(appt.remainingDue || 0),
        toRemainingDue: correctedRemaining, actorId: req.user.id,
        actorRole: userRoles(req.user).join('+'), at: nowIso(), financeEntryId: entry.id,
      }],
      updatedAt: nowIso(),
    });
    const patient = await store.get('users', appt.clientId).catch(() => null);
    if (patient) await ensurePendingManualPayment(correctedAppointment, patient);
    changes.push(`appointmentPrice:${roundMoney(appt.price || 0)}->${correctedPrice}`);
  }
  patch.updatedAt = nowIso();
  let updated = await store.update('finance_entries', entry.id, patch);
  if (updated.appointmentId && updated.status === 'paid' && entry.status !== 'paid') {
    updated = await settleAppointmentReceivable(updated, req.user, patch.paymentMethod || '');
  }
  if (correctedAppointment) correctedAppointment = await store.get('appointments', correctedAppointment.id) || correctedAppointment;
  await audit(req.user, 'finance_entry_updated', `${entry.id}:amount=${roundMoney(entry.amount)}:${changes.join(',')}`);
  res.json({ entry: financeEntrySummary(updated), appointment: correctedAppointment ? { id: correctedAppointment.id, price: roundMoney(correctedAppointment.price), paidAmount: roundMoney(correctedAppointment.paidAmount || 0), remainingDue: roundMoney(correctedAppointment.remainingDue || 0), paymentStatus: correctedAppointment.paymentStatus } : null, message: correctedAppointment ? (updated.status === 'paid' ? `Valor corrigido e baixado como pago: ${fmtBRL(updated.amount)}. Consulta sincronizada.` : `Valor corrigido para ${fmtBRL(updated.amount)}. Consulta e Contas a Receber sincronizadas.`) : (updated.status === 'paid' ? 'Lançamento baixado como pago/recebido.' : 'Lançamento atualizado.') });
}));
app.delete('/api/admin/finance-entries/:id', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const entry = await store.get('finance_entries', req.params.id);
  if (!entry) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  if (entry.appointmentId) return res.status(409).json({ error: 'Conta a receber automática da consulta não é excluída; cancele/ajuste o agendamento.' });
  if (entry.companyInvoiceId) return res.status(409).json({ error: 'Lançamento de fatura de empresa não é excluído manualmente.' });
  if (entry.status === 'cancelled') return res.json({ ok: true, idempotent: true, message: 'Lançamento já estava cancelado.' });
  // Exclusão lógica auditada: sai das listas/relatórios, continua rastreável
  // pelo filtro de status "cancelados".
  const reason = cleanText((req.body || {}).reason || '', 300);
  await store.update('finance_entries', entry.id, {
    status: 'cancelled', settledAt: null, cancelledAt: nowIso(),
    cancelledBy: req.user.id, cancelledReason: reason || 'exclusao_manual', updatedAt: nowIso(),
  });
  await audit(req.user, 'finance_entry_deleted',
    `${entry.id}:amount=${roundMoney(entry.amount)}:before=${entry.status}:type=${entry.type}${reason ? `:reason=${reason.slice(0, 120)}` : ''}`);
  res.json({ ok: true, message: 'Lançamento cancelado (exclusão lógica auditada; veja em Status → Cancelados).' });
}));

app.post('/api/admin/finance-entries/:id/receipt', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const entry = await store.get('finance_entries', req.params.id);
  if (!entry) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  const upload = decodeUpload(req.body || {});
  if (upload.error) return res.status(400).json({ error: upload.error });
  const replaced = Boolean(entry.receiptContentBase64);
  const hash = crypto.createHash('sha256').update(Buffer.from(upload.contentBase64, 'base64')).digest('hex');
  const updated = await store.update('finance_entries', entry.id, {
    receiptFilename: upload.filename, receiptMimeType: upload.mimeType,
    receiptSize: upload.size, receiptContentBase64: upload.contentBase64,
    receiptSha256: hash, receiptUploadedBy: req.user.id, receiptUploadedAt: nowIso(),
  });
  await audit(req.user, 'finance_receipt_uploaded',
    `${entry.id}:file=${cleanText(upload.filename, 120)}:size=${upload.size}:sha256=${hash.slice(0, 16)}:replaced=${replaced}`);
  res.json({ entry: financeEntrySummary(updated), replaced,
    message: replaced ? 'Comprovante substituído (o anterior foi trocado; troca auditada).' : 'Comprovante anexado ao lançamento.' });
}));
app.get('/api/admin/finance-entries/:id/receipt', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const entry = await store.get('finance_entries', req.params.id);
  if (!entry || !entry.receiptContentBase64) return res.status(404).json({ error: 'Comprovante não encontrado.' });
  await audit(req.user, 'finance_receipt_downloaded', entry.id);
  res.setHeader('Content-Type', entry.receiptMimeType || 'application/octet-stream');
  const receiptName = String(entry.receiptFilename || 'comprovante');
  res.setHeader('Content-Disposition', `attachment; filename="${receiptName.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(receiptName)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(entry.receiptContentBase64, 'base64'));
}));
app.delete('/api/admin/finance-entries/:id/receipt', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const entry = await store.get('finance_entries', req.params.id);
  if (!entry) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  await audit(req.user, 'finance_receipt_deleted',
    `${entry.id}:file=${cleanText(entry.receiptFilename || '', 120)}:size=${entry.receiptSize || 0}:sha256=${String(entry.receiptSha256 || '').slice(0, 16)}`);
  await store.update('finance_entries', entry.id, {
    receiptFilename: null, receiptMimeType: null, receiptSize: null,
    receiptContentBase64: null, receiptSha256: null,
    receiptUploadedBy: null, receiptUploadedAt: null,
  });
  res.json({ ok: true, message: 'Comprovante removido.' });
}));
/* Resolver revisão de pagamento (estorno/contestação/duplicidade/órfão):
   decisão humana auditada com nota obrigatória. */
app.post('/api/admin/payments/:id/resolve-review', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const payment = await store.get('payments', req.params.id);
  if (!payment) return res.status(404).json({ error: 'Pagamento não encontrado.' });
  const body = req.body || {};
  const resolution = cleanText(body.resolution || '', 30);
  if (!['money_out', 'restored'].includes(resolution)) {
    return res.status(400).json({ error: 'Informe a resolução: dinheiro saiu de vez (money_out) ou foi restaurado (restored).' });
  }
  const note = cleanText(body.note || '', 500);
  if (note.length < 3) return res.status(400).json({ error: 'Informe uma nota da decisão (fica na auditoria).' });
  const events = reversalEventsOf(payment).map(e => ({ ...e }));
  const open = events.filter(e => !e.resolvedAt);
  if (!payment.needsRefundReview && !open.length) {
    return res.status(409).json({ error: 'Este pagamento não está em revisão.' });
  }
  for (const e of open) {
    e.resolvedAt = nowIso(); e.resolution = resolution;
    e.resolvedBy = req.user.id; e.resolutionNote = note;
  }
  const updated = await store.update('payments', payment.id, {
    mpReversalEvents: events, needsRefundReview: false,
    reviewResolution: resolution, reviewResolvedAt: nowIso(), reviewResolvedBy: req.user.id,
  });
  if (resolution === 'restored') {
    if (payment.userPlanId) {
      const up = await store.get('user_plans', payment.userPlanId).catch(() => null);
      if (up && up.status === 'review' && new Date(up.expiresAt) > new Date()) {
        await store.update('user_plans', up.id, { status: 'active', reviewReason: null, reviewAt: null });
      }
    }
    if (payment.appointmentId) {
      await store.update('appointments', payment.appointmentId, { paymentReview: null, paymentReviewAt: null }).catch(() => null);
    }
  }
  await audit(req.user, 'payment_review_resolved',
    `${payment.id}:resolution=${resolution}:events=${open.map(e => e.id).join(',') || 'flag'}:note=${note.slice(0, 160)}`);
  const usersById = new Map((await store.all('users')).map(u => [u.id, u]));
  res.json({ payment: teamPaymentSummary(updated, usersById),
    message: resolution === 'money_out'
      ? 'Revisão resolvida: o valor continua subtraído do realizado como reembolso/estorno.'
      : 'Revisão resolvida: valor restaurado, subtração desfeita.' });
}));
/* Cancelar plano: revoga créditos e gera conta a pagar/reembolso rastreável
   com valor confirmado pelo admin (sugestão integral ≤7 dias, proporcional
   aos créditos restantes depois). */
app.post('/api/admin/user-plans/:id/cancel', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const plan = await store.get('user_plans', req.params.id);
  if (!plan) return res.status(404).json({ error: 'Plano não encontrado.' });
  if (planExpired(plan)) {
    return res.status(409).json({ error: 'Plano com validade encerrada: não há cancelamento nem sugestão de reembolso por aqui.' });
  }
  if (!['active', 'review'].includes(plan.status)) {
    return res.status(409).json({ error: `Plano está ${plan.status} e não pode ser cancelado por aqui.` });
  }
  const body = req.body || {};
  if (body.confirm !== true) return res.status(400).json({ error: 'Confirmação necessária: envie confirm=true após conferir cliente, créditos e valor de reembolso.', code: 'PLAN_CANCEL_CONFIRMATION_REQUIRED' });
  const futureCreditAppts=(await store.all('appointments')).filter(a=>a.userPlanId===plan.id&&a.paymentMethod==='credit'&&['confirmed','held'].includes(a.status)&&new Date(a.slot)>new Date());
  const effectiveRemaining=Number(plan.creditsRemaining||0)+futureCreditAppts.length;
  const suggestion = effectiveRemaining>=Number(plan.creditsTotal||0)&&Number(plan.creditsTotal||0)>0
    ? planRefundSuggestion(plan)
    : { amount: roundMoney(Number(plan.price||0)*effectiveRemaining/Math.max(1,Number(plan.creditsTotal||1))), basis:`proporcional a ${effectiveRemaining} créditos não consumidos (inclui futuras canceladas)` };
  const refundAmount = body.refundAmount === undefined || body.refundAmount === null || body.refundAmount === ''
    ? suggestion.amount : roundMoney(body.refundAmount);
  if (!Number.isFinite(refundAmount) || refundAmount < 0) {
    return res.status(400).json({ error: 'Informe um valor de reembolso válido (zero ou positivo).' });
  }
  if (refundAmount > roundMoney(plan.price || 0) + 0.001) {
    return res.status(422).json({ error: `Reembolso maior que o valor do plano (${fmtBRL(plan.price || 0)}).` });
  }
  if (plan.status==='review' && refundAmount>0) return res.status(409).json({ error:'Plano em revisão de estorno/contestação: resolva a revisão antes de registrar novo reembolso.' });
  if (effectiveRemaining < Number(plan.creditsTotal||0) && refundAmount > suggestion.amount + 0.001) {
    return res.status(422).json({ error: `Crédito já usado: reembolso máximo proporcional é ${fmtBRL(suggestion.amount)}.` });
  }
  const note = cleanText(body.note || '', 500);
  const client = await store.get('users', plan.userId).catch(() => null);
  const creditsRevoked = Number(plan.creditsRemaining || 0);
  const updated = await store.update('user_plans', plan.id, {
    status: 'cancelled', creditsRemaining: 0, cancelledAt: nowIso(),
    cancelledBy: req.user.id, cancelRefundAmount: refundAmount, cancelNote: note,
  });
  for (const fa of futureCreditAppts) {
    await store.update('appointments',fa.id,{status:'cancelled',remainingDue:0,cancelledAt:nowIso(),cancelledBy:req.user.id,cancelReason:'plan_cancelled',cancelPolicy:'Plano cancelado pela clínica: consulta futura com crédito cancelada.'});
    await audit(req.user,'appointment_cancelled_plan_cancel',`${fa.id}:plan=${plan.id}`);
  }
  if (creditsRevoked > 0) {
    await insertLedgerOnce(`crd_cancel_${plan.id}`, {
      userId: plan.userId, userPlanId: plan.id,
      delta: -creditsRevoked, reason: `Plano ${plan.planName || plan.planId} cancelado pela clínica`,
    });
  }
  let entry = null;
  if (refundAmount > 0) {
    const dueDate = addDaysToKey(clinicDayKey(new Date()), 5);
    entry = await store.insert('finance_entries', {
      id: uid('fin'), type: 'expense',
      description: `Reembolso plano ${plan.planName || plan.planId} · ${client ? client.name : 'cliente'}`,
      category: 'Reembolsos', amount: refundAmount, date: dueDate, dueDate,
      status: 'pending', settledAt: null, observations: '',
      source: 'plan_refund', userPlanId: plan.id, clientId: plan.userId,
      createdBy: req.user.id, createdAt: nowIso(), updatedAt: nowIso(),
    });
  }
  await audit(req.user, 'user_plan_cancelled',
    `${plan.id}:creditsRevoked=${creditsRevoked}:refund=${refundAmount}:entry=${entry ? entry.id : 'none'}${note ? `:note=${note.slice(0, 120)}` : ''}`);
  if (client && client.email) {
    await sendTemplateEmail(client.email, 'Plano cancelado — PSI Social', 'Cancelamento do seu plano', [
      `Olá, ${client.name.split(' ')[0]}.`,
      `O plano ${plan.planName || ''} foi cancelado pela clínica e os créditos restantes foram encerrados.${futureCreditAppts.length ? ` ${futureCreditAppts.length} consulta(s) futura(s) com crédito foram canceladas.` : ''}`,
      refundAmount > 0
        ? `Reembolso de ${fmtBRL(refundAmount)} registrado para devolução pela clínica.`
        : 'Não há valor de reembolso neste cancelamento.',
      'Em caso de dúvida, fale com a clínica pelos canais oficiais.',
    ], 'plan_cancelled', plan.id).catch(() => null);
  }
  const usersById = new Map((await store.all('users')).map(u => [u.id, u]));
  res.json({ plan: teamPlanSummary(updated, usersById),
    entry: entry ? financeEntrySummary(entry) : null,
    message: `Plano cancelado: ${creditsRevoked} crédito(s) revogado(s)${refundAmount > 0 ? ` e reembolso de ${fmtBRL(refundAmount)} em A pagar` : ''}.` });
}));
app.get('/api/admin/settings', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const emailQ = cleanText(req.query.emailQ || req.query.q || '', 120);
  const emailStatus = cleanText(req.query.emailStatus || req.query.status || '', 30);
  let emailAll = (await store.all('email_queue')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (emailStatus) emailAll = emailAll.filter(m => m.status === emailStatus);
  if (emailQ) emailAll = emailAll.filter(m => matchesQuery(emailQ, [m.to, m.subject, m.type]));
  const emailPaging = parsePagination(req.query, 'email', 25);
  const emailResult = (emailPaging.has || emailQ || emailStatus)
    ? paginateList(emailAll, emailPaging)
    : { items: emailAll.slice(0, 50), pagination: { total: emailAll.length, page: 1, limit: 50, totalPages: Math.max(1, Math.ceil(emailAll.length / 50)), hasNext: emailAll.length > 50, hasPrev: false } };
  const emailQueue = emailResult.items
    .map(({ id, to, subject, type, status, error, from, createdAt, sentAt, expiresAt, expiredAt, sentCopyStatus, sentCopyMailbox, sentCopyError, sentCopyAt, sentCopyAttempts }) => ({ id, to, subject, type, status, error, from, createdAt, sentAt, expiresAt: expiresAt || null, expiredAt: expiredAt || null, sentCopyStatus: sentCopyStatus || null, sentCopyMailbox: sentCopyMailbox || '', sentCopyError: sentCopyError || '', sentCopyAt: sentCopyAt || null, sentCopyAttempts: sentCopyAttempts || 0 }));
  res.json({
    settings: await getSettings(), mercadoPagoConfigured: Boolean(MP_TOKEN), mercadoPagoMode: mpTokenMode(), store: store.kind,
    mercadoPagoWebhookSecretConfigured: Boolean(MP_WEBHOOK_SECRET),
    prices: PRICES, plans: PLANS, services: SERVICES,
    email: await publicMailStatusAsync(store), emailQueue, emailQueuePagination: emailResult.pagination,
    reminders: reminderConfig(), roleMatrix: ROLE_MATRIX, roleLabels: ROLE_LABELS, permissions: ROLE_PERMISSIONS,
    backup: { jsonEndpoint: '/api/admin/backup.json', csvEndpoint: '/api/admin/backup.csv', tables: BACKUP_TABLES },
    testDataCleanup: {
      previewEndpoint: '/api/admin/test-data/preview',
      cleanupEndpoint: '/api/admin/test-data/cleanup',
      confirmationPhrase: TEST_DATA_CLEANUP_CONFIRMATION,
    },
    boletoTest: {
      enabled: BOLETO_TEST_ENABLED, amount: BOLETO_TEST_AMOUNT, dueDays: 7,
      confirmationPhrase: BOLETO_TEST_CONFIRMATION,
      endpoint: '/api/admin/boleto-test',
    },
  });
}));
app.put('/api/admin/email/config', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const body = req.body || {};
  const result = await saveMailConfig(store, {
    host: body.host, port: body.port, secure: body.secure,
    user: body.user, fromName: body.fromName, from: body.from,
    adminNotificationEmail: body.adminNotificationEmail,
    password: body.password, // nunca logar nem devolver
  }, req.user.id);
  if (result.error) return res.status(400).json({ error: result.error });
  await audit(req.user, 'email_config_saved', `user=${result.config.user};passwordChanged=${result.passwordChanged};source=${result.config.passwordSource}`); // sem senha
  let retry = null;
  if (result.config.configured) {
    retry = await retryPendingEmails(store, 20);
    await audit(req.user, 'email_queue_retry', `attempted=${retry.attempted};sent=${retry.sent};pending=${retry.pending};errors=${retry.errors};expired=${retry.expired || 0}`);
  }
  res.json({
    email: publicStatusFromConfig(result.config),
    retry: retry ? { attempted: retry.attempted, sent: retry.sent, pending: retry.pending, errors: retry.errors, expired: retry.expired || 0 } : null,
    message: result.config.configured
      ? 'Configuração de e-mail salva. Envie um teste para confirmar.'
      : 'Configuração salva, mas ainda falta a senha SMTP.',
  });
}));
app.delete('/api/admin/email/password', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const cfg = await removeStoredMailPassword(store, req.user.id);
  await audit(req.user, 'email_password_removed', `source=${cfg.passwordSource}`); // sem senha
  res.json({
    email: publicStatusFromConfig(cfg),
    message: cfg.passwordSource === 'env'
      ? 'Senha salva no painel removida. A variável SMTP_PASSWORD da hospedagem continua ativa.'
      : 'Senha de app removida. Os e-mails voltam a ficar pendentes até configurar novamente.',
  });
}));
app.post('/api/admin/email/retry', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const retry = await retryPendingEmails(store, 20);
  await audit(req.user, 'email_queue_retry', `attempted=${retry.attempted};sent=${retry.sent};pending=${retry.pending};errors=${retry.errors};expired=${retry.expired || 0}`);
  res.json({
    email: publicStatusFromConfig(retry.config),
    retry: { attempted: retry.attempted, sent: retry.sent, pending: retry.pending, errors: retry.errors, expired: retry.expired || 0 },
    message: retry.attempted
      ? `Reenvio concluído: ${retry.sent} enviado(s), ${retry.pending} pendente(s), ${retry.errors} com erro${retry.expired ? `, ${retry.expired} vencido(s) não reenviado(s)` : ''}.`
      : (retry.expired ? `${retry.expired} e-mail(s) vencido(s) não foram reenviados atrasados. Não há pendentes válidos.` : 'Não há e-mails pendentes para reenviar.'),
  });
}));
app.post('/api/admin/email/test', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const cfg = await resolveMailConfig(store);
  // Allowlist estreita: clínica ou e-mail pessoal do Willian (só neste teste
  // manual, para conferir o template). Avisos internos reais não mudam.
  const to = String(req.body?.to || 'administrativo@psisocialonline.com.br').trim().toLowerCase();
  if (!isEmail(to) || !isAllowedAdminEmailTestRecipient(to)) {
    return res.status(400).json({ error: `Destinatário de teste permitido: ${ADMIN_EMAIL_TEST_RECIPIENTS.join(' ou ')}.` });
  }
  // O teste precisa provar o remetente profissional da Hostinger; não
  // disparar pelo Gmail reserva como se fosse o e-mail oficial.
  if (!cfg.configured || cfg.host !== 'smtp.hostinger.com' || cfg.from !== 'administrativo@psisocialonline.com.br') {
    return res.status(400).json({ error: 'Configure o SMTP da Hostinger (smtp.hostinger.com) com remetente administrativo@psisocialonline.com.br antes de enviar o teste.' });
  }
  const record = await sendTemplateEmail(to, 'Teste de e-mail — PSI Social', 'E-mail automático funcionando', [
    `Olá, ${req.user.name.split(' ')[0]}.`,
    'Este é um teste do envio automático da PSI Social, com o template profissional e a assinatura administrativa.',
    'Remetente: administrativo@psisocialonline.com.br (Hostinger).',
    'Se este e-mail chegou formatado, confirmações de consulta, pagamentos e agendamentos usarão este mesmo padrão.',
  ], 'admin_email_test', req.user.id, { ctaLabel: 'Acessar a PSI Social' });
  await audit(req.user, 'email_test_requested', `${to};${record ? record.status : 'error'}`); // sem senha/token
  res.json({
    email: await publicMailStatusAsync(store),
    record: record ? { id: record.id, to: record.to, from: record.from || cfg.from, status: record.status, error: record.error, createdAt: record.createdAt, sentAt: record.sentAt } : null,
    message: record && ['sent', 'sent_test'].includes(record.status)
      ? `E-mail de teste enviado para ${to}.`
      : (record && record.status === 'error'
        ? `Não foi possível enviar o teste: ${record.error}`
        : 'E-mail de teste registrado na fila. Confira a configuração SMTP da Hostinger.'),
  });
}));

/* Boleto real de teste (R$ 5, vencimento em 7 dias): ferramenta temporária
   do administrador geral, desligada por padrão (BOLETO_TEST_ENABLED).
   Nome/CPF/endereço do pagador e e-mail de destino existem só nesta
   requisição e na chamada ao Mercado Pago; não são salvos em banco,
   auditoria ou logs. O PDF oficial vai anexado ao e-mail (corpo da fila
   criptografado e apagado após o envio, como os demais e-mails). */
const requireBoletoTestEnabled = (req, res, next) => BOLETO_TEST_ENABLED
  ? next()
  : res.status(404).json({ error: 'Teste de boleto desativado.', code: 'BOLETO_TEST_DISABLED' });
// HMAC com o segredo da sessão: o hash identifica o pagador para
// marcador/idempotência sem gravar CPF (nem hash simples, reversível por
// força bruta em CPF). Em produção SESSION_SECRET é estável; fora dela a
// chave efêmera só afeta testes locais.
const boletoTestHmac = (scope, value) => crypto.createHmac('sha256', sessionSecret())
  .update(`boleto-test:v96:${scope}:${value}`).digest('hex');
function normalizeBoletoTestPayer(body = {}) {
  const recipientEmail = cleanEmail(body.recipientEmail);
  const payerEmail = cleanEmail(body.payerEmail);
  const suppliedFirstName = cleanText(body.payerFirstName, 80);
  const suppliedLastName = cleanText(body.payerLastName, 120);
  const payerName = cleanText(body.payerName, 160)
    || cleanText(`${suppliedFirstName} ${suppliedLastName}`, 160);
  const cpf = cpfDigits(body.cpf);
  const address = {
    zipCode: String(body.zipCode || '').replace(/\D/g, ''),
    streetName: cleanText(body.streetName, 160),
    streetNumber: cleanText(body.streetNumber, 20),
    neighborhood: cleanText(body.neighborhood, 120),
    city: cleanText(body.city, 120),
    federalUnit: cleanText(body.federalUnit, 2).toUpperCase(),
  };
  if (!isEmail(recipientEmail)) return { status: 400, payload: { error: 'Informe um e-mail de destino válido.' } };
  if (!isEmail(payerEmail)) return { status: 400, payload: { error: 'Informe o e-mail do pagador (payerEmail), separado do e-mail que recebe o PDF.' } };
  if (payerEmail === recipientEmail) return { status: 400, payload: { error: 'O e-mail do pagador deve ser diferente do e-mail de destino do PDF; usar o e-mail do recebedor como payer pode gerar rejected_by_bank.' } };
  const nameParts = payerName.split(/\s+/).filter(Boolean);
  const payerFirstName = suppliedFirstName || nameParts[0] || '';
  const payerLastName = suppliedLastName || nameParts.slice(1).join(' ');
  if (!payerFirstName || !payerLastName || /[<>&]/.test(`${payerFirstName} ${payerLastName}`)) {
    return { status: 400, payload: { error: 'Informe nome e sobrenome do pagador (payerFirstName/payerLastName ou payerName completo).' } };
  }
  if (!isValidCpf(cpf)) return { status: 400, payload: { error: 'Informe um CPF válido do pagador.' } };
  if (!/^\d{8}$/.test(address.zipCode) || !address.streetName || !address.streetNumber
    || !address.neighborhood || !address.city
    || !['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'].includes(address.federalUnit)) {
    return { status: 400, payload: { error: 'Complete o endereço do pagador: CEP (8 dígitos), rua, número, bairro, cidade e UF.' } };
  }
  // payerHash: só o CPF (marcador por pagador). attemptHash: dados
  // normalizados completos — repetir a mesma chamada recupera o mesmo
  // pagamento; trocar o pagador (ou corrigir dados após recusa) gera
  // chave nova no Mercado Pago, sem reaproveitar a tentativa anterior.
  const payerHash = boletoTestHmac('payer', cpf).slice(0, 32);
  const attemptHash = boletoTestHmac('attempt', JSON.stringify({
    recipientEmail, payerEmail, payerFirstName: payerFirstName.toLowerCase(), payerLastName: payerLastName.toLowerCase(), cpf,
    zipCode: address.zipCode, streetName: address.streetName.toLowerCase(),
    streetNumber: address.streetNumber.toLowerCase(),
    neighborhood: address.neighborhood.toLowerCase(),
    city: address.city.toLowerCase(), federalUnit: address.federalUnit,
  })).slice(0, 32);
  return { recipientEmail, payerEmail, payerName, payerFirstName, payerLastName, cpf, address, payerHash, attemptHash };
}
const boletoTestExternalReference = (scope, payer) =>
  `boleto_test:v96-amount-${BOLETO_TEST_AMOUNT}:${sha(scope).slice(0, 16)}:${payer.attemptHash}`;
async function issueBoletoTest(payer, actor, externalReference) {
  const { recipientEmail, payerEmail, payerFirstName, payerLastName, cpf, address } = payer;
  if (!MP_TOKEN || mpTokenMode() !== 'production') {
    return { status: 409, payload: { error: 'Mercado Pago de produção não configurado; o boleto de teste real não foi emitido.' } };
  }
  const dueDate = addDaysToKey(clinicDayKey(new Date()), 7);
  const due = clinicWallTimeToUtc(...dueDate.split('-').map(Number), 23, 59);
  const expiration = mpDateTimeSaoPaulo(due);
  let { status, body: resp } = await mpFetch('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': externalReference },
    body: JSON.stringify({
      transaction_amount: BOLETO_TEST_AMOUNT,
      description: 'PSI Social — boleto de teste interno',
      payment_method_id: 'bolbradesco',
      date_of_expiration: expiration,
      external_reference: externalReference,
      notification_url: /^https:\/\//i.test(APP_URL) ? `${APP_URL}${MP_WEBHOOK_PATH}` : undefined,
      metadata: { type: 'boleto_test' },
      payer: {
        email: payerEmail,
        first_name: payerFirstName,
        last_name: payerLastName,
        identification: { type: 'CPF', number: cpf },
        address: {
          zip_code: address.zipCode, street_name: address.streetName,
          street_number: address.streetNumber, neighborhood: address.neighborhood,
          city: address.city, federal_unit: address.federalUnit,
        },
      },
    }),
  });
  const recovered = await recoverMpBoletoPayment(status, resp);
  resp = recovered.resp; status = recovered.status;
  const barcode = recovered.barcode; const boletoUrl = recovered.boletoUrl;
  if (status < 200 || status >= 300 || !resp?.id || (!barcode && !boletoUrl)) {
    // Diagnóstico seguro: status/status_detail e presença dos campos,
    // sem dados do pagador, barcode ou URL completa.
    const info = mpErrorInfo(status, resp, 'Mercado Pago recusou a emissão do boleto de teste.');
    const diagnostic = { ...recovered.diagnostic, amount: BOLETO_TEST_AMOUNT, expiration, payerEmailDistinct: payerEmail !== recipientEmail, hasPayerFirstName: Boolean(payerFirstName), hasPayerLastName: Boolean(payerLastName), addressFieldsPresent: Boolean(address.zipCode && address.streetName && address.streetNumber && address.neighborhood && address.city && address.federalUnit) };
    const diagnosticCode = status >= 200 && status < 300
      ? `MP_${status}_BOLETO_SEM_BARCODE_URL_${diagnostic.statusDetail || diagnostic.status || 'SEM_STATUS'}`
      : info.diagnosticCode;
    await audit(actor, 'boleto_test_failed', JSON.stringify({ diagnosticCode, ...diagnostic }).slice(0, 500));
    return { status: 502, payload: {
      error: status >= 200 && status < 300
        ? 'O Mercado Pago criou o pagamento, mas ainda não retornou o boleto. Repita a mesma chamada para recuperar o mesmo pagamento sem duplicar.'
        : 'O Mercado Pago recusou a emissão do boleto de teste. Confira os dados do pagador e tente novamente.',
      diagnosticCode, mpPaymentId: diagnostic.mpPaymentId,
      mpStatus: diagnostic.status || null, mpStatusDetail: diagnostic.statusDetail || null,
    } };
  }
  const boletoPdfBase64 = await downloadBoletoPdf(boletoUrl);
  if (!boletoPdfBase64) {
    await audit(actor, 'boleto_test_pdf_unavailable', `mp=${resp.id}:due=${dueDate}`);
    return { status: 502, payload: {
      error: 'Boleto emitido, mas o PDF oficial não pôde ser baixado agora. Repita a mesma chamada para reenviar sem gerar outro boleto.',
      mpPaymentId: String(resp.id), dueDate,
    } };
  }
  const email = await sendTemplateEmail(recipientEmail,
    `[TESTE] Boleto Mercado Pago de ${fmtBRL(BOLETO_TEST_AMOUNT)} — PSI Social`,
    'Boleto de teste da PSI Social', [
      'Este é o boleto real de teste solicitado, emitido pelo Mercado Pago.',
      `Valor: ${fmtBRL(BOLETO_TEST_AMOUNT)}. Vencimento: ${fmtDayKeyBr(dueDate)} (7 dias).`,
      'O boleto em PDF está anexado a este e-mail.',
      ...(barcode ? [`Linha digitável do boleto: ${barcode}`] : []),
      'Teste interno: não libera consulta, plano ou créditos.',
    ], 'boleto_test', externalReference, {
      ctaLabel: 'Abrir boleto', ctaUrl: boletoUrl || APP_URL,
      attachments: [{
        filename: `boleto-teste-psi-social-${dueDate}.pdf`, contentType: 'application/pdf',
        contentBase64: boletoPdfBase64,
      }],
    });
  await audit(actor, 'boleto_test_issued',
    `mp=${resp.id}:amount=${BOLETO_TEST_AMOUNT}:due=${dueDate}:pdf=anexo:email=${email?.status || 'error'}`);
  const emailSent = email && ['sent', 'sent_test'].includes(email.status);
  return { status: emailSent ? 201 : 202, payload: {
    ok: true, amount: BOLETO_TEST_AMOUNT, dueDate, mpPaymentId: String(resp.id),
    pdfAttached: true, emailStatus: email?.status || 'error',
    message: emailSent
      ? `Boleto real de teste de ${fmtBRL(BOLETO_TEST_AMOUNT)} emitido, vencendo em ${fmtDayKeyBr(dueDate)}, e enviado com o PDF anexado.`
      : `Boleto real de teste emitido, vencendo em ${fmtDayKeyBr(dueDate)}, mas o e-mail ficou ${email?.status || 'com erro'} na fila. Confira Configurações → Fila de e-mails.`,
  } };
}

app.post('/api/admin/boleto-test', requireAuth(['administrador_geral']), requireBoletoTestEnabled,
  rateLimit({ windowMs: 3600e3, max: 3, keyFn: (req) => `boleto-test:${req.user.id}` }), wrap(async (req, res) => {
  const body = req.body || {};
  if (cleanText(body.confirmation, 40) !== BOLETO_TEST_CONFIRMATION) {
    return res.status(400).json({ error: `Confirme digitando ${BOLETO_TEST_CONFIRMATION}.` });
  }
  const requestId = cleanText(body.requestId, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) {
    return res.status(400).json({ error: 'Identificador da tentativa inválido. Recarregue a página e tente novamente.' });
  }
  const payer = normalizeBoletoTestPayer(body);
  if (payer.payload) return res.status(payer.status).json(payer.payload);
  const result = await issueBoletoTest(payer, req.user,
    boletoTestExternalReference(`admin:${req.user.id}:${requestId}`, payer));
  return res.status(result.status).json(result.payload);
}));

/* Chamada única sem navegador: Authorization: Bearer <token temporário>.
   Aceita os mesmos campos do formulário admin (recipientEmail, payerEmail, payerFirstName, payerLastName/payerName,
   cpf, zipCode, streetName, streetNumber, neighborhood, city, federalUnit).
   Token comparado por SHA-256 em tempo constante; sucesso grava marcador
   persistente POR PAGADOR (HMAC do CPF, sem gravar o CPF) e repetir para
   o mesmo pagador recebe 410. Outro pagador tem marcador e chave de
   idempotência próprios. Falha antes do e-mail pode ser repetida com os
   mesmos dados e a mesma chave, sem duplicar o boleto. */
let boletoTestOnceInFlight = false;
app.post('/api/internal/boleto-test-once', requireBoletoTestEnabled,
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: ipKey('boleto-test-once') }), wrap(async (req, res) => {
  const supplied = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const suppliedHash = Buffer.from(sha(supplied), 'hex');
  const expectedHash = Buffer.from(BOLETO_TEST_ONCE_TOKEN_SHA256, 'hex');
  if (!supplied || suppliedHash.length !== expectedHash.length
    || !crypto.timingSafeEqual(suppliedHash, expectedHash)) {
    return res.status(404).json({ error: 'Não encontrado.' });
  }
  if (Date.now() > BOLETO_TEST_ONCE_EXPIRES_AT) {
    return res.status(410).json({ error: 'Token temporário expirado.', code: 'BOLETO_TEST_ONCE_EXPIRED' });
  }
  if (boletoTestOnceInFlight) {
    return res.status(409).json({ error: 'Emissão já em andamento.', code: 'BOLETO_TEST_ONCE_IN_FLIGHT' });
  }
  const payer = normalizeBoletoTestPayer(req.body || {});
  if (payer.payload) return res.status(payer.status).json(payer.payload);
  const markerId = `${BOLETO_TEST_ONCE_MARKER_PREFIX}${payer.payerHash}`;
  boletoTestOnceInFlight = true;
  try {
    const marker = (await store.all('settings')).find(x => x.id === markerId);
    if (marker?.status === 'done') {
      return res.status(410).json({ error: 'Boleto de teste já emitido para este pagador.', code: 'BOLETO_TEST_ONCE_USED' });
    }
    if (marker?.status === 'processing'
      && Date.now() - Date.parse(marker.updatedAt || 0) < 10 * 60e3) {
      return res.status(409).json({ error: 'Emissão já em andamento.', code: 'BOLETO_TEST_ONCE_IN_FLIGHT' });
    }
    const claim = { status: 'processing', updatedAt: nowIso() };
    if (marker) await store.update('settings', markerId, claim);
    else await store.insert('settings', { id: markerId, ...claim, createdAt: nowIso() });
    const result = await issueBoletoTest(payer, null,
      boletoTestExternalReference(`once:${BOLETO_TEST_ONCE_TOKEN_SHA256}`, payer));
    await store.update('settings', markerId, {
      status: result.status < 300 ? 'done' : 'failed',
      mpPaymentId: result.payload.mpPaymentId || null,
      dueDate: result.payload.dueDate || null,
      updatedAt: nowIso(),
    });
    return res.status(result.status).json(result.payload);
  } finally {
    boletoTestOnceInFlight = false;
  }
}));

app.patch('/api/admin/settings', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const current = await getSettings();
  const body = req.body || {};
  const patch = {
    id: 'clinic',
    acceptNewBookings: body.acceptNewBookings === undefined ? current.acceptNewBookings !== false : Boolean(body.acceptNewBookings),
    supportEmail: 'administrativo@psisocialonline.com.br',
    supportWhatsapp: cleanText(body.supportWhatsapp ?? current.supportWhatsapp ?? '', 40),
    sessionLinkWindow: cleanText(body.sessionLinkWindow ?? current.sessionLinkWindow ?? '24h a 2h antes', 80),
    bookingHoldMinutes: PAYMENT_WAIT_MINUTES,
    updatedAt: nowIso(), updatedBy: req.user.id,
  };
  if (patch.supportEmail && !isEmail(patch.supportEmail)) return res.status(400).json({ error: 'E-mail de suporte inválido.' });
  const existing = (await store.all('settings')).find(x => x.id === 'clinic');
  const settings = existing ? await store.update('settings', 'clinic', patch) : await store.insert('settings', patch);
  await audit(req.user, 'settings_updated', `bookings=${patch.acceptNewBookings}`);
  res.json({ settings, message: 'Configurações salvas.' });
}));
app.post('/api/admin/payments/:id/confirm', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const payment = await store.get('payments', req.params.id);
  if (!payment) return res.status(404).json({ error: 'Pagamento não encontrado.' });
  if (payment.status !== 'pending') return res.status(409).json({ error: 'Somente pagamento pendente pode ser confirmado manualmente.' });
  const reason = cleanText((req.body || {}).reason || '', 300);
  if (reason.length < 5) return res.status(400).json({ error: 'Informe o motivo/referência da confirmação manual (ex.: Pix recebido, comprovante conferido).' });
  const confirmed = await confirmPayment(payment, 'manual-admin');
  const usersById = new Map((await store.all('users')).map(u => [u.id, u]));
  if (!confirmed || confirmed.status !== 'paid' || confirmed.needsRefundReview) {
    await audit(req.user, 'payment_manual_confirm_blocked', `${payment.id}:${reason}`);
    return res.status(409).json({
      error: 'A confirmação manual foi bloqueada (consulta/plano não está ativo ou há revisão pendente). Nada foi confirmado; verifique em Financeiro → Pagamentos.',
      code: 'PAYMENT_CONFIRM_BLOCKED', payment: teamPaymentSummary(confirmed || payment, usersById),
    });
  }
  await audit(req.user, 'payment_manual_confirm', `${payment.id}:${reason}`);
  res.json({ payment: teamPaymentSummary(confirmed, usersById), message: 'Pagamento confirmado manualmente.' });
}));
app.post('/api/admin/invites', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  return res.status(410).json({ error: 'Convites genéricos desativados. Cadastre o funcionário em Equipe para enviar link pessoal por e-mail.' });
  // Compatibilidade: convite genérico antigo. O fluxo recomendado é cadastrar em Equipe.
  const { role } = req.body || {};
  if (!STAFF_ROLES.includes(role) || role === 'administrador_geral') return res.status(400).json({ error: 'Escolha um perfil válido para convite.' });
  const raw = crypto.randomBytes(6).toString('hex').toUpperCase();
  const code = `PSI-${raw.slice(0,4)}-${raw.slice(4,8)}-${raw.slice(8,12)}`;
  await store.insert('invites', {
    id: uid('inv'), role, codeHash: sha(normalizeInviteCode(code)), expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(),
    createdBy: req.user.id, createdAt: nowIso(),
  });
  await audit(req.user, 'invite_created', role);
  res.status(201).json({ inviteCode: code, role, expiresInDays: 7, message: 'Envie este código à pessoa; ela cria a conta em Criar conta informando o convite.' });
}));
app.get('/api/admin/marketing', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const ideas = (await store.all('marketing_ideas')).sort((a, b) => (a.priority || 9) - (b.priority || 9));
  const q = cleanText(req.query.q || '', 120);
  const statusFilter = cleanText(req.query.status || '', 40);
  let filtered = ideas;
  if (statusFilter) filtered = filtered.filter(i => i.status === statusFilter);
  if (q) filtered = filtered.filter(i => matchesQuery(q, [i.title, i.theme, i.format, i.script]));
  const paging = parsePagination(req.query, '', 24);
  const result = (paging.has || q || statusFilter) ? paginateList(filtered, paging)
    : { items: filtered, pagination: { total: filtered.length, page: 1, limit: filtered.length, totalPages: 1, hasNext: false, hasPrev: false } };
  res.json({ ideas: result.items, pagination: result.pagination, total: result.pagination.total });
}));
app.post('/api/admin/marketing', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const { title, format, theme, script, caption, status, priority, favorite } = req.body || {};
  // Tetos de tamanho: campo gigante/objeto não entra no banco nem na tela.
  const MARKETING_CAPS = { title: 200, format: 60, theme: 160, script: 5000, caption: 3000 };
  const cleanField = (k, v) => (typeof v === 'string' || typeof v === 'number') ? cleanText(v, MARKETING_CAPS[k]) : '';
  const MARKETING_STATUSES = ['ideia', 'rascunho', 'roteiro pronto', 'gravado', 'pronto', 'publicado', 'arquivado'];
  if (req.body && req.body.id) {
    const existing = await store.get('marketing_ideas', req.body.id);
    if (!existing) return res.status(404).json({ error: 'Ideia não encontrada.' });
    const patch = {};
    for (const k of Object.keys(MARKETING_CAPS)) {
      if (req.body[k] !== undefined) patch[k] = cleanField(k, req.body[k]);
    }
    if (status !== undefined) patch.status = cleanText(status, 40);
    if (priority !== undefined) patch.priority = priority;
    if (favorite !== undefined) patch.favorite = Boolean(favorite);
    if (patch.title !== undefined && !patch.title) return res.status(400).json({ error: 'Informe o título da ideia.' });
    if (patch.format !== undefined && !patch.format) patch.format = 'Post';
    if (patch.status !== undefined && !MARKETING_STATUSES.includes(patch.status)) return res.status(400).json({ error: 'Status inválido.' });
    if (patch.priority !== undefined) patch.priority = Math.min(12, Math.max(1, Number(patch.priority) || 3));
    patch.updatedAt = nowIso();
    const updated = await store.update('marketing_ideas', req.body.id, patch);
    await audit(req.user, 'marketing_idea_updated', req.body.id);
    return res.json({ idea: updated });
  }
  const cleanTitle = cleanField('title', title);
  if (!cleanTitle) return res.status(400).json({ error: 'Informe o título da ideia.' });
  const cleanStatus = status === undefined ? 'ideia' : cleanText(status, 40);
  if (!MARKETING_STATUSES.includes(cleanStatus)) return res.status(400).json({ error: 'Status inválido.' });
  const idea = await store.insert('marketing_ideas', {
    id: uid('mkt'), title: cleanTitle, format: cleanField('format', format) || 'Post',
    theme: cleanField('theme', theme), script: cleanField('script', script), caption: cleanField('caption', caption),
    status: cleanStatus, priority: Math.min(12, Math.max(1, Number(priority) || 3)),
    favorite: Boolean(favorite), createdAt: nowIso(),
  });
  res.status(201).json({ idea });
}));

/* ---------- Lembretes por e-mail (idempotentes) ----------
   Tipos: session_reminder_24h/2h, appointment_balance_reminder_24h/2h,
   credit_expiry_reminder_7d/1d e first_session_continuity (v75: 30 min
   após o fim da primeira consulta com presença, sem cupom/desconto/
   pressão — só agradecimento e link para agendar a próxima, se a
   pessoa quiser; não sai se já houver próxima consulta registrada).
   A chave de idempotência é type+relatedId
   na email_queue (relatedId inclui o horário/vencimento, então remarcar
   ou prorrogar gera um novo lembrete) + campo `reminders` no registro.
   Janelas sem sobreposição: 24h vale para (2h, 24h], 2h para (0, 2h];
   créditos: 7d para (1d, 7d], 1d para (0, 1d]. */
function reminderConfig() {
  return {
    enabled: REMINDERS_ENABLED,
    intervalMinutes: REMINDERS_INTERVAL_MINUTES,
    initialDelaySeconds: REMINDERS_INITIAL_DELAY_SECONDS,
    runEndpoint: '/api/admin/reminders/run',
    types: [
      'session_reminder_24h', 'session_reminder_2h',
      'appointment_balance_reminder_24h', 'appointment_balance_reminder_2h',
      'credit_expiry_reminder_7d', 'credit_expiry_reminder_1d',
      'first_session_continuity',
    ],
  };
}
let reminderChain = Promise.resolve();
let reminderActiveOrQueued = 0;
function runReminders(options = {}) {
  // Serializa agendador + endpoint manual: nunca duas varreduras ao mesmo tempo.
  reminderActiveOrQueued += 1;
  const run = reminderChain.then(async () => {
    try { return await runRemindersInternal(options); }
    finally { reminderActiveOrQueued -= 1; }
  });
  reminderChain = run.catch(() => null);
  return run;
}
async function runRemindersInternal({ dryRun = false, actor = null, source = 'scheduler' } = {}) {
  await expireHolds();
  const [appointments, userPlans, users, emailQueue] = await Promise.all([
    store.all('appointments'), store.all('user_plans'), store.all('users'), store.all('email_queue'),
  ]);
  const usersById = new Map(users.map(u => [u.id, u]));
  const queuedKeys = new Set(emailQueue.filter(m => ['sent','sent_test','pending','error','expired'].includes(m.status)).map(m => `${m.type}:${m.relatedId}`));
  if (!dryRun) await retryPendingEmails(store, 20).catch(() => null);
  const summary = {
    ok: true, dryRun: Boolean(dryRun), source, ranAt: nowIso(),
    scannedAppointments: 0, scannedUserPlans: 0,
    queued: 0, wouldQueue: 0, skippedDuplicates: 0, skippedNoEmail: 0, errors: 0,
    byType: {}, details: [],
  };
  const pushDetail = (detail) => { if (summary.details.length < 200) summary.details.push(detail); };

  async function queueReminderOnce({ type, relatedId, alreadyMarked, to, subject, title, lines, ref, options }) {
    const key = `${type}:${relatedId}`;
    if (alreadyMarked || queuedKeys.has(key)) {
      summary.skippedDuplicates += 1;
      pushDetail({ type, relatedId, ...ref, status: 'duplicate_skipped' });
      return null;
    }
    if (!to || !isEmail(to)) {
      summary.skippedNoEmail += 1;
      pushDetail({ type, relatedId, ...ref, status: 'skipped_no_email' });
      return null;
    }
    queuedKeys.add(key); // trava duplicidade também dentro da mesma varredura
    if (dryRun) {
      summary.wouldQueue += 1;
      summary.byType[type] = (summary.byType[type] || 0) + 1;
      pushDetail({ type, relatedId, ...ref, status: 'would_queue' });
      return { dryRun: true };
    }
    const record = await sendTemplateEmail(to, subject, title, lines, type, relatedId, options || {});
    if (!record) {
      summary.errors += 1;
      pushDetail({ type, relatedId, ...ref, status: 'error' });
      return null;
    }
    summary.queued += 1;
    summary.byType[type] = (summary.byType[type] || 0) + 1;
    pushDetail({ type, relatedId, ...ref, status: record.status, emailId: record.id });
    return record;
  }

  const now = Date.now();
  for (const original of appointments) {
    if (original.status !== 'confirmed') continue;
    const slotMs = new Date(original.slot).getTime();
    if (!Number.isFinite(slotMs) || slotMs <= now) continue;
    const msUntil = slotMs - now;
    const threshold = msUntil <= 2 * 3600e3 ? '2h' : msUntil <= 24 * 3600e3 ? '24h' : null;
    if (!threshold) continue;
    summary.scannedAppointments += 1;
    let appt = original;
    const client = usersById.get(appt.clientId);
    const firstName = client && client.name ? client.name.split(' ')[0] : '';
    const relatedId = `${appt.id}:${appt.slot}`;

    const sessionField = threshold === '24h' ? 'session24h' : 'session2h';
    const sessionRecord = await queueReminderOnce({
      type: `session_reminder_${threshold}`, relatedId,
      alreadyMarked: Boolean(appt.reminders && appt.reminders[sessionField] && appt.reminders[sessionField].slot === appt.slot),
      to: client && client.email,
      subject: threshold === '24h' ? 'Lembrete da sua consulta — PSI Social' : 'Sua consulta é daqui a pouco — PSI Social',
      title: threshold === '24h' ? 'Lembrete da sua consulta' : 'Sua consulta começa em até 2 horas',
      lines: [
        firstName ? `Olá, ${firstName}.` : 'Olá.',
        threshold === '24h'
          ? 'Passando para lembrar da sua consulta online nas próximas 24 horas.'
          : 'Passando para lembrar da sua consulta online nas próximas 2 horas.',
        ...appointmentLines(appt),
        appt.sessionLink
          ? `Link da sessão: ${appt.sessionLink}`
          : threshold === '24h'
            ? 'O link da sessão será enviado pela psicóloga entre 24h e 2h antes do horário.'
            : 'Se o link da sessão ainda não chegou, confira sua área do cliente e, se precisar, fale com a clínica antes do horário.',
        'Entre em ambiente reservado, com boa conexão, alguns minutos antes.',
        appt.remainingDue > 0 ? `Lembrete: ainda há saldo restante de ${fmtBRL(appt.remainingDue)} a pagar antes da consulta, na sua área do cliente.` : '',
      ],
      ref: { appointmentId: appt.id, clientId: appt.clientId },
    });
    if (sessionRecord && !dryRun) {
      appt = await store.update('appointments', appt.id, {
        reminders: { ...(appt.reminders || {}), [sessionField]: { slot: appt.slot, queuedAt: nowIso(), emailId: sessionRecord.id || null } },
      }) || appt;
    }

    if (appt.remainingDue > 0) {
      const balanceField = threshold === '24h' ? 'balance24h' : 'balance2h';
      const balanceRecord = await queueReminderOnce({
        type: `appointment_balance_reminder_${threshold}`, relatedId,
        alreadyMarked: Boolean(appt.reminders && appt.reminders[balanceField] && appt.reminders[balanceField].slot === appt.slot),
        to: client && client.email,
        subject: 'Saldo restante da sua consulta — PSI Social',
        title: 'Saldo restante a pagar antes da consulta',
        lines: [
          firstName ? `Olá, ${firstName}.` : 'Olá.',
          ...appointmentLines(appt),
          `Ainda há um saldo restante de ${fmtBRL(appt.remainingDue)} referente a esta consulta.`,
          'O saldo deve ser pago antes da sessão, na sua área do cliente, pelo botão de pagar saldo restante.',
          'Se você já pagou e o pagamento ainda não apareceu, aguarde a confirmação e não pague duas vezes; em caso de dúvida, fale com a clínica.',
        ],
        ref: { appointmentId: appt.id, clientId: appt.clientId, remainingDue: roundMoney(appt.remainingDue) },
      });
      if (balanceRecord && !dryRun) {
        appt = await store.update('appointments', appt.id, {
          reminders: { ...(appt.reminders || {}), [balanceField]: { slot: appt.slot, queuedAt: nowIso(), emailId: balanceRecord.id || null } },
        }) || appt;
      }
    }
  }

  for (const original of userPlans) {
    if (original.status !== 'active' || !(original.creditsRemaining > 0) || !original.expiresAt) continue;
    const expiresMs = new Date(original.expiresAt).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= now) continue;
    const msUntil = expiresMs - now;
    const threshold = msUntil <= 864e5 ? '1d' : msUntil <= 7 * 864e5 ? '7d' : null;
    if (!threshold) continue;
    summary.scannedUserPlans += 1;
    let userPlan = original;
    const client = usersById.get(userPlan.userId);
    const firstName = client && client.name ? client.name.split(' ')[0] : '';
    const field = threshold === '7d' ? 'creditExpiry7d' : 'creditExpiry1d';
    const record = await queueReminderOnce({
      type: `credit_expiry_reminder_${threshold}`,
      relatedId: `${userPlan.id}:${userPlan.expiresAt}`,
      alreadyMarked: Boolean(userPlan.reminders && userPlan.reminders[field] && userPlan.reminders[field].expiresAt === userPlan.expiresAt),
      to: client && client.email,
      subject: 'Créditos do seu plano vencendo — PSI Social',
      title: threshold === '7d' ? 'Seus créditos vencem em até 7 dias' : 'Seus créditos vencem em até 1 dia',
      lines: [
        firstName ? `Olá, ${firstName}.` : 'Olá.',
        `Você ainda tem ${userPlan.creditsRemaining} crédito(s) de consulta no plano ${userPlan.planName || userPlan.planId || ''}.`.replace(/\s+/g, ' '),
        `Validade dos créditos: ${fmtDateTimeBr(userPlan.expiresAt)}.`,
        'Para usar um crédito, agende uma consulta na sua área do cliente antes do vencimento, conforme a disponibilidade da agenda.',
        'Se você já agendou usando os créditos, desconsidere este aviso.',
      ],
      ref: { userPlanId: userPlan.id, clientId: userPlan.userId, creditsRemaining: userPlan.creditsRemaining },
    });
    if (record && !dryRun) {
      userPlan = await store.update('user_plans', userPlan.id, {
        reminders: { ...(userPlan.reminders || {}), [field]: { expiresAt: userPlan.expiresAt, queuedAt: nowIso(), emailId: record.id || null } },
      }) || userPlan;
    }
  }

  /* Continuidade pós-primeira consulta (v75): 30 min depois do fim da
     sessão (slot + 50 min + 30 min) e só com presença registrada
     (status completed). Sem cupom, desconto, preço ou pressão: agradece
     e oferece o link de agendamento para quem quiser continuar.
     Não envia se: falta/cancelamento (status != completed), não é a
     primeira consulta do cliente, já existe próxima consulta registrada
     (confirmada, reservada, realizada, cancelada ou falta posterior) ou
     passou da janela de 48h após o vencimento (não dispara atrasado
     para consulta antiga, ex.: no primeiro deploy). */
  for (const original of appointments) {
    if (original.status !== 'completed') continue;
    const slotMs = new Date(original.slot).getTime();
    if (!Number.isFinite(slotMs)) continue;
    const sessionEndMs = slotMs + 50 * 60e3;
    const recordedMs = new Date(original.attendanceRecordedAt || '').getTime();
    // Presença marcada tarde: espera a marcação, mas nunca antes de
    // 30 min após o fim da sessão.
    const dueMs = Math.max(sessionEndMs + 30 * 60e3, Number.isFinite(recordedMs) ? recordedMs : 0);
    if (now < dueMs || now > dueMs + 48 * 3600e3) continue;
    const others = appointments.filter(a => a.clientId === original.clientId && a.id !== original.id);
    const earlierHistory = others.some(a => new Date(a.slot).getTime() < slotMs
      && ['confirmed', 'completed', 'no_show'].includes(a.status));
    const isFirstConsultation = original.isFirst === true
      || (original.isFirst === undefined && !earlierHistory);
    if (!isFirstConsultation || earlierHistory) continue;
    const hasNext = others.some(a => new Date(a.slot).getTime() > slotMs
      && ['confirmed', 'held', 'completed', 'cancelled', 'no_show'].includes(a.status));
    if (hasNext) continue;
    summary.scannedAppointments += 1;
    const client = usersById.get(original.clientId);
    if (client && ['inactive', 'archived'].includes(client.status || '')) continue;
    const firstName = client && client.name ? client.name.split(' ')[0] : '';
    const record = await queueReminderOnce({
      type: 'first_session_continuity',
      relatedId: original.id,
      alreadyMarked: Boolean(original.reminders && original.reminders.firstContinuity),
      to: client && client.email,
      subject: 'Obrigado pela primeira consulta — PSI Social',
      title: 'Obrigado pela primeira consulta',
      lines: [
        firstName ? `Olá, ${firstName}.` : 'Olá.',
        'Obrigado pela primeira consulta na PSI Social.',
        'Se fizer sentido para você continuar o acompanhamento, é só escolher um novo dia e horário na agenda online. A decisão de seguir, e em que ritmo, é sua — sem compromisso.',
        'Se você já agendou a próxima consulta, desconsidere este e-mail.',
        'Em caso de dúvida, fale com a clínica pelo WhatsApp ou responda a este e-mail.',
      ],
      options: { ctaLabel: 'Agendar próxima consulta', ctaUrl: `${APP_URL}/#agendar` },
      ref: { appointmentId: original.id, clientId: original.clientId },
    });
    if (record && !dryRun) {
      await store.update('appointments', original.id, {
        reminders: { ...(original.reminders || {}), firstContinuity: { slot: original.slot, queuedAt: nowIso(), emailId: record.id || null } },
      }).catch(() => null);
    }
  }

  if (!dryRun) {
    const companyJobs = await runCompanyBillingJobs(actor).catch(() => ({ reports: 0, invoices: 0 }));
    summary.companyJobs = companyJobs;
    await audit(actor, 'reminders_run',
      `source=${source};queued=${summary.queued};duplicates=${summary.skippedDuplicates};noEmail=${summary.skippedNoEmail};errors=${summary.errors}`);
  }
  return { ...summary, config: reminderConfig() };
}

/* ---------- Campanha autorizada: parcerias com empresas (v108) ----------
   Fila individual (sem disparo em massa): no máximo 50 tentativas por
   dia (25/12 imediato + dias úteis), espaçadas de 5 em 5 min, somente pelo SMTP corporativo da
   Hostinger. Seed idempotente com e-mails comerciais públicos e fonte;
   dedupe por campanha+e-mail; opt-out por link assinado e List-Unsubscribe. */
let companyOutreachSeeded = false;
/* Recovery v109: 'sending' velho (processo morreu/reiniciou no meio do
   SMTP, ex.: Mello Transportes preso desde 19:50 sem erro) nunca ficava
   pronto nem liberava. Agora: se o registro de e-mail confirma envio,
   marca sent; senão marca 'uncertain' (tentativa incerta — pode ou não
   ter saído) e agenda UM retry no próximo dia útil, retomando o mesmo
   registro de e-mail (dedupe impede duplicar se já tiver enviado).
   Retry conta no limite do dia em que acontece: nunca passa do limite diario. */
async function recoverStaleCompanyOutreach(now = new Date(), actor = null) {
  const rows = await store.all('company_outreach');
  const stale = rows.filter(r => r.campaign === companyOutreach.CAMPAIGN && companyOutreach.isStaleSending(r, now));
  if (!stale.length) return { recovered: 0 };
  const emails = await store.all('email_queue');
  const today = companyOutreach.spDateKey(now);
  const nextDate = companyOutreach.nextBusinessKey(today);
  let recovered = 0;
  for (const row of stale) {
    const email = emails.filter(m => m.type === 'company_partnership_outreach' && String(m.relatedId) === String(row.id))
      .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)))[0] || null;
    if (email && ['sent','sent_test'].includes(email.status)) {
      await store.update('company_outreach', row.id, { status: 'sent', sentAt: email.sentAt || now.toISOString(), emailQueueId: email.id, error: '', sendingStartedAt: null });
    } else {
      const canRetry = Number(row.attempts || 0) < companyOutreach.MAX_ATTEMPTS;
      await store.update('company_outreach', row.id, {
        status: 'uncertain', uncertainAt: now.toISOString(), sendingStartedAt: null,
        emailQueueId: email ? email.id : (row.emailQueueId || null),
        scheduledDate: canRetry ? nextDate : row.scheduledDate,
        scheduledFor: canRetry ? companyOutreach.scheduledIso(nextDate) : row.scheduledFor,
        error: canRetry
          ? 'Tentativa incerta: envio interrompido sem confirmação. Retry único agendado para o próximo dia útil, sem duplicar se já tiver enviado.'
          : 'Tentativa incerta: envio interrompido sem confirmação e sem retries restantes.',
      });
    }
    recovered++;
    await audit(actor, 'company_outreach_recovered', `company=${row.company};from=sending;attempts=${row.attempts || 0}`);
  }
  return { recovered };
}
async function processCompanyOutreach({ now = new Date(), actor = null, force = false } = {}) {
  // v134: seed/reagendamento nunca derruba o tick nem a fila: erro
  // numa linha vira contador no resultado/log e o envio segue.
  let seedResult;
  try { seedResult = await companyOutreach.ensureCompanyOutreachSeed(store, now); }
  catch (err) { seedResult = { inserted: 0, skipped: 0, rescheduled: 0, overdue: 0, removed: 0, errors: 1, error: String(err && err.message || err) }; }
  companyOutreachSeeded = true;
  if (seedResult.inserted || seedResult.rescheduled || seedResult.removed || seedResult.errors || (seedResult.diagnostics && seedResult.diagnostics.queuedOverdue)) {
    console.log(`[campanha] seed inserted=${seedResult.inserted||0} rescheduled=${seedResult.rescheduled||0} overdue=${seedResult.overdue||0} removed=${seedResult.removed||0} errors=${seedResult.errors||0} ${companyOutreach.diagnosticsLog(seedResult.diagnostics)}${seedResult.error ? ' error=' + seedResult.error : ''}`);
  }
  let recovery;
  try { recovery = await recoverStaleCompanyOutreach(now, actor); }
  catch (err) { recovery = { recovered: 0, error: String(err && err.message || err) }; console.error('[campanha] recovery falhou:', recovery.error); }
  const rows = await store.all('company_outreach');
  const parts = companyOutreach.spParts(now);
  const today = companyOutreach.spDateKey(now);
  const inWindow = companyOutreach.isSendWindow(now);
  if (!inWindow && !force) return { seeded: seedResult, attempted: 0, sent: 0, skipped: 'fora_da_janela', recovery, summary: companyOutreach.summary(rows) };
  const cfg = await resolveMailConfig(store);
  if (!cfg.configured || cfg.host !== 'smtp.hostinger.com' || cfg.from !== 'administrativo@psisocialonline.com.br') {
    return { seeded: seedResult, attempted: 0, sent: 0, skipped: 'smtp_corporativo_nao_configurado', summary: companyOutreach.summary(rows) };
  }
  const attemptsToday = rows.filter(r => r.campaign === companyOutreach.CAMPAIGN && r.lastAttemptAt && companyOutreach.spDateKey(new Date(r.lastAttemptAt)) === today).length;
  if (attemptsToday >= companyOutreach.DAILY_LIMIT) return { seeded: seedResult, attempted: 0, sent: 0, skipped: 'limite_diario', summary: companyOutreach.summary(rows) };
  const lastAttempt = rows.filter(r => r.lastAttemptAt).map(r => new Date(r.lastAttemptAt).getTime()).sort((a,b)=>b-a)[0] || 0;
  if (!force && now.getTime() - lastAttempt < companyOutreach.SPACING_MS) return { seeded: seedResult, attempted: 0, sent: 0, skipped: 'espacamento', summary: companyOutreach.summary(rows) };
  // v133: opt-out e e-mail ja enviado nunca entram na selecao (sem
  // duplicar, sem enviar para quem saiu), mesmo se a linha estiver
  // inconsistente na fila.
  const blockedEmails = new Set(rows.filter(r => r.campaign === companyOutreach.CAMPAIGN && (r.status === 'opted_out' || r.optedOutAt || ['sent','sending'].includes(r.status))).map(r => cleanEmail(r.email)));
  const due = rows.filter(r => r.campaign === companyOutreach.CAMPAIGN && ['queued','error','uncertain'].includes(r.status) && !r.optedOutAt && !blockedEmails.has(cleanEmail(r.email)) && (r.status === 'queued' || Number(r.attempts || 0) < companyOutreach.MAX_ATTEMPTS) && new Date(r.scheduledFor) <= now)
    .sort((a,b)=>String(a.scheduledFor).localeCompare(String(b.scheduledFor)) || (a.priority-b.priority) || a.company.localeCompare(b.company,'pt-BR'))[0];
  if (!due) return { seeded: seedResult, attempted: 0, sent: 0, skipped: 'sem_pendentes', summary: companyOutreach.summary(rows) };
  const claimed = await store.updateIf('company_outreach', due.id, 'status', ['queued','error','uncertain'], { status: 'sending', sendingStartedAt: now.toISOString(), lastAttemptAt: now.toISOString(), attempts: Number(due.attempts || 0) + 1, error: '' });
  if (!claimed || claimed.optedOutAt) {
    if (claimed && claimed.optedOutAt) await store.updateIf('company_outreach', claimed.id, 'status', ['sending'], { status: 'opted_out', sendingStartedAt: null, error: '' }).catch(() => null);
    return { seeded: seedResult, recovery, attempted: 0, sent: 0, skipped: 'claim_concorrente_ou_opt_out', summary: companyOutreach.summary(await store.all('company_outreach')) };
  }
  const msg = companyOutreach.outreachMessage(claimed, APP_URL, sessionSecret());
  let record = null; let timedOut = false;
  try {
    record = await companyOutreach.withTimeout(sendTemplateEmail(claimed.email, msg.subject, 'Parceria PSI Social para empresas', msg.lines, 'company_partnership_outreach', claimed.id, {
      ctaLabel: 'Ver apresentação em PDF', ctaUrl: msg.presentationUrl,
      headers: { 'List-Unsubscribe': `<${msg.optOutUrl}>, <mailto:administrativo@psisocialonline.com.br?subject=remover>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }), companyOutreach.SEND_TIMEOUT_MS);
  } catch (err) {
    // Timeout não trava a fila: vira tentativa incerta com retry único
    // no próximo dia útil. Se o SMTP concluir depois, o dedupe do
    // registro de e-mail marca sent no retry sem enviar de novo.
    timedOut = Boolean(err && err.code === 'OUTREACH_SEND_TIMEOUT');
    if (!timedOut) throw err;
  }
  const sent = record && ['sent','sent_test'].includes(record.status);
  const nextDate = companyOutreach.nextBusinessKey(today);
  const updated = await store.updateIf('company_outreach', claimed.id, 'status', ['sending'], sent ? {
    status: 'sent', sentAt: nowIso(), emailQueueId: record.id, error: '', sendingStartedAt: null,
  } : timedOut ? {
    status: 'uncertain', uncertainAt: nowIso(), sendingStartedAt: null,
    scheduledDate: nextDate, scheduledFor: companyOutreach.scheduledIso(nextDate),
    emailQueueId: claimed.emailQueueId || null,
    error: 'Tentativa incerta: timeout no envio SMTP sem confirmação. Retry único agendado para o próximo dia útil, sem duplicar se já tiver enviado.',
  } : {
    status: Number(claimed.attempts || 0) >= companyOutreach.MAX_ATTEMPTS ? 'error' : 'queued', sendingStartedAt: null,
    scheduledDate: nextDate, scheduledFor: companyOutreach.scheduledIso(nextDate),
    emailQueueId: record ? record.id : null, error: record ? (record.error || record.status || 'Falha no envio') : 'Falha no envio',
  }) || await store.get('company_outreach', claimed.id);
  await audit(actor, 'company_outreach_attempt', `company=${updated.company};status=${updated.status};batch=${updated.batch}`);
  return { seeded: seedResult, recovery, attempted: 1, sent: sent ? 1 : 0, company: updated.company, status: updated.status, summary: companyOutreach.summary(await store.all('company_outreach')) };
}
async function cancelQueuedOutreach(email){ for(const q of await store.all('email_queue')){ if(q.type==='company_partnership_outreach' && cleanEmail(q.to)===email && ['pending','error','sending'].includes(q.status)) await store.update('email_queue',q.id,{status:'expired',payloadCipher:null,error:'opt_out'}).catch(()=>null); } }
// v129 (Willian, 26/12): o PDF precisa abrir pelo link ja enviado
// nas DMs e nos e-mails. A v127 trocou a URL publica antiga por link
// assinado e quebrou todos os links ja enviados (404). Restaurada a
// URL antiga /apresentacao-parceria-empresas.pdf servindo o arquivo
// de private/; a rota assinada continua aceita para e-mails da v127/v128.
function sendCompanyPresentation(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="PSI-Social-Parceria-Empresas.pdf"');
  return res.sendFile(path.join(__dirname, 'private', 'apresentacao-parceria-empresas.pdf'));
}
app.get('/apresentacao-parceria-empresas.pdf', rateLimit({ windowMs: 3600e3, max: 120, keyFn: ipKey('company-presentation') }), sendCompanyPresentation);
// Rota assinada da v127/v128: mesmo PDF, sem 404 por token vencido.
app.get('/api/company-outreach/presentation', rateLimit({ windowMs: 3600e3, max: 120, keyFn: ipKey('company-presentation') }), sendCompanyPresentation);
app.get('/api/company-outreach/opt-out', rateLimit({ windowMs: 3600e3, max: 30, keyFn: ipKey('company-optout') }), wrap(async (req, res) => {
  const email = cleanEmail(req.query.email || (req.body || {}).email || '');
  const token = cleanText(req.query.token || (req.body || {}).token || '', 200);
  if (!isEmail(email) || !companyOutreach.verifyOptOutToken(email, token, sessionSecret())) return res.status(400).send('Link inválido.');
  const rows = await store.all('company_outreach');
  for (const row of rows.filter(r => cleanEmail(r.email) === email)) {
    await store.update('company_outreach', row.id, { status: row.status === 'sent' ? 'sent' : 'opted_out', optedOutAt: nowIso(), sendingStartedAt: null, error: '' });
  }
  await cancelQueuedOutreach(email);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>PSI Social</title><body style="font-family:Arial,sans-serif;max-width:560px;margin:40px auto;padding:24px;color:#173f3a"><h1>Pronto.</h1><p>Você não receberá novas mensagens de parceria da PSI Social neste e-mail.</p><p>Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.</p></body></html>');
}));
app.post('/api/company-outreach/opt-out', rateLimit({ windowMs: 3600e3, max: 30, keyFn: ipKey('company-optout') }), wrap(async (req, res) => {
  const email = cleanEmail(req.query.email || (req.body || {}).email || '');
  const token = cleanText(req.query.token || (req.body || {}).token || '', 200);
  if (!isEmail(email) || !companyOutreach.verifyOptOutToken(email, token, sessionSecret())) return res.status(400).json({ error: 'Link inválido.' });
  const rows = await store.all('company_outreach');
  for (const row of rows.filter(r => cleanEmail(r.email) === email)) await store.update('company_outreach', row.id, { status: row.status === 'sent' ? 'sent' : 'opted_out', optedOutAt: nowIso(), sendingStartedAt: null, error: '' });
  await cancelQueuedOutreach(email);
  res.json({ ok: true });
}));
app.get('/api/admin/company-outreach', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  await companyOutreach.ensureCompanyOutreachSeed(store);
  await recoverStaleCompanyOutreach(new Date(), req.user).catch(() => null);
  res.json(companyOutreach.summary(await store.all('company_outreach')));
}));
app.post('/api/admin/company-outreach/run', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const result = await processCompanyOutreach({ actor: req.user, force: Boolean((req.body || {}).force) });
  res.json(result);
}));

/* Scheduler único: um timer só, tarefas sequenciais e lock de instância.
   Evita vários intervals acordando o processo e, se a Hostinger subir mais
   de uma instância, só a dona do lock MySQL executa as varreduras. */
let schedulerTimer = null;
let schedulerRunning = false;
let schedulerLockHeld = false;
let schedulerNextReminderAt = Date.now() + REMINDERS_INITIAL_DELAY_SECONDS * 1000;
let schedulerNextAuthPurgeAt = Date.now() + 24 * 3600e3;
let schedulerNextPaymentReconcileAt = Date.now() + 60e3;
const schedulerLockGate = createSchedulerLockGate(5 * 60e3);
let lastCampaignSkipLog = '';
async function schedulerTick() {
  if (schedulerRunning || shuttingDown) return;
  schedulerRunning = true;
  try {
    if (!schedulerLockHeld) {
      // v134: sem lock (outra instancia dona), nao martela GET_LOCK
      // nem loga a cada minuto: nova tentativa so apos 5 min.
      if (!schedulerLockGate.shouldAttempt()) return;
      schedulerLockHeld = store.acquireSchedulerLock ? await store.acquireSchedulerLock('psi-social-scheduler') : true;
      if (!schedulerLockHeld) {
        schedulerLockGate.recordFailure();
        console.log('[scheduler] lock com outra instancia; nova tentativa em 5 min.');
        return;
      }
      schedulerLockGate.recordSuccess();
      console.log('[scheduler] lock adquirido.');
    }
    await runExclusiveWrite(async () => {
      await expireHoldsFromScheduler();
      await backfillManualReceivables(null).catch(() => null);
      await processAbandonedCheckouts().catch(() => null);
      const campaign = process.env.CAMPANHA_AUTOMATICA === 'false' ? null : await processCompanyOutreach().catch(err => { console.error('[campanha] tick falhou:', err && err.message ? err.message : err); return null; });
      if (campaign) {
        if (campaign.attempted) console.log(`[campanha] tentativa status=${campaign.status} sent=${campaign.sent}`);
        else if (campaign.skipped && campaign.skipped !== lastCampaignSkipLog) { lastCampaignSkipLog = campaign.skipped; console.log(`[campanha] sem envio: ${campaign.skipped}`); }
        if (campaign.attempted) lastCampaignSkipLog = '';
      }
      if (Date.now() >= schedulerNextPaymentReconcileAt) { schedulerNextPaymentReconcileAt = Date.now() + 5 * 60e3; await reconcilePendingPaymentsPeriodic().catch(() => null); }
    });
    const now = Date.now();
    if (REMINDERS_ENABLED && now >= schedulerNextReminderAt && reminderActiveOrQueued === 0) {
      schedulerNextReminderAt = now + REMINDERS_INTERVAL_MINUTES * 60e3;
      await runExclusiveWrite(() => runReminders({ source: 'scheduler' }));
    }
    if (now >= schedulerNextAuthPurgeAt) {
      schedulerNextAuthPurgeAt = now + 24 * 3600e3;
      await runExclusiveWrite(() => purgeExpiredAuthArtifacts());
    }
  } catch (err) {
    console.error('scheduler', err && err.message ? err.message : err);
  } finally { schedulerRunning = false; }
}
function startSchedulers() {
  if (schedulerTimer) return;
  const initial = setTimeout(schedulerTick, 15e3);
  if (initial.unref) initial.unref();
  schedulerTimer = setInterval(schedulerTick, 60e3);
  if (schedulerTimer.unref) schedulerTimer.unref();
  console.log(REMINDERS_ENABLED
    ? `Scheduler único ativo (expiração 1 min; lembretes ${REMINDERS_INTERVAL_MINUTES} min).`
    : 'Scheduler único ativo (lembretes desligados).');
}
app.post('/api/admin/reminders/run', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const dryRun = Boolean((req.body || {}).dryRun);
  const result = await runReminders({ dryRun, actor: req.user, source: 'manual' });
  res.json({
    ...result,
    message: dryRun
      ? `Simulação concluída: ${result.wouldQueue} lembrete(s) seriam enfileirados, ${result.skippedDuplicates} duplicado(s) ignorado(s). Nada foi enviado.`
      : `Lembretes processados: ${result.queued} enfileirado(s), ${result.skippedDuplicates} duplicado(s) ignorado(s), ${result.errors} erro(s).`,
  });
}));

/* ---------- Reembolsos (admin/financeiro) ----------
   O valor devido vem da política de cancelamento (refundAmount). A execução
   pode ser pela API do Mercado Pago (refund total/parcial por pagamento,
   usando mpPaymentId gravado na confirmação) ou registro manual de uma
   execução feita fora do sistema. Idempotente por saldo restante e por
   idempotencyKey enviada pelo cliente da API. */
function refundExecutedAmount(appt) {
  if (!appt) return 0;
  if (appt.refundExecutedAmount !== undefined && appt.refundExecutedAmount !== null) return roundMoney(appt.refundExecutedAmount);
  return appt.refundedAt ? roundMoney(appt.refundAmount || 0) : 0; // legado
}
function refundRemainingAmount(appt) {
  if (!appt) return 0;
  return roundMoney(Math.max(0, roundMoney(appt.refundAmount || 0) - refundExecutedAmount(appt)));
}
function refundStatusOf(appt) {
  if (!appt || !(appt.refundAmount > 0)) return 'none';
  if (refundRemainingAmount(appt) <= 0) return 'refunded';
  if (refundExecutedAmount(appt) > 0) return 'partially_refunded';
  return appt.refundStatus === 'failed' ? 'failed' : 'pending';
}
function refundSummary(appt, payments = [], users = []) {
  const client = (users instanceof Map ? users.get(appt.clientId) : users.find(u => u.id === appt.clientId)) || null;
  return {
    appointmentId: appt.id,
    clientId: appt.clientId,
    clientName: appt.clientName || (client && client.name) || '',
    clientEmail: client ? client.email : '',
    service: appt.service, slot: appt.slot, status: appt.status,
    price: roundMoney(appt.price || 0), paidAmount: roundMoney(appt.paidAmount || 0),
    refundAmount: roundMoney(appt.refundAmount || 0),
    refundExecutedAmount: refundExecutedAmount(appt),
    refundRemainingAmount: refundRemainingAmount(appt),
    refundStatus: refundStatusOf(appt),
    refundedAt: appt.refundedAt || null,
    lastRefundAt: appt.lastRefundAt || null,
    refundMethod: appt.refundMethod || null,
    cancelPolicy: appt.cancelPolicy || appt.refundPolicy || '',
    refundReason: appt.refundReason || null,
    cancelledAt: appt.cancelledAt || null,
    payments: payments.filter(p => paymentCoversAppointment(p, appt.id)).map(p => ({
      id: p.id, amount: roundMoney(p.amount), status: p.status,
      paidAt: p.paidAt || null, source: p.source || null,
      mpPaymentId: p.mpPaymentId || null,
      refundedAmount: roundMoney(p.refundedAmount || 0),
      refundStatus: p.refundStatus || null,
    })),
    // Histórico filtrado: sem nota livre nem referência bancária.
    refundHistory: (Array.isArray(appt.refundHistory) ? appt.refundHistory : []).map(h => ({
      id: h.id, amount: roundMoney(h.amount || 0), requestedAmount: roundMoney(h.requestedAmount || 0),
      mode: h.mode || null, status: h.status || null, createdAt: h.createdAt || null,
      actorRole: h.actorRole || null,
      allocations: (Array.isArray(h.allocations) ? h.allocations : []).map(a => ({
        paymentId: a.paymentId, amount: roundMoney(a.amount || 0),
        mpRefundId: a.mpRefundId || null, mpRefundStatus: a.mpRefundStatus || null,
      })),
    })),
  };
}
app.get('/api/admin/refunds', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const [appointments, payments, users] = await Promise.all([
    store.all('appointments'), store.all('payments'), store.all('users'),
  ]);
  const status = cleanText(req.query.status || 'all', 30).toLowerCase();
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100) || 100));
  let list = appointments
    .filter(a => a.refundAmount > 0 || refundExecutedAmount(a) > 0)
    .sort((a, b) => String(b.cancelledAt || b.createdAt).localeCompare(String(a.cancelledAt || a.createdAt)));
  if (status === 'pending') list = list.filter(a => refundRemainingAmount(a) > 0);
  else if (status === 'partially_refunded' || status === 'partial') list = list.filter(a => refundStatusOf(a) === 'partially_refunded');
  else if (status === 'refunded' || status === 'completed') list = list.filter(a => refundStatusOf(a) === 'refunded');
  else if (status === 'failed') list = list.filter(a => refundStatusOf(a) === 'failed');
  const all = appointments.filter(a => a.refundAmount > 0 || refundExecutedAmount(a) > 0);
  res.json({
    refunds: list.slice(0, limit).map(a => refundSummary(a, payments, users)),
    summary: {
      totalCount: all.length,
      pendingCount: all.filter(a => refundRemainingAmount(a) > 0).length,
      pendingAmount: roundMoney(all.reduce((s, a) => s + refundRemainingAmount(a), 0)),
      executedAmount: roundMoney(all.reduce((s, a) => s + refundExecutedAmount(a), 0)),
    },
    modes: ['auto', 'mercadopago', 'manual'],
  });
}));
async function discoverMpPaymentId(actor, payment) {
  if (payment.mpPaymentId) return String(payment.mpPaymentId);
  if (!MP_TOKEN || payment.status !== 'paid') return null;
  const { status, body } = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(payment.id)}`);
  if (status < 200 || status >= 300) {
    const info = mpErrorInfo(status, body, 'Não foi possível localizar o pagamento no Mercado Pago para reembolso.');
    await logMpError(actor, 'mercado_pago_refund_lookup_error', payment.id, info);
    return null;
  }
  const found = (body.results || []).find(p => p.status === 'approved'
    && (!p.currency_id || p.currency_id === 'BRL')
    && Math.abs(Number(p.transaction_amount) - payment.amount) <= 0.01);
  if (!found) return null;
  await store.update('payments', payment.id, {
    mpPaymentId: String(found.id), mpStatus: cleanText(found.status, 40),
    mpDateApproved: found.date_approved || null,
  });
  payment.mpPaymentId = String(found.id);
  return payment.mpPaymentId;
}
async function reconcilePendingRefundsForAppointment(apptInput) {
  let appt = await store.get('appointments', apptInput.id).catch(() => apptInput);
  const history = Array.isArray(appt.refundHistory) ? appt.refundHistory.map(h=>({...h,allocations:(h.allocations||[]).map(a=>({...a}))})) : [];
  let changed=false, stillPending=false, executedAdd=0;
  for (const entry of history) {
    for (const alloc of entry.allocations || []) {
      if (!alloc.mpRefundId || !alloc.mpPaymentId || !['pending','in_process','processing'].includes(String(alloc.mpRefundStatus||'').toLowerCase())) continue;
      if (!MP_TOKEN) { stillPending=true; continue; }
      const {status,body}=await mpFetch(`/v1/payments/${encodeURIComponent(alloc.mpPaymentId)}/refunds/${encodeURIComponent(alloc.mpRefundId)}`);
      if (status<200||status>=300) { stillPending=true; continue; }
      const st=cleanText(body.status||'',40).toLowerCase(); alloc.mpRefundStatus=st; changed=true;
      if (st==='approved') {
        const amt=roundMoney(alloc.requestedAmount||body.amount||0); alloc.amount=amt; executedAdd=roundMoney(executedAdd+amt);
        const payment=await store.get('payments',alloc.paymentId).catch(()=>null);
        if (payment && !(payment.mpRefundIds||[]).includes(String(alloc.mpRefundId))) {
          const nr=roundMoney((payment.refundedAmount||0)+amt);
          await store.update('payments',payment.id,{refundedAmount:nr,refundStatus:nr>=roundMoney(payment.amount)?'refunded':'partially_refunded',mpRefundIds:[...(payment.mpRefundIds||[]),String(alloc.mpRefundId)],lastRefundAt:nowIso()});
        }
      } else if (['rejected','cancelled','canceled','failed'].includes(st)) {
        alloc.amount=0;
      } else stillPending=true;
    }
    const allocExecuted=roundMoney((entry.allocations||[]).reduce((sum,a)=>sum+Number(a.amount||0),0));
    if (entry.status==='pending' || entry.status==='partial') {
      entry.amount=allocExecuted;
      entry.status=allocExecuted>=roundMoney(entry.requestedAmount||0)-0.001?'completed':allocExecuted>0?'partial':(entry.allocations||[]).some(a=>['pending','in_process','processing'].includes(String(a.mpRefundStatus||'').toLowerCase()))?'pending':'failed';
    }
  }
  if (changed) {
    const newExecuted=roundMoney(refundExecutedAmount(appt)+executedAdd);
    const remaining=roundMoney(Math.max(0,roundMoney(appt.refundAmount||0)-newExecuted));
    appt=await store.update('appointments',appt.id,{refundHistory:history,refundExecutedAmount:newExecuted,refundStatus:remaining<=0?'refunded':newExecuted>0?'partially_refunded':stillPending?'pending':'failed',refundedAt:remaining<=0?nowIso():(appt.refundedAt||null),lastRefundAt:nowIso()})||appt;
  }
  const pending=history.some(h=>h.status==='pending'||(h.allocations||[]).some(a=>['pending','in_process','processing'].includes(String(a.mpRefundStatus||'').toLowerCase())));
  return {appt,pending:pending||stillPending};
}
async function reconcileAllPendingRefunds() {
  const appts=(await store.all('appointments')).filter(a=>(a.refundHistory||[]).some(h=>h.status==='pending')).slice(0,50);
  for (const a of appts) await reconcilePendingRefundsForAppointment(a).catch(()=>null);
  return appts.length;
}
app.post('/api/admin/appointments/:id/refund', requireAuth(['administrador_geral', 'administrativo']), wrap(async (req, res) => {
  const body = req.body || {};
  if (body.confirm !== true) {
    return res.status(400).json({
      error: 'Confirmação necessária: envie confirm=true após conferir cliente, valor e modo de execução.',
      code: 'REFUND_CONFIRMATION_REQUIRED',
    });
  }
  const modeRaw = cleanText(body.mode || 'auto', 30).toLowerCase();
  const mode = modeRaw === 'mp' ? 'mercadopago' : modeRaw;
  if (!['auto', 'mercadopago', 'manual'].includes(mode)) {
    return res.status(400).json({ error: 'Modo inválido. Use auto, mercadopago ou manual.', code: 'REFUND_MODE_INVALID' });
  }
  let appt = await store.get('appointments', req.params.id);
  if (!appt) return res.status(404).json({ error: 'Consulta não encontrada.' });
  const pendingCheck = await reconcilePendingRefundsForAppointment(appt); appt = pendingCheck.appt;
  if (pendingCheck.pending) return res.status(409).json({ error: 'Há reembolso aguardando confirmação do Mercado Pago. Não repita para não duplicar; o sistema reconcilia automaticamente.', code: 'REFUND_PENDING_MP' });
  const [paymentsAll, users] = await Promise.all([store.all('payments'), store.all('users')]);
  const client = users.find(u => u.id === appt.clientId) || null;
  if (!(appt.refundAmount > 0)) {
    return res.status(409).json({
      error: 'Não há reembolso devido para esta consulta.',
      code: 'REFUND_NOT_AVAILABLE', refund: refundSummary(appt, paymentsAll, users),
    });
  }
  const idempotencyKey = cleanText(body.idempotencyKey || '', 120);
  const history = Array.isArray(appt.refundHistory) ? appt.refundHistory : [];
  const sameKey = idempotencyKey ? history.filter(h => h.idempotencyKey === idempotencyKey) : [];
  const completedSameKey = sameKey.find(h => h.status === 'completed');
  if (completedSameKey) {
    return res.json({
      ok: true, idempotent: true, refund: refundSummary(appt, paymentsAll, users),
      historyEntry: completedSameKey, message: 'Este reembolso já tinha sido executado com a mesma chave de idempotência. Nada foi cobrado/devolvido de novo.',
    });
  }
  const partialSameKey = sameKey.find(h => h.status === 'partial');
  const remainingBefore = refundRemainingAmount(appt);
  if (remainingBefore <= 0) {
    return res.json({
      ok: true, idempotent: true, refund: refundSummary(appt, paymentsAll, users),
      historyEntry: history[history.length - 1] || null,
      message: 'Reembolso já executado integralmente. Nada foi feito de novo.',
    });
  }
  const resumeAmount = partialSameKey
    ? roundMoney(Math.max(0, roundMoney(partialSameKey.requestedAmount || 0) - roundMoney(partialSameKey.amount || 0)))
    : null;
  const amount = body.amount === undefined || body.amount === null || body.amount === ''
    ? roundMoney(resumeAmount !== null && resumeAmount > 0 ? Math.min(resumeAmount, remainingBefore) : remainingBefore)
    : roundMoney(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Informe um valor de reembolso positivo.', code: 'REFUND_AMOUNT_INVALID' });
  }
  if (amount > remainingBefore + 0.001) {
    return res.status(422).json({
      error: `Valor maior que o reembolso restante devido (${fmtBRL(remainingBefore)}).`,
      code: 'REFUND_AMOUNT_EXCEEDS_DUE', refund: refundSummary(appt, paymentsAll, users),
    });
  }
  const note = cleanText(body.note || '', 500);
  const manualReference = cleanText(body.manualReference || body.reference || '', 160);
  const linkedPaid = paymentsAll
    .filter(p => paymentCoversAppointment(p, appt.id) && p.status === 'paid')
    .sort((a, b) => String(a.paidAt || a.createdAt).localeCompare(String(b.paidAt || b.createdAt)));
  const entryId = uid('rfd');

  async function recordExecution({ executedAmount, status, allocations, errorInfo = null }) {
    const entry = {
      id: entryId, amount: roundMoney(executedAmount), requestedAmount: amount,
      mode, status, allocations,
      manualReference: mode === 'manual' ? manualReference : '',
      note, idempotencyKey: idempotencyKey || null,
      actorId: req.user.id, actorRole: req.user.role, createdAt: nowIso(),
      ...(errorInfo ? { error: { diagnosticCode: errorInfo.diagnosticCode, message: errorInfo.message } } : {}),
    };
    const newExecuted = roundMoney(refundExecutedAmount(appt) + roundMoney(executedAmount));
    const remainingAfter = roundMoney(Math.max(0, roundMoney(appt.refundAmount) - newExecuted));
    const updated = await store.update('appointments', appt.id, {
      refundExecutedAmount: newExecuted,
      refundStatus: remainingAfter <= 0 ? 'refunded' : newExecuted > 0 ? 'partially_refunded' : status === 'failed' ? 'failed' : 'pending',
      // (status intermediário do MP fica pendente/parcial, nunca concluído)
      refundedAt: remainingAfter <= 0 ? nowIso() : (appt.refundedAt || null),
      lastRefundAt: nowIso(),
      refundMethod: mode,
      refundReference: mode === 'manual' ? manualReference : allocations.map(a => a.mpRefundId).filter(Boolean).join(','),
      refundNote: note,
      refundHistory: [...history, entry],
    });
    return { updated, entry, remainingAfter };
  }
  async function sendRefundEmails(updated, entry, executedAmount) {
    const remainingAfter = refundRemainingAmount(updated);
    const methodText = mode === 'manual'
      ? 'A execução foi registrada pela clínica como realizada fora do sistema (ex.: painel do Mercado Pago ou banco).'
      : 'A devolução foi solicitada ao Mercado Pago; o prazo de crédito depende do meio de pagamento/banco.';
    if (client && client.email) {
      await sendTemplateEmail(client.email, 'Reembolso registrado — PSI Social', 'Reembolso da sua consulta', [
        `Olá, ${client.name.split(' ')[0]}.`,
        `Registramos a devolução de ${fmtBRL(executedAmount)} referente à consulta de ${fmtDateTimeBr(appt.slot)} (${appt.service})${appt.status === 'cancelled' ? ', cancelada' : ', com valor ajustado pela clínica'}.`,
        methodText,
        remainingAfter > 0
          ? `Ainda resta ${fmtBRL(remainingAfter)} de reembolso devido, que será tratado pela clínica.`
          : 'Com isso, o reembolso devido está concluído.',
        'Se o valor não aparecer no prazo do seu banco/cartão, fale com a clínica.',
      ], 'refund_executed', `${appt.id}:${entry.id}`);
    }
    await notifyAdmin('Reembolso executado — PSI Social', 'Reembolso executado', [
      client ? `Cliente: ${client.name} (${client.email}).` : '',
      `Consulta: ${fmtDateTimeBr(appt.slot)} (${appt.service}) · status ${appt.status}.`,
      `Valor executado agora: ${fmtBRL(executedAmount)} via ${mode === 'manual' ? 'registro manual' : 'API do Mercado Pago'}.`,
      remainingAfter > 0 ? `Restante devido: ${fmtBRL(remainingAfter)}.` : 'Reembolso devido concluído.',
      `Registro: ${entry.id} por ${req.user.role}.`,
    ], 'admin_refund_executed', `${appt.id}:${entry.id}`);
  }

  if (mode === 'manual') {
    if (!manualReference) {
      return res.status(400).json({
        error: 'Registro manual exige a referência da devolução (ex.: ID do reembolso no Mercado Pago ou comprovante do banco).',
        code: 'REFUND_REFERENCE_REQUIRED', refund: refundSummary(appt, paymentsAll, users),
      });
    }
    const manualCapacity = roundMoney(linkedPaid.reduce((sum, payment) => sum
      + Math.max(0, roundMoney(payment.amount) - roundMoney(payment.refundedAmount || 0) - activeReversalAmount(payment)), 0));
    if (manualCapacity < amount - 0.001) {
      await audit(req.user, 'appointment_refund_blocked', `${appt.id}:mode=manual:capacity=${manualCapacity}:amount=${amount}`);
      return res.status(422).json({
        error: `Os pagamentos pagos desta consulta permitem registrar até ${fmtBRL(manualCapacity)} de devolução. Confira o valor; nada foi concluído nem avisado ao cliente.`,
        code: 'REFUND_CAPACITY_INSUFFICIENT', capacity: manualCapacity,
        refund: refundSummary(appt, paymentsAll, users),
      });
    }
    // Registro de execução feita fora do sistema: distribui o valor entre os
    // pagamentos pagos só para contabilidade interna de cada pagamento.
    let left = amount;
    const allocations = [];
    for (const payment of linkedPaid) {
      if (left <= 0) break;
      const capacity = roundMoney(Math.max(0, roundMoney(payment.amount) - roundMoney(payment.refundedAmount || 0)));
      const alloc = roundMoney(Math.min(capacity, left));
      if (alloc <= 0) continue;
      const newRefunded = roundMoney(roundMoney(payment.refundedAmount || 0) + alloc);
      await store.update('payments', payment.id, {
        refundedAmount: newRefunded,
        refundStatus: newRefunded >= roundMoney(payment.amount) ? 'refunded' : 'partially_refunded',
        lastRefundAt: nowIso(),
      });
      allocations.push({ paymentId: payment.id, mpPaymentId: payment.mpPaymentId || null, amount: alloc, mpRefundId: null });
      left = roundMoney(left - alloc);
    }
    const { updated, entry } = await recordExecution({ executedAmount: amount, status: 'completed', allocations });
    await audit(req.user, 'appointment_refund_manual', `${appt.id}:amount=${amount}:entry=${entry.id}`);
    await sendRefundEmails(updated, entry, amount);
    const paymentsNow = await store.all('payments');
    return res.json({
      ok: true, idempotent: false, refund: refundSummary(updated, paymentsNow, users), historyEntry: entry,
      message: `Reembolso manual de ${fmtBRL(amount)} registrado. Cliente e administração foram avisados por e-mail.`,
    });
  }

  // auto / mercadopago: tenta a API do MP; nunca marca como executado sem
  // confirmação do MP. Sem ID/token, orienta o registro manual.
  if (!MP_TOKEN) {
    await audit(req.user, 'appointment_refund_blocked', `${appt.id}:mode=${mode}:mp_not_configured`);
    return res.status(mode === 'mercadopago' ? 503 : 422).json({
      error: 'Mercado Pago não configurado neste ambiente. Execute a devolução fora do sistema e registre com mode=manual.',
      code: 'REFUND_MANUAL_REQUIRED', refund: refundSummary(appt, paymentsAll, users),
    });
  }
  for (const payment of linkedPaid) await discoverMpPaymentId(req.user, payment);
  const eligible = linkedPaid
    .map(p => ({ payment: p, capacity: roundMoney(Math.max(0, roundMoney(p.amount) - roundMoney(p.refundedAmount || 0) - activeReversalAmount(p))) }))
    .filter(x => x.payment.mpPaymentId && x.capacity > 0);
  if (!eligible.length) {
    await audit(req.user, 'appointment_refund_blocked', `${appt.id}:mode=${mode}:mp_payment_id_not_found`);
    return res.status(422).json({
      error: 'Não foi localizado o ID do pagamento no Mercado Pago para reembolsar pela API. Confira no painel do Mercado Pago e, após executar lá, registre com mode=manual.',
      code: 'MP_PAYMENT_ID_NOT_FOUND', refund: refundSummary(appt, await store.all('payments'), users),
    });
  }
  const totalCapacity = roundMoney(eligible.reduce((s, x) => s + x.capacity, 0));
  if (totalCapacity < amount - 0.001) {
    return res.status(422).json({
      error: `Os pagamentos localizados no Mercado Pago permitem devolver até ${fmtBRL(totalCapacity)} agora. Informe um valor parcial menor ou trate o restante manualmente.`,
      code: 'MP_REFUND_CAPACITY_INSUFFICIENT', capacity: totalCapacity,
      refund: refundSummary(appt, await store.all('payments'), users),
    });
  }
  let left = amount;
  const allocations = [];
  let failure = null;
  let pendingMp = false;
  for (const { payment, capacity } of eligible) {
    if (left <= 0) break;
    const alloc = roundMoney(Math.min(capacity, left));
    if (alloc <= 0) continue;
    const stableRefundKey = idempotencyKey || sha(`refund:${appt.id}:${remainingBefore}:${amount}:${mode}`).slice(0, 32);
    const mpIdempotency = `psi-refund-${appt.id}-${stableRefundKey}-${payment.id}`.slice(0, 180);
    const { status, body: mpBody } = await mpFetch(`/v1/payments/${encodeURIComponent(payment.mpPaymentId)}/refunds`, {
      method: 'POST',
      headers: { 'X-Idempotency-Key': mpIdempotency },
      body: JSON.stringify({ amount: alloc }),
    });
    const mpRefundStatus = cleanText(mpBody.status || '', 40).toLowerCase();
    if (status < 200 || status >= 300 || ['rejected', 'cancelled', 'canceled', 'failed'].includes(mpRefundStatus)) {
      failure = mpErrorInfo(status, mpBody, 'Mercado Pago recusou a solicitação de reembolso.');
      await logMpError(req.user, 'mercado_pago_refund_error', payment.id, failure);
      break;
    }
    if (mpRefundStatus && mpRefundStatus !== 'approved') {
      // Status intermediário (pending/in_process/...): solicitado, ainda não
      // devolvido. Não baixa o restante nem gera e-mail de conclusão.
      allocations.push({
        paymentId: payment.id, mpPaymentId: String(payment.mpPaymentId), amount: 0,
        requestedAmount: alloc,
        mpRefundId: mpBody.id ? String(mpBody.id) : null, mpRefundStatus,
      });
      pendingMp = true;
      left = roundMoney(left - alloc);
      continue;
    }
    const newRefunded = roundMoney(roundMoney(payment.refundedAmount || 0) + alloc);
    await store.update('payments', payment.id, {
      refundedAmount: newRefunded,
      refundStatus: newRefunded >= roundMoney(payment.amount) ? 'refunded' : 'partially_refunded',
      mpRefundIds: [...(Array.isArray(payment.mpRefundIds) ? payment.mpRefundIds : []), mpBody.id ? String(mpBody.id) : null].filter(Boolean),
      lastRefundAt: nowIso(),
    });
    allocations.push({
      paymentId: payment.id, mpPaymentId: String(payment.mpPaymentId), amount: alloc,
      mpRefundId: mpBody.id ? String(mpBody.id) : null, mpRefundStatus: mpRefundStatus || 'approved',
    });
    left = roundMoney(left - alloc);
  }
  const executedAmount = roundMoney(allocations.reduce((sum,a)=>sum+Number(a.amount||0),0));
  if (failure && executedAmount <= 0) {
    const { updated, entry } = await recordExecution({
      executedAmount: 0, status: 'failed', allocations: [], errorInfo: failure,
    });
    await audit(req.user, 'appointment_refund_failed', `${appt.id}:amount=${amount}:entry=${entry.id}:code=${failure.diagnosticCode}`);
    await notifyAdmin('Falha em reembolso — PSI Social', 'Reembolso não executado', [
      client ? `Cliente: ${client.name} (${client.email}).` : '',
      `Tentativa de devolver ${fmtBRL(amount)} da consulta cancelada de ${fmtDateTimeBr(appt.slot)} falhou no Mercado Pago (${failure.diagnosticCode}).`,
      'Nenhum valor foi marcado como devolvido. Tente novamente ou execute no painel do Mercado Pago e registre como manual.',
    ], 'admin_refund_failed', `${appt.id}:${entry.id}`);
    return res.status(502).json({
      ok: false, partial: false,
      error: 'O reembolso não foi executado agora. Nenhum valor foi marcado como devolvido; tente novamente mais tarde.',
      code: failure.diagnosticCode, refund: refundSummary(updated, await store.all('payments'), users), historyEntry: entry,
    });
  }
  const partial = executedAmount < amount - 0.001;
  const { updated, entry } = await recordExecution({
    executedAmount, status: partial ? (pendingMp && executedAmount <= 0 ? 'pending' : 'partial') : 'completed', allocations,
    errorInfo: failure || null,
  });
  await audit(req.user, partial ? 'appointment_refund_partial' : 'appointment_refund_mercadopago',
    `${appt.id}:amount=${executedAmount}:requested=${amount}:entry=${entry.id}:pendingMp=${pendingMp}`);
  if (pendingMp) {
    await notifyAdmin('Reembolso aguardando Mercado Pago — PSI Social', 'Reembolso em processamento', [
      client ? `Cliente: ${client.name} (${client.email}).` : '',
      `Devolução de ${fmtBRL(amount)} solicitada ao Mercado Pago ainda está em status intermediário; o restante continua pendente e o cliente não foi avisado de conclusão. Confira depois no painel do Mercado Pago.`,
    ], 'admin_refund_pending_mp', `${appt.id}:${entry.id}`).catch(() => null);
    return res.status(202).json({
      ok: false, pending: true, partial: executedAmount > 0,
      error: `Reembolso solicitado ao Mercado Pago, mas ainda não confirmado por lá (status intermediário). ${executedAmount > 0 ? `Confirmado até agora: ${fmtBRL(executedAmount)}. ` : ''}O restante continua pendente; confira no Mercado Pago antes de repetir para não duplicar.`,
      code: 'REFUND_PENDING_MP', refund: refundSummary(updated, await store.all('payments'), users), historyEntry: entry,
    });
  }
  await sendRefundEmails(updated, entry, executedAmount);
  const refund = refundSummary(updated, await store.all('payments'), users);
  if (partial) {
    return res.status(502).json({
      ok: false, partial: true,
      error: `Reembolso parcial executado (${fmtBRL(executedAmount)} de ${fmtBRL(amount)}). O restante continua pendente; repita com a mesma idempotencyKey para retomar sem duplicar.`,
      code: failure ? failure.diagnosticCode : 'REFUND_PARTIAL', refund, historyEntry: entry,
    });
  }
  return res.json({
    ok: true, idempotent: false, refund, historyEntry: entry,
    message: `Reembolso de ${fmtBRL(amount)} solicitado ao Mercado Pago. Cliente e administração foram avisados por e-mail.`,
  });
}));

/* ---------- Backup/exportação administrativa (somente admin) ----------
   Sem senhas, sem anotações clínicas, sem tokens: clinical_notes, sessions
   e invites nem entram; qualquer chave sensível é removida recursivamente
   (passwordHash, passwordCipher, payloadCipher, tokenHash, sessionLink,
   initPoint etc.). É exportação administrativa, não restauração automática. */
function sanitizeForBackup(value) {
  if (Array.isArray(value)) return value.map(sanitizeForBackup);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key !== 'hasPassword' && key !== 'mustChangePassword'
      && /password|secret|token|payloadcipher|codehash|sessionlink|initpoint|preference|authorization|cookie|contentbase64|receiptcontent/i.test(key)) continue;
    out[key] = sanitizeForBackup(item);
  }
  return out;
}
/* Allowlist por tabela: só o necessário administrativo. Fora sempre:
   anotações (adminNotes/observations/employeeNotes), notas de
   paymentHistory/refundHistory, initPoint/preference, SMTP (user/host),
   salário/repasse de funcionário, link de sessão e arquivos. */
const BACKUP_ALLOWLIST = {
  users: ['id','name','email','phone','cpf','birthDate','address','addressParts','role','roles','status','active','manual','manualOrigin','assignedPsychologistId','assignedPsychologistName','crp','bookable','availability','admissionDate','startDate','terminationDate','hasPassword','mustChangePassword','createdAt','updatedAt','lastLoginAt','archivedAt','linkedAt'],
  appointments: ['id','clientId','clientName','clientEmail','clientPhone','manual','psychologistId','psychologistName','psychologistCrp','service','slot','status','psychologistDecision','price','paidAmount','remainingDue','paymentStatus','paymentMethod','paidAt','userPlanId','refundAmount','refundExecutedAmount','refundStatus','refundedAt','cancelledAt','cancelPolicy','rescheduleCount','bookingChannel','corporate','familyBenefit','packageId','packageType','packageIndex','packageOccurrences','packagePrice','packagePaymentId','createdBy','createdAt','updatedAt'],
  payments: ['id','userId','appointmentId','appointmentIds','packageId','allocations','appliedAppointmentIds','userPlanId','planId','type','amount','status','description','source','method','paymentMethod','manual','mpPaymentId','mpStatus','mpDateApproved','mpFeeAmount','mpNetAmount','refundedAmount','refundStatus','convertedFromPending','originalAmount','needsRefundReview','mpDuplicateIds','markedBy','markedAt','paidAt','createdAt','updatedAt'],
  user_plans: ['id','userId','planId','planName','status','creditsTotal','creditsRemaining','price','activatedAt','expiresAt','cancelledAt','cancelRefundAmount','createdAt','updatedAt'],
  credit_ledger: ['id','userId','userPlanId','paymentId','appointmentId','delta','reason','createdAt'],
  finance_entries: ['id','type','description','category','amount','date','dueDate','status','settledAt','paymentMethod','method','appointmentId','clientId','userPlanId','source','companyId','companyInvoiceId','receiptFilename','receiptMimeType','receiptSize','receiptUploadedAt','cancelledAt','createdBy','createdAt','updatedAt'],
  marketing_ideas: ['id','title','format','theme','script','caption','status','priority','favorite','createdAt','updatedAt'],
  settings: ['id','acceptNewBookings','supportEmail','supportWhatsapp','sessionLinkWindow','bookingHoldMinutes','updatedAt','updatedBy'],
  schedule_change_requests: ['id','appointmentId','psychologistId','status','currentSlot','requestedSlot','proposedSlot','patientContactStatus','createdAt','updatedAt','decidedAt'],
  waitlist_entries: ['id','name','email','phone','service','preferredTimes','status','contactedAt','createdAt','updatedAt'],
  companies: ['id','name','cnpj','hrName','hrEmail','hrPhone','address','model','monthlyCap','status','codeEnabled','loginEmail','loginUserId','createdAt','updatedAt'],
  company_memberships: ['id','userId','companyId','status','consentAt','consentVersion','createdAt','updatedAt','deactivatedAt'],
  company_family_links: ['id','sponsorUserId','companyId','familyUserId','name','email','status','createdAt','updatedAt','revokedAt'],
  company_invoices: ['id','companyId','periodStart','periodEnd','issuedAt','dueDate','amount','totalSessions','rows','appointmentIds','financeEntryId','status','createdAt','updatedAt'],
  company_reports: ['id','companyId','periodStart','periodEnd','rows','totalSessions','totalSubsidy','sentTo','status','createdAt','updatedAt'],
};
function backupRow(table, row) {
  const fields = BACKUP_ALLOWLIST[table] || ['id', 'createdAt'];
  const out = {};
  for (const field of fields) {
    if (row && row[field] !== undefined) out[field] = row[field];
  }
  if ((table === 'company_invoices' || table === 'company_reports') && Array.isArray(out.rows)) {
    out.rows = out.rows.map(r => ({ name: r.name || '', sessions: r.sessions || 0, subsidy: r.subsidy || 0 }));
    delete out.appointmentIds;
  }
  if (table === 'payments' && Array.isArray(row.mpReversalEvents)) {
    out.mpReversalEvents = row.mpReversalEvents.map(reversalEventSummary);
  }
  return sanitizeForBackup(out);
}
async function buildAdminBackup() {
  const tables = {};
  const counts = {};
  for (const table of BACKUP_TABLES) {
    const rows = await store.all(table);
    const prepared = table === 'users'
      ? rows.map(u => hasAnyRole(u, STAFF_ROLES) ? ({ ...u, cpf: formatCpf(u.cpf), hasPassword: Boolean(u.passwordHash) }) : ({ ...u, cpf: '', birthDate: '', address: '', addressParts: {}, hasPassword: Boolean(u.passwordHash) }))
      : rows;
    tables[table] = prepared.map(row => backupRow(table, row));
    counts[table] = tables[table].length;
  }
  return {
    service: 'psi-social',
    formatVersion: 2,
    exportedAt: nowIso(),
    tables,
    counts,
    excluded: ['clinical_notes', 'sessions', 'invites', 'password_change_codes', 'patient_files', 'employee_files', 'notifications'],
    notes: [
      'Exportação administrativa: sem prontuário/anotações clínicas, sem arquivos, sem senhas/tokens e sem observações livres.',
      'Guarde em local seguro: contém dados pessoais e financeiros administrativos.',
      'Não restaura sozinha: é cópia para guarda/conferência. Para backup completo do banco use o hPanel/MySQL.',
    ],
  };
}
function backupFileStamp() {
  return new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/(\d{8})(\d{4})/, '$1-$2');
}
function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'sim' : 'não';
  let text = String(value);
  // Anti-fórmula em planilha, sem quebrar número negativo de verdade.
  if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && !/^-\d+(\.\d+)?$/.test(text))) text = `'${text}`;
  if (/[;"\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}
function flattenCsvRow(row, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(row || {})) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(value)) {
      const primitives = value.filter(v => v === null || typeof v !== 'object');
      out[name] = primitives.length === value.length
        ? primitives.join(' | ')
        : `${value.length} item(ns)`;
    } else if (value && typeof value === 'object') {
      flattenCsvRow(value, name, out);
    } else {
      out[name] = value;
    }
  }
  return out;
}
function rowsToCsv(rows) {
  const flat = rows.map(row => flattenCsvRow(row));
  const headers = [];
  for (const row of flat) {
    for (const key of Object.keys(row)) if (!headers.includes(key)) headers.push(key);
  }
  const lines = [headers.map(csvCell).join(';')];
  for (const row of flat) lines.push(headers.map(h => csvCell(row[h])).join(';'));
  return `\ufeff${lines.join('\r\n')}\r\n`; // BOM p/ Excel; separador ; (pt-BR)
}
function requireBackupReauth(req, res) {
  const password = String((req.body || {}).currentPassword || '');
  if (!password || !verifyPassword(password, req.user.passwordHash)) {
    res.status(401).json({ error: 'Confirme sua senha atual para baixar o backup.' });
    return false;
  }
  return true;
}
app.post('/api/admin/backup.json', requireAuth(['administrador_geral']),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `backup:${req.user.id}` }), wrap(async (req, res) => {
    if (!requireBackupReauth(req, res)) return;
    const backup = await buildAdminBackup();
    await audit(req.user, 'admin_backup_exported', `format=json;total=${Object.values(backup.counts).reduce((s, n) => s + n, 0)}`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="psi-social-backup-${backupFileStamp()}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  }));
app.post('/api/admin/backup.csv', requireAuth(['administrador_geral']),
  rateLimit({ windowMs: 3600e3, max: 10, keyFn: (req) => `backup:${req.user.id}` }), wrap(async (req, res) => {
    if (!requireBackupReauth(req, res)) return;
    const table = cleanText((req.body || {}).table || req.query.table || '', 60);
    if (table && !BACKUP_TABLES.includes(table)) {
      return res.status(400).json({
        error: `Tabela inválida. Use uma de: ${BACKUP_TABLES.join(', ')} (ou omita table para o CSV combinado).`,
        tables: BACKUP_TABLES,
      });
    }
    const backup = await buildAdminBackup();
    let rows;
    let filename;
    if (table) {
      rows = backup.tables[table];
      filename = `psi-social-backup-${table}-${backupFileStamp()}.csv`;
    } else {
      // CSV combinado plano: colunas primitivas achatadas, sem JSON em célula.
      rows = Object.entries(backup.tables).flatMap(([name, items]) => items.map(row => ({
        table: name, ...row,
      })));
      filename = `psi-social-backup-completo-${backupFileStamp()}.csv`;
    }
    await audit(req.user, 'admin_backup_exported', `format=csv;table=${table || 'all'};rows=${rows.length}`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(rowsToCsv(rows));
  }));

/* ---------- Limpeza segura de dados de teste (somente admin) ----------
   Apaga somente registros marcados como teste: produto de teste
   (type=test_product), flags explícitas (isTest/testAccount/...) e contas
   de cliente claramente de teste (e-mail/nome de teste). Conta de teste com
   consulta, pagamento, plano ou crédito NÃO marcado como teste é bloqueada
   e nunca apagada; equipe/admin nunca entram. A execução recalcula tudo no
   servidor (ignora IDs enviados pelo cliente) e exige a frase digitada. */
function isExplicitTestRecord(record) {
  return Boolean(record && (record.isTest === true || record.test === true
    || record.testAccount === true || record.isTestAccount === true || record.markedAsTest === true));
}
function isMarkedTestClient(user) {
  if (!user || !hasRole(user, 'cliente') || hasAnyRole(user, STAFF_ROLES)) return false;
  if (isExplicitTestRecord(user)) return true;
  const email = cleanEmail(user.email);
  const [local = '', domain = ''] = email.split('@');
  if (['example.com', 'example.org', 'example.net', 'test.local', 'psisocial.local'].includes(domain)
    || domain.endsWith('.test')) return true;
  if (/(^|[._+-])(teste|test)([._+-]?\d*)?$/.test(local) || /^(teste|test)([._+-]|\d)/.test(local)) return true;
  const name = cleanText(user.name, 160).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return ['teste', 'test', 'cliente teste', 'cliente test', 'usuario teste', 'usuaria teste'].includes(name)
    || name.includes('cliente teste') || name.includes('cliente test');
}
function isTestPaymentRecord(payment) {
  return isTestPayment(payment) || isExplicitTestRecord(payment);
}
async function buildTestDataCleanupPreview() {
  const [users, appointments, payments, userPlans, creditLedger, sessions, invites, emailQueue] = await Promise.all([
    store.all('users'), store.all('appointments'), store.all('payments'), store.all('user_plans'),
    store.all('credit_ledger'), store.all('sessions'), store.all('invites'), store.all('email_queue'),
  ]);
  const allTestPayments = payments.filter(isTestPaymentRecord);
  // Histórico financeiro de teste já pago é preservado e continua separado
  // da receita no Financeiro. A limpeza remove só testes não pagos.
  const preservedTestPayments = allTestPayments.filter(p => p.status === 'paid');
  const preservedTestPaymentIds = new Set(preservedTestPayments.map(p => p.id));
  const testPayments = allTestPayments.filter(p => p.status !== 'paid');
  const testPaymentIds = new Set(testPayments.map(p => p.id));
  const explicitAppointments = appointments.filter(isExplicitTestRecord);
  const explicitUserPlans = userPlans.filter(isExplicitTestRecord);
  const explicitLedger = creditLedger.filter(isExplicitTestRecord);
  const explicitAppointmentIds = new Set(explicitAppointments.map(a => a.id));
  const explicitUserPlanIds = new Set(explicitUserPlans.map(p => p.id));
  const explicitLedgerIds = new Set(explicitLedger.map(l => l.id));

  // Consulta/plano marcados como teste, mas com pagamento real vinculado,
  // ficam bloqueados: apagar órfão de pagamento real não é limpeza de teste.
  const blockedAppointments = explicitAppointments
    .filter(a => payments.some(p => p.appointmentId === a.id && (!isTestPaymentRecord(p) || preservedTestPaymentIds.has(p.id))))
    .map(a => ({ id: a.id, clientId: a.clientId, slot: a.slot, reasons: ['pagamento não marcado como teste vinculado'] }));
  const blockedAppointmentIds = new Set(blockedAppointments.map(a => a.id));
  const eligibleAppointments = explicitAppointments.filter(a => !blockedAppointmentIds.has(a.id));
  const blockedUserPlans = explicitUserPlans
    .filter(up => payments.some(p => p.userPlanId === up.id && (!isTestPaymentRecord(p) || preservedTestPaymentIds.has(p.id))))
    .map(up => ({ id: up.id, userId: up.userId, planId: up.planId, reasons: ['pagamento não marcado como teste vinculado'] }));
  const blockedUserPlanIds = new Set(blockedUserPlans.map(p => p.id));
  const eligibleUserPlans = explicitUserPlans.filter(up => !blockedUserPlanIds.has(up.id));

  const markedClients = users.filter(isMarkedTestClient);
  const blockedClients = [];
  const eligibleClients = [];
  for (const client of markedClients) {
    const reasons = [];
    const realAppointments = appointments.filter(a => a.clientId === client.id && !explicitAppointmentIds.has(a.id));
    if (realAppointments.length) reasons.push(`${realAppointments.length} consulta(s) não marcada(s) como teste`);
    if (appointments.some(a => a.clientId === client.id && blockedAppointmentIds.has(a.id))) reasons.push('consulta de teste com pagamento real vinculado');
    const realPayments = payments.filter(p => p.userId === client.id && !isTestPaymentRecord(p));
    if (realPayments.length) reasons.push(`${realPayments.length} pagamento(s) não marcado(s) como teste`);
    const preservedPayments = preservedTestPayments.filter(p => p.userId === client.id);
    if (preservedPayments.length) reasons.push(`${preservedPayments.length} pagamento(s) de teste já pago(s) preservado(s) no histórico financeiro`);
    const realPlans = userPlans.filter(up => up.userId === client.id && !explicitUserPlanIds.has(up.id));
    if (realPlans.length) reasons.push(`${realPlans.length} plano(s)/crédito(s) não marcado(s) como teste`);
    if (userPlans.some(up => up.userId === client.id && blockedUserPlanIds.has(up.id))) reasons.push('plano de teste com pagamento real vinculado');
    const realLedger = creditLedger.filter(l => l.userId === client.id && !explicitLedgerIds.has(l.id));
    if (realLedger.length) reasons.push(`${realLedger.length} lançamento(s) de crédito não marcado(s) como teste`);
    if (reasons.length) blockedClients.push({ id: client.id, name: client.name, email: client.email, reasons });
    else eligibleClients.push(client);
  }
  const eligibleClientIds = new Set(eligibleClients.map(u => u.id));
  const eligibleClientEmails = new Set(eligibleClients.map(u => cleanEmail(u.email)));
  const relatedIds = new Set([
    ...testPaymentIds, ...eligibleClientIds,
    ...eligibleAppointments.map(a => a.id), ...eligibleUserPlans.map(p => p.id),
  ]);
  const sessionsToDelete = sessions.filter(s => eligibleClientIds.has(s.userId));
  const invitesToDelete = invites.filter(i => eligibleClientIds.has(i.userId) || eligibleClientEmails.has(cleanEmail(i.email)));
  const emailQueueToDelete = emailQueue.filter(m => relatedIds.has(m.relatedId) || eligibleClientEmails.has(cleanEmail(m.to)));

  const counts = {
    payments: testPayments.length,
    clients: eligibleClients.length,
    appointments: eligibleAppointments.length,
    userPlans: eligibleUserPlans.length,
    creditLedger: explicitLedger.length,
    sessions: sessionsToDelete.length,
    invites: invitesToDelete.length,
    emailQueue: emailQueueToDelete.length,
    blockedClients: blockedClients.length,
    blockedAppointments: blockedAppointments.length,
    blockedUserPlans: blockedUserPlans.length,
    preservedTestPayments: preservedTestPayments.length,
  };
  return {
    generatedAt: nowIso(),
    confirmationPhrase: TEST_DATA_CLEANUP_CONFIRMATION,
    counts,
    eligible: {
      payments: testPayments.map(p => ({
        id: p.id, userId: p.userId, type: p.type || null, amount: roundMoney(p.amount),
        status: p.status, createdAt: p.createdAt, paidAt: p.paidAt || null,
      })),
      clients: eligibleClients.map(u => ({ id: u.id, name: u.name, email: u.email, createdAt: u.createdAt })),
      appointments: eligibleAppointments.map(a => ({ id: a.id, clientId: a.clientId, slot: a.slot, status: a.status })),
      userPlans: eligibleUserPlans.map(up => ({ id: up.id, userId: up.userId, planId: up.planId, status: up.status })),
      creditLedger: explicitLedger.map(l => ({ id: l.id, userId: l.userId, delta: l.delta, createdAt: l.createdAt })),
      preservedTestPayments: preservedTestPayments.map(p => ({
        id: p.id, userId: p.userId, type: p.type || null, amount: roundMoney(p.amount),
        status: p.status, createdAt: p.createdAt, paidAt: p.paidAt || null,
      })),
      sessions: { count: sessionsToDelete.length },
      invites: { count: invitesToDelete.length },
      emailQueue: { count: emailQueueToDelete.length },
    },
    blockedClients,
    blockedAppointments,
    blockedUserPlans,
    // IDs internos para a execução (não vão na resposta da prévia).
    _deleteIds: {
      payments: testPayments.map(p => p.id),
      clients: eligibleClients.map(u => u.id),
      appointments: eligibleAppointments.map(a => a.id),
      userPlans: eligibleUserPlans.map(p => p.id),
      creditLedger: explicitLedger.map(l => l.id),
      sessions: sessionsToDelete.map(s => s.id),
      invites: invitesToDelete.map(i => i.id),
      emailQueue: emailQueueToDelete.map(m => m.id),
    },
    warnings: [
      'Somente registros marcados como teste são apagados; dados reais nunca entram.',
      'Conta de teste com consulta/pagamento/plano/crédito não marcado como teste fica bloqueada e é mantida.',
      'Equipe e administradores nunca são apagados por esta limpeza.',
      'Pagamentos de teste já pagos são preservados no histórico financeiro, separados da receita.',
      'A exclusão é definitiva para os registros de teste listados; faça backup antes.',
    ],
  };
}
function publicTestDataPreview(preview) {
  const { _deleteIds, ...rest } = preview;
  return rest;
}
app.get('/api/admin/test-data/preview', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const preview = await buildTestDataCleanupPreview();
  res.json({
    ...publicTestDataPreview(preview),
    message: preview.counts.payments + preview.counts.clients + preview.counts.appointments
      + preview.counts.userPlans + preview.counts.creditLedger > 0
      ? 'Prévia gerada. Confira os itens e os bloqueados antes de executar a limpeza.'
      : 'Nenhum dado de teste elegível para limpeza foi encontrado.',
  });
}));
app.post('/api/admin/test-data/cleanup', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  const body = req.body || {};
  const confirmText = cleanText(body.confirmText || '', 80).toUpperCase().replace(/\s+/g, ' ');
  if (body.confirm !== true || confirmText !== TEST_DATA_CLEANUP_CONFIRMATION) {
    return res.status(400).json({
      error: `Confirmação digitada necessária: envie confirm=true e confirmText="${TEST_DATA_CLEANUP_CONFIRMATION}".`,
      code: 'TEST_DATA_CLEANUP_CONFIRMATION_REQUIRED',
      confirmationPhrase: TEST_DATA_CLEANUP_CONFIRMATION,
    });
  }
  // Recalcula no servidor na hora da execução: IDs do cliente são ignorados.
  const preview = await buildTestDataCleanupPreview();
  const ids = preview._deleteIds;
  const deleted = {
    emailQueue: 0, sessions: 0, invites: 0, creditLedger: 0,
    userPlans: 0, appointments: 0, payments: 0, clients: 0,
  };
  for (const id of ids.emailQueue) { await store.remove('email_queue', id); deleted.emailQueue += 1; }
  for (const id of ids.sessions) { await store.remove('sessions', id); deleted.sessions += 1; }
  for (const id of ids.invites) { await store.remove('invites', id); deleted.invites += 1; }
  for (const id of ids.creditLedger) { await store.remove('credit_ledger', id); deleted.creditLedger += 1; }
  for (const id of ids.userPlans) { await store.remove('user_plans', id); deleted.userPlans += 1; }
  for (const id of ids.appointments) { await store.remove('appointments', id); deleted.appointments += 1; }
  for (const id of ids.payments) { await store.remove('payments', id); deleted.payments += 1; }
  for (const id of ids.clients) { await store.remove('users', id); deleted.clients += 1; }
  await audit(req.user, 'test_data_cleanup',
    `payments=${deleted.payments};clients=${deleted.clients};appointments=${deleted.appointments};userPlans=${deleted.userPlans};creditLedger=${deleted.creditLedger};emailQueue=${deleted.emailQueue};blockedClients=${preview.blockedClients.length}`);
  res.json({
    ok: true, deleted,
    blockedClients: preview.blockedClients,
    blockedAppointments: preview.blockedAppointments,
    blockedUserPlans: preview.blockedUserPlans,
    message: `Limpeza concluída: ${deleted.payments} pagamento(s) de teste e ${deleted.clients} conta(s) de teste apagada(s). `
      + (preview.blockedClients.length
        ? `${preview.blockedClients.length} conta(s) de teste foram mantidas por terem registros não marcados como teste.`
        : 'Nenhuma conta bloqueada.'),
  });
}));

/* ---------- Limpeza total de clientes (somente admin geral) ----------
   Autorizada por Willian em 2026-12-22: todos os clientes atuais são
   testes. Remove clientes site/manual e tudo que está vinculado
   (consultas, pagamentos, planos, créditos, notificações, arquivos,
   notas, fila de e-mail, sessões/convites). Preserva equipe (inclusive
   conta multi-perfil equipe+cliente), configurações, marketing e
   despesas/lançamentos não vinculados. Prévia só com contagens;
   execução exige digitar APAGAR CLIENTES e recalcula no servidor. */
const ALL_CLIENTS_CLEANUP_CONFIRMATION = 'APAGAR CLIENTES';
async function buildAllClientsCleanupPreview() {
  const users = await store.all('users');
  const clients = users.filter(u => hasRole(u, 'cliente') && !hasAnyRole(u, [...STAFF_ROLES, ROLE_EMPRESA]));
  const preservedStaffClients = users.filter(u => hasRole(u, 'cliente') && hasAnyRole(u, STAFF_ROLES)).length;
  const clientIds = new Set(clients.map(u => u.id));
  const clientEmails = new Set(clients.map(u => String(u.email || '').toLowerCase()).filter(Boolean));
  const clientPhones = new Set(clients.map(u => String(u.phone || '').replace(/\D/g, '')).filter(x => x.length >= 10));
  const appointments = (await store.all('appointments')).filter(a => clientIds.has(a.clientId));
  const apptIds = new Set(appointments.map(a => a.id));
  const userPlans = (await store.all('user_plans')).filter(up => clientIds.has(up.userId));
  const planIds = new Set(userPlans.map(up => up.id));
  const payments = (await store.all('payments')).filter(pay =>
    clientIds.has(pay.userId) || apptIds.has(pay.appointmentId) || planIds.has(pay.userPlanId));
  const payIds = new Set(payments.map(pay => pay.id));
  const relatedIds = new Set([...clientIds, ...apptIds, ...planIds, ...payIds]);
  const creditLedger = (await store.all('credit_ledger')).filter(l =>
    clientIds.has(l.userId) || planIds.has(l.userPlanId) || apptIds.has(l.appointmentId));
  const notifications = (await store.all('notifications')).filter(n =>
    clientIds.has(n.userId) || clientIds.has(n.senderId) || relatedIds.has(n.relatedId));
  const patientFiles = (await store.all('patient_files')).filter(f =>
    clientIds.has(f.patientId) || clientIds.has(f.clientId) || apptIds.has(f.appointmentId));
  const clinicalNotes = (await store.all('clinical_notes')).filter(n =>
    clientIds.has(n.patientId) || clientIds.has(n.clientId) || apptIds.has(n.appointmentId));
  const scheduleRequests = (await store.all('schedule_change_requests')).filter(r =>
    apptIds.has(r.appointmentId) || clientIds.has(r.requestedBy));
  const financeEntries = (await store.all('finance_entries')).filter(e =>
    apptIds.has(e.appointmentId) || clientIds.has(e.clientId) || clientIds.has(e.userId));
  const emailQueue = (await store.all('email_queue')).filter(m =>
    relatedIds.has(m.relatedId) || clientEmails.has(String(m.to || '').toLowerCase()));
  const sessions = (await store.all('sessions')).filter(x => clientIds.has(x.userId));
  const invites = (await store.all('invites')).filter(x =>
    clientIds.has(x.userId) || clientEmails.has(String(x.email || '').toLowerCase()));
  const passwordCodes = (await store.all('password_change_codes')).filter(x => clientIds.has(x.userId));
  const waitlist = (await store.all('waitlist_entries')).filter(w =>
    clientIds.has(w.userId) || clientIds.has(w.clientId)
    || clientEmails.has(String(w.email || '').toLowerCase())
    || clientPhones.has(String(w.phone || '').replace(/\D/g, '')));
  const companyMemberships = (await store.all('company_memberships')).filter(m => clientIds.has(m.userId));
  const companyFamilyLinks = (await store.all('company_family_links')).filter(l => clientIds.has(l.sponsorUserId) || clientIds.has(l.familyUserId));
  const sets = {
    clients, appointments, payments, userPlans, creditLedger, notifications,
    patientFiles, clinicalNotes, scheduleRequests, financeEntries,
    emailQueue, sessions, invites, passwordCodes, waitlist,
    companyMemberships, companyFamilyLinks,
  };
  return {
    generatedAt: nowIso(),
    confirmationPhrase: ALL_CLIENTS_CLEANUP_CONFIRMATION,
    counts: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length])),
    preserved: { staffAndAdmin: users.length - clients.length, staffWithClientRole: preservedStaffClients },
    warnings: [
      'Apaga TODOS os clientes atuais (site e manual) e os vínculos listados. Use somente porque os clientes atuais são testes.',
      'Equipe (Bruna/admin e demais perfis), configurações, marketing e despesas não vinculadas são preservados.',
      'Baixe o backup JSON antes. A exclusão é definitiva e fica auditada sem dados pessoais.',
    ],
    _sets: sets,
  };
}
const CLIENTS_CLEANUP_ENABLED = ['true','1','yes','on'].includes(String(process.env.CLIENTS_CLEANUP_ENABLED ?? 'false').trim().toLowerCase());
app.get('/api/admin/clients-cleanup/preview', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  if (!CLIENTS_CLEANUP_ENABLED) return res.status(404).json({ error: 'Limpeza total desativada.' });
  const preview = await buildAllClientsCleanupPreview();
  const { _sets, ...publicPreview } = preview;
  res.json(publicPreview);
}));
app.post('/api/admin/clients-cleanup', requireAuth(['administrador_geral']), wrap(async (req, res) => {
  if (!CLIENTS_CLEANUP_ENABLED) return res.status(404).json({ error: 'Limpeza total desativada.' });
  const body = req.body || {};
  if (!body.currentPassword || !verifyPassword(String(body.currentPassword), req.user.passwordHash)) {
    return res.status(401).json({ error: 'Confirme sua senha atual para executar a limpeza total.' });
  }
  const recentBackup = (await store.all('audit_log')).some(a => a.action === 'admin_backup_exported'
    && a.actorId === req.user.id && Date.now() - new Date(a.createdAt) < 3600e3);
  if (!recentBackup) return res.status(400).json({ error: 'Baixe o backup JSON (com senha) na última hora antes de apagar.', code: 'BACKUP_REQUIRED' });
  const confirmText = cleanText(body.confirmText || '', 80).toUpperCase().replace(/\s+/g, ' ');
  if (body.confirm !== true || confirmText !== ALL_CLIENTS_CLEANUP_CONFIRMATION) {
    return res.status(400).json({
      error: `Confirmação digitada necessária: digite ${ALL_CLIENTS_CLEANUP_CONFIRMATION}.`,
      code: 'ALL_CLIENTS_CLEANUP_CONFIRMATION_REQUIRED',
      confirmationPhrase: ALL_CLIENTS_CLEANUP_CONFIRMATION,
    });
  }
  if (body.backupDownloaded !== true) {
    return res.status(400).json({
      error: 'Baixe o backup JSON antes de apagar os clientes.',
      code: 'BACKUP_REQUIRED',
    });
  }
  const preview = await buildAllClientsCleanupPreview();
  const sets = preview._sets;
  const tableOf = {
    emailQueue: 'email_queue', notifications: 'notifications', patientFiles: 'patient_files',
    clinicalNotes: 'clinical_notes', scheduleRequests: 'schedule_change_requests',
    financeEntries: 'finance_entries', sessions: 'sessions', invites: 'invites',
    passwordCodes: 'password_change_codes', waitlist: 'waitlist_entries',
    creditLedger: 'credit_ledger', payments: 'payments', userPlans: 'user_plans', companyMemberships: 'company_memberships', companyFamilyLinks: 'company_family_links',
    appointments: 'appointments', clients: 'users',
  };
  const deleted = {};
  for (const [key, table] of Object.entries(tableOf)) {
    deleted[key] = 0;
    for (const row of sets[key]) { await store.remove(table, row.id); deleted[key] += 1; }
  }
  await audit(req.user, 'all_clients_cleanup',
    Object.entries(deleted).map(([k, v]) => `${k}=${v}`).join(';'));
  res.json({
    ok: true, deleted, preserved: preview.preserved,
    message: `Limpeza concluída: ${deleted.clients} cliente(s) apagado(s) com consultas, pagamentos, planos e vínculos. Equipe, configurações, marketing e despesas não vinculadas foram preservados.`,
  });
}));

/* ---------- Seed seguro ---------- */
const MARKETING_SEED = [
  ['Conheça a PSI Social', 'Post', 'Institucional', 'Apresentar a clínica online, quem atende e como funciona o primeiro contato.', 'Conheça a PSI Social, clínica de psicologia online. Atendimento com Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.'],
  ['Como funciona a terapia online?', 'Carrossel', 'Online', 'Passo a passo: agendamento, link da sessão, ambiente reservado, duração de 50 minutos.', 'Terapia online com sigilo e horário marcado. Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.'],
  ['O que acontece na primeira sessão?', 'Reel', 'Terapia', 'Vídeo curto da Bruna explicando acolhimento, escuta e combinados, sem promessas.', 'A primeira sessão é um momento de escuta e acolhimento.'],
  ['Ansiedade: informação, não rótulo', 'Carrossel', 'Ansiedade', 'Informação geral sobre ansiedade sem diagnosticar quem lê; quando buscar avaliação.', 'Informação ajuda a entender sinais e buscar cuidado com responsabilidade.'],
  ['4 ideias comuns sobre terapia', 'Carrossel', 'Terapia', 'Mitos e fatos: terapia não é só para crise, sigilo, constância, processo.', 'Terapia é processo, com escuta profissional e sigilo.'],
  ['Psicologia infantil: como começa?', 'Post', 'Infantil', 'Explicar participação dos responsáveis e primeira conversa.', 'No atendimento infantil, a família participa do processo desde o início.'],
  ['Sono e emoções', 'Reel', 'Bem-estar', 'Relação entre rotina de sono e emoções, dicas gerais sem prescrição.', 'Sono e emoções conversam. Pequenos cuidados de rotina podem ajudar.'],
  ['Sigilo profissional', 'Post', 'Ética', 'Explicar sigilo e limites previstos em lei/ética, de forma simples.', 'Sigilo profissional é parte central do cuidado psicológico.'],
  ['Quem atende na PSI Social', 'Post', 'Institucional', 'Apresentar Bruna com nome, título e CRP; formação somente com dados reais confirmados.', 'Quem atende: Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.'],
  ['Google Ads: Pesquisa (janeiro)', 'Google Ads', 'Captação', 'Teste de R$ 500 somente rede de Pesquisa: psicólogo online, terapia online, consulta psicológica online; negativas: grátis, SUS, curso, emprego, casal. Medir primeira consulta paga.', ''],
  ['Resposta rápida no direct', 'WhatsApp', 'Atendimento', 'Modelo acolhedor: explicar online, horários e próximos passos; valores só de forma factual na contratação.', 'Olá! Obrigado pelo contato com a PSI Social. Posso te explicar como funciona o atendimento online?'],
  ['Destaques do Instagram', 'Stories', 'Institucional', 'Como funciona, Quem atende, Online, Infantil, Dúvidas — sempre identificando Bruna/CRP.', ''],
];
async function migrateLegacyRoles() {
  let changed = 0;
  for (const user of await store.all('users')) {
    const roles = userRoles(user);
    const role = roles[0] || normalizeRole(user.role);
    const current = Array.isArray(user.roles) ? user.roles : null;
    if (roles.length && (role !== user.role || !current || current.join(',') !== roles.join(','))) {
      await store.update('users', user.id, {
        role, roles,
        ...(role !== user.role ? { legacyRole: user.role } : {}),
        roleMigratedAt: nowIso(),
      });
      changed += 1;
    }
  }
  for (const invite of await store.all('invites')) {
    const roles = normalizeRoles(invite.roles || invite.role);
    const role = roles[0] || normalizeRole(invite.role);
    const current = Array.isArray(invite.roles) ? invite.roles : null;
    if (roles.length && (role !== invite.role || !current || current.join(',') !== roles.join(','))) {
      await store.update('invites', invite.id, {
        role, roles,
        ...(role !== invite.role ? { legacyRole: invite.role } : {}),
      });
      changed += 1;
    }
  }
  if (changed) {
    await audit(null, 'legacy_roles_migrated', `records=${changed}`);
    console.log(`Perfis migrados para múltiplos papéis: ${changed} registro(s).`);
  }
  return changed;
}
async function seed() {
  await migrateLegacyRoles();
  const users = await store.all('users');
  const adminEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (adminEmail && process.env.ADMIN_PASSWORD) {
    const existingAdmin = users.find(u => u.email === adminEmail && hasRole(u, 'administrador_geral'));
    const existingUser = users.find(u => u.email === adminEmail);
    if (!existingUser) {
      await store.insert('users', {
        id: uid('usr'), name: process.env.ADMIN_NAME || 'Administrador', email: adminEmail,
        phone: '', role: 'administrador_geral', roles: ['administrador_geral'], status: 'active', startDate: '', notesAdmin: '', passwordHash: hashPassword(process.env.ADMIN_PASSWORD), mustChangePassword: true, createdAt: nowIso(), lastLoginAt: null,
      });
      console.log('Admin inicial criado a partir das variáveis de ambiente.');
    } else if (existingAdmin && String(process.env.ADMIN_PASSWORD_FORCE_UPDATE || '').trim().toLowerCase() === 'true') {
      await store.update('users', existingAdmin.id, {
        name: process.env.ADMIN_NAME || existingAdmin.name,
        passwordHash: hashPassword(process.env.ADMIN_PASSWORD),
        passwordChangedAt: nowIso(), mustChangePassword: true,
      });
      const sessions = await store.all('sessions');
      for (const session of sessions.filter(x => x.userId === existingAdmin.id)) {
        await store.remove('sessions', session.id);
      }
      await audit(existingAdmin, 'admin_password_force_update', 'environment');
      console.log('Senha do admin atualizada por ADMIN_PASSWORD_FORCE_UPDATE=true. Remova a flag e ADMIN_PASSWORD e reinicie.');
    }
    // Sem ADMIN_PASSWORD_FORCE_UPDATE=true, uma conta existente nunca é sobrescrita.
  }
  const freshUsers = await store.all('users');
  const brunaExisting = freshUsers.find(u => hasRole(u, 'psicologo') && u.name === PSYCHOLOGIST.name)
    || freshUsers.find(u => hasRole(u, 'psicologo') && u.crp === PSYCHOLOGIST.crp);
  if (process.env.PSYCHOLOGIST_EMAIL && process.env.PSYCHOLOGIST_PASSWORD && !freshUsers.some(u => u.email === process.env.PSYCHOLOGIST_EMAIL.toLowerCase())) {
    await store.insert('users', {
      id: uid('usr'), name: PSYCHOLOGIST.name, email: process.env.PSYCHOLOGIST_EMAIL.toLowerCase(),
      phone: '', role: 'psicologo', roles: ['psicologo'], status: 'active', crp: PSYCHOLOGIST.crp, specialties: [...SERVICES], bio: '',
      availability: sanitizeAvailability(), revenueSharePercent: null, bookable: true, startDate: '', notesAdmin: '',
      passwordHash: hashPassword(process.env.PSYCHOLOGIST_PASSWORD), mustChangePassword: true, createdAt: nowIso(), lastLoginAt: null,
    });
    console.log('Conta da psicóloga criada a partir das variáveis de ambiente.');
  } else if (!brunaExisting) {
    // Perfil profissional pendente: aparece para atribuição/agendamento; admin envia link por e-mail para ela criar a senha.
    await store.insert('users', {
      id: uid('usr'), name: PSYCHOLOGIST.name, email: 'bruna.pendente@psisocial.local', phone: '', role: 'psicologo', roles: ['psicologo'],
      status: 'pending', crp: PSYCHOLOGIST.crp, specialties: [...SERVICES], bio: '', availability: sanitizeAvailability(),
      revenueSharePercent: null, bookable: true, startDate: '', notesAdmin: 'Atualize o e-mail real em Equipe e clique em Reenviar link; ela cria a própria senha pelo e-mail.',
      passwordHash: '', createdAt: nowIso(), lastLoginAt: null,
    });
  } else {
    const patch = {};
    // Correção confirmada pela carteira profissional em 2026-12-22.
    if (brunaExisting.name === PSYCHOLOGIST.name && brunaExisting.crp !== PSYCHOLOGIST.crp) patch.crp = PSYCHOLOGIST.crp;
    if (!brunaExisting.specialties) patch.specialties = [...SERVICES];
    if (!brunaExisting.availability) patch.availability = sanitizeAvailability();
    if (brunaExisting.bookable === undefined) patch.bookable = true;
    if (!brunaExisting.status) patch.status = brunaExisting.passwordHash ? 'active' : 'pending';
    if (Object.keys(patch).length) await store.update('users', brunaExisting.id, patch);
  }
  // Migração do CRP gravado em agendamentos/legendas já existentes da Bruna.
  for (const appt of await store.all('appointments')) {
    const isBruna = appt.psychologistName === PSYCHOLOGIST.name || (brunaExisting && appt.psychologistId === brunaExisting.id);
    if (isBruna && appt.psychologistCrp !== PSYCHOLOGIST.crp) {
      await store.update('appointments', appt.id, { psychologistCrp: PSYCHOLOGIST.crp });
    }
  }
  for (const idea of await store.all('marketing_ideas')) {
    const patch = {};
    for (const field of ['caption', 'script']) {
      const value = String(idea[field] || '');
      if (!value.includes(PSYCHOLOGIST.name)) continue;
      const corrected = value.replace(/CRP\s*04\/\d{4,6}/gi, PSYCHOLOGIST.crp);
      if (corrected !== value) patch[field] = corrected;
    }
    if (Object.keys(patch).length) await store.update('marketing_ideas', idea.id, patch);
  }
  const ideas = await store.all('marketing_ideas');
  if (!ideas.length) {
    let i = 1;
    for (const [title, format, theme, script, caption] of MARKETING_SEED) {
      await store.insert('marketing_ideas', { id: uid('mkt'), title, format, theme, script, caption, status: 'ideia', priority: i++, favorite: false, createdAt: nowIso() });
    }
  }
}

app.all('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Rota não encontrada.' });
  // Arquivo inexistente (ex.: /nao-existe.js) é 404 de verdade, não o HTML
  // da SPA (soft-404). Rotas da SPA são por hash; retorno do Mercado Pago e
  // ativação usam query na home, então nada legítimo cai aqui com extensão.
  if (/\/[^/]+\.[a-z0-9]{1,10}$/i.test(req.path) || !['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).type('text/plain; charset=utf-8').send('Página não encontrada.');
  }
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.use((err, req, res, next) => { // último recurso: JSON limpo, sem stack para o cliente
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Erro interno. Tente novamente.' });
});

let httpServer = null;
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Encerrando (${signal})...`);
  if (schedulerTimer) clearInterval(schedulerTimer);
  const force = setTimeout(() => process.exit(0), 10000);
  if (force.unref) force.unref();
  try {
    if (httpServer) await new Promise(resolve => httpServer.close(resolve));
    if (store.releaseSchedulerLock) await store.releaseSchedulerLock();
    if (store.close) await store.close();
  } catch (err) { console.error('shutdown', err && err.message ? err.message : err); }
  clearTimeout(force);
  process.exit(0);
}
process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.once('SIGINT', () => gracefulShutdown('SIGINT'));

async function startupCompanyOutreach() {
  // v134: reagenda os atrasados ja no boot (mesmo fora da janela e
  // mesmo se outra instancia detem o lock do scheduler), sob o
  // write-lock. Falha aqui nao impede o site de subir.
  try {
    const result = await runExclusiveWrite(() => companyOutreach.ensureCompanyOutreachSeed(store, new Date()));
    console.log(`[campanha] startup ${APP_VERSION}: inserted=${result.inserted||0} rescheduled=${result.rescheduled||0} overdue=${result.overdue||0} removed=${result.removed||0} errors=${result.errors||0} ${companyOutreach.diagnosticsLog(result.diagnostics)}`);
  } catch (err) { console.error('[campanha] startup falhou (site sobe mesmo assim):', err && err.message ? err.message : err); }
}
store.init()
  .then(seed)
  .then(startupCompanyOutreach)
  .then(() => purgeExpiredAuthArtifacts().catch(err => console.error('auth_purge_boot', err && err.message ? err.message : err)))
  .then(() => { httpServer = app.listen(PORT, () => {
    console.log(`PSI Social ${APP_VERSION} rodando na porta ${PORT} (store: ${store.kind})`);
    startSchedulers();
  }); })
  .catch(err => { console.error('Falha ao iniciar:', err); process.exit(1); });
