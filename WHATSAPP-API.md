# WhatsApp Cloud API — PSI Social (v146)

Painel em **Painel → WhatsApp**: conversas, histórico, resposta manual,
ligar/desligar auto-resposta por conversa e marcação "precisa de pessoa".
Auto-resposta por regras conservadoras (CRP): saudação, agendamento,
preço factual só quando perguntado, parceria de empresas, pedir humano,
opt-out e crise (CVV 188 + humano). Sem diagnóstico nem promessa.

## Variáveis (Hostinger, nunca no chat/código)
- `WHATSAPP_VERIFY_TOKEN` — inventado por nós, mesmo valor no painel da Meta
- `WHATSAPP_APP_SECRET` — segredo do app Meta (valida assinatura do webhook)
- `WHATSAPP_ACCESS_TOKEN` — token permanente de usuário do sistema
- `WHATSAPP_PHONE_NUMBER_ID` — ID do número na conta de mensageria
- `WHATSAPP_WABA_ID`, `WHATSAPP_APP_ID` — IDs (não secretos) para diagnóstico do token
- `WHATSAPP_GRAPH_VERSION=v21.0`, `WHATSAPP_AUTO_REPLY=true`
Webhook: `https://psisocialonline.com.br/api/whatsapp/webhook` (campos `messages`, `history`, `smb_message_echoes`, `smb_app_state_sync`, `standby`).

Coexistência: mensagens recebidas, enviadas pelo app/Web (ecos), contatos e histórico de até 180 dias entram no painel sem disparar auto-resposta nem não-lidas pelo histórico. O botão **Sincronizar histórico** pede contatos + histórico à Meta (`smb_app_data`); a Meta exige esse pedido em até 24h da conexão e o compartilhamento precisa ter sido aceito no app. Grupos, chamadas, status e listas de transmissão não sincronizam.

Sem essas variáveis: webhook recusa, painel avisa "API ainda não conectada"
e **nada é enviado**. Deploy desta versão não migra o número.

## Virada do número (só com backup e confirmação final do Willian)
1. Exportar/backup das conversas importantes do app e confirmar com Willian.
2. Criar portfólio empresarial + app Meta (caso de uso WhatsApp), usuário do
   sistema com token permanente e forma de pagamento na conta de mensageria.
3. Configurar webhook acima e testar com número de teste da Meta.
4. Cadastrar as variáveis na Hostinger e reiniciar; health `v141`.
5. Excluir a conta do número no WhatsApp Business app (o número sai do app
   e do WhatsApp Web — conversas passam a ser só no painel PSI Social).
6. Adicionar o número no Gerenciador do WhatsApp, confirmar por SMS/ligação,
   aguardar aprovação do nome de exibição e registrar na Cloud API.
7. Testar: mandar mensagem de outro celular, conferir auto-resposta e
   responder manualmente pelo painel.

## Limites da Meta
- Texto livre só dentro de 24h da última mensagem da pessoa; fora disso,
  template aprovado (o painel bloqueia e explica).
- Respostas de atendimento: 1.000 grátis/mês por número; depois R$ 0,035.
- Iniciar conversa (template marketing): R$ 0,3217 por mensagem entregue.

## Token e ativo real (lição 2026-12-31)
Token de usuário do sistema só enxerga os ativos atribuídos **antes** de ele ser gerado. Se a conta WhatsApp real for atribuída depois (ex.: coexistência após teste), atribua app + conta de mensageria + conta WhatsApp com controle total e **gere um token novo**, atualizando `WHATSAPP_ACCESS_TOKEN`. Diagnóstico logado: `GET /api/admin/whatsapp/diagnostic` (não expõe segredo).
