# PSI Social — pacote de produção (Hostinger Node.js)

Clínica de psicologia online. Quem atende: **Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168**.
Atendimentos: terapia, ansiedade, depressão e infantil (sem terapia de casal), somente online,
sessões de 50 minutos, em dias úteis, das 8h às 19h, horário de Brasília.

## v127 — pendentes da revisão (sem deploy nesta entrega)

- CPF de paciente ignorado na API (legado preservado; funcionário/empresa mantém), sem busca-oráculo nem máscara em listas; backup sem identidade de cliente.
- Portal da empresa: só semana anterior fechada, serializadores mínimos, sem contato atual/CPF/IDs; reativação só com novo convite e novo consentimento; relatório manual fixo na semana anterior.
- Guest booking: cadastro existente exige código de verificação por e-mail antes de preço/hold; sem CPF e sem `isFirst` público.
- Arquivo clínico: categoria explícita, acesso só responsável atual/consulta confirmada-realizada-falta, sem autoatribuição do admin, arquivamento com motivo; notas/presença só em estados válidos.
- Concorrência: mutex não libera no disconnect, scheduler/GETs mutantes na fila, CAS na campanha, ledger determinístico, reparo de pagamento sem duplicar `paidAmount`, reembolso com chave estável.
- PDF de parceria fora de `public/`, servido por link assinado por destinatário (30 dias); URL antiga não serve mais o arquivo.
- Produto de teste somente administrador geral e sem flag pública.
- UX: escolhas do visitante restauradas após login, Termos em modal empilhado sem destruir formulário, corridas de calendário visitante/cliente/manual corrigidas.

## v126 — revisão geral

- Docs internas corrigidas: repositório público por decisão do Willian, paciente sem CPF, boleto só empresas/teste.
- Modal de plano fecha sem travar rolagem; retorno de pagamento sem afirmar aprovação sem verificação.
- Página de empresas alinhada ao relatório semanal só com uso e boleto em 7 dias; campanha idem; opt-out cancela fila; retry genérico não reenvia campanha.
- Acessibilidade: foco visível, contraste do WhatsApp e alvos de toque.

## v83 — horário público simplificado

- Textos públicos e materiais do site informam apenas atendimento em dias úteis, das 8h às 19h, horário de Brasília, sem detalhar a pausa interna.
- A grade interna continua sem inícios às 12h e às 13h; nenhuma regra de disponibilidade foi alterada.

## v79 — hero desktop compacto de verdade

- No desktop, conteúdo público em ~1120px e hero com altura alvo de 380–460px em 1440/1920: título de 40–48px, foto/cartão de próximos horários menores, paddings reduzidos e próxima seção visível na primeira tela.
- Mobile e tablet sem alteração neste ajuste.

## v78 — sempre claro + agenda até 19h

- Site público e painel sempre claros, mesmo com o aparelho no tema escuro (`color-scheme: only light`, sem `prefers-color-scheme: dark`), para transmitir leveza. Hero, barra e sidebar do painel em tons claros.
- Grade ganha início às **18h** (sessão de 50 min até 18h50); atendimento dias úteis 8h–19h, pausa 12h–14h preservada. Quem estava na grade completa antiga ganha o 18h automaticamente; disponibilidade personalizada é preservada.
- Quinzenal a cada 15 dias da v77 confirmado e mantido.
- Hero desktop compacto: menos altura/padding/fonte/foto, CTA visível e próximas seções na primeira tela.
- Sem fantasma ao rolar no desktop: fundos opacos/sólidos, sem `backdrop-filter` em nenhuma tela, hero sem pseudo-elemento radial e sem hover-lift.

## v77 — sem CPF no paciente + quinzenal

- CPF não é mais pedido em agendamento/cadastro de paciente/cliente (visitante, manual, rápido e edição); CPF legado é preservado e só aparece se já existir. Funcionário/RH mantém CPF.
- Agendamento manual e "Adicionar alguém" podem repetir a cada 15 dias (2–12 consultas, mesmo horário; dia da semana muda), validando a série inteira antes de criar. Valor/status valem por consulta; link Mercado Pago automático só da primeira.
- Cliente logado pode repetir a cada 15 dias usando créditos (1 por consulta, validade conferida por data); avulsa continua uma por vez.

## Stack

- Node.js >= 18 + Express (sem build; `npm install` e `npm start`)
- MySQL na Hostinger (tabela `psi_docs` criada automaticamente na inicialização)
- Sem MySQL configurado, usa arquivo local `data/local.json` — **só para teste local**
- Senhas com scrypt, sessão por cookie `httpOnly`, autorização verificada no servidor
- Mercado Pago Checkout Pro via `MERCADO_PAGO_ACCESS_TOKEN` (teste ou produção, conforme o token)

## Deploy na Hostinger

1. No hPanel, crie um banco **MySQL** e anote host, usuário, senha e nome do banco.
2. Crie a aplicação **Node.js** (hPanel → Avançado → Node.js ou "Sites → Node.js"):
   - Versão do Node: 18 ou superior
   - Arquivo de inicialização: `server.js`
   - Faça upload de `psi-social-production.zip` e extraia na pasta da aplicação
     (ou envie os arquivos por FTP/Git, sem `node_modules`).
3. Configure as variáveis de ambiente da aplicação (veja `.env.example`):
   - `APP_URL` — URL pública final, ex.: `https://psisocialonline.com.br`
   - `SESSION_SECRET` — frase longa e aleatória
   - `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_PORT=3306`
   - `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` — admin inicial. Se o admin já
     existir, a senha não é sobrescrita por padrão.
   - `ADMIN_PASSWORD_FORCE_UPDATE=false` — deixe `false`/ausente no uso normal.
     Somente para aplicar uma nova `ADMIN_PASSWORD` a um admin existente, defina
     temporariamente `true`, reinicie/reimplante uma vez e confirme o login.
     Em seguida **remova a flag (ou volte para `false`), remova `ADMIN_PASSWORD`
     e reinicie novamente**. Não deixe a flag ativa: cada inicialização reaplicaria
     a senha do ambiente e encerraria as sessões do admin.
   - `PSYCHOLOGIST_EMAIL`, `PSYCHOLOGIST_PASSWORD` — opcionais; sem elas, o admin gera
     cadastro em **Equipe** com link seguro por e-mail para a pessoa criar a própria senha.
   - `MERCADO_PAGO_ACCESS_TOKEN` — token de teste primeiro; produção só após validação.
   - `PORT` — normalmente a Hostinger define; se definir manualmente, use a porta indicada.
