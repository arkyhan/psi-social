'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),http=require('http');
const {spawn}=require('child_process'); const root=path.join(__dirname,'..');
const assert=(c,m)=>{if(!c)throw new Error(m);console.log('ok -',m);};
const hash=p=>{const s=crypto.randomBytes(16).toString('hex');return `scrypt:${s}:${crypto.scryptSync(p,s,64).toString('hex')}`;};
async function main(){
 const sent=[];
 const stub=http.createServer((req,res)=>{let b='';req.on('data',d=>b+=d);req.on('end',()=>{const j=JSON.parse(b||'{}');res.setHeader('content-type','application/json');if(req.method==='GET'&&req.url.includes('/123456')){res.statusCode=401;res.end(JSON.stringify({error:{message:'Authentication Error',code:190,type:'OAuthException'}}));}else if(req.url.endsWith('/smb_app_data')){sent.push(j);res.end(JSON.stringify({request_id:'req-'+j.sync_type}));}else{sent.push(j);res.end(JSON.stringify({messages:[{id:'wamid.out'+sent.length}]}));}});});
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
  const postHook=async(payload)=>{const raw=JSON.stringify(payload);const signature='sha256='+crypto.createHmac('sha256','app-secret-test').update(raw).digest('hex');return req('POST','/api/whatsapp/webhook',payload,null,{'x-hub-signature-256':signature});};
  const nowSec=Math.floor(Date.now()/1000);
  await postHook({entry:[{changes:[{field:'smb_message_echoes',value:{metadata:{display_phone_number:'553183969223'},message_echoes:[{id:'wamid.echo1',from:'553183969223',to:'5531888880000',type:'text',timestamp:String(nowSec),text:{body:'Mensagem enviada pelo app'}}]}}]}]});
  await postHook({entry:[{changes:[{field:'history',value:{metadata:{display_phone_number:'553183969223'},history:[{metadata:{phase:0,chunk_order:1,progress:100},threads:[{context:{wa_id:'5531888880000'},messages:[{id:'wamid.hist-in',from:'5531888880000',type:'text',timestamp:String(nowSec-86400),text:{body:'Mensagem antiga recebida'}},{id:'wamid.hist-out',from:'553183969223',type:'image',timestamp:String(nowSec-86000),image:{caption:'Foto antiga'},history_context:{status:'READ'}}]}]}]}}]}]});
  await postHook({entry:[{changes:[{field:'smb_app_state_sync',value:{state_sync:[{type:'contact',action:'add',contact:{phone_number:'5531888880000',full_name:'Cliente Histórico'}},{type:'contact',action:'add',contact:{phone_number:'5531777770000',full_name:'Contato Só Agenda'}}]}}]}]});
  await postHook({"entry": [{"changes": [{"field": "standby", "value": {"standby": {"messages": [{"id": "wamid.standby", "from": "5531666660000", "type": "text", "timestamp": String(nowSec), "text": {"body": "Mensagem em standby"}}]}}}]}]});
  const list2=JSON.parse((await req('GET','/api/admin/whatsapp/conversations',null,login.cookie)).text);
  assert(list2.conversations.length===4,'eco + histórico + contato + standby criam conversas');
  const hist=list2.conversations.find(c=>c.waId==='5531888880000');
  assert(hist.contactName==='Cliente Histórico'&&hist.unread===0,'contato nomeia conversa e histórico não gera não lida');
  const histDetail=JSON.parse((await req('GET',`/api/admin/whatsapp/conversations/${hist.id}`,null,login.cookie)).text);
  assert(histDetail.messages.length===3&&histDetail.messages.some(m=>m.source==='app')&&histDetail.messages.some(m=>m.status==='read'),'eco do app e histórico completo no painel');
  const before=sent.length;
  const sync=await req('POST','/api/admin/whatsapp/sync',{},login.cookie);
  assert(sync.status===200&&sent.length===before+2&&sent.at(-1).sync_type==='history','botão pede contatos e histórico à Meta');
  const diag=JSON.parse((await req('GET','/api/admin/whatsapp/diagnostic',null,login.cookie)).text);
  assert(diag.phone&&diag.phone.ok===false&&diag.phone.errorDetail.code===190&&/TOKEN NOVO/.test(diag.phone.error),'diagnóstico explica Authentication Error e regenerar token');
  const appJs=fs.readFileSync(path.join(root,'public','app.js'),'utf8');
  const css=fs.readFileSync(path.join(root,'public','styles.css'),'utf8');
  assert(appJs.includes('Histórico antigo indisponível neste número')&&!appJs.includes('Sincronização recusada pela Meta.'),'aviso de histórico em português claro, sem erro cru da Meta');
  assert(css.includes('.wa-list-head h2{white-space:nowrap'),'título Conversas não quebra no meio');
  assert(appJs.includes('wa-history-note')&&appJs.includes('aria-label="Atualizar conversas"'),'v149 aviso recolhível e atualizar como ícone');
  assert(css.includes('.ux-shell.is-whatsapp .ux-page-head')&&css.includes('width:212px'),'v149 sem cabeçalho duplicado e sidebar enxuta');
  assert(!appJs.includes('wa-chip ${c.autoReply'),'v149 sem badge redundante de automática');

  const wa=require(path.join(root,'lib','whatsapp'));
  const at=(iso)=>new Date(iso);
  // 31/12/2026 09:20 em São Paulo: agenda fechada, equipe comercial ativa.
  const humanOpen=wa.autoReply('quero falar com uma pessoa',{now:at('2026-12-31T12:20:00Z')});
  assert(/já foi avisada/.test(humanOpen.text)&&!/em horário comercial/.test(humanOpen.text),'dentro do horário não manda esperar horário comercial');
  const bookingClosed=wa.autoReply('1',{now:at('2026-12-31T12:20:00Z')});
  assert(/agenda de sessões está fechada/.test(bookingClosed.text)&&/CRP 04\/87168/.test(bookingClosed.text),'31/12 avisa agenda fechada sem bloquear contato comercial');
  const humanHoliday=wa.autoReply('4',{now:at('2027-01-01T15:00:00Z')});
  assert(/próximo dia útil \(04\/01, às 8h\)/.test(humanHoliday.text),'feriado informa próximo dia útil');
  assert(/R\$ 100/.test(wa.autoReply('2',{now:at('2026-12-30T15:00:00Z')}).text),'menu 2 valores factual');
  assert(/apresentacao-parceria-empresas\.pdf/.test(wa.autoReply('3',{now:at('2026-12-30T15:00:00Z')}).text),'menu 3 empresa com PDF');
  assert(/1 — Agendar/.test(wa.autoReply('oi',{now:at('2026-12-30T15:00:00Z')}).text),'saudação traz menu numerado');
  const again=wa.autoReply('oi',{now:at('2026-12-30T16:00:00Z'),context:{lastAutoAt:'2026-12-30T15:30:00Z',lastAutoKind:'greeting'}});
  assert(!/clínica de psicologia online/.test(again.text),'saudação repetida não repete apresentação');
  assert(wa.autoReply('???',{now:at('2026-12-30T16:00:00Z'),context:{lastAutoAt:'2026-12-30T15:50:00Z',lastAutoKind:'fallback'}}).suppress,'fallback repetido é suprimido');
  assert(/CVV no 188/.test(wa.autoReply('quero me matar',{now:at('2026-12-30T15:00:00Z')}).text),'crise encaminha CVV 188');
  assert(wa.businessStatus(at('2026-12-30T10:59:00Z')).commercialOpen===false,'07:59 SP fechado');
  assert(wa.businessStatus(at('2026-12-30T11:00:00Z')).commercialOpen===true,'08:00 SP aberto');
  assert(wa.businessStatus(at('2026-12-30T22:00:00Z')).commercialOpen===false,'19:00 SP fechado');
  console.log('PASS whatsapp-api');
 }catch(e){console.error(logs);throw e;}finally{child.kill();stub.close();}
}
main();
