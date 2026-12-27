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
const PENDING_STATUSES=['queued','error','uncertain'];
const rowDateKey=row=>row.scheduledDate||(row.scheduledFor?spDateKey(new Date(row.scheduledFor)):'');
// v135: 'queued' significa "ainda nao enviado" — entra no
// reagendamento mesmo com attempts>=MAX_ATTEMPTS (estado anomalo que
// prendia 40 linhas de 25/12 fora da contagem de overdue na v134:
// pending filtrava attempts<MAX e o log dizia overdue=0). Retry de
// error/uncertain continua limitado a MAX_ATTEMPTS, porque ali ja
// houve tentativa real e reenviar pode duplicar.
const isPendingRow=row=>row.status==='queued'||(PENDING_STATUSES.includes(row.status)&&Number(row.attempts||0)<MAX_ATTEMPTS);
// Diagnostico sem e-mail/empresa: contagens por campanha, status,
// status+data e attempts>=MAX, para o log explicar um overdue=0
// inesperado (status/campaign/data divergentes) sem expor destinatario.
function outreachDiagnostics(allRows,now=new Date()){
  const today=spDateKey(now);const byCampaign={},byStatus={},byStatusDate={},attemptsGteMaxByStatus={};
  let queuedOverdue=0,queuedOverdueAttemptsGteMax=0,otherCampaignQueuedOverdue=0;
  for(const r of allRows){
    const campaign=r.campaign||'<sem-campanha>';const status=r.status||'<sem-status>';const date=rowDateKey(r)||'<sem-data>';
    byCampaign[campaign]=(byCampaign[campaign]||0)+1;
    byStatus[status]=(byStatus[status]||0)+1;
    const key=`${status}@${date}`;byStatusDate[key]=(byStatusDate[key]||0)+1;
    if(Number(r.attempts||0)>=MAX_ATTEMPTS)attemptsGteMaxByStatus[status]=(attemptsGteMaxByStatus[status]||0)+1;
    if(status==='queued'&&date!=='<sem-data>'&&date<today){
      if(r.campaign===CAMPAIGN){queuedOverdue++;if(Number(r.attempts||0)>=MAX_ATTEMPTS)queuedOverdueAttemptsGteMax++;}
      else otherCampaignQueuedOverdue++;
    }
  }
  return{total:allRows.length,today,byCampaign,byStatus,byStatusDate,attemptsGteMaxByStatus,queuedOverdue,queuedOverdueAttemptsGteMax,otherCampaignQueuedOverdue};
}
const fmtCounts=o=>Object.entries(o||{}).sort().map(([k,v])=>`${k}:${v}`).join(',')||'-';
function diagnosticsLog(diag){
  if(!diag)return'diag=-';
  return `diag total=${diag.total} campanha=[${fmtCounts(diag.byCampaign)}] status=[${fmtCounts(diag.byStatus)}] statusData=[${fmtCounts(diag.byStatusDate)}] attempts>=${MAX_ATTEMPTS}=[${fmtCounts(diag.attemptsGteMaxByStatus)}] queuedAtrasado=${diag.queuedOverdue} queuedAtrasadoAttempts>=${MAX_ATTEMPTS}=${diag.queuedOverdueAttemptsGteMax} queuedAtrasadoOutraCampanha=${diag.otherCampaignQueuedOverdue}`;
}
/* v133: reagendamento automatico dos atrasados.
   Em 25/12 sairam so 10 dos 50 do dia (25 enviados no total) e 40
   ficaram presos com scheduledDate=25/12, data passada. Sem isto a
   fila inteira desliza um dia a cada dia (o teto de 50/dia empurra o
   restante do lote seguinte) e o painel mostra data vencida.
   Regra: se houver pendente com data anterior a hoje, redistribui
   TODA a fila pendente (ordem original preservada) a partir de hoje
   (se dia util e ainda couber na janela) ou do proximo dia util,
   no maximo DAILY_LIMIT por dia util, descontando as tentativas ja
   feitas hoje e os espacamentos que ainda cabem na janela.
   Enviados, em envio e opt-out nunca sao tocados nem reenviados;
   pendente de e-mail ja enviado ou com opt-out sai da fila.
   Idempotente: sem atrasado, nada muda (rodar a cada tick e seguro
   e nao gera escrita). */