4. Rode a instalação de dependências pelo painel (botão "Run NPM Install") ou via SSH:
   `npm install --omit=dev`
5. Inicie/reinicie a aplicação. Verifique `https://psisocialonline.com.br/api/health`.
6. Ative SSL (HTTPS) no domínio antes de divulgar. `APP_URL` deve ser a URL com `https://`
   para o cookie de sessão sair como `Secure` e para os retornos do Mercado Pago funcionarem.
7. No Mercado Pago, o webhook é `https://psisocialonline.com.br/api/mercado-pago/webhook`
   (alias antigo aceito: `/api/webhooks/mercadopago`; a preferência já envia
   `notification_url`). No painel de desenvolvedor do MP, copie o **segredo de
   assinatura do webhook** para `MERCADO_PAGO_WEBHOOK_SECRET` nas variáveis da
   Hostinger: com ele, assinatura inválida recebe 401; sem ele, o sistema
   processa em modo compatível e registra em auditoria.

## Comandos

```bash
npm install --omit=dev   # instalar dependências
npm start                # iniciar (node server.js)
```

Teste local sem MySQL: `npm install && npm start` e abra `http://localhost:3000`.
Para criar admin local, defina `ADMIN_EMAIL`/`ADMIN_PASSWORD` no ambiente antes de iniciar.

## Troca de senha

Qualquer usuário logado (admin, psicóloga, cliente ou equipe) pode trocar a
própria senha em **Minha conta → Trocar senha**, informando senha atual, nova
senha (mínimo de 10 caracteres, com letra e número) e confirmação. O servidor
valida a senha atual com scrypt, registra auditoria sem a senha, encerra as
sessões anteriores/outros aparelhos e emite uma nova sessão para o aparelho atual.

### Aplicar senha definitiva do admin já existente na Hostinger

1. Faça backup do banco no hPanel.
2. Envie o novo `psi-social-production.zip`, extraia sobre a aplicação Node.js
   (sem apagar o banco) e rode **Run NPM Install** se o painel pedir.
3. Nas variáveis de ambiente, confirme `ADMIN_EMAIL` do admin existente e
   defina `ADMIN_PASSWORD` com a senha definitiva pelo cofre/fluxo seguro
   (nunca em chat, arquivo ou zip).
4. Defina `ADMIN_PASSWORD_FORCE_UPDATE=true` e reinicie/reimplante a aplicação
   uma única vez. Na inicialização, o hash do admin existente será atualizado
   e as sessões antigas do admin serão encerradas.
5. Teste login em `APP_URL` com a senha definitiva e confira **Minha conta**.
6. Imediatamente depois, remova `ADMIN_PASSWORD_FORCE_UPDATE` (ou volte para
   `false`), remova `ADMIN_PASSWORD` e reinicie a aplicação outra vez.
7. Confirme `APP_URL/api/health` e um novo login. Guarde a senha somente no
   cofre seguro; futuras trocas devem ser feitas em **Minha conta**.

## O que o sistema faz

- Home pública, atendimentos, contratação e termos/LGPD (sem preço como chamariz no hero,
  sem promoção/promessa/depoimento — conformidade CRP/CFP)
- Cadastro/login de cliente; admin inicial por variáveis; psicóloga/equipe cadastrada pelo admin e ativada por link seguro enviado ao e-mail dela
- E-mail automático via Hostinger SMTP (`administrativo@psisocialonline.com.br`; Gmail só como transporte reserva interno) com fila/histórico; sem senha de app, registros ficam pendentes sem quebrar fluxos
- Troca de senha autenticada em **Minha conta** para admin, psicóloga, cliente e equipe
- Agendamento com trava de 10 minutos, primeira consulta R$ 100, demais R$ 160 (80+80)
- Planos de créditos: Essencial 4/R$ 610/60d, Continuidade 8/R$ 1.150/90d,
  Semestral 24/R$ 3.260/6m, Anual 48/R$ 6.140/12m; até 10x com acréscimo do cliente
- Mercado Pago Checkout Pro, verificação "já paguei" e webhook idempotentes,
  com validação de assinatura quando `MERCADO_PAGO_WEBHOOK_SECRET` está definido
- Cancelamento escalonado (7 dias integral; 20% >72h; 30% 72–24h; sem reembolso <24h/falta)
  e execução de reembolso pelo admin/financeiro (API do MP ou registro manual)
- Lembretes automáticos por e-mail: sessão 24h/2h, saldo restante 24h/2h e
  créditos vencendo em 7d/1d, idempotentes e com agendador interno
- Backup/exportação administrativa JSON/CSV (sem senhas, prontuário ou tokens)
  e limpeza segura de dados de teste com prévia e confirmação digitada
- Pacientes manuais sem login/senha (nome, e-mail/telefone opcionais,
  observações administrativas), agendamento manual com valor interno
  personalizado (já pago, pendente, pagar depois ou cortesia), link do
  Mercado Pago/e-mail quando há e-mail, marcar/desfazer pago com auditoria
  e vínculo automático quando o paciente se cadastra com o mesmo e-mail
- Área do cliente: créditos, consultas, pagamentos, link da sessão
- Área da psicóloga: agenda, link da sessão, presença/falta, anotações clínicas
- Admin/equipe: dashboard, agenda, financeiro, equipe/permissões, auditoria e
  página **Marketing** (só admin) com ideias de conteúdo e checklist CRP/CFP
- Administração **não** acessa anotações clínicas

## Checklist antes de divulgar

- [ ] Domínio + SSL ativos e `APP_URL` com https
- [ ] MySQL configurado (não rodar produção no arquivo local)
- [ ] Senha do admin trocada; `ADMIN_PASSWORD` e `ADMIN_PASSWORD_FORCE_UPDATE` removidas/desativadas
- [ ] Conta da Bruna ativada pelo link enviado ao e-mail dela e testada
- [ ] Senha de app do Gmail salva em **Configurações → E-mail automático** (ou em `SMTP_PASSWORD`) e e-mail de teste recebido
- [ ] Mercado Pago em modo teste ponta a ponta; produção só com decisão expressa
- [ ] Backup do banco agendado na Hostinger
- [ ] Dados oficiais da clínica, WhatsApp/e-mail e responsável técnico validados
- [ ] Revisão jurídica dos Termos e validação no CRP regional
- [ ] Teste completo mobile e PC com cliente fictício

## Limitações honestas

- Persistência em MySQL usa tabela de documentos JSON (`psi_docs`): simples e suficiente
  para o início, mas relatórios complexos em escala pedem tabelas relacionais dedicadas.
