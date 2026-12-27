# PSI Social — regras para qualquer agente (Mestre ou Claude Code)

Este repositório (`arkyhan/psi-social`) está **público por decisão expressa do Willian** (para o Claude Code dele conseguir ler). Por isso: nunca commite segredo, dado real, banco ou arquivo de paciente — tudo que entrar aqui fica visível. O repositório antigo `arkyhan/Clinica` é privado e contém dados sensíveis; nunca copie nada dele para cá.

## Prioridades, nesta ordem
1. Não quebrar as regras do CRP/CFP nem criar risco para a psicóloga Bruna Rafaela Vieira Rocha, CRP 04/87168. Na dúvida, escolha a opção mais conservadora.
2. Não quebrar produção: o site já atende de verdade. Mudança só vai ao ar depois de teste local e conferência do fluxo afetado.
3. Sigilo e LGPD: administrador não vê anotações clínicas; cada perfil só acessa o que precisa.
4. Mobile primeiro: celular é a tela principal; depois tablet e PC. Sem rolagem lateral, sem botão escondido.
5. Conversão sem atrito: poucos cliques, cadastro rápido só no final do agendamento.

## Decisões que não podem ser revertidas sem o Willian pedir
- Atendimento somente online: terapia, ansiedade, depressão e infantil. **Sem terapia de casal.**
- Consulta de 50 minutos, dias úteis das 8h às 19h (último início às 18h, sessão de 50 min até 18h50), sem inícios públicos às 12h e às 13h (America/Sao_Paulo). Textos públicos dizem só "dias úteis, das 8h às 19h", sem mencionar pausa. Agendamento manual da psicóloga pode guardar horário específico fora da grade (inclusive fim de semana e minutos quebrados), mantidos feriados/fechamentos.
- Preços: primeira consulta R$ 100; demais R$ 160 (R$ 80 para agendar + R$ 80 antes). Pacote quinzenal (aprovado por Willian/Bruna em 2026-12-26): 2 consultas por R$ 200 pagos de uma vez, duas datas na compra (segunda exatamente 15 dias depois, em horário livre escolhido pelo cliente naquele dia — v132, pedido de Willian em 2026-12-27), remarcação normal por consulta e cancelamento/reembolso de cada consulta sobre R$ 100 pela escala, sem quebrar a outra; apresentação factual no agendamento, sem linguagem de promoção/desconto. Planos em créditos: Essencial 4/R$ 610 (60 dias), Continuidade 8/R$ 1.150 (90 dias), Semestral 24/R$ 3.260, Anual 48/R$ 6.140. Parcelamento em até 10x com acréscimo por conta do cliente; nunca prometa "sem juros".
- Preço não é chamariz: nada de oferta, promoção, desconto, escassez, promessa de resultado/cura ou diagnóstico do leitor. Bruna sempre identificada com nome completo, "psicóloga" e CRP antes da contratação.
- Pagamento do paciente: Mercado Pago Checkout Pro, Pix e cartão, **sem boleto para paciente**. Cliente não envia comprovante; confirmação é automática. Boleto existe só no convênio com empresas (subsídio semanal, PDF por e-mail, vencimento em 7 dias) e na ferramenta temporária de teste desligada por padrão.
- Clicar em plano só abre o pré-pagamento; pedido só nasce no "Continuar pagamento".
- Visitante agenda sem cadastro: tipo de sessão → dia → hora → modal de cadastro rápido (só nome completo, telefone/WhatsApp e e-mail — **sem CPF, sem endereço**; CPF só em cadastro de funcionário/RH e de funcionário de empresa parceira) → pré-pagamento → pagamento. Não perca as escolhas dele no caminho.
- Cliente fica na estética do site (sem cara de sistema); equipe usa o painel separado em outra aba.
- Formulários e detalhes abrem em pop-up/drawer sobre a tela atual, sem mandar a pessoa para outra tela.
- Clientes é uma tela só: quem veio do site e quem foi cadastrado manualmente aparecem juntos. Não recrie "Pacientes manuais" separado.
- Notificações: cadastrar paciente não notifica. Recepção agenda → psicóloga recebe aviso e confirma que viu. Psicóloga pede remarcação → recepção autoriza e avisa o paciente antes de a mudança valer. RH envia avisos para um funcionário ou todos.
- Avisos internos vão para o e-mail administrativo da clínica, nunca para e-mail pessoal.
- Cadastro de funcionário é passo a passo; CRP só é pedido se o cargo for psicólogo.

