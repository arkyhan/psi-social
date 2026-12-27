'use strict';
/* Campanha de parcerias: reagendamento automatico dos atrasados (v133).
   Estado real em 27/12/2026: 25 enviados, 200 na fila, 40 presos com
   data 25/12 (passada). Sem SMTP real: store falsa em memoria.
   Uso: node tests/company-outreach.test.js */
const outreach = require('../lib/company-outreach');
const assert = (c, m) => { if (!c) throw new Error(m); console.log('ok -', m); };

function fakeStore(rows) {
  const data = { company_outreach: rows.map(r => ({ ...r })) };
  return {
    data,
    all: async c => (data[c] || []).map(r => ({ ...r })),
    insert: async (c, row) => { data[c].push({ ...row }); return row; },
    update: async (c, id, patch) => {
      const row = data[c].find(r => r.id === id);
      if (row) Object.assign(row, patch);
      return row ? { ...row } : null;
    },
  };
}
const byDate = rows => rows.reduce((acc, r) => { acc[r.scheduledDate] = (acc[r.scheduledDate] || 0) + 1; return acc; }, {});
const byStatus = rows => rows.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});

// Linhas como producao: seed ancorado, 15 enviados em 24/12, 10 em
// 25/12, 40 presos em 25/12, resto 28/29/30/12 e 04/01.
function productionRows() {
  const companies = outreach.normalizedSeed();
  const dates = outreach.campaignDates();
  return companies.map((c, i) => {
    const { batch, scheduledDate } = outreach.scheduleForIndex(i, dates);
    const sent = i < 25;
    return {
      id: `out_${i}`, campaign: outreach.CAMPAIGN, ...c, batch, scheduledDate,
      scheduledFor: outreach.scheduledIso(scheduledDate),
      status: sent ? 'sent' : 'queued', attempts: sent ? 1 : 0,
      lastAttemptAt: sent ? `${scheduledDate}T12:00:00-03:00` : null,
      sentAt: sent ? `${scheduledDate}T12:00:00-03:00` : null,
      emailQueueId: null, error: '', createdAt: '2026-12-24T09:00:00-03:00',
    };
  });
}