- WhatsApp automático não está incluído. O e-mail automático depende da senha de
  app do Gmail salva no painel admin (ou em `SMTP_PASSWORD`); sem ela, os envios
  ficam pendentes na fila sem quebrar os fluxos.
- Recuperação de senha por e-mail não está incluída. Usuário logado troca a senha
  em **Minha conta**; quem perdeu a senha precisa de redefinição administrativa
  (ou do procedimento temporário `ADMIN_PASSWORD_FORCE_UPDATE` para o admin)
  até o e-mail oficial estar configurado.
- Webhook do Mercado Pago confirma consultando o pagamento na API e valida a
  assinatura `x-signature` quando `MERCADO_PAGO_WEBHOOK_SECRET` está definido.
  Sem o segredo, processa em modo compatível e registra em auditoria
  (`mercado_pago_webhook_unsigned_compat`) — configure o segredo em produção.

## Painel do administrador e cadastro de equipe

O painel admin foi repaginado para mobile e PC com: Visão geral (KPIs, alertas,
operação de hoje e próximas consultas), Agenda, Clientes, Financeiro (pagamentos,
planos/créditos e lançamentos manuais), Equipe, Marketing (somente admin),
Configurações e Auditoria. Tabelas viram cards no celular.

### Cadastrar funcionário ou nova psicóloga/o (link por e-mail)

1. Entre como administrador e abra **Equipe** (ou **+ Cadastrar funcionário**).
2. Preencha nome, e-mail, telefone/WhatsApp, função, status e data de início.
   Funções: psicóloga/o, recepção/suporte, financeiro, RH e administrador.
3. Para psicóloga/o, informe **CRP obrigatório**, atendimentos, bio curta opcional,
   dias/horários iniciais, percentual de repasse opcional e se fica agendável.
4. Em **Como o funcionário vai entrar**, mantenha **Enviar link por e-mail** e
   clique em **Cadastrar e enviar link**. O admin **não cria a senha**: o sistema
   envia um link pessoal e seguro para o e-mail cadastrado, válido por 7 dias e
   de uso único. A pessoa abre o link, vê nome/cargo, cria e confirma a própria
   senha e a conta fica ativa. Somente o hash do token fica no banco; o link não
   é exibido para o admin e nenhuma senha é enviada por e-mail.
5. Em **Equipe**, o status mostra pendente/ativo/inativo, validade do link e
   status do e-mail (enviado, pendente ou erro). Use **Reenviar link por e-mail**
   para gerar um novo link e invalidar o anterior. Se o e-mail estiver pendente
   ou com erro, confira **Configurações → E-mail automático**, corrija o e-mail
   do funcionário se necessário e reenvie.
6. Senha manual continua apenas como contingência secundária no formulário.
   O admin também edita dados, ativa/desativa e pode **excluir definitivamente**
   um funcionário com confirmação forte (digitar o nome completo). A exclusão
   remove conta, acesso, sessões e links; consultas/financeiro históricos são
   anonimizados e anotações clínicas não são expostas ao administrador. Não é
   possível excluir a própria conta nem o último administrador.

A Bruna Rafaela Vieira Rocha (CRP 04/87168) é criada como perfil pendente se ainda
não existir: em **Equipe**, edite o e-mail real dela e clique em **Reenviar link
por e-mail**; ela cria a própria senha pelo link. Agendamentos guardam a
profissional escolhida/atribuída; a psicóloga vê somente consultas atribuídas e
suas anotações. Administração, RH, financeiro e recepção não acessam anotações
clínicas. RH vê somente a lista administrativa da equipe; financeiro vê
pagamentos/planos/lançamentos; recepção vê agenda/clientes administrativos.

### E-mail automático da empresa (Hostinger SMTP)

E-mail público/administrativo da empresa: **administrativo@psisocialonline.com.br**. O sistema envia
automaticamente link de ativação de funcionário, boas-vindas, reserva/pré-marcação,
pagamento confirmado, plano/créditos ativados, cancelamento/remarcação, link da
sessão somente para o cliente da consulta e avisos internos ao admin. Senhas e
anotações clínicas nunca são enviadas por e-mail.

**Forma recomendada (sem mexer na Hostinger):** entre como admin →
**Configurações → E-mail automático**, confira remetente/usuário
(`administrativo@psisocialonline.com.br`), servidor `smtp.hostinger.com`, porta `465`,
cole a **senha do e-mail profissional** e clique em **Salvar e enviar teste para mim**.
A senha fica **criptografada no banco** (AES-256-GCM, chave derivada de
`MAIL_SECRET` ou `SESSION_SECRET`), nunca é exibida de volta no painel/API e
pode ser trocada ou removida na mesma tela. Ao salvar com o e-mail configurado,
o sistema tenta reenviar os pendentes da fila; também há botão
**Reenviar pendentes**. O corpo dos e-mails da fila fica criptografado para
permitir reenvio e nunca aparece no painel.

Prioridade da senha: a senha salva pelo admin no painel tem prioridade, para
salvar host + senha nova trocar o transporte na hora (Gmail → Hostinger).
`SMTP_PASSWORD` das variáveis é só fallback quando não há senha salva. Os demais campos salvos no painel têm prioridade
sobre as variáveis. Não troque `SESSION_SECRET`/`MAIL_SECRET` depois de salvar a
senha, ou será preciso cadastrá-la novamente.

Variáveis opcionais na Hostinger (fallback; sem senha no código/zip/chat):

```env
SMTP_HOST=smtp.hostinger.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=administrativo@psisocialonline.com.br
SMTP_PASSWORD=<redacted>
MAIL_FROM_NAME=PSI Social
MAIL_FROM=administrativo@psisocialonline.com.br
ADMIN_NOTIFICATION_EMAIL=administrativo@psisocialonline.com.br
# MAIL_SECRET=<redacted>
```

Passo a passo na Hostinger:

1. Use a caixa `administrativo@psisocialonline.com.br` criada no hPanel.
2. No PSI Social, admin → **Configurações → E-mail automático**: servidor
   `smtp.hostinger.com`, porta `465`, cole a senha da caixa profissional e
   clique em **Salvar e enviar teste**.
3. Confira a caixa de entrada/spam de `administrativo@psisocialonline.com.br` e a
   **Fila/histórico de e-mails**: enviado, pendente ou erro, sem conteúdo
   sensível. Sem senha configurada, o sistema continua funcionando e os e-mails
   ficam pendentes. Enquanto a senha da Hostinger não for salva, a configuração
   Gmail já existente continua apenas como transporte reserva interno, com
   respostas direcionadas ao e-mail profissional.

### Atualizar na Hostinger sem apagar dados