## Segurança do repositório
- Nunca commite `.env`, senhas, tokens, banco de dados, arquivos de pacientes, comprovantes ou dados reais. Use apenas `.env.example` com nomes de variáveis, sem valores reais.
- Nunca cole segredo em código, commit, issue ou mensagem. Segredo só nas variáveis da Hostinger / configuração segura.
- Antes de qualquer commit, confira `git status` e o diff. Se aparecer arquivo de dados ou segredo, pare e avise o Willian.

## Como trabalhar em dupla
- `main` é o que está em produção. Ninguém trabalha direto nela.
- Cada tarefa em uma branch: `mestre/<assunto>` ou `claude/<assunto>`.
- Quem fez a mudança descreve: o que mudou, como testou e o que pode quebrar. O outro revisa antes de juntar na `main`.
- Deploy na Hostinger só depois da revisão, preservando banco e variáveis, reiniciando e conferindo `/api/health` e o fluxo alterado no ar. Guarde o zip da versão anterior como rollback.
- Se os dois mexerem no mesmo arquivo, um espera o outro terminar. Nada de sobrescrever trabalho alheio sem avisar.

## Estado atual (revisado em 2026-12-26)
- Produção: https://psisocialonline.com.br (Hostinger, Node 18.x, MySQL). E-mail oficial/remetente: administrativo@psisocialonline.com.br. WhatsApp oficial da clínica: +55 31 98396-9223 (nunca o número direto da Bruna).
- Campanha de parcerias: e-mails humanos em 8 variações, custo zero em destaque, consulta normal R$ 160, colaborador R$ 60 (60/0, 30/30 ou 0/60), até 2 dependentes a R$ 100 sem custeio da empresa, limite 1/semana e 4/mês, relatório semanal do RH. Sem mencionar laudo/conteúdo clínico nem teto de gastos no e-mail. Fila de 50/dia útil com opt-out; nunca reenviar para quem saiu nem para quem já recebeu. Atrasado com data vencida é reagendado automaticamente (v133): a fila pendente é redistribuída a partir do próximo dia útil a 50/dia, descontando tentativas do dia; em 27/12 eram 25 enviados e 200 na fila (40 presos em 25/12), redistribuídos para 28, 29, 30/12 e 04/01. v134: reagendamento também no startup (sob write-lock, falha não impede subir), tick sem lock com throttle de 5 min, seed resiliente por linha, logs [campanha]/[scheduler] e /api/health com version. v135: log de startup da v134 mostrou overdue=0 apesar dos 40 queued de 25/12 — hipótese attempts>=MAX/status/campaign; reagendamento agora inclui queued atrasado independente de attempts (zera attempts ao reagendar, queued=não enviado; error/uncertain seguem com teto) e log de diagnóstico com contagens campanha/status/status+data/attempts sem e-mails.
- Valor do convênio nunca aparece na página pública "Para empresas".
- Dependências corrigidas na v121 (nodemailer 11.2.1, express 4.22.3, mysql2 3.27); Hostinger sem vulnerabilidades após a v125.
- Apresentação de parcerias: link estável https://psisocialonline.com.br/apresentacao-parceria-empresas.pdf (DM e e-mail usam o mesmo; nunca trocar por link assinado, quebrou os links já enviados na v127). PDF sem "teto" nem "consentimento expresso"; valores R$ 160 normal, R$ 60 colaborador, dependentes até 2 a R$ 100.
