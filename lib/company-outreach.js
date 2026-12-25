'use strict';
const crypto = require('crypto');
const seed = require('./company-outreach-seed.json');

const CAMPAIGN = 'parcerias-empresas-2026-12';
// v120 (pedido do Willian em 25/12 as 13:08): comecar HOJE, 25/12,
// 50 envios ainda hoje e 50/dia util depois. Espacamento de 5min:
// 49 intervalos = 245min (~4h05), sem rajada no SMTP corporativo.
const DAILY_LIMIT = 50;
const BATCH_DAYS = 12; // teto de prioridade do seed (ordem regional da fila)
const SEND_HOUR = 9;
const SEND_END_HOUR = 17;
const IMMEDIATE_FIRST_BATCH_DATE = '2026-12-24';
const IMMEDIATE_SEND_END_HOUR = 23;
// Lote 1 (15 empresas) ja tentado em 24/12 fica intocado. A fila
// pendente (210) e redistribuida: 50 hoje (25/12, janela imediata
// ate 23h mesmo sendo feriado, por pedido expresso), 50 em 28, 29
// e 30/12 e os 10 restantes em 04/01. Sem reenviar quem ja recebeu;
// retry de incerta/erro conta no teto de 50 do dia em que acontecer
// (attemptsToday no server), podendo deslizar 1 envio p/ o dia seguinte.
const FIRST_BATCH_SIZE = 15;
const QUEUE_START_DATE = '2026-12-25';
const SPACING_MS = 5 * 60e3;
const STALE_SENDING_MS = 10 * 60e3; // SMTP tem timeouts de ~28s; 10min = processo morreu/travou
const SEND_TIMEOUT_MS = 45e3;
const MAX_ATTEMPTS = 2;
const TZ = 'America/Sao_Paulo';
const HOLIDAYS = new Set(['01-01','04-21','05-01','09-07','10-12','11-02','11-15','11-20','12-25','12-31']);
const clean = (v, max=300) => String(v ?? '').trim().slice(0,max);
const cleanEmail = v => clean(v,254).toLowerCase();
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail(v));
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function spParts(date=new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',weekday:'short'}).formatToParts(date).map(x=>[x.type,x.value]));
  return {year:+p.year,month:+p.month,day:+p.day,hour:+p.hour,minute:+p.minute,second:+p.second,weekday:p.weekday};
}
const pad=n=>String(n).padStart(2,'0');
const dateKeyFromParts=p=>`${p.year}-${pad(p.month)}-${pad(p.day)}`;
const spDateKey=date=>dateKeyFromParts(spParts(date));
function addDaysKey(key,days){const [y,m,d]=key.split('-').map(Number);const x=new Date(Date.UTC(y,m-1,d+days));return `${x.getUTCFullYear()}-${pad(x.getUTCMonth()+1)}-${pad(x.getUTCDate())}`;}
function weekdayKey(key){const [y,m,d]=key.split('-').map(Number);return new Date(Date.UTC(y,m-1,d)).getUTCDay();}
function isBusinessKey(key){const w=weekdayKey(key);return w>=1&&w<=5&&!HOLIDAYS.has(key.slice(5));}
function nextBusinessKey(key,inclusive=false){let k=inclusive?key:addDaysKey(key,1);while(!isBusinessKey(k))k=addDaysKey(k,1);return k;}
// America/Sao_Paulo está em UTC-3 sem horário de verão desde 2019.
const scheduledIso=(key,hour=SEND_HOUR)=>`${key}T${pad(hour)}:00:00-03:00`;
function campaignDates(now=new Date()){
  // Datas ANCORADAS (nunca recalculadas a partir de "hoje", senao a
  // fila desloca a cada abertura do painel/scheduler): lote 1 em
  // 24/12/2026 (ja tentado) e a fila a partir de HOJE, 25/12/2026,
  // depois dias uteis (28, 29, 30/12, 04/01...; 31/12 e 01/01 fora).
  const dates=[IMMEDIATE_FIRST_BATCH_DATE,QUEUE_START_DATE];
  while(dates.length<BATCH_DAYS)dates.push(nextBusinessKey(dates[dates.length-1]));
  return dates;
}
// Posicao estavel no seed -> lote/data. Os 15 primeiros sao o lote 1
// (24/12, ja tentado); o restante ocupa a fila 50/dia a partir de
// 25/12. A formula nao depende de status nem de "hoje": rodar o
// seed de novo nao move quem ja esta na fila nem reenvia enviados.
function scheduleForIndex(index,dates){
  if(index<FIRST_BATCH_SIZE)return{batch:1,scheduledDate:dates[0]};
  const queueBatch=Math.floor((index-FIRST_BATCH_SIZE)/DAILY_LIMIT); // 0-based na fila
  return{batch:queueBatch+2,scheduledDate:dates[queueBatch+1]};
}
function isSendWindow(now=new Date()){
  const p=spParts(now);const today=dateKeyFromParts(p);
  // 24/12 (lote 1) e 25/12 (inicio imediato pedido pelo Willian)
  // enviam mesmo fora de dia util, das 9h as 23h; os demais dias
  // seguem a janela normal de dia util, 9h-17h.
  const immediate=today===IMMEDIATE_FIRST_BATCH_DATE||today===QUEUE_START_DATE;
  if(!immediate&&!isBusinessKey(today))return false;
  const endHour=immediate?IMMEDIATE_SEND_END_HOUR:SEND_END_HOUR;
  return p.hour>=SEND_HOUR&&p.hour<endHour;
}
function normalizedSeed(){
  const seen=new Set();const rows=[];
  for(const raw of seed){
    const email=cleanEmail(raw.email);
    if(!isEmail(email)||seen.has(email))continue;
    seen.add(email);
    rows.push({company:clean(raw.company,160),email,city:clean(raw.city,80),segment:clean(raw.segment,100),sourceUrl:clean(raw.sourceUrl,500),hook:clean(raw.hook,260),priority:Math.min(BATCH_DAYS,Math.max(1,Number(raw.priority)||2))});
  }
  return rows.sort((a,b)=>a.priority-b.priority||a.company.localeCompare(b.company,'pt-BR'));
}
async function ensureCompanyOutreachSeed(store,now=new Date()){
  const companies=normalizedSeed();
  const existing=await store.all('company_outreach').catch(()=>[]);
  const byEmail=new Map(existing.filter(r=>r.campaign===CAMPAIGN).map(r=>[cleanEmail(r.email),r]));
  const optedOut=new Set(existing.filter(r=>r.status==='opted_out'||r.optedOutAt).map(r=>cleanEmail(r.email)));
  const dates=campaignDates(now);let inserted=0,skipped=0;
  let rescheduled=0;
  for(let i=0;i<companies.length;i++){
    const c=companies[i];
    const {batch,scheduledDate}=scheduleForIndex(i,dates);
    const scheduledFor=scheduledIso(scheduledDate);
    const current=byEmail.get(c.email);
    if(current){
      skipped++;
      // Migracao v119/v120 (50/dia a partir de 25/12): linhas ainda nao tentadas sao
      // redistribuidas na fila ancorada. Enviadas, tentadas,
      // incertas e opt-out ficam intocadas (nunca reenvia).
      if(current.status==='queued'&&!current.attempts&&!current.lastAttemptAt){
        if(current.scheduledDate!==scheduledDate||current.scheduledFor!==scheduledFor||current.batch!==batch){
          await store.update('company_outreach',current.id,{batch,scheduledDate,scheduledFor});
          rescheduled++;
        }
      }
      continue;
    }
    const row={id:`out_${hash(`${CAMPAIGN}:${c.email}`).slice(0,24)}`,campaign:CAMPAIGN,...c,batch,scheduledDate,scheduledFor,status:optedOut.has(c.email)?'opted_out':'queued',attempts:0,lastAttemptAt:null,sentAt:null,emailQueueId:null,error:'',createdAt:now.toISOString()};
    await store.insert('company_outreach',row);inserted++;
  }
  return {inserted,skipped,rescheduled,total:companies.length,dates,dailyLimit:DAILY_LIMIT};
}
function optOutToken(email,secret){return crypto.createHmac('sha256',String(secret)).update(`company-outreach-optout:${cleanEmail(email)}`).digest('base64url');}
function verifyOptOutToken(email,token,secret){
  const expected=Buffer.from(optOutToken(email,secret));const got=Buffer.from(clean(token,200));
  return expected.length===got.length&&crypto.timingSafeEqual(expected,got);
}
function outreachMessage(row,appUrl,secret){
  const presentationUrl=`${appUrl}/apresentacao-parceria-empresas.pdf`;
  const optOutUrl=`${appUrl}/api/company-outreach/opt-out?email=${encodeURIComponent(row.email)}&token=${encodeURIComponent(optOutToken(row.email,secret))}`;
  const subject=`Parceria de atendimento psicológico para a equipe da ${row.company}`;
  const hook=row.hook?`${row.hook} `:'';
  const lines=[
    `Olá, equipe da ${row.company}. Tudo bem?`,
    `${hook}Sou Willian Augusto, da PSI Social, clínica de psicologia online. Estou apresentando a empresas de ${row.city || 'Belo Horizonte e região'} uma parceria simples para oferecer atendimento psicológico aos funcionários, sem criar trabalho novo para o RH.`,
    'Funciona assim: a empresa cadastra os funcionários elegíveis em um painel próprio e cada funcionário agenda sozinho pelo site. Somente com consentimento expresso dele, o RH recebe um relatório semanal com nome, quantidade de sessões e valor do subsídio, quando houver.',
    'A consulta pelo convênio custa R$ 60 e a empresa escolhe como quer dividir esse valor:',
    '• Funcionário paga R$ 60 por consulta e a empresa não tem custo;',
    '• Funcionário paga R$ 30 e a empresa subsidia os outros R$ 30;',
    '• Funcionário paga R$ 0 e a empresa subsidia os R$ 60.',
    'O limite é de 1 consulta por semana e até 4 consultas por mês por funcionário. A empresa pode começar com um piloto pequeno.',
    'Quem atende é Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168. As sessões são online, de 50 minutos, em dias úteis das 8h às 19h.',
    `Preparei uma apresentação curta para vocês avaliarem: ${presentationUrl}`,
    'Se fizer sentido, podemos fazer uma conversa de 15 minutos para desenhar um piloto para a realidade da empresa. Se este não for o canal ideal, você pode me indicar o e-mail do RH ou do administrativo?',
    'Obrigado pela atenção,',
    'Willian Augusto · Administração · PSI Social',
    `administrativo@psisocialonline.com.br · WhatsApp +55 31 98396-9223 · ${appUrl.replace(/^https?:\/\//,'')}`,
    `Se não quiser receber novas mensagens da PSI Social, cancele aqui: ${optOutUrl}`,
  ];
  return {subject,lines,presentationUrl,optOutUrl};
}
function isStaleSending(row,now=new Date()){
  if(!row||row.status!=='sending')return false;
  const started=new Date(row.sendingStartedAt||row.lastAttemptAt||row.updatedAt||row.createdAt).getTime();
  return Number.isFinite(started)&&now.getTime()-started>=STALE_SENDING_MS;
}
function withTimeout(promise,ms=SEND_TIMEOUT_MS){
  let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{const e=new Error('Timeout no envio SMTP');e.code='OUTREACH_SEND_TIMEOUT';reject(e);},ms);});
  return Promise.race([Promise.resolve(promise),timeout]).finally(()=>clearTimeout(timer));
}
function summary(rows,now=new Date()){
  const rank={sent:5,sending:4,uncertain:3,error:2,queued:1,opted_out:0};
  const byEmail=new Map();
  for(const r of rows.filter(r=>r.campaign===CAMPAIGN)){
    const key=cleanEmail(r.email);const cur=byEmail.get(key);
    if(!cur||(rank[r.status]||0)>(rank[cur.status]||0))byEmail.set(key,r);
  }
  const mine=[...byEmail.values()];
  const byStatus={};const byDate={};
  for(const r of mine){byStatus[r.status]=(byStatus[r.status]||0)+1;byDate[r.scheduledDate]=(byDate[r.scheduledDate]||0)+1;}
  const today=spDateKey(now);
  const reportRows=mine.filter(r=>r.scheduledDate===today||(r.lastAttemptAt&&spDateKey(new Date(r.lastAttemptAt))===today)||(r.sentAt&&spDateKey(new Date(r.sentAt))===today))
    .sort((a,b)=>(a.priority-b.priority)||a.company.localeCompare(b.company,'pt-BR'))
    .map(r=>({company:r.company,email:r.email,city:r.city,segment:r.segment,batch:r.batch,scheduledDate:r.scheduledDate,status:r.status,attempts:r.attempts||0,lastAttemptAt:r.lastAttemptAt||null,sentAt:r.sentAt||null,error:r.error||''}));
  const reportByStatus={};for(const r of reportRows)reportByStatus[r.status]=(reportByStatus[r.status]||0)+1;
  return {campaign:CAMPAIGN,total:mine.length,dailyLimit:DAILY_LIMIT,byStatus,byDate,todayReport:{date:today,total:reportRows.length,byStatus:reportByStatus,rows:reportRows},rows:mine.sort((a,b)=>String(a.scheduledFor).localeCompare(String(b.scheduledFor))||a.company.localeCompare(b.company,'pt-BR'))};
}
module.exports={CAMPAIGN,DAILY_LIMIT,BATCH_DAYS,SEND_HOUR,SEND_END_HOUR,IMMEDIATE_FIRST_BATCH_DATE,IMMEDIATE_SEND_END_HOUR,SPACING_MS,STALE_SENDING_MS,SEND_TIMEOUT_MS,MAX_ATTEMPTS,isStaleSending,withTimeout,isSendWindow,normalizedSeed,ensureCompanyOutreachSeed,campaignDates,nextBusinessKey,scheduledIso,spParts,spDateKey,isBusinessKey,scheduleForIndex,optOutToken,verifyOptOutToken,outreachMessage,summary,cleanEmail,isEmail};