1. Faça backup do MySQL no hPanel.
2. Envie o novo `psi-social-production.zip` para a aplicação Node existente e
   extraia sobre os arquivos atuais, sem apagar o banco nem as variáveis.
3. Rode **Run NPM Install** se o painel solicitar e reinicie/reimplante.
4. Confira `/api/health`, login admin, aba **Equipe**, cadastro de um funcionário
   fictício, recebimento do link por e-mail, criação da senha por ele, login,
   reenvio de link, exclusão definitiva do teste e e-mail de teste.
5. Confira mobile e PC. Não é necessário alterar variáveis para esta atualização;
   mantenha `ADMIN_PASSWORD` removida e `ADMIN_PASSWORD_FORCE_UPDATE` ausente/false.

## Backend: lembretes, reembolsos, backup e limpeza de teste

Contratos para o painel (todas as rotas exigem login; erros retornam
`{ error, code? }` em JSON):

### Lembretes por e-mail — `POST /api/admin/reminders/run` (admin)

- Corpo: `{ "dryRun": true|false }`. Sem `dryRun`, enfileira/envia de verdade.
- Resposta: `{ ok, dryRun, queued, wouldQueue, skippedDuplicates,
  skippedNoEmail, errors, byType, details[], config, message }`.
- Tipos: `session_reminder_24h`, `session_reminder_2h`,
  `appointment_balance_reminder_24h`, `appointment_balance_reminder_2h`
  (consulta confirmada com `remainingDue > 0`) e
  `credit_expiry_reminder_7d`, `credit_expiry_reminder_1d`
  (plano ativo com créditos restantes) e `first_session_continuity`
  (v75: 30 min após o fim da primeira consulta com presença registrada;
  agradecimento + link `#agendar`, sem cupom/desconto/preço/pressão;
  não envia em falta/cancelamento, se não for a primeira, se já houver
  próxima consulta registrada ou depois de 48h do vencimento; reenvio
  na fila também só por 48h).
- Janelas sem sobreposição: 24h para (2h, 24h], 2h para (0, 2h];
  créditos 7d para (1d, 7d], 1d para (0, 1d].
- Idempotência: chave `type + relatedId` na `email_queue`
  (`relatedId = <appointmentId>:<slot>` ou `<userPlanId>:<expiresAt>`, então
  remarcar/prorrogar gera novo lembrete) + campo `reminders` no registro.
  Rodar de novo não duplica; e-mail pendente/erro é reenviado pela fila.
- Agendador interno: primeira varredura após
  `REMINDERS_INITIAL_DELAY_SECONDS` (padrão 60s) e depois a cada
  `REMINDERS_INTERVAL_MINUTES` (padrão 15). `REMINDERS_ENABLED=false` desliga
  só o timer. Varreduras nunca rodam em paralelo (instância única).

### Webhook do Mercado Pago — assinatura

- Rotas: `POST /api/mercado-pago/webhook` (alias `/api/webhooks/mercadopago`).
- Com `MERCADO_PAGO_WEBHOOK_SECRET` definido, valida `x-signature`
  (`ts`/`v1`), `x-request-id` e `data.id` com HMAC-SHA256 sobre o manifesto
  `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` (data.id em minúsculas).
  Inválido/ausente → **401** e auditoria `mercado_pago_webhook_signature_invalid`
  (sem registrar segredo/assinatura).
- Sem o segredo: processa em modo compatível (estado conferido na API do MP)
  e registra `mercado_pago_webhook_unsigned_compat` + aviso no console.
- Ao confirmar pagamento via webhook/"já paguei", grava `mpPaymentId`,
  `mpStatus` e `mpDateApproved` no pagamento (inclusive completando
  pagamento legado já confirmado).
- `GET /api/admin/settings` e `/api/admin/overview` expõem
  `mercadoPagoWebhookSecretConfigured: boolean` (nunca o valor).

### Reembolsos — admin/financeiro

- `GET /api/admin/refunds?status=all|pending|partially_refunded|refunded|failed&limit=100`
  → `{ refunds[], summary: { totalCount, pendingCount, pendingAmount,
  executedAmount }, modes }`. Cada item: `appointmentId, clientName,
  clientEmail, service, slot, price, paidAmount, refundAmount,
  refundExecutedAmount, refundRemainingAmount, refundStatus`
  (`pending|partially_refunded|refunded|failed|none`), `cancelPolicy,
  payments[]` (com `mpPaymentId` e `refundedAmount`) e `refundHistory[]`.
  O `overview` também traz `refunds[]` e stats `refundsPending`,
  `refundsPendingAmount`, `refundsExecutedAmount` para admin/financeiro.
- `POST /api/admin/appointments/:id/refund` — corpo:
  `{ confirm: true, mode: "auto"|"mercadopago"|"manual", amount?,
  idempotencyKey?, manualReference?, note? }`.
  - `confirm !== true` → 400 `REFUND_CONFIRMATION_REQUIRED`.
  - `amount` omitido = todo o restante devido; maior que o devido → 422.
  - `auto`/`mercadopago`: tenta `POST /v1/payments/{mpPaymentId}/refunds`
    (parcial ou total, distribuído entre os pagamentos pagos da consulta,
    com `X-Idempotency-Key`). Pagamento legado sem `mpPaymentId` é localizado
    por busca `external_reference` e o ID é gravado. Sem token/ID → 422/503
    `REFUND_MANUAL_REQUIRED`/`MP_PAYMENT_ID_NOT_FOUND`, **sem** marcar como
    executado. Recusa do MP → 502 com `code` de diagnóstico, histórico
    `failed` e e-mail ao admin; sucesso parcial → 502 `partial: true` e a
    repetição com a mesma `idempotencyKey` retoma só o restante.
  - `manual`: registra execução feita fora do sistema (painel do MP/banco),
    com `manualReference`/`note` opcionais.
  - Idempotente: mesma `idempotencyKey` concluída ou saldo já zerado retorna
    `{ ok: true, idempotent: true, refund, historyEntry }` sem devolver de
    novo nem reenviar e-mail. O frontend deve gerar uma `idempotencyKey`
    (UUID) por intenção de clique e reutilizá-la em retry.
  - Sucesso: `{ ok: true, idempotent: false, refund, historyEntry, message }`;
    e-mail ao cliente (`refund_executed`) e ao admin
    (`admin_refund_executed`) + auditoria. Somente consulta cancelada com
    `refundAmount > 0` (política de cancelamento) aceita reembolso.

### Backup/exportação — somente admin

- `GET /api/admin/backup.json` → download JSON
  `{ service, formatVersion, exportedAt, tables, counts, excluded, notes }`.
