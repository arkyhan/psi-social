const test=require('node:test');const assert=require('node:assert');const fs=require('node:fs');
test('assets versionados acompanham APP_VERSION (sem cache velho)',()=>{
 const server=fs.readFileSync('server.js','utf8');const html=fs.readFileSync('public/index.html','utf8');const app=fs.readFileSync('public/app.js','utf8');const css=fs.readFileSync('public/styles.css','utf8');
 const v=server.match(/APP_VERSION = '[^']*\(v(\d+)\)'/)[1];
 assert.ok(new RegExp(`/app\\.js\\?v=\\d{8}-${v}`).test(html),'app.js versionado v'+v);
 assert.ok(new RegExp(`/styles\\.css\\?v=\\d{8}-${v}`).test(html),'styles versionado');
 assert.ok(app.includes('Editar valor / baixar corrigido'),'botão entry');
 assert.ok(app.includes("item.kind === 'manual' || item.kind === 'balance'"),'botão manual/balance');
 assert.ok(css.includes('.wa-filters{display:grid;grid-template-columns:.8fr 1fr 1.35fr'),'filtros WhatsApp cabem sem rolagem lateral');
 assert.ok(!css.includes('.wa-filters{display:flex'),'filtro Precisa de pessoa nao fica cortado no desktop');
});