async function main() {
  // 1) Domingo 27/12: redistribui a fila a partir de segunda 28/12.
  {
    const store = fakeStore(productionRows());
    const before = byDate(store.data.company_outreach.filter(r => r.status === 'queued'));
    assert(before['2026-12-25'] === 40 && Object.values(before).reduce((a, b) => a + b, 0) === 200, 'cenario inicial: 200 na fila, 40 presos em 25/12');
    const now = new Date('2026-12-27T12:42:00Z'); // 09:42 em Sao Paulo
    const result = await outreach.ensureCompanyOutreachSeed(store, now);
    const rows = store.data.company_outreach;
    assert(result.inserted === 0 && rows.length === 225, 'seed nao duplica linhas existentes');
    assert(result.overdue === 40, 'detecta os 40 atrasados de 25/12');
    const queued = byDate(rows.filter(r => r.status === 'queued'));
    assert(JSON.stringify(queued) === JSON.stringify({ '2026-12-28': 50, '2026-12-29': 50, '2026-12-30': 50, '2027-01-04': 50 }),
      `fila redistribuida 50/dia util pulando 31/12, 01/01 e fim de semana: ${JSON.stringify(queued)}`);
    assert(byStatus(rows).sent === 25, 'enviados intocados (25, sem reenvio)');
    assert(rows.filter(r => r.status === 'sent').every(r => r.scheduledDate === '2026-12-24' || r.scheduledDate === '2026-12-25'), 'datas dos enviados nao mudam');
    // Ordem preservada: quem estava preso em 25/12 vai primeiro (28/12).
    const firstQueued = rows.filter(r => r.status === 'queued').slice(0, 40);
    assert(firstQueued.every(r => r.scheduledDate === '2026-12-28'), 'atrasados de 25/12 sao os primeiros da nova fila');
    // Idempotente: rodar de novo (tick do scheduler) nao muda nada.
    const snapshot = JSON.stringify(store.data.company_outreach);
    const again = await outreach.ensureCompanyOutreachSeed(store, now);
    assert(again.rescheduled === 0 && JSON.stringify(store.data.company_outreach) === snapshot, 'idempotente: segundo tick nao reagenda nem escreve');
  }

  // 2) Segunda 28/12 as 10h com 12 tentativas ja feitas hoje:
  //    cabem 38 hoje, resto nos dias uteis seguintes.
  {
    const rows = productionRows();
    rows.slice(25, 37).forEach(r => { r.status = 'sent'; r.attempts = 1; r.lastAttemptAt = '2026-12-28T09:30:00-03:00'; r.sentAt = r.lastAttemptAt; });
    const store = fakeStore(rows);
    await outreach.rescheduleOverdueOutreach(store, new Date('2026-12-28T13:00:00Z')); // 10:00 SP
    const queued = byDate(store.data.company_outreach.filter(r => r.status === 'queued'));
    assert(queued['2026-12-28'] === 38, `desconta tentativas de hoje: 38 restantes em 28/12 (veio ${queued['2026-12-28']})`);
    assert(Object.values(queued).every(n => n <= 50), 'nenhum dia passa de 50');
    assert(Object.values(queued).reduce((a, b) => a + b, 0) === 188, 'total da fila preservado');
  }

  // 3) Opt-out e duplicado de ja enviado saem da fila sem reenviar.
  {
    const rows = productionRows();
    const opt = rows[30]; opt.status = 'queued'; opt.optedOutAt = '2026-12-26T10:00:00-03:00';
    const dup = rows[31]; dup.email = rows[0].email; // mesmo e-mail de um ja enviado
    const store = fakeStore(rows);
    const result = await outreach.rescheduleOverdueOutreach(store, new Date('2026-12-27T12:42:00Z'));
    const after = store.data.company_outreach;
    assert(after.find(r => r.id === opt.id).status === 'opted_out', 'opt-out atrasado nao volta para a fila');
    const dupAfter = after.find(r => r.id === dup.id);
    assert(dupAfter.status === 'error' && dupAfter.attempts >= outreach.MAX_ATTEMPTS, 'duplicado de ja enviado removido sem reenviar');
    assert(result.removed === 2, 'removidos contabilizados');
    const queued = byDate(after.filter(r => r.status === 'queued'));
    assert(Object.values(queued).reduce((a, b) => a + b, 0) === 198 && Object.values(queued).every(n => n <= 50), 'fila restante redistribuida sem os removidos');
  }

  // 4) Retry (error/uncertain) atrasado entra na redistribuicao,
  //    preservando tentativas.
  {
    const rows = productionRows();
    rows[25].status = 'uncertain'; rows[25].attempts = 1; rows[25].lastAttemptAt = '2026-12-25T20:00:00-03:00';
    rows[26].status = 'error'; rows[26].attempts = 1; rows[26].lastAttemptAt = '2026-12-25T20:05:00-03:00';
    const store = fakeStore(rows);
    await outreach.rescheduleOverdueOutreach(store, new Date('2026-12-27T12:42:00Z'));
    const after = store.data.company_outreach;
    assert(after[25].scheduledDate === '2026-12-28' && after[25].attempts === 1 && after[25].status === 'uncertain', 'retry incerto reagendado p/ 28/12 sem zerar tentativas');
    assert(after[26].scheduledDate === '2026-12-28' && after[26].attempts === 1, 'retry de erro reagendado p/ 28/12');
  }

  // 5) Sem atrasado, nada muda (fila futura preservada).
  {
    const rows = productionRows().map(r => r.status === 'queued' && r.scheduledDate === '2026-12-25'
      ? { ...r, scheduledDate: '2026-12-28', scheduledFor: outreach.scheduledIso('2026-12-28') } : r);
    const store = fakeStore(rows);
    const snapshot = JSON.stringify(store.data.company_outreach);
    const result = await outreach.rescheduleOverdueOutreach(store, new Date('2026-12-27T12:42:00Z'));
    assert(result.rescheduled === 0 && JSON.stringify(store.data.company_outreach) === snapshot, 'sem atrasado: nenhuma alteracao');
  }

  // 6) Atrasado detectado apos a janela de quarta 30/12: proximo dia
  //    util e segunda 04/01 (31/12 e 01/01 feriados, fim de semana).
  {
    const rows = productionRows().slice(0, 30); // 25 enviados + 5 presos em 25/12
    const store = fakeStore(rows);
    await outreach.rescheduleOverdueOutreach(store, new Date('2026-12-30T20:30:00Z')); // 17:30 SP
    const queued = byDate(store.data.company_outreach.filter(r => r.status === 'queued'));
    assert(JSON.stringify(queued) === JSON.stringify({ '2027-01-04': 5 }), `apos janela/feriados vai p/ 04/01: ${JSON.stringify(queued)}`);
  }

  console.log('\nTodos os cenarios da campanha passaram.');
}
main().catch(err => { console.error(err); process.exit(1); });