- `GET /api/admin/backup.csv?table=<tabela>` → CSV da tabela (separador `;`,
  BOM p/ Excel, valores aninhados em JSON). Sem `table`, CSV combinado
  `table;id;createdAt;data` com todos os registros.
- Tabelas: `users, appointments, payments, user_plans, credit_ledger,
  finance_entries, marketing_ideas, settings, email_queue, audit_log`.
- Fora sempre: `clinical_notes`, `sessions`, `invites` e qualquer chave
  sensível (`passwordHash`, `passwordCipher`, `payloadCipher`, `tokenHash`,
  `sessionLink`, `initPoint`, segredos/tokens) — sem senhas, sem prontuário,
  sem tokens. Exportação é auditada (`admin_backup_exported`) e limitada a
  30/hora. Não é restauração automática; backup completo é o MySQL/hPanel.

### Limpeza de dados de teste — somente admin

- `GET /api/admin/test-data/preview` → `{ counts, eligible: { payments[],
  clients[], appointments[], userPlans[], creditLedger[], sessions: {count},
  invites: {count}, emailQueue: {count} }, blockedClients[],
  blockedAppointments[], blockedUserPlans[], confirmationPhrase, warnings }`.
- `POST /api/admin/test-data/cleanup` — corpo:
  `{ confirm: true, confirmText: "APAGAR DADOS DE TESTE" }` (frase exata,
  sem diferenciar maiúsculas). Sem isso → 400
  `TEST_DATA_CLEANUP_CONFIRMATION_REQUIRED`.
- Apaga somente o marcado como teste e **não pago**: pagamentos
  `type=test_product` ou com flag explícita (`isTest`/`testAccount`/...),
  contas de **cliente**
  claramente de teste (flag, e-mail `example.*`/`*.test`/com `teste`/`test`,
  nome de cliente teste) e registros explicitamente marcados, junto de
  sessões/convites/e-mails da fila relacionados.
- Pagamento de teste **já pago** não é apagado: fica em
  `eligible.preservedTestPayments`/`counts.preservedTestPayments` e no
  Financeiro admin, separado da receita. Conta ligada a ele fica bloqueada.
- Conta de teste com consulta, pagamento, plano ou crédito **não** marcado
  como teste fica em `blockedClients` e é mantida; equipe/admin nunca são
  apagados; dados reais nunca entram. A execução recalcula tudo no servidor
  (IDs enviados pelo cliente são ignorados) e é auditada
  (`test_data_cleanup`). Resposta: `{ ok, deleted: { payments, clients,
  appointments, userPlans, creditLedger, sessions, invites, emailQueue },
  blockedClients, blockedAppointments, blockedUserPlans, message }`.

### Pacientes manuais e agendamento manual

Paciente manual é cliente **sem login/senha** (`status: "manual"`,
`manual: true`, `hasLogin: false`): não entra no sistema, não recebe convite
e só ganha acesso se depois se cadastrar com o **mesmo e-mail** — o cadastro
vincula a conta ao mesmo registro (`linkedManualPatient: true` na resposta
do `POST /api/auth/register`), preservando consultas/pagamentos, que passam
a aparecer na área do cliente. Observações são **administrativas**
(`adminNotes`), nunca anotações clínicas; prontuário continua só da
psicóloga atribuída e admin/financeiro nunca o recebem. Financeiro também
não recebe link de sessão nem `adminNotes` nas consultas manuais.

Permissões: **admin** tudo; **psicóloga** cadastra/edita/arquiva/agenda e
marca/desfaz pago somente pacientes da carteira dela (criados por ela,
atribuídos a ela ou com consulta com ela) e somente na própria agenda;
**financeiro** lê pacientes/agenda manual e gera link de pagamento, sem
cadastrar, agendar ou marcar pago.

Pacientes:

- `GET /api/manual-patients?q=&status=all|active|archived|linked`
  (admin/psicóloga/financeiro) → `{ patients[], permissions }`. Item:
  `{ id, name, email, phone, adminNotes, manual, hasLogin, linked,
  patientStatus, assignedPsychologistId/Name, appointmentsCount,
  upcomingCount, nextAppointmentAt, totalPaid, pendingAmount }`.
- `POST /api/manual-patients` (admin/psicóloga) —
  `{ name, email?, phone?, adminNotes?, assignedPsychologistId? }`
  (psicóloga: atribuição é ela mesma). E-mail já existente → 409
  `EMAIL_ALREADY_REGISTERED` com `existingUserId`.
- `GET /api/manual-patients/:id` → `{ patient, appointments[], payments[] }`
  (sem nota clínica).
- `PATCH /api/manual-patients/:id` — `{ name?, email?, phone?, adminNotes?,
  assignedPsychologistId? (só admin) }`; atualiza também a agenda futura.
  Paciente já vinculado: psicóloga não altera nome/e-mail de acesso.
- `POST /api/manual-patients/:id/archive` — `{ confirm? }`; com consulta
  futura exige `confirm: true` (arquivar não cancela). Arquivado não agenda.
- `POST /api/manual-patients/:id/unarchive`.

Agendamento manual (consulta nasce **confirmada** e bloqueia a agenda
pública por sobreposição de 50 min, mesmo não paga ou em horário quebrado):

- `POST /api/manual-appointments` ou `POST /api/manual-patients/:id/appointments`
  (admin/psicóloga) — `{ patientId, psychologistId?, service,
  slot (ISO) ou date+time, price/customPrice/amount (valor interno;
  omitido = primeira/seguinte), paymentStatus:
  "paid"|"pending"|"pay_later"|"courtesy" (aceita pago/nao_pago/
  pagar_depois/cortesia e alreadyPaid boolean), date/paidAt?, method/
  paymentMethod?, note?, sessionLink?, adminNotes?, sendEmail?,
  generatePaymentLink? }`.
  - `paid` (já pago): lança pagamento pago no financeiro na hora.
  - `pending` (não pago): pendência + cobrança; com e-mail e valor, gera
    link do Mercado Pago (válido 10 min) e envia e-mail de confirmação com
    link de pagamento e link da sessão (se houver).
  - `pay_later`: pendência combinada para depois (link também é gerado/
    enviado se houver e-mail; `generatePaymentLink: false` desliga).
  - `courtesy`: sem cobrança, sem lançamento financeiro.
  - Conflito de psicóloga/paciente → 409 `APPOINTMENT_CONFLICT`.
  - Resposta 201: `{ appointment, patient, payment, paymentLink,
    paymentLinkError, emailed, emailStatus, message }`. Falha ao gerar
    link não desfaz o agendamento (`paymentLinkError` com diagnóstico).