async function rescheduleOverdueOutreach(store,now=new Date()){
  let allRows;try{allRows=await store.all('company_outreach');}catch(err){return{rescheduled:0,overdue:0,removed:0,errors:1,error:String(err&&err.message||err)};}
  const diagnostics=outreachDiagnostics(allRows,now);
  const rows=allRows.filter(r=>r.campaign===CAMPAIGN);
  const today=spDateKey(now);
  const pending=rows.filter(isPendingRow);
  const overdue=pending.filter(r=>rowDateKey(r)&&rowDateKey(r)<today);
  if(!overdue.length)return{rescheduled:0,overdue:0,removed:0,diagnostics};
  const optedOutEmails=new Set(rows.filter(r=>r.status==='opted_out'||r.optedOutAt).map(r=>cleanEmail(r.email)));
  const sentEmails=new Set(rows.filter(r=>['sent','sending'].includes(r.status)).map(r=>cleanEmail(r.email)));
  const ordered=[...pending].sort((a,b)=>String(a.scheduledFor||a.scheduledDate).localeCompare(String(b.scheduledFor||b.scheduledDate))||((a.priority||0)-(b.priority||0))||String(a.company).localeCompare(String(b.company),'pt-BR'));
  const eligible=[];const seen=new Set();let removed=0,errors=0;
  for(const row of ordered){
    const email=cleanEmail(row.email);
    if(optedOutEmails.has(email)){
      if(row.status!=='opted_out'){try{await store.update('company_outreach',row.id,{status:'opted_out',sendingStartedAt:null,error:''});removed++;}catch(_){errors++;}}
      continue;
    }
    if(sentEmails.has(email)||seen.has(email)){
      try{await store.update('company_outreach',row.id,{status:'error',attempts:MAX_ATTEMPTS,sendingStartedAt:null,error:'Duplicado: este e-mail já recebeu a campanha; removido da fila sem reenviar.'});removed++;}catch(_){errors++;}
      continue;
    }
    seen.add(email);eligible.push(row);
  }
  const parts=spParts(now);
  const immediate=today===IMMEDIATE_FIRST_BATCH_DATE||today===QUEUE_START_DATE;
  const endHour=immediate?IMMEDIATE_SEND_END_HOUR:SEND_END_HOUR;
  const attemptsToday=rows.filter(r=>r.lastAttemptAt&&spDateKey(new Date(r.lastAttemptAt))===today).length;
  let capacityToday=0;
  if((immediate||isBusinessKey(today))&&parts.hour<endHour){
    capacityToday=Math.max(0,DAILY_LIMIT-attemptsToday);
    if(parts.hour>=SEND_HOUR){
      const remainingMs=((endHour-parts.hour)*3600-(parts.minute*60+parts.second))*1000;
      const slots=remainingMs>0?Math.floor((remainingMs-1)/SPACING_MS)+1:0;
      capacityToday=Math.min(capacityToday,slots);
    }
  }
  let date=capacityToday>0?today:nextBusinessKey(today);
  let capacity=capacityToday>0?capacityToday:DAILY_LIMIT;
  let rescheduled=0;const byDate={};
  for(const row of eligible){
    if(capacity<=0){date=nextBusinessKey(date);capacity=DAILY_LIMIT;}
    byDate[date]=(byDate[date]||0)+1;capacity--;
    const scheduledFor=scheduledIso(date);
    // queued com attempts>=MAX nunca sairia pela selecao de envio;
    // como queued = nao enviado, zera attempts ao reagendar.
    const resetAttempts=row.status==='queued'&&Number(row.attempts||0)>=MAX_ATTEMPTS;
    if(row.scheduledDate!==date||row.scheduledFor!==scheduledFor||resetAttempts){
      try{await store.update('company_outreach',row.id,{scheduledDate:date,scheduledFor,...(resetAttempts?{attempts:0,error:''}:{})});rescheduled++;}catch(_){errors++;}
    }
  }
  return{rescheduled,overdue:overdue.length,removed,errors,byDate,diagnostics};
}
async function ensureCompanyOutreachSeed(store,now=new Date()){
  const companies=normalizedSeed();
  let existing;try{existing=await store.all('company_outreach');}catch(err){return{inserted:0,skipped:0,rescheduled:0,overdue:0,removed:0,errors:1,error:String(err&&err.message||err),total:companies.length,dates:campaignDates(now),dailyLimit:DAILY_LIMIT};}
  const byEmail=new Map(existing.filter(r=>r.campaign===CAMPAIGN).map(r=>[cleanEmail(r.email),r]));
  const optedOut=new Set(existing.filter(r=>r.status==='opted_out'||r.optedOutAt).map(r=>cleanEmail(r.email)));
  const dates=campaignDates(now);let inserted=0,skipped=0,errors=0;
  for(let i=0;i<companies.length;i++){
    const c=companies[i];
    const {batch,scheduledDate}=scheduleForIndex(i,dates);
    const scheduledFor=scheduledIso(scheduledDate);
    if(byEmail.has(c.email)){skipped++;continue;}
    const row={id:`out_${hash(`${CAMPAIGN}:${c.email}`).slice(0,24)}`,campaign:CAMPAIGN,...c,batch,scheduledDate,scheduledFor,status:optedOut.has(c.email)?'opted_out':'queued',attempts:0,lastAttemptAt:null,sentAt:null,emailQueueId:null,error:'',createdAt:now.toISOString()};
    try{await store.insert('company_outreach',row);inserted++;byEmail.set(c.email,row);}
    catch(err){if(err&&(err.code==='ER_DUP_ENTRY'||/duplicate/i.test(String(err.message||''))))skipped++;else errors++;}
  }
  // Linhas existentes NAO sao reancoradas nas datas do seed (isso
  // desfazia qualquer reagendamento a cada tick); quem corrige data
  // vencida e o reagendamento automatico dos atrasados (v133).
  const reschedule=await rescheduleOverdueOutreach(store,now);
  return {inserted,skipped,rescheduled:reschedule.rescheduled,overdue:reschedule.overdue,removed:reschedule.removed,errors:errors+(reschedule.errors||0),diagnostics:reschedule.diagnostics,total:companies.length,dates,dailyLimit:DAILY_LIMIT};
}
function optOutToken(email,secret){return crypto.createHmac('sha256',String(secret)).update(`company-outreach-optout:${cleanEmail(email)}`).digest('base64url');}
function verifyOptOutToken(email,token,secret){
  const expected=Buffer.from(optOutToken(email,secret));const got=Buffer.from(clean(token,200));
  return expected.length===got.length&&crypto.timingSafeEqual(expected,got);
}
// Oito versoes completas (assunto + abertura + fechamento), escolhidas
// de forma estavel pelo e-mail da empresa. A ideia e soar como uma
// pessoa escrevendo, nao como o mesmo modelo disparado para todo mundo.
// v124 (Willian, 25/12): abrir com custo zero para a empresa, comeco
// de 2027 e saude mental do colaborador, sem trabalho extra para o RH;
// painel proprio, ate 2 dependentes a R$ 100 sem custo para a empresa
// e relatorio semanal do RH dito de forma direta.
// v125 (Willian, 25/12): deixar claro que a consulta normalmente custa
// R$ 160 e que R$ 60 e o valor social exclusivo do convenio da empresa;
// dependentes, ate 2, tambem em valor reduzido de R$ 100 por pessoa.
const OUTREACH_VARIANTS=[
  {
    subject:c=>`E se cuidar da equipe custasse zero para a ${c}?`,
    greeting:c=>`Oi, pessoal da ${c}. Tudo bem?`,
    opening:(city,hook)=>`${hook}Meu nome é Willian Augusto e eu cuido da PSI Social, uma clínica de psicologia online. Queria te fazer uma pergunta direta: qual a possibilidade de a empresa começar 2027 pensando na saúde mental do colaborador, sem custo para a empresa e sem criar trabalho extra para o RH?`,
    closing:'Se fizer sentido para vocês, eu explico rapidinho como começar. E se esse assunto for com outra pessoa aí, você me passa o contato dela?',
    signoff:'Abraço,',
  },
  {
    subject:c=>`Começar 2027 cuidando da equipe da ${c}`,
    greeting:c=>`Olá, equipe da ${c}.`,
    opening:(city,hook)=>`${hook}Sou o Willian, da PSI Social. A gente atende online e montou um convênio para empresas de ${city} começarem 2027 pensando na saúde mental dos colaboradores — inclusive com a opção de custo zero para a empresa e sem dar trabalho extra para o RH.`,
    closing:'Quer que eu te mostre como ficaria para a empresa de vocês? É uma conversa curta, sem compromisso.',
    signoff:'Obrigado pela atenção,',
  },
  {
    subject:()=>`Saúde mental da equipe, sem custo para a empresa`,
    greeting:c=>`Oi, tudo bem? Falo com alguém da ${c}?`,
    opening:(city,hook)=>`${hook}Meu nome é Willian Augusto, trabalho na administração da PSI Social, clínica de psicologia online. Estamos abrindo parceria com empresas de ${city} para começar 2027 pensando na saúde mental dos funcionários: atendimento psicológico para eles, sem trabalho extra para o RH e com possibilidade de custo zero para a empresa.`,
    closing:'Se tiver interesse, me responde por aqui que eu te passo os detalhes. Se não for com você, quem seria a melhor pessoa para eu procurar?',
    signoff:'Um abraço,',
  },
  {
    subject:c=>`Um benefício para a ${c} sem trabalho para o RH`,
    greeting:c=>`Bom dia, equipe da ${c}.`,
    opening:(city,hook)=>`${hook}Aqui é o Willian, da PSI Social. Nossa clínica atende só online e criamos uma opção para empresas de ${city} começarem 2027 cuidando da saúde mental da equipe, cada funcionário agendando no seu horário, com possibilidade de custo zero para a empresa — e o RH não ganha trabalho extra com isso.`,
    closing:'Topa uma conversa de uns 15 minutos para eu te explicar? Se preferir, também posso mandar tudo por e-mail.',
    signoff:'Desde já, obrigado,',
  },
  {
    subject:()=>`Consulta de psicologia para a sua equipe, sem burocracia`,
    greeting:c=>`Olá, pessoal da ${c}. Como vocês estão?`,
    opening:(city,hook)=>`${hook}Sou Willian Augusto, da PSI Social. Estamos conversando com empresas de ${city} sobre começar 2027 pensando na saúde mental do colaborador: convênio de atendimento psicológico online, pensado para não dar trabalho extra para o RH e com opção de custo zero para a empresa.`,
    closing:'Faz sentido a gente conversar sobre isso? Se esse e-mail não for o canal certo, você me indica o do RH ou do administrativo?',
    signoff:'Abraço,',
  },
  {
    subject:c=>`Para o RH da ${c}: convênio de psicologia online`,
    greeting:c=>`Oi, equipe da ${c}.`,
    opening:(city,hook)=>`${hook}Meu nome é Willian e eu falo pela PSI Social, clínica de psicologia online. Montei uma proposta bem direta para empresas de ${city} começarem 2027 cuidando da saúde mental dos funcionários, sem trabalho extra para o RH e com possibilidade de custo zero para a empresa.`,
    closing:'Se quiser, eu te mostro a apresentação e a gente vê juntos se combina com a realidade da empresa.',
    signoff:'Obrigado,',
  },
  {
    subject:()=>`Um benefício que a equipe realmente usa`,
    greeting:c=>`Olá, ${c}. Tudo certo por aí?`,
    opening:(city,hook)=>`${hook}Aqui é Willian Augusto, da PSI Social. A gente oferece atendimento psicológico online e está fechando parceria com empresas de ${city} para 2027. A ideia é simples: cuidar da saúde mental do colaborador sem criar trabalho extra para o RH — e pode ser com custo zero para a empresa.`,
    closing:'Posso te ligar um dia desses para explicar? São poucos minutos. Ou, se for melhor, continuamos por e-mail mesmo.',
    signoff:'Um abraço,',
  },
  {
    subject:c=>`Convênio de psicologia para a ${c} — como funciona`,
    greeting:c=>`Oi, pessoal da ${c}, tudo bem?`,
    opening:(city,hook)=>`${hook}Sou o Willian, da administração da PSI Social. Nossa clínica é online e estamos apresentando às empresas de ${city} um convênio simples para começar 2027 pensando na saúde mental da equipe, sem mensalidade, sem trabalho extra para o RH e com a possibilidade de custo zero para a empresa.`,
    closing:'Se a ideia agradar, a gente pode começar pequeno e ir ajustando. Me conta o que você achou?',
    signoff:'Obrigado pela atenção,',
  },
];
// Trechos do meio tambem variam (deslocados em relacao a versao), para
// empresas vizinhas nao receberem textos identicos.
const PANEL_LINES=[
  'Funciona assim: a empresa tem o seu próprio painel administrativo no nosso sistema, cadastra os funcionários por lá e cada um agenda sozinho pelo site, no horário que couber na rotina dele.',
  'Na prática é bem simples: vocês têm um painel próprio no nosso sistema para cadastrar os funcionários, e depois cada um agenda sozinho pelo site. O RH não precisa ficar marcando consulta de ninguém.',
  'O funcionamento é direto: a empresa cadastra os funcionários no painel dela dentro do nosso sistema e cada funcionário agenda pelo site, sem depender do RH para marcar horário.',
  'É bem tranquilo de operar: painel próprio para a empresa cadastrar a equipe e agendamento feito pelo próprio funcionário no site. Nada de planilha nem de ficar intermediando horário.',
];
const REPORT_LINES=[
  'Toda semana o RH recebe um relatório com a quantidade de uso das consultas e o valor do subsídio da empresa, quando houver. No plano de custo zero, o relatório vira só um acompanhamento de como a equipe está usando o benefício.',
  'O RH acompanha tudo por um relatório semanal: quantas consultas foram usadas e quanto a empresa subsidiou, se subsidiar. Escolhendo o custo zero, é só acompanhamento mesmo, sem cobrança para a empresa.',
  'Para o RH não ficar no escuro, quando houver utilização, chega um relatório semanal com o uso das consultas e o subsídio da empresa, quando houver. No custo zero, esse relatório serve apenas para acompanhar a adesão da equipe.',
  'E, quando houver utilização, o RH recebe um relatório semanal simples com a quantidade de consultas utilizadas e o valor subsidiado pela empresa, quando houver. Se a opção for custo zero, o relatório é só para acompanhar o uso.',
];
const PRICE_LINES=[
  'Só para você ter a referência: nossa consulta normalmente custa R$ 160. Para o colaborador da sua empresa, pelo convênio, ela sai por R$ 60 — é um valor social exclusivo para as empresas parceiras. E a empresa escolhe como dividir esses R$ 60:',
  'Um ponto importante: o valor normal da consulta é R$ 160. No convênio com a sua empresa, o colaborador tem acesso ao valor social exclusivo de R$ 60 por consulta. A divisão desses R$ 60 fica a critério da empresa:',
  'Para ficar claro o tamanho do benefício: fora do convênio, a consulta custa R$ 160. Para os colaboradores da sua empresa, o valor social exclusivo é de R$ 60, e vocês escolhem como dividir:',
  'Vale destacar: normalmente a consulta é R$ 160. Pelo convênio da sua empresa, ela sai por R$ 60 para o colaborador, em valor social exclusivo para empresas parceiras. Como dividir esses R$ 60, a empresa decide:',
];
const DEPENDENT_LINES=[
  'Um detalhe que a equipe costuma gostar: cada funcionário pode cadastrar até 2 dependentes, também em valor reduzido — R$ 100 por pessoa, pagos pelo funcionário, sem custo para a empresa.',
  'E tem mais: o funcionário pode incluir até 2 dependentes no benefício, com a consulta em valor reduzido de R$ 100 por pessoa, por conta dele — a empresa não custeia essa parte.',
  'Além disso, cada funcionário pode cadastrar até 2 beneficiários da família. Para eles, a consulta também sai em valor reduzido: R$ 100 por pessoa, pagos pelo funcionário, sem custo para a empresa.',
  'O funcionário ainda pode adicionar até 2 dependentes, com consulta em valor reduzido de R$ 100 por pessoa. Quem paga é o funcionário; a empresa não entra com nada nessa parte.',
];
function outreachVariant(row){
  const n=parseInt(hash(`${CAMPAIGN}:${cleanEmail(row.email)}`).slice(0,8),16);
  return n%OUTREACH_VARIANTS.length;
}
function presentationToken(email,exp,secret){return crypto.createHmac('sha256',String(secret)).update(`company-presentation:${cleanEmail(email)}:${exp}`).digest('base64url');}
function verifyPresentationToken(email,exp,token,secret){
  if(!Number.isFinite(Number(exp))||Number(exp)<Date.now())return false;
  const expected=Buffer.from(presentationToken(email,exp,secret));const got=Buffer.from(clean(token,200));
  return expected.length===got.length&&crypto.timingSafeEqual(expected,got);
}
function outreachMessage(row,appUrl,secret){
  // v129: link simples e estavel, o mesmo das DMs. Link assinado
  // quebrou a abertura do PDF para quem ja tinha recebido a URL antiga.
  const presentationUrl=`${appUrl}/apresentacao-parceria-empresas.pdf`;
  const optOutUrl=`${appUrl}/api/company-outreach/opt-out?email=${encodeURIComponent(row.email)}&token=${encodeURIComponent(optOutToken(row.email,secret))}`;
  const variantIndex=outreachVariant(row);
  const v=OUTREACH_VARIANTS[variantIndex];
  const hook=row.hook?`${row.hook} `:'';
  const lines=[
    v.greeting(row.company),
    v.opening(row.city || 'Belo Horizonte e região',hook),
    PANEL_LINES[variantIndex%PANEL_LINES.length],
    PRICE_LINES[variantIndex%PRICE_LINES.length],
    '• custo zero para a empresa: o funcionário paga os R$ 60;',
    '• metade para cada um: R$ 30 do funcionário e R$ 30 de subsídio da empresa;',
    '• ou a empresa subsidia os R$ 60 e o funcionário não paga nada.',
    'Cada funcionário pode fazer 1 consulta por semana, até 4 por mês. Dá para começar com pouca gente, como um teste, e ampliar depois se funcionar bem.',
    DEPENDENT_LINES[(variantIndex+1)%DEPENDENT_LINES.length],
    REPORT_LINES[(variantIndex+2)%REPORT_LINES.length],
    'Quem atende é a Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168. As sessões são online, duram 50 minutos e acontecem em dias úteis, das 8h às 19h.',
    `Separei uma apresentação curtinha para você ver com calma: ${presentationUrl}`,
    v.closing,
    v.signoff,
    'Willian Augusto · Administração · PSI Social',
    `administrativo@psisocialonline.com.br · WhatsApp +55 31 98396-9223 · ${appUrl.replace(/^https?:\/\//,'')}`,
    `Se não quiser receber novas mensagens da PSI Social, cancele aqui: ${optOutUrl}`,
  ];
  return {subject:v.subject(row.company),lines,presentationUrl,optOutUrl,variant:variantIndex+1};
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
module.exports={verifyPresentationToken,presentationToken,CAMPAIGN,DAILY_LIMIT,BATCH_DAYS,SEND_HOUR,SEND_END_HOUR,IMMEDIATE_FIRST_BATCH_DATE,IMMEDIATE_SEND_END_HOUR,SPACING_MS,STALE_SENDING_MS,SEND_TIMEOUT_MS,MAX_ATTEMPTS,isStaleSending,withTimeout,isSendWindow,normalizedSeed,ensureCompanyOutreachSeed,rescheduleOverdueOutreach,outreachDiagnostics,diagnosticsLog,isPendingRow,campaignDates,nextBusinessKey,scheduledIso,spParts,spDateKey,isBusinessKey,scheduleForIndex,optOutToken,verifyOptOutToken,outreachMessage,outreachVariant,summary,cleanEmail,isEmail};
