'use strict';
/* Pacote quinzenal (2 consultas / R$ 200) com Mercado Pago simulado.
   Sem dinheiro real. Uso: node tests/pacote-quinzenal.test.js */
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {spawn}=require('child_process');
const root=path.join(__dirname,'..');
const assert=(c,m)=>{if(!c)throw new Error(m);console.log('ok -',m);};
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return `scrypt:${s}:${crypto.scryptSync(p,s,64).toString('hex')}`;};
const now=new Date(), iso=d=>d.toISOString();
// Próximo dia útil a pelo menos 10 dias, 14h de Brasília (17h UTC).
function slotIn(days){const d=new Date(Date.now()+days*864e5);d.setUTCHours(17,0,0,0);while([0,5,6].includes(d.getUTCDay()))d.setUTCDate(d.getUTCDate()+1);return d;}
const first=slotIn(10), second=new Date(first.getTime()+15*864e5+3*3600e3); // 2ª em horário diferente (17h Brasília)
const mpPayments={}; let prefSeq=0, refundSeq=0;
const stub=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://x');const send=(c,o)=>{res.writeHead(c,{'content-type':'application/json'});res.end(JSON.stringify(o));};
 let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
  let body={};try{body=JSON.parse(raw||'{}')}catch{}
  if(u.pathname==='/checkout/preferences'&&req.method==='POST'){
    prefSeq++;const id=9300+prefSeq;
    mpPayments[String(id)]={id,status:'approved',external_reference:body.external_reference,transaction_amount:(body.items||[]).reduce((s,i)=>s+(i.unit_price||0)*(i.quantity||1),0),currency_id:'BRL',payment_type_id:'bank_transfer',date_approved:iso(new Date())};
    return send(201,{id:'pref'+prefSeq,init_point:`http://mp.stub/checkout/${prefSeq}`,sandbox_init_point:`http://mp.stub/checkout/${prefSeq}`});
  }
  if(u.pathname==='/v1/payments/search'){const ref=u.searchParams.get('external_reference');return send(200,{results:Object.values(mpPayments).filter(p=>p.external_reference===ref)});}
  let m=u.pathname.match(/^\/v1\/payments\/(\d+)\/refunds(?:\/(\d+))?$/);
  if(m&&req.method==='POST'){refundSeq++;return send(201,{id:8800+refundSeq,status:'approved',amount:body.amount});}
  if(m&&req.method==='GET'){return send(200,{id:Number(m[2]||8801),status:'approved',amount:100});}
  m=u.pathname.match(/^\/v1\/payments\/(\d+)$/);
  if(m){const p=mpPayments[m[1]];return p?send(200,p):send(404,{message:'not found'});}
  return send(404,{});
 });
});
async function main(){
 await new Promise(r=>stub.listen(0,'127.0.0.1',r));const stubPort=stub.address().port;
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'psi-pkg-'));
 for(const f of ['server.js','package.json'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
 for(const d of ['lib','public','private'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
 fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir');
 fs.mkdirSync(path.join(tmp,'data'));
 const user=(id,email,role)=>({id,name:'Teste '+id,email,phone:'31999999999',role,roles:[role],status:'active',passwordHash:hash('SenhaTeste123'),mustChangePassword:false,createdAt:iso(now)});
 const expiredSlot=slotIn(20);
 const data={users:[user('admin1','admin@teste.local','administrador_geral'),user('cli1','cli@teste.local','cliente'),{...user('psy1','psy@teste.local','psicologo'),crp:'04/87168',specialties:['Terapia','Ansiedade','Depressão','Infantil'],availability:{days:[1,2,3,4,5],hours:[8,9,10,11,14,15,16,17,18]},bookable:true}],
 appointments:[
  // ocupa o horário escolhido da segunda consulta conflitante (first+1d -> +16d, 17h)
  {id:'blocker',clientId:'outro',clientName:'Outro',psychologistId:'psy1',service:'Terapia',slot:iso(new Date(first.getTime()+16*864e5+3*3600e3)),status:'confirmed',price:100,paidAmount:100,remainingDue:0,createdAt:iso(now)},
  // ocupa o MESMO horário da 1ª na data da 2ª: não pode impedir o pacote (v132)
  {id:'blockerSameTime',clientId:'outro',clientName:'Outro',psychologistId:'psy1',service:'Terapia',slot:iso(new Date(first.getTime()+15*864e5)),status:'confirmed',price:100,paidAmount:100,remainingDue:0,createdAt:iso(now)},
  // pacote não pago já expirado: deve sumir inteiro na expiração
  {id:'exp1',clientId:'cli1',clientName:'Teste cli1',psychologistId:'psy1',service:'Terapia',slot:iso(expiredSlot),status:'held',price:100,paidAmount:0,remainingDue:100,packageId:'pkgExp',packageType:'quinzenal-2',packageIndex:1,packageOccurrences:2,packagePrice:200,holdExpiresAt:iso(new Date(Date.now()-60e3)),createdAt:iso(now)},
  {id:'exp2',clientId:'cli1',clientName:'Teste cli1',psychologistId:'psy1',service:'Terapia',slot:iso(new Date(expiredSlot.getTime()+15*864e5)),status:'held',price:100,paidAmount:0,remainingDue:100,packageId:'pkgExp',packageType:'quinzenal-2',packageIndex:2,packageOccurrences:2,packagePrice:200,holdExpiresAt:iso(new Date(Date.now()-60e3)),createdAt:iso(now)}],
 payments:[{id:'payExp',userId:'cli1',appointmentId:'exp1',appointmentIds:['exp1','exp2'],packageId:'pkgExp',type:'biweekly_package',amount:200,status:'pending',createdAt:iso(now)}]};
 fs.writeFileSync(path.join(tmp,'data','local.json'),JSON.stringify(data));
 const port=19000+Math.floor(Math.random()*1000);
 const env={...process.env,PORT:String(port),NODE_ENV:'development',APP_URL:`http://127.0.0.1:${port}`,MERCADO_PAGO_ACCESS_TOKEN:'TEST-stub',MERCADO_PAGO_API_BASE:`http://127.0.0.1:${stubPort}`,MAIL_TEST_TRANSPORT:'json',REMINDERS_ENABLED:'false',SESSION_SECRET:'test-secret'};
 delete env.DB_HOST;delete env.DB_USER;delete env.DB_NAME;delete env.MERCADO_PAGO_WEBHOOK_SECRET;
 const child=spawn(process.execPath,['server.js'],{cwd:tmp,env,stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`;
 const req=async(method,p,body,cookie)=>{const r=await fetch(base+p,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j={};try{j=JSON.parse(t)}catch{}return{status:r.status,j,cookie:r.headers.get('set-cookie')};};
 try{
  for(let i=0;i<50;i++){try{const r=await req('GET','/api/health');if(r.status===200)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  const db=()=>JSON.parse(fs.readFileSync(path.join(tmp,'data','local.json'),'utf8'));
  const guest={service:'Terapia',psychologistId:'psy1',name:'Visitante Teste',email:'visitante@teste.local',phone:'31999999999',termsAccepted:true,bookingPackage:'quinzenal-2'};
  // segunda data ocupada: nada é criado
  const conflictSlot=new Date(first.getTime()+864e5);
  const qConflict=await req('POST','/api/public/booking/quote',{...guest,slot:iso(conflictSlot),secondSlot:iso(new Date(conflictSlot.getTime()+15*864e5+3*3600e3))});
  assert(qConflict.status===409,'horário escolhido da segunda consulta ocupado recusa a cotação');
  const qNoSecond=await req('POST','/api/public/booking/quote',{...guest,slot:iso(first)});
  assert(qNoSecond.status===400,'pacote sem horário da segunda consulta é recusado');
  const qWrongDay=await req('POST','/api/public/booking/quote',{...guest,slot:iso(first),secondSlot:iso(new Date(first.getTime()+14*864e5))});
  assert(qWrongDay.status===400,'segunda consulta fora dos 15 dias exatos é recusada');
  let d=db();assert(!d.appointments.some(a=>a.packageId&&a.packageId!=='pkgExp'),'conflito não cria consulta do pacote');
  // cotação válida: duas datas, R$ 200
  const quote=await req('POST','/api/public/booking/quote',{...guest,slot:iso(first),secondSlot:iso(second)});
  assert(quote.status===200&&quote.j.summary.kind==='biweekly_package'&&quote.j.summary.amount===200&&quote.j.summary.appointments.length===2,'cotação do pacote: 2 datas e R$ 200');
  assert(quote.j.summary.appointments[1].slot===iso(second),'segunda consulta 15 dias depois, em horário diferente escolhido (mesmo horário ocupado não impede)');
  // checkout visitante + clique repetido reaproveita
  const co1=await req('POST','/api/public/booking/checkout',{...guest,slot:iso(first),secondSlot:iso(second)});
  assert(co1.status===201&&co1.j.initPoint&&co1.j.appointments.length===2,'checkout visitante cria pacote e abre MP');
  const co2=await req('POST','/api/public/booking/checkout',{...guest,slot:iso(first),secondSlot:iso(second)});
  d=db();const pkgAppts=d.appointments.filter(a=>a.packageId&&a.packageId!=='pkgExp');
  assert(pkgAppts.length===2,'clique repetido não duplica consultas do pacote');
  const pkgPay=d.payments.find(p=>p.type==='biweekly_package'&&p.packageId!=='pkgExp');
  assert(pkgPay&&pkgPay.amount===200&&pkgPay.appointmentIds.length===2,'um pagamento único de R$ 200 para as duas');
  // webhook aprovado confirma as duas; duplicado não dobra
  const mpId=Object.keys(mpPayments).find(k=>mpPayments[k].external_reference===pkgPay.id);
  await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:mpId}});
  await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:mpId}});
  d=db();const confirmed=d.appointments.filter(a=>a.packageId===pkgAppts[0].packageId).sort((a,b)=>a.packageIndex-b.packageIndex);
  assert(confirmed.every(a=>a.status==='confirmed'&&a.paidAmount===100&&a.remainingDue===0),'webhook confirma as duas, R$ 100 pagos em cada, sem dobrar');
  // remarcar a primeira não move a segunda
  const login=await req('POST','/api/auth/login',{email:'visitante@teste.local',password:'qualquer1'});
  // visitante não tem senha: usa admin para remarcar/cancelar pela clínica? Não: refund precisa escala do cliente.
  // Cria senha via fluxo não é necessário: admin remarca e o teste confere a irmã intacta.
  const alogin=await req('POST','/api/auth/login',{email:'admin@teste.local',password:'SenhaTeste123'});
  assert(alogin.status===200,'login admin');
  const moved=new Date(first.getTime()+7*864e5);
  const rs=await req('POST',`/api/appointments/${confirmed[0].id}/reschedule`,{slot:iso(moved)},alogin.cookie);
  d=db();const afterRs=d.appointments.filter(a=>a.packageId===confirmed[0].packageId).sort((a,b)=>a.packageIndex-b.packageIndex);
  assert(rs.status===200&&afterRs[0].slot===iso(moved)&&afterRs[1].slot===iso(second),'remarcar uma consulta confirmada não move a outra');
  // cancelar a segunda (pela clínica = integral de R$ 100) mantém a primeira
  const cancel=await req('POST',`/api/appointments/${confirmed[1].id}/cancel`,{},alogin.cookie);
  d=db();const afterCancel=d.appointments.filter(a=>a.packageId===confirmed[0].packageId).sort((a,b)=>a.packageIndex-b.packageIndex);
  assert(cancel.status===200&&cancel.j.refund===100&&afterCancel[1].status==='cancelled'&&afterCancel[0].status==='confirmed','cancelar uma gera R$ 100 e mantém a outra confirmada');
  // reembolso admin da segunda encontra o pagamento único
  const rf=await req('POST',`/api/admin/appointments/${confirmed[1].id}/refund`,{confirm:true,mode:'mercadopago',amount:100,idempotencyKey:'pkg-rf-1'},alogin.cookie);
  d=db();const payAfter=d.payments.find(p=>p.id===pkgPay.id);
  assert([200,202].includes(rf.status)&&round(payAfter.refundedAmount)===100,'reembolso da segunda consulta usa o pagamento único de R$ 200');
  function round(v){return Math.round((Number(v)||0)*100)/100;}
  // cliente logado compra pacote e cancela ainda não pago: some inteiro
  const clogin=await req('POST','/api/auth/login',{email:'cli@teste.local',password:'SenhaTeste123'});
  assert(clogin.status===200,'login cliente');
  const loggedFirst=slotIn(12);
  const loggedSecond=new Date(loggedFirst.getTime()+15*864e5-3*3600e3); // 11h Brasília
  const booked=await req('POST','/api/appointments',{service:'Terapia',slot:iso(loggedFirst),secondSlot:iso(loggedSecond),psychologistId:'psy1',bookingPackage:'quinzenal-2'},clogin.cookie);
  assert(booked.j.appointments[1].slot===iso(loggedSecond),'cliente logado: segunda consulta no horário escolhido');
  assert(booked.status===201&&booked.j.appointments.length===2&&booked.j.payment.amount===200,'cliente logado compra pacote de R$ 200');
  const cancelHeld=await req('POST',`/api/appointments/${booked.j.appointments[0].id}/cancel`,{},clogin.cookie);
  d=db();const heldPkg=d.appointments.filter(a=>a.packageId===booked.j.appointments[0].packageId);
  assert(cancelHeld.status===200&&heldPkg.every(a=>a.status==='cancelled')&&d.payments.find(p=>p.id===booked.j.payment.id).status==='cancelled','cancelar pacote não pago cancela as duas reservas e o pagamento');
  // expiração do pacote semeado (dispara via novo agendamento)
  const expFirst=slotIn(13);await req('POST','/api/appointments',{service:'Terapia',slot:iso(expFirst),secondSlot:iso(new Date(expFirst.getTime()+15*864e5)),psychologistId:'psy1',bookingPackage:'quinzenal-2'},clogin.cookie);
  d=db();
  assert(!d.appointments.some(a=>a.packageId==='pkgExp')&&!d.payments.some(p=>p.id==='payExp'),'expirar pacote não pago remove as duas reservas e o pagamento');
  console.log('TODOS OS TESTES DO PACOTE PASSARAM');
 }catch(e){console.error(logs.slice(-4000));throw e;}
 finally{child.kill('SIGTERM');stub.close();}
}
main().catch(e=>{console.error(e);process.exit(1);});