- `GET /api/manual-appointments?from=&to=&psychologistId=&patientId=&paymentStatus=&status=&q=&limit=`
  (admin/psicóloga/financeiro; psicóloga só a própria agenda) →
  `{ appointments[], summary: { total, upcoming, pendingAmount, paidAmount } }`.
- `GET /api/manual-appointments/:id` → `{ appointment, patient }`.
- `PATCH /api/manual-appointments/:id` (admin/psicóloga) — remarcar
  (`slot` ou `date+time`), `service`, `psychologistId` (só admin),
  `price`, `paymentStatus` pendente/pagar depois/cortesia (pago é só via
  mark-paid), `sessionLink`, `adminNotes`, `attendance/status`
  completed/no_show. Mudança de horário/link envia e-mail ao paciente.
- `POST /api/manual-appointments/:id/cancel` — `{ reason?, refundAmount?,
  sendEmail? }`; sem `refundAmount`, reembolso integral do pago fica
  pendente em Financeiro → Reembolsos; libera o horário e cancela cobrança
  pendente. Idempotente.
- `POST /api/manual-appointments/:id/payment-link`
  (admin/psicóloga/financeiro) — `{ sendEmail? }` gera novo link do MP do
  saldo pendente e envia ao paciente se houver e-mail; sem e-mail, retorna
  `paymentLink` para a equipe enviar pelo canal combinado.

Marcar/desfazer pago (admin/psicóloga da agenda; entra/sai do fluxo de
caixa como pagamento pago, refletindo em `revenuePaid` e no financeiro):

- `POST /api/manual-appointments/:id/mark-paid` —
  `{ amount? (omitido = saldo todo; parcial é aceito), date/paidAt?
  (AAAA-MM-DD ou ISO, sem futuro), method/paymentMethod? (pix, cash,
  card, transfer, mercadopago, other...), note?, sendEmail? }`.
  Converte a cobrança pendente em paga (link do MP deixa de valer no
  sistema) ou lança pagamento manual; status vira `paid` ou
  `partially_paid`, com `paymentHistory`, e-mail ao paciente, aviso ao
  admin quando é a psicóloga e auditoria `manual_appointment_marked_paid`.
  Já quitada → `{ idempotent: true }` sem lançar de novo.
- `POST /api/manual-appointments/:id/unmark-paid` —
  `{ amount? (omitido = última marcação), reason?, notifyPatient? }`.
  Estorna somente lançamento manual (pagamento real do MP → 409
  `PAYMENT_NOT_MANUAL`, tratar por reembolso), reabre a pendência
  (`pending`/`pay_later` original ou `partially_paid`), mantém o histórico
  (`voided`/reabertura) e audita `manual_appointment_unmarked_paid`.
  Sem marcação → `{ idempotent: true }`.

Integrações: overview admin/financeiro traz `manualPatients`,
`manualAppointments` e stats `manualPatients`, `manualAppointmentsUpcoming`,
`manualPendingAmount`, `manualPaidAmount` (+ alerta de pendências);
overview da psicóloga traz `manualPatients`/`manualAppointments` da
carteira dela; lembretes 24h/2h e de saldo valem para consulta manual com
e-mail; pagamento manual pelo link do MP confirma pelo webhook e atualiza
`paymentStatus`; link da sessão definido pela psicóloga no endpoint
existente envia e-mail ao paciente manual com e-mail.

## Produto de teste interno temporário (v20261221-8)
- Usuário logado como cliente ou administrador vê, na tela inicial e na área do cliente, o card discreto “Produto de teste — R$ 1,00”.
- Serve somente para testar o fluxo Mercado Pago e o reconhecimento pelo sistema; não é consulta/plano e não libera créditos.
- Pagamentos têm `type: test_product`, confirmação idempotente por webhook ou “Já paguei — verificar”, valor/moeda validados (R$ 1,00/BRL) e aparecem separados no Financeiro, fora da receita.
- Remover o card e as rotas `/api/test-product/*` após a validação em produção.

## Rodada tarde 2026-12-21 (v20261221-9, pacote 1.0.1)
- Segurança: CSP, HSTS (quando HTTPS), Permissions-Policy, COOP, `X-Frame-Options: DENY`, referrer mais restrito; rate-limit em login/cadastro/ativação; cookie de sessão `Secure` também via `x-forwarded-proto`; link de sessão só aceita `https://`; JSON malformado e erros retornam JSON limpo; `/api/health` público mínimo (`ok/service/time`), sem revelar banco/Mercado Pago/e-mail.
- Performance/cache: `app.js`/`styles.css` versionados (`?v=`) com cache imutável de 1 ano; HTML sempre revalidado; APIs `no-store`.
- SEO/confiança: meta description/OG/Twitter/theme-color/favicon, dados estruturados factuais (sem preço), conteúdo inicial estático + `<noscript>` com identificação da psicóloga/CRP e CVV 188, `robots.txt` (bloqueia `/api/`). Canonical, `og:url`, `og:image` e sitemap apontam para `https://psisocialonline.com.br`.
- Acessibilidade/mobile: skip-link, títulos por tela, `aria-current`, alertas de erro, alvos de toque ≥44px, inputs de 16px (sem zoom no iOS), safe-area, faixa de confiança factual, FAQ de infantil/sigilo, termos com contato LGPD e cookies essenciais, erro de carregamento com “Tentar novamente”, timeout de API.
- Sem mudança de preços/regras; produto de teste de R$ 1 mantido até ordem de remoção.

## Agendamento (calendário)

- Botão **Ver horários disponíveis** abre painel com calendário mensal
  (mês anterior/próximo + seletores de mês e ano) e, ao lado (abaixo no
  celular), os horários livres do dia escolhido, manhã/tarde.
- Disponibilidade é buscada sob demanda: `GET /api/availability/day?date=AAAA-MM-DD`
  e `GET /api/availability/month?month=AAAA-MM` (login necessário).
- Janela de agendamento: de hoje até o fim do mês ~12 meses à frente
  (ex.: em dez/2026, qualquer dia útil de dez/2027), sempre em
  America/Sao_Paulo, dias úteis 8h–19h, último início 18h (pausa 12h–14h), sem fins de semana
  nem feriados (25/12 e 01/01), com antecedência mínima de 1 hora.
  Fechamentos pontuais decididos pela clínica: **24/12/2026 e 31/12/2026
  inteiros, sem atendimento** (`CLINIC_CLOSED_DATES` no `server.js`,
  motivo `closed` na disponibilidade; agendamento público, remarcação e
  manual recusados nesses dias; consultas já existentes não são canceladas).
  Constantes no `server.js`: `BOOKING_HORIZON_MONTHS` e `BOOKING_MIN_LEAD_MS`.

