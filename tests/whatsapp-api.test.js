'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),http=require('http');
const {spawn}=require('child_process'); const root=path.join(__dirname,'..');
const assert=(c,m)=>{if(!c)throw new Error(m);console.log('ok -',m);};
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return `scrypt:${s}:${crypto.scryptSync(p,s,64).toString('hex')}`;};
async function main(){
 const sent=[];
 const stub=http.createServer((req,res)=>{let b='';req.on('data',d=>b+=d);req.on('end',()=>{sent.push(JSON.parse(b||'{}'));res.setHeader('content-type','application/json');res.end(JSON.stringify({messages:[{id:'wamid.out'+sent.length}]}));});});
 await new Promise(r=>stub.listen(0,'127.0.0.1',r));
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'psi-wa-'));
 for(const f of ['server.js','package.json'])fs.copyFileSync(path.join(root,f),path.join(tmp,f));
 for(const d of ['lib','public','private'])fs.cpSync(path.join(root,d),path.join(tmp,d),{recursive:true});
 fs.symlinkSync(path.join(root,'node_modules'),path.join(tmp,'node_modules'),'dir'); fs.mkdirSync(path.join(tmp,'data'));
 const now=new Date().toISOString();
 fs.writeFileSync(path.join(tmp,'data','local.json'),JSON.stringify({users:[{id:'admin1',name:'Admin',email:'admin@teste.local',role:'administrador_geral',roles:['administrador_geral'],status:'active',passwordHash:hash('SenhaTeste123'),createdAt:now}]}));
 const port=19500+Math.floor(Math.random()*400);
 const env={...process.env,PORT:String(port),NODE_ENV:'development',APP_URL:`http://127.0.0.1:${port}`,MAIL_TEST_TRANSPORT:'json',REMINDERS_ENABLED:'false',SESSION_SECRET:'test',
  WHATSAPP_VERIFY_TOKEN:'verify-test',WHATSAPP_APP_SECRET:'app-secret-test',WHATSAPP_ACCESS_TOKEN:'token-test',WHATSAPP_PHONE_NUMBER_ID:'123456',
  WHATSAPP_API_BASE:`http://127.0.0.1:${stub.address().port}`};
 delete env.DB_HOST;delete env.DB_USER;delete env.DB_NAME;
 const child=spawn(process.execPath,['server.js'],{cwd:tmp,env,stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const base=`http://127.0.0.1:${port}`;
 const req=async(m,p,b,c,headers={})=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(c?{cookie:c}:{}),...headers},body:b?JSON.stringify(b):undefined});return{status:r.status,text:await r.text(),cookie:r.headers.get('set-cookie')};};
 try{
  for(let i=0;i<50;i++){try{if((await req('GET','/api/health')).status===200)break;}catch{}await new Promise(r=>setTimeout(r,200));}
  const verify=await req('GET','/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-test&hub.challenge=abc123');
  assert(verify.status===200&&verify.text==='abc123','verificação do webhook');
  const payload={entry:[{changes:[{value:{contacts:[{wa_id:'5531999990000',profile:{name:'Empresa Teste'}}],messages:[{id:'wamid.in1',from:'5531999990000',type:'text',timestamp:String(Math.floor(Date.now()/1000)),text:{body:'Olá, quero agendar uma consulta'}}]}}]}]};
  const raw=JSON.stringify(payload);
  const sig='sha256='+crypto.createHmac('sha256','app-secret-test').update(raw).digest('hex');
  const bad=await req('POST','/api/whatsapp/webhook',payload,null,{'x-hub-signature-256':'sha256=errada'});
  assert(bad.status===401,'assinatura inválida recusada');
  const ok=await req('POST','/api/whatsapp/webhook',payload,null,{'x-hub-signature-256':sig});
  assert(ok.status===200,'webhook assinado aceito: '+ok.text);
  assert(sent.length===1&&/psisocialonline\.com\.br/.test(sent[0].text.body),'auto-resposta de agendamento enviada');
  await req('POST','/api/whatsapp/webhook',payload,null,{'x-hub-signature-256':sig});
  assert(sent.length===1,'retry da Meta não duplica resposta');
  const login=await req('POST','/api/auth/login',{email:'admin@teste.local',password:'SenhaTeste123'});
  assert(login.status===200,'login admin');
  const list=JSON.parse((await req('GET','/api/admin/whatsapp/conversations',null,login.cookie)).text);
  assert(list.configured&&list.conversations.length===1&&list.conversations[0].contactName==='Empresa Teste','conversa no painel');
  const reply=await req('POST',`/api/admin/whatsapp/conversations/${list.conversations[0].id}/reply`,{text:'Obrigado! Uma pessoa da equipe continua.'},login.cookie);
  assert(reply.status===200&&sent.length===2,'resposta manual enviada');
  const detail=JSON.parse((await req('GET',`/api/admin/whatsapp/conversations/${list.conversations[0].id}`,null,login.cookie)).text);
  assert(detail.messages.length===3,'histórico com recebida + automática + manual');
  console.log('PASS whatsapp-api');
 }catch(e){console.error(logs);throw e;}finally{child.kill();stub.close();}
}
main();
