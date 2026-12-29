export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.4.0';
export const APP_BUILD_DATE = typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '';

export const CHANGELOG_RELEASES = [
  {
    version: '2.3.6',
    date: '29/12/2026',
    title: 'Estado "Asaas Conciliado" (desabilitado) quando todas as despesas forem conciliadas ou ignoradas',
    changes: [
      'Itens ignorados na conciliação atualizam o contador de pendentes em tempo real e deixam de contar no botão "Importar do Asaas".',
      'Quando não restarem despesas pendentes no período selecionado, o botão passa automaticamente para "✓ Asaas Conciliado" (não clicável).'
    ]
  },
  {
    version: '2.3.5',
    date: '29/12/2026',
    title: 'Melhorias na Conciliação Asaas: Edição em Lote, Vínculo de Duplicidade, Ordenação e Taxas',
    changes: [
      'Corrigida a quebra/sobreposição de texto no popup de lembrete de despesas pendentes do Asaas.',
      'Adicionada barra de edição em lote para alterar categoria (e cliente em entradas) de todos os lançamentos selecionados em 1 clique.',
      'Botão "Vincular a este custo" / "Vincular a esta receita" quando houver possível duplicidade com lançamento manual, vinculando o ID da transação Asaas sem criar duplicidade.',
      'Taxas do Asaas (como taxas de notificação WhatsApp/SMS/NFS-e) e transações já importadas não geram mais falso alerta de duplicidade entre si.',
      'Ordenação clicável (crescente/decrescente) nos títulos de todas as colunas da tabela de conciliação (Data, Descrição, Cliente, Categoria e Valor).'
    ]
  },
  {
    version: '2.3.4',
    date: '29/12/2026',
    title: 'Alerta Automático de Despesas Asaas no 1º Acesso e Memória Persistente na Nuvem',
    changes: [
      'Verificação automática de despesas pendentes no extrato Asaas ao entrar na aba Financeiro: abre um popup de lembrete no 1º acesso da sessão com prévia das saídas e botão direto para conciliar.',
      'Memória persistente sincronizada na nuvem (Supabase) para categorias e itens ignorados: aprende automaticamente por nome (exato ou parcial) e por valor exato, além de inferir pelo histórico de despesas já cadastradas.'
    ]
  },
  {
    version: '2.3.3',
    date: '29/12/2026',
    title: 'Conciliação entre Projeções Manuais (Receitas Extras) e Cobranças Reais do Asaas',
    changes: [
      'Detecção automática de duplicidade quando uma cobrança real do Asaas (mesmo em nome de outro pagador) coincide com uma Receita Extra projetada no mês, oferecendo conciliação em 1 clique.',
      'Ao conciliar, a projeção manual daquele mês é baixada (sem duplicar no total do Financeiro nem do Dashboard) e o pagamento real do Asaas passa a compor o cliente vinculado com a etiqueta "Conciliado (via Pagador)" e opção de desfazer.',
      'Botão manual "Conciliar" disponível também dentro do modal de Detalhes do Cliente para vincular qualquer projeção a uma cobrança real mesmo quando houver pequena diferença de valor.'
    ]
  },
  {
    version: '2.3.2',
    date: '29/12/2026',
    title: 'Correção de Renovação e Radar de Saídas para Clientes com Múltiplas Assinaturas',
    changes: [
      'Corrigido falso positivo em alreadyRenewed: uma assinatura menor paralela do mesmo cliente não oculta mais o alerta de renovação de uma assinatura principal encerrada/vencendo.',
      'Radar de receitas que saíram (cards com opacidade reduzida) agora detecta também saídas parciais de assinaturas específicas quando o cliente mantém outra cobrança menor ativa no mês.'
    ]
  },
  {
    version: '2.3.1',
    date: '29/12/2026',
    title: 'Sincronização Automática do Asaas no Acesso, Assinaturas Inativas/Expiradas e Ajuste de Parcelas na Renovação',
    changes: [
      'Sincronização automática do Asaas ao acessar o sistema (com deduplicação em voo e atualização em tempo real do Dashboard e Financeiro sem precisar clicar em "Sincronizar Asaas").',
      'Busca de assinaturas INACTIVE além de EXPIRED (últimos 90 dias) usando a data da última cobrança quando o Asaas omite endDate/nextDueDate, garantindo alertas de renovação no topo e exibição no radar de receitas que saíram.',
      'Assistente de renovação preserva contratos de 12 meses (quando a assinatura anterior tinha 11 parcelas após 1ª fatura avulsa) e exibe exatamente quantas parcelas serão criadas na assinatura Asaas.'
    ]
  },
  {
    version: '2.3.0',
    date: '29/12/2026',
    title: 'Conciliação do Extrato Asaas (Despesas e Entradas Avulsas), Parcela da Assinatura e Radar de Saídas',
    changes: [
      'Conciliação de Despesas do Asaas: novo botão "Importar do Asaas" na aba Custos & Despesas que consulta o extrato financeiro (GET /v3/financialTransactions) via proxy seguro, sugere categorias automaticamente (com memória de aprendizados), detecta possíveis duplicidades de mesmo valor no mês e permite editar, ignorar ou confirmar o lançamento em lote.',
      'Conciliação de Entradas Avulsas do Asaas: novo botão "Conciliar Entradas" na aba Receitas para identificar PIX e transferências recebidas fora de cobranças/assinaturas, vincular ao cliente e categoria corretos e lançar como receita extra conciliada sem duplicação.',
      'Numeração de Parcelas de Assinatura: badge discreto (ex: 1/10 ou #3) ao lado do nome do cliente na prévia de receitas (Por Cliente, Por Cobrança e Detalhes do Cliente).',
      'Indicador Visual de Receitas que Saíram: clientes com receita no mês anterior e zerados no mês atual aparecem em cards com opacidade reduzida ao final da lista de Receitas (sem alterar o total do mês), indicando o motivo e o valor do mês anterior.'
    ]
  },
  {
    version: '2.2.1',
    date: '28/12/2026',
    title: 'Correção no Agendamento Automático de NFS-e ao Gerar Cobrança no Asaas',
    changes: [
      'Corrigido erro "Can\'t find variable: token" (e referência obsoleta a env) ao chamar scheduleAsaasInvoiceForPayment após a migração do Asaas para proxy 100% backend-only.'
    ]
  },
  {
    version: '2.2.0',
    date: '07/12/2026',
    title: 'Servidor MCP v2.2 (Read-Only Definitivo) — Lista Única Somente-Leitura, Competência Real e Paginação Completa',
    changes: [
      'Política definitiva somente-leitura para toda identidade (inclusive admin): lista permitida única de 25 ferramentas de consulta governando catálogo (tools/list), capacidades (get_capabilities) e execução (executeTool), bloqueando qualquer escrita, envio ou sincronização forçada via MCP sem afetar as ações da interface.',
      'Substituição de sync_financial_sources por get_financial_sources_status, adição de consultas por ID (get_timesheet_entry, get_freelancer_task, get_planyway_import_result) e distinção explícita de sourceKind (persisted_record, reconstructed_calculation, pure_csv_analysis, history_unavailable).',
      'Correção de competência real vs vencimento (com separação de registros sem competência confiável e opt-in includeEstimatedCompetence), validação de vigência de despesas recorrentes, resolução estritamente passiva de credenciais Asaas/MCP em leitura e paginação completa sem truncagem silenciosa.'
    ]
  },
  {
    version: '2.1.0',
    date: '07/12/2026',
    title: 'Servidor MCP v2.1 — Correções da Auditoria Codex, Artefatos PDF/CSV, Escritas Seguras e Homologação QA',
    changes: [
      'Correções de leitura auditadas: DRE submensal com rateio exato em centavos (despesas pontuais respeitam datas exatas e referência mensal integral separada como não aditiva), renovações/MRR separando activeMrrAtRisk de assinaturas EXPIRED, busca direta de cobranças em get_charge e alertas OVERDUE rápidos sem timeout HTTP 504.',
      'Contrato MCP endurecido: outputSchema JSON Schema publicado em todas as 31 ferramentas, filtros explícitos category/billability no timesheet (rejeitando type=billable com erro acionável), política explícita de importação parcial do Planyway em 3 etapas com validação de mappingsHash e consulta por importId.',
      'Fluxos completos de escrita e homologação: upsert_client com histórico contratual e VERSION_CONFLICT, manage_timesheet_entries (incluindo prévia/commit em lote), manage_freelancer_task com máquina de estados, artefatos PDF/CSV recuperáveis em /api/mcp/artifacts/:id, reconciliação pós-aceite, coalescência de concorrência, isolamento multiempresa, auditoria (get_audit_log) e servidor QA sintético (npm run mcp:staging).'
    ]
  },
  {
    version: '2.0.0',
    date: '07/12/2026',
    title: 'Servidor MCP v2.0 — Paridade Completa de Interface, Cobranças por Cliente, Prévias e Escopos',
    changes: [
      'Corrigidos os bugs de paridade detectados em 07/12/2026: list_clients/entries agora usam schema real canônico (nunca engolem erro de fonte como lista vazia), get_financial_summary respeita monthsPast=0 e monthsFuture=0, e buscas do Asaas usam janela estreita com cache por período para eliminar timeouts.',
      'Novas ferramentas de cobranças: list_charges, get_charge e get_billing_by_client com agrupamento no servidor antes da paginação, IDs estáveis, vínculo estrito por ID/CNPJ (sem matching ambíguo por nome), detecção de homônimos e separação Asaas vs fora do Asaas.',
      'Paridade completa com todas as telas: get_capabilities, get_client, get_dashboard_metrics (reconciliando Competência vs Financeiro), get_dre_breakdown, list_subscriptions, list_freelancers_and_tasks, get_system_config_summary, sync_financial_sources e fluxos prévia+confirmação com escopos e idempotência (Planyway CSV, Demonstrativo/Cobrança e Fechamento de Prestador).'
    ]
  },
  {
    version: '1.13.0',
    date: '07/12/2026',
    title: 'Servidor MCP (Model Context Protocol) & API REST Somente Leitura para Agentes de IA',
    changes: [
      'Novo servidor MCP Streamable HTTP (/api/mcp) e API REST (/api/ai/*) 100% somente leitura, permitindo conectar Claude, Codex, Gemini ou n8n ao Timesheet e Financeiro para perguntas e insights em tempo real.',
      '7 ferramentas analíticas prontas: visão executiva mensal, clientes, horas do timesheet, rentabilidade (R$/h), fluxo de caixa histórico/projetado, alertas (atrasos e renovações) e despesas/freelancers.',
      'Blindagem completa: chave dedicada 256-bit armazenada criptografada em AES-256-GCM no backend (ou via MCP_API_KEY), bloqueio de chave na URL, rate-limit por IP (60 req/min), auditoria de uso e painel dedicado em Configurações → API & MCP (IA) com snippets prontos.'
    ]
  },
  {
    version: '1.12.0',
    date: '07/12/2026',
    title: 'Gestão de Usuários com Permissões por Tela, Submenus em Configurações e Status de Integrações',
    changes: [
      'Nova tela "Usuários & Permissões" em Configurações: crie, edite, ative/inative e exclua usuários com permissão granular por menu (Dashboard, Clientes, Timesheet, Relatórios, Financeiro, Prestadores e Configurações) e senhas criptografadas em AES-256-GCM no backend.',
      'Reorganização completa de Configurações com submenu lateral expansível e barra superior em 6 seções (Empresa & Geral, Usuários & Permissões, Categorias, Banco Supabase, Asaas & Fiscal e E-mail & WhatsApp), eliminando a rolagem extensa.',
      'Removido o banner "Online (Supabase)" do topo da barra lateral e adicionado indicador discreto no rodapé com bolinhas de status em tempo real (verde/amarelo/vermelho) para Supabase, Asaas e Evolution API.'
    ]
  },
  {
    version: '1.11.1',
    date: '07/12/2026',
    title: 'Migração Automática do Cofre AES-256 ao Ativar SESSION_SECRET',
    changes: [
      'Adicionada rotação automática transparente no backend: ao ativar SESSION_SECRET no servidor, a senha de administrador e a chave Asaas criptografadas anteriormente são descriptografadas da chave legada e re-criptografadas automaticamente com o novo SESSION_SECRET (sem travar o login).',
      'Corrigida a mensagem de erro na tela de login para diferenciar corretamente senha incorreta de usuário inexistente.'
    ]
  },
  {
    version: '1.11.0',
    date: '07/12/2026',
    title: 'Blindagem de Segurança Asaas (100% Backend, Zero Exposição no Navegador)',
    changes: [
      'Todas as chamadas à API do Asaas foram encapsuladas no backend Node.js (/api/asaas/proxy), eliminando os proxies diretos do Nginx e removendo qualquer envio de Referer, Origin ou User-Agent de navegador ao Asaas.',
      'Chave de API do Asaas removida 100% do navegador (localStorage e tráfego HTTP), passando a operar exclusivamente no servidor via variável de ambiente ASAAS_API_KEY ou cofre criptografado AES-256-GCM.',
      'Autenticação de Administrador migrada para sessão assinada no servidor via Cookie HttpOnly (HMAC-SHA256) com rate-limit contra força bruta, removendo senhas padrão do código do frontend e protegendo todas as rotas administrativas (/api/asaas/*, SMTP, Evolution e Alertas).',
      'Whitelist estrita de endpoints Asaas no backend e cabeçalhos HTTP de segurança (Referrer-Policy: no-referrer, X-Content-Type-Options: nosniff, X-Frame-Options: SAMEORIGIN) adicionados ao Nginx.'
    ]
  },
  {
    version: '1.10.0',
    date: '06/12/2026',
    title: 'Correção Receitas Extras, Botão no Financeiro e Gestão de Categorias Financeiras',
    changes: [
      'Corrigido erro que deixava a tela em branco ao clicar em "+ Receita Extra" no Dashboard (regra de hooks corrigida e modal extraído para componente reutilizável).',
      'Adicionado botão "+ Receita Extra" também no cabeçalho da aba Financeiro, sincronizado em tempo real com o Dashboard e alinhado à mesma chave de cache do Asaas.',
      'Novos painéis em Configurações para cadastrar, editar e excluir Categorias de Receitas Extras e Categorias de Despesas / Custos, sincronizados na nuvem (Supabase) e refletidos automaticamente nos formulários.'
    ]
  },
  {
    version: '1.9.2',
    date: '06/12/2026',
    title: 'Paridade Exata de Faturamento entre Dashboard e Financeiro',
    changes: [
      'Card "Faturamento do Período" do Dashboard agora usa o mesmo motor unificado do Financeiro (Asaas do mês + Projeções + Fixos fora do Asaas + Receitas Extras), batendo centavo por centavo entre as duas telas.',
      'Mantida a análise de Rentabilidade por Cliente (Taxa Efetiva R$/h) por competência do Timesheet, com referência comparativa exibida no subtítulo do card.'
    ]
  },
  {
    version: '1.9.1',
    date: '06/12/2026',
    title: 'Cruzamento Unificado Dashboard ↔ Financeiro e Filtro no Popup de Cliente',
    changes: [
      'Unificação automática de Receitas Extras com clientes do Asaas (por ID, CNPJ ou nome): receitas extras como assessoria comercial agora aparecem dentro da mesma linha e popup do cliente no Financeiro.',
      'Integração automática de Contratos Fixos fora do Asaas (ex: Fee Fixo mensal da Blue Smoke) no Financeiro e proteção contra duplicidade no Dashboard quando houver receita recorrente mensal de mesmo valor.',
      'Popup de detalhes do cliente no Financeiro agora abre respeitando rigorosamente o período filtrado no topo (com botão opcional para alternar para o Histórico Completo).'
    ]
  },
  {
    version: '1.9.0',
    date: '06/12/2026',
    title: 'Alertas WhatsApp (Atrasos & Régua Renovação), Histórico Anual Asaas e Melhorias no Financeiro',
    changes: [
      'Ampliação da sincronização do Asaas para últimos 14 meses (até 3.000 cobranças), corrigindo a soma anual completa no filtro de período.',
      'Notificações automáticas via WhatsApp (Evolution API) rodando diariamente às 09h: faturas vencidas (OVERDUE) e régua de renovação (30, 15, 7, 5, 3, 2, 1 dia e vencidas há 1, 3 e 5 dias), parando automaticamente ao renovar ou cancelar.',
      'Detecção de assinaturas vencidas não renovadas com botão para marcar como "Cancelada / Não renovou" (e opcionalmente inativar o cliente).',
      'Cards KPI clicáveis filtrando automaticamente Receitas, Custos, DRE Líquido ou Atrasos abaixo do gráfico.',
      'Calendários nativos (Data Início / Data Fim) no Período Personalizado + botão rápido do Ano atual, e correção da oscilação do gráfico de linhas (agora abre popup limpo ao clicar em qualquer mês).'
    ]
  },
  {
    version: '1.8.1',
    date: '06/12/2026',
    title: 'Receitas Fixas Recorrentes Contínuas (Fora do Asaas)',
    changes: [
      'Adicionada opção "Recorrente Mensal (Contínuo / Sem fim)" nas Receitas Extras (ex: ganho fixo mensal de R$ 3.500,00 da Blue Smoke fora do Asaas), refletindo automaticamente tanto no Dashboard quanto na projeção mês a mês do Financeiro.'
    ]
  },
  {
    version: '1.8.0',
    date: '06/12/2026',
    title: 'Renovação de Assinaturas com IPCA 12m, Gráfico de Linhas e Custos/Lucro',
    changes: [
      'Assistente de Renovação ao clicar em assinaturas vencendo: busca automática do IPCA acumulado de 12 meses (Banco Central), suporte a % adicional (ex: IPCA + 5%), 1ª fatura com texto de renovação/reajuste e nova assinatura recorrente com o texto padrão.',
      'Gráfico de linhas mês a mês (3 meses atrás e +6/+12 meses à frente) comparando Faturamento Bruto, Custos e Lucro Líquido, mantendo na projeção futura todas as assinaturas ativas (mesmo as próximas do vencimento) com opção de excluir manualmente.',
      'Filtros gerais no topo do Financeiro (Mês Atual, Último Mês, Selecionar Mês e Período Personalizado).',
      'Gestão de Custos & Despesas (recorrentes mensais, pontuais e parcelados + soma opcional de Freelancers) com cálculo de Faturamento Bruto, Gastos, Faturamento Líquido e % de Lucro salvos na nuvem.'
    ]
  },
  {
    version: '1.7.0',
    date: '06/12/2026',
    title: 'Módulo Financeiro & Fluxo de Caixa (Sincronizado com o Asaas)',
    changes: [
      'Novo menu lateral "Financeiro" com previsibilidade de faturamento mês a mês (6 ou 12 meses) sincronizada direto com cobranças e assinaturas ativas do Asaas.',
      'Alerta automático de assinaturas vencendo nos próximos 30 dias (ou 60 dias) com badge na barra lateral para lembrar de reajustar e renovar contratos.',
      'Gráfico interativo por mês (Recebido, Pendente, Projeção de Assinaturas e Em Atraso) com clique em cada mês, cliente ou cobrança para ver o detalhamento completo e link direto da fatura no Asaas.'
    ]
  },
  {
    version: '1.6.0',
    date: '05/12/2026',
    title: 'Receitas Extras por Cliente no Dashboard (Pontual e Recorrente)',
    changes: [
      'Adicionado botão "+ Receita Extra" no Dashboard para lançar dividendos, assessorias comerciais, projetos fechados ou bônus por cliente.',
      'Suporte a receitas pontuais (1 mês) ou recorrentes por período (ex: 3 meses consecutivos cadastrados uma única vez).',
      'Faturamento total do período, ranking de clientes e retorno real (R$/h) agora somam automaticamente Fee Fixo + Jobs Faturáveis + Receitas Extras do mês, salvos na nuvem (Supabase).'
    ]
  },
  {
    version: '1.5.0',
    date: '05/12/2026',
    title: 'Timesheet: Filtro por Mês, Subtotal Dinâmico e Ações em Massa',
    changes: [
      'Filtro de clientes no Timesheet agora exibe apenas os clientes com consumo de horas no mês selecionado.',
      'Barra de subtotal dinâmico e rodapé da tabela atualizados em tempo real conforme os filtros (total, faturáveis, internos e selecionados).',
      'Checkboxes de seleção individual e em massa ("Selecionar todos") com barra de ações em lote: Renomear (substituir tudo, localizar/substituir ou prefixo), Alterar Horas, Alterar Tipo (Billable/Interno), Mover Cliente, Alterar Data e Excluir selecionados.'
    ]
  },
  {
    version: '1.4.1',
    date: '04/12/2026',
    title: 'Memória Permanente de Vínculos do Planyway (Nuvem)',
    changes: [
      'Os vínculos entre Quadros do Planyway e Clientes (incluindo quadros ignorados) agora são salvos automaticamente na nuvem (Supabase) e reutilizados em todas as próximas importações.',
      'Correspondência automática de nomes melhorada ignorando acentos (ex: "Débora Deodatto" vincula automaticamente a "DEBORA DEODATTO").',
      'Tag visual "✓ Lembrado" indicando quadros já reconhecidos de importações anteriores.'
    ]
  },
  {
    version: '1.4.0',
    date: '04/12/2026',
    title: 'Importação Planyway PT-BR, Controle de Versão & Logout Visível',
    changes: [
      'Corrigido bloqueio ao reenviar o mesmo arquivo CSV no importador do Planyway.',
      'Adicionado suporte completo a cabeçalhos em português do Planyway (Quadro, Cartão, Sem cartão) e separador TAB.',
      'Botão "Sair" destacado no rodapé da barra lateral para facilitar o logout.',
      'Controle de versão real (package.json + data de build) com histórico de alterações (Changelog) clicável na sidebar.'
    ]
  },
  {
    version: '1.3.0',
    date: '04/12/2026',
    title: 'Configurações na Nuvem (Supabase) & Webhook de ISS para Automação',
    changes: [
      'Sincronização em nuvem (tabela system_settings no Supabase) de chaves Asaas, SMTP, Evolution API, ISS, templates e dados da empresa.',
      'Criada API/Webhook autenticada (GET/POST /api/fiscal/iss-rates) para atualização mensal automática das alíquotas de ISS via Claude ou n8n.',
      'Auto Deploy via HTTPS configurado entre GitHub (main) e Easypanel.'
    ]
  },
  {
    version: '1.2.0',
    date: '06/11/2026',
    title: 'Portal Nacional da NFS-e & Alíquotas Separadas (Prestador vs. Tomador)',
    changes: [
      'Adequação do agendamento de NFS-e no Asaas ao Portal Nacional (municipalServiceId: null + municipalServiceCode).',
      'Separação completa entre a alíquota mensal de ISS do Prestador (Configurações) e a alíquota do Tomador (Cadastro do Cliente), com precisão de 6 casas decimais.',
      'Correção do erro isTomadorIss na geração de cobranças pelo módulo Relatórios/Faturas.'
    ]
  },
  {
    version: '1.1.0',
    date: '15/10/2026',
    title: 'Modo Sigilo, Portal de Prestadores & Integrações',
    changes: [
      'Modo Sigilo expandido para Timesheet, contatos de clientes, prestadores e totais.',
      'Envio direto de demonstrativos via SMTP com anexo PDF e notificações via Evolution API (WhatsApp).'
    ]
  }
];