## Repaginação UX + escala (v=20261221-15)

Áreas logadas reorganizadas com navegação própria: **menu lateral no PC** e
**barra inferior fixa rolável no celular** (sem corte em 360/390/430px).

- **Admin/equipe:** menu agrupado (Operação: Visão geral, Agenda, Clientes,
  Pacientes manuais · Gestão: Financeiro, Equipe, Marketing · Sistema:
  Configurações, Auditoria · Conta). Visão geral com KPIs, **Pendências**
  clicáveis, agenda de hoje e próximas em lista. Financeiro e Configurações
  com subnavegação por grupo (resumo/reembolsos/pagamentos/planos/lançamentos;
  clínica/e-mail/regras/ferramentas/fila de e-mails).
- **Psicóloga:** agenda **por dia** — calendário do mês (número de consultas
  por dia) seleciona o dia e mostra a timeline 8h, 9h, 10h, 11h, pausa
  12h–14h, 14h, 15h, 16h, 17h com horários **livres/ocupados**; próxima
  consulta em destaque; visões Próximas (agrupadas hoje/amanhã/semana/depois)
  e Anteriores em **lista compacta paginada**; busca por paciente e filtro de
  status/data; ações rápidas por linha (link da sessão, presença/falta,
  anotação). Botão **“+ Adicionar alguém”** na agenda: busca paciente manual
  existente ou cadastra rápido só com nome (contato opcional) e agenda naquele
  dia/horário com valor e pago/não pago/pagar depois/cortesia, sem sair da
  agenda — o horário bloqueia na agenda pública e reflete no financeiro.
- **Cliente:** painéis Início (próxima consulta em destaque, pendências,
  atalhos, produto de teste), Agendar (calendário mês/ano + horários de
  Brasília), Minhas consultas e Pagamentos e créditos (planos). Perfil/senha
  em Minha conta, no mesmo shell.
- **Escala (500+ pacientes/agendamentos):** listas grandes são buscadas e
  paginadas **no servidor** — a tela nunca renderiza tudo de uma vez.
  - `GET /api/admin/overview?view=<aba>` traz só as listas daquela tela,
    paginadas com prefixo por lista (`appointmentsPage/Limit/Q/Status/Date`,
    `clientsPage/Q`, `paymentsPage/Q/Status`, `userPlansPage`,
    `financeEntriesPage`, `refundsPage`, `auditPage/Q`) e metadados em
    `pagination.<lista> = {total,page,limit,totalPages,hasNext,hasPrev}`.
    **Sem `view`, a resposta antiga completa é mantida** (compatibilidade).
  - `GET /api/psychologist/overview` aceita `page/limit/q/status/date/range`
    (`today|tomorrow|week|upcoming|past|all`), `month=AAAA-MM` (devolve
    `dayCounts`), `notesPage/notesLimit`, resumo (`summary`) calculado sobre
    o total e `pagination/total`. Sem parâmetros, comportamento antigo.
  - `GET /api/manual-patients` aceita `page/limit/q/status/includeArchived`
    e `includeAppointments=1` (consultas recentes só da página, numa
    requisição). Também paginados: `/api/admin/staff`, `/api/admin/marketing`,
    fila de e-mails em `/api/admin/settings` (`emailPage/emailQ/emailStatus`)
    e `/api/manual-appointments` (`page/limit`, teto 100).
  - Busca ignora acento/caixa. Limite por página: padrão 20–50, teto 100.
- Sem mudança de preços/regras/CRP: primeira R$ 100, demais R$ 160, planos de
  créditos, produto de teste de R$ 1, e-mail/Mercado Pago como estavam.
  Quem atende: Bruna Rafaela Vieira Rocha, psicóloga, CRP 04/87168.
- Testes desta rodada (servidor isolado, massa mock com 500 consultas,
  500 pacientes e 500 pagamentos): suíte de integração 56/56 (logins dos 3
  papéis, paginação/busca/filtros, agenda por dia livre/ocupado, Adicionar
  alguém pago e não pago → bloqueio de horário, conflito 409, lista do dia e
  financeiro, compatibilidade sem `view`) + smoke de renderização das 3 áreas
  (listas renderizam só a página: 20 de 337/503) + `node --check`.

## Rodada v17 — identidade profissional + Financeiro completo (2026-12-21)

- Visual sóbrio de clínica em home, cliente, psicóloga e admin: azul-petróleo profundo, verde escuro, neutros quentes, tipografia editorial nos títulos, cantos discretos, sem gradientes coloridos/sombras de brinquedo; modo escuro coerente e correção da tarja mobile mantida.
- Financeiro reorganizado em abas: Resumo, Pagamentos, A receber, A pagar, Reembolsos, Planos, Despesas e Fluxo e DRE. Cada aba mostra só seu conteúdo; formulário de lançamento só abre pelo botão contextual.
- Contas a pagar/receber com vencimento, vencido, vence em até 7 dias, busca e baixa de lançamento manual como pago/pendente.
- Fluxo de caixa realizado por período (30/90/180/365 dias), gráfico leve CSS de entradas × saídas dos últimos 6 meses, despesas por categoria, saúde financeira e DRE gerencial simples do mês.
- Cálculos usam pagamentos reais não-teste, reembolsos executados/pendentes, consultas manuais pendentes e lançamentos manuais pagos/pendentes/futuros, sem duplicar produto de teste na receita.

## v20261221-18
- Formulários de adicionar/editar só aparecem após clicar no botão correspondente (Equipe, Marketing, Configurações, e-mail, financeiro, pacientes manuais, trocar senha, link da sessão, marcar pago).
- Pacientes manuais e Clientes em lista compacta: nome, contato, próxima consulta, status/pagamento e ações; detalhes/consultas só ao clicar em Detalhes.

## v20261221-19 — Pacientes como lista telefônica

- Pacientes manuais e Clientes em lista compacta para 300+: linha só com
  nome, CPF mascarado (`***.***.123-**`), telefone e e-mail; busca por
  nome/CPF/telefone/e-mail e paginação no servidor.
- Cadastro/edição (manual e cliente pelo admin): nome, telefone, e-mail,
  CPF (validado pelos dígitos verificadores, sem duplicidade), data de
  nascimento e endereço opcional, além de observações administrativas.
