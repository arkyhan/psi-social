'use strict';
/* Testes integrados com Mercado Pago simulado (stub local). Sem dinheiro real.
   Uso: node tests/payment-criticos.test.js */
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {spawn}=require('child_process');
const root=path.join(__dirname,'..');
const assert=(c,m)=>{if(!c)throw new Error(m);console.log('ok -',m);};
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return `scrypt:${s}:${crypto.scryptSync(p,s,64).toString('hex')}`;};
const now=new Date(), iso=d=>d.toISOString(), future=new Date(Date.now()+7*864e5);
let refundPosts=0, refundStatus='pending';
const mpPayments={
 '9001':{id:9001,status:'approved',external_reference:'pay1',transaction_amount:100,currency_id:'BRL',payment_type_id:'bank_transfer',date_approved:iso(now)},
 '9002':{id:9002,status:'approved',external_reference:'pay2',transaction_amount:160,currency_id:'BRL',payment_type_id:'bank_transfer',date_approved:iso(now)},
 '9003':{id:9003,status:'approved',external_reference:'payCancel',transaction_amount:100,currency_id:'BRL',payment_type_id:'bank_transfer',date_approved:iso(now)},
 '9101':{id:9101,status:'approved',external_reference:'company_invoice:cinv1',transaction_amount:60,currency_id:'BRL',payment_type_id:'ticket',payment_method_id:'bolbradesco',date_approved:iso(now)},
 '9102':{id:9102,status:'approved',external_reference:'company_invoice:cinv1',transaction_amount:60,currency_id:'BRL',payment_type_id:'bank_transfer',payment_method_id:'pix',date_approved:iso(now)},
 '9201':{id:9201,status:'approved',external_reference:'payRefund',transaction_amount:100,currency_id:'BRL',payment_type_id:'bank_transfer',date_approved:iso(now)},
};
const stub=http.createServer((req,res)=>{
 const u=new URL(req.url,'http://x');const send=(c,o)=>{res.writeHead(c,{'content-type':'application/json'});res.end(JSON.stringify(o));};
 if(u.pathname==='/v1/payments/search'){const ref=u.searchParams.get('external_reference');return send(200,{results:Object.values(mpPayments).filter(p=>p.external_reference===ref)});}
 let m=u.pathname.match(/^\/v1\/payments\/(\d+)\/refunds(?:\/(\d+))?$/);
 if(m&&req.method==='POST'){refundPosts++;return send(201,{id:777,status:refundStatus,amount:100});}
 if(m&&req.method==='GET'){return send(200,{id:777,status:refundStatus,amount:100});}
 m=u.pathname.match(/^\/v1\/payments\/(\d+)$/);
 if(m){if(m[1]==='9999')return send(500,{message:'stub down'});const p=mpPayments[m[1]];return p?send(200,p):send(404,{message:'not found'});}
 return send(404,{});
});
async function main(){
 await new Promise(r=>stub.listen(0,'127.0.0.1',r));const stubPort=stub.address().port;
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'psi-test-'));
 for(const f of ['server.js','package.json'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
 for(const d of ['lib','public','private'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
 fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir');
 fs.mkdirSync(path.join(tmp,'data'));
 const user=(id,email,role)=>({id,name:'Teste '+id,email,phone:'31999999999',role,roles:[role],status:'active',passwordHash:hash('SenhaTeste123'),mustChangePassword:false,createdAt:iso(now)});
 const appt=(id,extra={})=>({id,clientId:'cli1',clientName:'Teste cli1',psychologistId:'psy1',psychologistName:'Bruna Rafaela Vieira Rocha',psychologistCrp:'CRP 04/87168',service:'Terapia',slot:iso(future),status:'held',price:100,paidAmount:0,remainingDue:100,createdAt:iso(now),holdExpiresAt:iso(new Date(Date.now()+10*60e3)),...extra});
 const data={users:[user('admin1','admin@teste.local','administrador_geral'),user('cli1','cli@teste.local','cliente'),{...user('psy1','psy@teste.local','psicologo'),crp:'04/87168',specialties:['Terapia'],availability:{days:[1,2,3,4,5],hours:[8,9,10,11,14,15,16,17,18]},bookable:true}],
 appointments:[appt('appt1'),appt('appt2',{price:160,paidAmount:80,remainingDue:80,status:'confirmed'}),appt('apptCancel'),appt('apptRefund',{status:'cancelled',paidAmount:100,remainingDue:0,refundAmount:100,refundExecutedAmount:0,refundHistory:[]}),appt('apptPlan',{status:'confirmed',paymentMethod:'credit',userPlanId:'plan1',price:0,paidAmount:0,remainingDue:0})],
 payments:[
  {id:'pay1',userId:'cli1',appointmentId:'appt1',amount:100,status:'pending',checkoutCreatedAt:iso(now),createdAt:iso(now)},
  {id:'pay2',userId:'cli1',appointmentId:'appt2',amount:80,originalAmount:160,status:'paid',paidAt:iso(now),source:'manual_marked_paid',manual:true,convertedFromPending:true,createdAt:iso(now)},
  {id:'payCancel',userId:'cli1',appointmentId:'apptCancel',amount:100,status:'pending',checkoutCreatedAt:iso(now),createdAt:iso(now)},
  {id:'payRefund',userId:'cli1',appointmentId:'apptRefund',amount:100,status:'paid',paidAt:iso(now),source:'mercadopago-webhook',mpPaymentId:'9201',createdAt:iso(now)}],
 user_plans:[{id:'plan1',userId:'cli1',planId:'essencial',planName:'Essencial',status:'active',creditsTotal:4,creditsRemaining:2,price:610,activatedAt:iso(now),expiresAt:iso(new Date(Date.now()+60*864e5)),createdAt:iso(now)}],
 companies:[{id:'comp1',name:'Empresa Teste',hrEmail:'rh@teste.local',status:'active',createdAt:iso(now)}],
 company_invoices:[{id:'cinv1',companyId:'comp1',periodStart:'2026-12-21',periodEnd:'2026-12-27',amount:60,totalSessions:1,rows:[],appointmentIds:[],status:'pending',dueDate:'2027-01-04',createdAt:iso(now)}],
 finance_entries:[{id:'fin1',type:'revenue',companyId:'comp1',companyInvoiceId:'cinv1',amount:60,status:'pending',createdAt:iso(now)}]};
 data.company_invoices[0].financeEntryId='fin1';
 fs.writeFileSync(path.join(tmp,'data','local.json'),JSON.stringify(data));
 const port=18000+Math.floor(Math.random()*1000);
 const env={...process.env,PORT:String(port),NODE_ENV:'development',APP_URL:`http://127.0.0.1:${port}`,MERCADO_PAGO_ACCESS_TOKEN:'TEST-stub',MERCADO_PAGO_API_BASE:`http://127.0.0.1:${stubPort}`,MAIL_TEST_TRANSPORT:'json',REMINDERS_ENABLED:'false',SESSION_SECRET:'test-secret'};
 delete env.DB_HOST;delete env.DB_USER;delete env.DB_NAME;delete env.MERCADO_PAGO_WEBHOOK_SECRET;
 const child=spawn(process.execPath,['server.js'],{cwd:tmp,env,stdio:['ignore','pipe','pipe']});
 let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`;
 const req=async(method,p,body,cookie)=>{const r=await fetch(base+p,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:body?JSON.stringify(body):undefined});const t=await r.text();let j={};try{j=JSON.parse(t)}catch{}return{status:r.status,j,cookie:r.headers.get('set-cookie')};};
 try{
  for(let i=0;i<50;i++){try{const r=await req('GET','/api/health');if(r.status===200)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  const db=()=>JSON.parse(fs.readFileSync(path.join(tmp,'data','local.json'),'utf8'));
  // webhook duplicado em paralelo
  await Promise.all([req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9001'}}),req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9001'}})]);
  let d=db();assert(d.appointments.find(a=>a.id==='appt1').paidAmount===100,'webhook duplicado não dobra paidAmount');
  assert(d.payments.find(p=>p.id==='pay1').confirmationState==='completed','confirmação completa marcada');
  // manual parcial + MP integral
  await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9002'}});d=db();
  assert(d.appointments.find(a=>a.id==='appt2').paidAmount===80,'manual parcial + MP integral não aplica de novo');
  assert(d.payments.find(p=>p.id==='pay2').needsRefundReview===true,'duplicidade manual+MP sinalizada');
  // webhook falha transitória
  const fail=await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9999'}});assert(fail.status===502,'webhook com MP fora responde 502 para retry');
  // login cliente e cancelar reconciliando
  const login=await req('POST','/api/auth/login',{email:'cli@teste.local',password:'SenhaTeste123'});assert(login.status===200,'login cliente');
  const cancel=await req('POST','/api/appointments/apptCancel/cancel',{},login.cookie);d=db();
  assert(cancel.status===200&&d.appointments.find(a=>a.id==='apptCancel').refundAmount===100,'cancelar reconcilia Pix aprovado e gera reembolso');
  // empresa boleto+pix duplicado
  await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9101'}});
  await req('POST','/api/mercado-pago/webhook',{type:'payment',data:{id:'9102'}});d=db();
  const inv=d.company_invoices[0];assert(inv.status==='paid'&&inv.needsRefundReview===true&&(inv.mpDuplicateIds||[]).includes('9102'),'boleto+Pix duplicado alerta');
  // admin: refund pendente
  const alogin=await req('POST','/api/auth/login',{email:'admin@teste.local',password:'SenhaTeste123'});assert(alogin.status===200,'login admin');
  const r1=await req('POST','/api/admin/appointments/apptRefund/refund',{confirm:true,mode:'mercadopago',amount:100,idempotencyKey:'k1'},alogin.cookie);
  assert(r1.status===202&&refundPosts===1,'refund intermediário 202');
  const r2=await req('POST','/api/admin/appointments/apptRefund/refund',{confirm:true,mode:'manual',amount:100,manualReference:'x',idempotencyKey:'k2'},alogin.cookie);
  assert(r2.status===409&&refundPosts===1,'retry/manual bloqueado com refund pendente');
  refundStatus='approved';
  const r3=await req('POST','/api/admin/appointments/apptRefund/refund',{confirm:true,mode:'mercadopago',amount:100,idempotencyKey:'k3'},alogin.cookie);d=db();
  assert(refundPosts===1&&d.appointments.find(a=>a.id==='apptRefund').refundExecutedAmount===100,'refund pendente reconcilia sem novo POST');
  // plano: crédito usado, teto proporcional e cancela futura
  const pc=await req('POST','/api/admin/user-plans/plan1/cancel',{confirm:true,refundAmount:610},alogin.cookie);assert(pc.status===422,'plano com crédito usado não reembolsa integral');
  const pc2=await req('POST','/api/admin/user-plans/plan1/cancel',{confirm:true,refundAmount:457.5},alogin.cookie);d=db();
  assert(pc2.status===200&&d.appointments.find(a=>a.id==='apptPlan').status==='cancelled','cancelar plano cancela consulta futura com crédito');
  console.log('TODOS OS TESTES PASSARAM');
 }catch(e){console.error(logs.slice(-4000));throw e;}
 finally{child.kill('SIGTERM');stub.close();}
}
main().catch(e=>{console.error(e);process.exit(1);});
