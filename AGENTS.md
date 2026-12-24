# PSI Social — regras para qualquer agente (Mestre ou Claude Code)

Este repositório é **privado**. Nunca torne público, nunca copie código/dados para outro repositório e nunca compartilhe conteúdo sem autorização expressa do Willian.

## Prioridades, nesta ordem
1. Não quebrar as regras do CRP/CFP nem criar risco para a psicóloga Bruna Rafaela Vieira Rocha, CRP 04/87168. Na dúvida, escolha a opção mais conservadora.
2. Não quebrar produção: o site já atende de verdade. Mudança só vai ao ar depois de teste local e conferência do fluxo afetado.
3. Sigilo e LGPD: administrador não vê anotações clínicas; cada perfil só acessa o que precisa.
4. Mobile primeiro: celular é a tela principal; depois tablet e PC. Sem rolagem lateral, sem botão escondido.
5. Conversão sem atrito: poucos cliques, cadastro rápido só no final do agendamento.

## Decisões que não podem ser revertidas sem o Willian pedir
- Atendimento somente online: terapia, ansiedade, depressão e infantil. **Sem terapia de casal.**
- Consulta de 50 minutos, dias úteis das 8h às 19h (último início às 18h, sessão de 50 min até 18h50), sem atendimentos das 12h às 14h (America/Sao_Paulo).
- Preços: primeira consulta R$ 100; demais R$ 160 (R$ 80 para agendar + R$ 80 antes). Planos em créditos: Essencial 4/R$ 610 (60 dias), Continuidade 8/R$ 1.150 (90 dias), Semestral 24/R$ 3.260, Anual 48/R$ 6.140. Parcelamento em até 10x com acréscimo por conta do cliente; nunca prometa "sem juros".
- Preço não é chamariz: nada de oferta, promoção, desconto, escassez, promessa de resultado/cura ou diagnóstico do leitor. Bruna sempre identificada com nome completo, "psicóloga" e CRP antes da contratação.
- Pagamento Mercado Pago Checkout Pro, Pix e cartão, **sem boleto**. Cliente não envia comprovante; confirmação é automática.
- Clicar em plano só abre o pré-pagamento; pedido só nasce no "Continuar pagamento".
- Visitante agenda sem cadastro: tipo de sessão → dia → hora → modal de cadastro rápido (nome, CPF válido, e-mail, telefone) → pré-pagamento → pagamento. Não perca as escolhas dele no caminho.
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