- CPF completo, nascimento, endereço e observações só aparecem nos
  detalhes ao clicar — manual: admin/psicóloga com acesso; cliente: admin.
  A API de lista não envia esses campos. Formulários só após o botão
  (+ Novo paciente / Editar / Editar dados).


## v20261221-20 — Produto de teste desativado + limpeza segura

- Produto de teste de R$ 1,00 **desativado por padrão** em produção:
  `TEST_PRODUCT_ENABLED=false` (ou variável ausente). O card não aparece na
  home nem na área do cliente, pagamentos `test_product` não são enviados no
  overview do cliente e `/api/test-product/status`, `/api/test-product/purchase`
  e novo checkout de teste retornam 404 `TEST_PRODUCT_DISABLED`.
- `TEST_PRODUCT_ENABLED=true` só deve ser usado temporariamente, para
  validação interna controlada; voltar para `false`/remover e reiniciar.
- Histórico financeiro de teste já confirmado é mantido no Financeiro admin,
  separado da receita; webhook/verificação continuam capazes de reconciliar
  um pagamento de teste já feito, sem liberar consulta/créditos.
- Limpeza admin: **Configurações → Ferramentas → Baixar backup JSON**;
  depois **Limpeza de dados de teste → Ver prévia da limpeza**, conferir
  elegíveis e bloqueados, digitar `LIMPAR TESTES` e executar. A limpeza apaga
  somente testes não pagos e contas/registros claramente de teste sem dados
  reais vinculados; preserva testes pagos e bloqueia qualquer conta com
  consulta/pagamento/plano/crédito não marcado como teste. Conferir a agenda:
  pré-marcação vencida expira automaticamente e libera o horário; plano ou
  consulta sem marcação de teste não é apagado pela limpeza.

## v20261221-21 — Datas em português correto + fuso no cartão de horários

- Datas longas capitalizam só a primeira letra ("Segunda-feira, 21 de
  dezembro de 2026"), sem `text-transform: capitalize` palavra a palavra
  no cartão de próximos horários, nas datas do agendamento, no resumo da
  escolha e no cabeçalho do calendário da psicóloga ("Dezembro de 2026").
- Cartão "Próximos horários" da home agora indica "(horário de Brasília)",
  como o rodapé e as telas de agendamento.

## v20261221-22 — Links diretos das páginas públicas

- Páginas públicas ganharam endereço compartilhável por hash, sem recarregar:
  `#inicio`, `#atendimentos`, `#contratacao`, `#termos`, `#entrar`,
  `#criar-conta` e `#esqueci-senha`. Abrir o link já cai na página certa
  (ex.: compartilhar Termos ou Contratação pelo Instagram/WhatsApp).
- Navegação pelo menu atualiza o endereço; botão voltar/avançar do navegador
  troca de página; título da aba e `aria-current` acompanham.
- Áreas privadas (Minha área/Minha conta) não ganham hash; quem já está
  logado e abre `#entrar`/`#criar-conta` vai para a própria área. Link de
  ativação por e-mail (`?ativar=`) e retorno de pagamento têm prioridade.
- Skip-link `#app` e hashes desconhecidos são ignorados (não trocam a página).
- Sem mudança de preços, regras ou textos comerciais. Assets v=20261221-22.

## v20261222-24 — Tema escuro legível

- Camada final autoritativa de `prefers-color-scheme: dark` em `public/styles.css` (v24): corrige conflitos das camadas anteriores que deixavam o site ilegível em dispositivos com tema escuro (cartões claros com texto claro, `--petrol` claro usado como fundo com texto branco, hero-card creme, calendário, modais, formulários, tabelas, agenda da psicóloga, pacientes e financeiro).
- Paleta escura profissional própria (fundo `#0e1719`, superfícies `#172326/#1d2d30`, texto `#f0f3ee`), `color-scheme: dark` para controles nativos (data/hora/scrollbar) e `theme-color` por esquema no `index.html`.
- Não há toggle manual no app; o site segue o tema do dispositivo. Tema claro inalterado.
- Contraste WCAG verificado por script: 30/30 pares texto/fundo ≥ 4,5:1. Assets `v=20261222-24`.

## v20261222-30 — Perfis, multi-perfil, notificações e arquivos

- Perfis canônicos: `administrador_geral`, `administrativo`, `recepcao`,
  `psicologo` e `cliente`. Contas legadas (`admin`, `finance`, `hr`,
  `reception`, `psychologist`, `client`) são migradas na inicialização para
  `role` + `roles[]`, sem apagar contas/dados e sem quebrar login/sessão.
- Um funcionário pode ter vários perfis simultâneos (checkboxes em Equipe).
  Permissões são a união dos perfis, com conflitos seguros: prontuário e
  arquivos clínicos continuam somente da psicóloga/o atribuída/o, mesmo se
  ela também for recepção/administrativo/administrador geral; quem solicita
  alteração de horário não aprova a própria solicitação.
- Administrador geral: gestão/configurações/marketing/auditoria/financeiro/
  equipe, sem anotações clínicas. Administrativo: RH (exceto criar/editar/
  desativar/convidar administrador geral ou a si; sem senha manual nem
  exclusão definitiva) e financeiro operacional. Recepção: clientes/
  pacientes manuais, agenda da clínica, link/lembrete, presença
  administrativa, marcar pago manual e lista de espera, sem financeiro
  completo/equipe/configurações/clínico. Psicóloga/o: somente própria agenda
  e pacientes atribuídos, anotações próprias e solicitação de alteração.
  Cliente permanece no site/área do cliente no mesmo link.
- Menus unem funções sem duplicar; multi-perfil alterna entre
  “Agenda da recepção” e “Minha agenda”. Matriz exibida em Equipe e
  Configurações. Enforcement é no servidor, com 403 claro e auditoria.
- Notificações internas por perfil/usuário para solicitação/decisão de
  alteração de horário e lista de espera, sem conteúdo clínico.
- Arquivos do paciente (PDF/PNG/JPG/WEBP/TXT até 2 MB): clínico somente
  psicóloga/o atribuída/o; administrativo somente psicóloga/o atribuída/o ou
  administrador geral. Backup administrativo não inclui arquivos/notificações
  nem conteúdo base64.
- Comprovantes de contas a pagar/receber: administrativo/administrador geral
  anexam, baixam e removem comprovante em Financeiro → Despesas; listagens e
  backup não expõem o conteúdo do comprovante.
- Painel com sidebar escura petróleo, dashboard/cards/tabelas limpos e
  notificações, em identidade sóbria PSI Social, mobile/PC e claro/escuro.
- Sem alteração de preços ou regras comerciais. Assets `v=20261222-30`.
