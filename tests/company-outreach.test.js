'use strict';
/* Campanha de parcerias: reagendamento automatico dos atrasados (v133).
   Estado real em 27/12/2026: 25 enviados, 200 na fila, 40 presos com
   data 25/12 (passada). Sem SMTP real: store falsa em memoria.
   Uso: node tests/company-outreach.test.js */
const outreach = require('../lib/company-outreach');
const { createSchedulerLockGate } = require('../lib/scheduler-gate');
const fs=require('fs'),os=require('os'),path=require('path');const {spawn}=require('child_process');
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
  const companies = outreach.normalizedSeed().slice(0,225);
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
    assert(result.inserted === 100 && rows.length === 325, 'seed adiciona 100 novas sem duplicar existentes');
    assert(result.overdue === 40, 'detecta os 40 atrasados de 25/12');
    const queued = byDate(rows.filter(r => r.status === 'queued'));
    assert(JSON.stringify(queued) === JSON.stringify({ '2026-12-28': 50, '2026-12-29': 50, '2026-12-30': 50, '2027-01-04': 50, '2027-01-05': 50, '2027-01-06': 50 }),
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

  // 7) v134 seed resiliente: insert duplicado/erro numa linha e
  //    update falhando numa linha nao derrubam o resto.
  {
    const store=fakeStore(productionRows().slice(0,25)); // so enviados; resto entra pelo seed
    const origInsert=store.insert;let n=0;
    store.insert=async(c,row)=>{n++;if(n===1){const e=new Error('Duplicate entry');e.code='ER_DUP_ENTRY';throw e;}if(n===2)throw new Error('db hiccup');return origInsert(c,row);};
    const result=await outreach.ensureCompanyOutreachSeed(store,new Date('2026-12-27T12:42:00Z'));
    assert(result.errors===1&&result.inserted===298,`seed resiliente: 298 inseridos, 1 dup pulado, 1 erro contado (veio ${JSON.stringify(result)})`);
    const bad=fakeStore(productionRows());const origUpdate=bad.update;let u=0;
    bad.update=async(c,id,patch)=>{u++;if(u===1)throw new Error('update falhou');return origUpdate(c,id,patch);};
    const r2=await outreach.rescheduleOverdueOutreach(bad,new Date('2026-12-27T12:42:00Z'));
    assert(r2.errors===1&&r2.rescheduled>150,'reagendamento resiliente: erro numa linha, resto reagenda');
    const dead={all:async()=>{throw new Error('mysql fora');},insert:async()=>{},update:async()=>{}};
    const r3=await outreach.ensureCompanyOutreachSeed(dead,new Date());
    assert(r3.errors===1&&/mysql fora/.test(r3.error),'seed com banco fora retorna erro sem lancar');
  }
  // 8) v134 throttle sem lock: tenta, falha, so tenta apos 5 min.
  {
    const gate=createSchedulerLockGate(5*60e3);const t0=1000000;
    assert(gate.shouldAttempt(t0),'gate: primeira tentativa liberada');
    gate.recordFailure(t0);
    assert(!gate.shouldAttempt(t0+60e3)&&!gate.shouldAttempt(t0+4*60e3),'gate: tick de 1 min nao martela sem lock');
    assert(gate.shouldAttempt(t0+5*60e3),'gate: nova tentativa apos 5 min');
    gate.recordSuccess();assert(gate.shouldAttempt(t0),'gate: sucesso zera throttle');
  }
  // 9) v134 estado real no boot: servidor sobe com a fila de
  //    producao (25 enviados/200 fila), reagenda no startup sem
  //    esperar tick/janela e /api/health expoe a versao.
  {
    const root=path.join(__dirname,'..');const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'psi-v135-'));
    for(const f of ['server.js','package.json'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
    for(const d of ['lib','public','private'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
    fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir');
    fs.mkdirSync(path.join(tmp,'data'));
    fs.writeFileSync(path.join(tmp,'data','local.json'),JSON.stringify({company_outreach:productionRows()}));
    const port=19000+Math.floor(Math.random()*900);
    const env={...process.env,PORT:String(port),NODE_ENV:'development',APP_URL:`http://127.0.0.1:${port}`,MAIL_TEST_TRANSPORT:'json',REMINDERS_ENABLED:'false',SESSION_SECRET:'test-secret'};
    delete env.DB_HOST;delete env.DB_USER;delete env.DB_NAME;
    const child=spawn(process.execPath,['server.js'],{cwd:tmp,env,stdio:['ignore','pipe','pipe']});
    let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
    try{
      let health=null;
      for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${port}/api/health`);if(r.ok){health=await r.json();break;}}catch{}await new Promise(r=>setTimeout(r,200));}
      assert(health&&health.ok&&health.version==='1.0.3 (v155)',`health expoe versao 1.0.3 (v155) (veio ${JSON.stringify(health)})`);
      const db=JSON.parse(fs.readFileSync(path.join(tmp,'data','local.json'),'utf8'));
      const queued=byDate(db.company_outreach.filter(r=>r.status==='queued'));
      assert(!queued['2026-12-25']&&Object.values(queued).every(n=>n<=50)&&Object.values(queued).reduce((a,b)=>a+b,0)===300,
        `startup reagendou atrasados sem esperar tick: ${JSON.stringify(queued)}`);
      assert(db.company_outreach.filter(r=>r.status==='sent').length===25,'startup nao reenvia nem toca enviados');
      assert(/\[campanha\] startup 1\.0\.3 \(v155\):/.test(logs),'log de startup da campanha presente');
    }finally{child.kill('SIGTERM');}
  }
  // 10) v135 hipotese do overdue=0: 40 queued de 25/12 com
  //     attempts>=MAX nao entravam em pending na v134. Agora contam
  //     como atrasados, reagendam e zeram attempts (queued=nao
  //     enviado); error com attempts>=MAX continua fora (sem reenvio).
  {
    const rows=productionRows();
    rows.filter(r=>r.status==='queued'&&r.scheduledDate==='2026-12-25').forEach(r=>{r.attempts=outreach.MAX_ATTEMPTS;});
    rows[100].status='error';rows[100].attempts=outreach.MAX_ATTEMPTS;rows[100].scheduledDate='2026-12-25';rows[100].scheduledFor=outreach.scheduledIso('2026-12-25');
    const store=fakeStore(rows);
    const result=await outreach.rescheduleOverdueOutreach(store,new Date('2026-12-27T12:42:00Z'));
    assert(result.overdue===40,`queued atrasado com attempts>=MAX conta no overdue (veio ${result.overdue})`);
    assert(result.diagnostics.queuedOverdue===40&&result.diagnostics.queuedOverdueAttemptsGteMax===40,'diagnostico aponta queued atrasado com attempts>=MAX');
    const diagLog=outreach.diagnosticsLog(result.diagnostics);
    assert(/queued@2026-12-25:40/.test(diagLog)&&/status=\[.*queued:199/.test(diagLog),'log diagnostico tem status+data sem e-mail');
    assert(!/@/.test(diagLog.replace(/queued@|sent@|error@/g,'')),'log diagnostico sem endereco de e-mail');
    const after=store.data.company_outreach;
    const rescued=after.filter(r=>r.status==='queued').slice(0,40);
    assert(rescued.every(r=>r.scheduledDate==='2026-12-28'&&r.attempts===0),'queued resgatado reagendado p/ 28/12 com attempts zerado');
    assert(after[100].status==='error'&&after[100].scheduledDate==='2026-12-25','error com attempts>=MAX nao volta p/ fila');
    assert(byStatus(after).sent===25,'enviados intocados no resgate');
  }
  console.log('\nTodos os cenarios da campanha passaram.');
}
main().catch(err => { console.error(err); process.exit(1); });
