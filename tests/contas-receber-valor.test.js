'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {spawn}=require('child_process'); const root=path.join(__dirname,'..');
const assert=(c,m)=>{if(!c)throw new Error(m);console.log('ok -',m);};
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return `scrypt:${s}:${crypto.scryptSync(p,s,64).toString('hex')}`;};
const now=new Date().toISOString(), slot=new Date(Date.now()+864e5).toISOString();
async function main(){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'psi-rec-'));
 for(const f of ['server.js','package.json'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
 for(const d of ['lib','public','private'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
 fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir'); fs.mkdirSync(path.join(tmp,'data'));
 const user=(id,role)=>({id,name:id,email:id+'@teste.local',phone:'31999999999',role,roles:[role],status:'active',passwordHash:hash('SenhaTeste123'),createdAt:now});
 const data={users:[user('admin1','administrador_geral'),user('cli1','cliente'),{...user('psy1','psicologo'),crp:'04/87168',specialties:['Terapia'],bookable:true}],
 appointments:[
  {id:'a1',manual:true,clientId:'cli1',clientName:'Paciente',psychologistId:'psy1',service:'Terapia',slot,status:'confirmed',price:160,paidAmount:0,remainingDue:160,paymentStatus:'pending',createdAt:now},
  {id:'a2',manual:true,clientId:'cli1',clientName:'Paciente',psychologistId:'psy1',service:'Terapia',slot,status:'confirmed',price:160,paidAmount:80,remainingDue:80,paymentStatus:'partially_paid',createdAt:now}],
 payments:[{id:'p1',userId:'cli1',appointmentId:'a1',amount:160,status:'pending',manual:true,createdAt:now},{id:'p2a',userId:'cli1',appointmentId:'a2',amount:80,status:'paid',paidAt:now,source:'manual_marked_paid',createdAt:now},{id:'p2',userId:'cli1',appointmentId:'a2',amount:80,status:'pending',manual:true,createdAt:now}],
 finance_entries:[
  {id:'f1',type:'revenue',appointmentId:'a1',clientId:'cli1',description:'Consulta Terapia · Paciente',category:'Consultas',amount:160,date:slot.slice(0,10),dueDate:slot.slice(0,10),status:'pending',source:'appointment_receivable',createdAt:now},
  {id:'f2',type:'revenue',appointmentId:'a2',clientId:'cli1',description:'Consulta Terapia · Paciente',category:'Consultas',amount:80,date:slot.slice(0,10),dueDate:slot.slice(0,10),status:'pending',source:'appointment_receivable',createdAt:now}]};
 fs.writeFileSync(path.join(tmp,'data','local.json'),JSON.stringify(data));
 const port=19000+Math.floor(Math.random()*500), env={...process.env,PORT:String(port),NODE_ENV:'development',APP_URL:`http://127.0.0.1:${port}`,MAIL_TEST_TRANSPORT:'json',REMINDERS_ENABLED:'false',SESSION_SECRET:'test'}; delete env.DB_HOST;delete env.DB_USER;delete env.DB_NAME;
 const child=spawn(process.execPath,['server.js'],{cwd:tmp,env,stdio:['ignore','pipe','pipe']}); let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`, req=async(m,p,b,c)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(c?{cookie:c}:{})},body:b?JSON.stringify(b):undefined});return{status:r.status,j:await r.json().catch(()=>({})),cookie:r.headers.get('set-cookie')};};
 try{
  for(let i=0;i<50;i++){try{if((await req('GET','/api/health')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  const login=await req('POST','/api/auth/login',{email:'admin1@teste.local',password:'SenhaTeste123'});assert(login.status===200,'login admin');
  // corrigir 160 -> 100 e baixar no mesmo clique
  const out=await req('PATCH','/api/admin/finance-entries/f1',{amount:100,status:'paid'},login.cookie);
  assert(out.status===200,JSON.stringify(out.j));
  let d=JSON.parse(fs.readFileSync(path.join(tmp,'data','local.json'),'utf8'));
  let a=d.appointments.find(x=>x.id==='a1'), f=d.finance_entries.find(x=>x.id==='f1');
  assert(a.price===100&&a.paidAmount===100&&a.remainingDue===0&&a.paymentStatus==='paid','consulta sincronizada e quitada sem resíduo');
  assert(f.amount===100&&f.status==='paid','conta baixada pelo valor corrigido');
  assert(d.payments.filter(p=>p.appointmentId==='a1'&&p.status==='paid').length===1&&d.payments.find(p=>p.appointmentId==='a1'&&p.status==='paid').amount===100,'um único pagamento de 100, sem duplicar');
  assert(!d.finance_entries.some(e=>e.appointmentId==='a1'&&e.status==='pending'),'sem nova conta residual');
  assert((d.audit_log||[]).some(x=>x.action==='finance_entry_updated'&&String(x.detail).includes('appointmentPrice:160->100')),'auditoria com preço antigo->novo');
  // corrigir saldo para cima: já pago 80, saldo correto 70 => preço 150, só corrigir
  const out2=await req('PATCH','/api/admin/finance-entries/f2',{amount:70},login.cookie);
  assert(out2.status===200,JSON.stringify(out2.j));
  d=JSON.parse(fs.readFileSync(path.join(tmp,'data','local.json'),'utf8')); a=d.appointments.find(x=>x.id==='a2');
  assert(a.price===150&&a.paidAmount===80&&a.remainingDue===70,'correção com parcial: preço=já pago+saldo');
  assert(d.payments.some(p=>p.appointmentId==='a2'&&p.status==='pending'&&p.amount===70),'pagamento pendente sincronizado');
  console.log('PASS contas-receber-valor');
 }catch(e){console.error(logs);throw e;}finally{child.kill();}
}
main();
