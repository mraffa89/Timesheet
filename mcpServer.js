import crypto from 'crypto';
import {
  ALL_MCP_SCOPES,
  DEFAULT_CURRENCY,
  DEFAULT_MCP_SCOPES,
  DEFAULT_TIMEZONE,
  McpDomainError,
  RECEIVED_STATUSES,
  REFUNDED_OR_VOID_STATUSES,
  addMonthsYm,
  advanceDateByCycle,
  assertScope,
  buildClientIdentityIndex,
  cleanDigits,
  createRequestId,
  diffDaysIso,
  fromCents,
  getCurrentMonthKey,
  getLastDayOfMonth,
  getNowIsoBrt,
  getTodayIsoBrt,
  hashCanonicalPayload,
  isExpenseActiveInMonth,
  isRevenueActiveInMonth,
  normalizeAsaasChargeStatus,
  normalizeText,
  paginateList,
  parseOptionalInt,
  round2,
  toCents
} from './server/domain/mcpContract.js';
import {
  getBillingByClientService,
  getChargeService,
  listChargesService
} from './server/domain/billingService.js';
import {
  analyzePlanywayCsvService,
  getClientDetailService,
  getDashboardMetricsService,
  getDreBreakdownService,
  getSystemConfigSummaryService,
  listFreelancersAndTasksService,
  listSubscriptionsService,
  previewFreelancerClosingService,
  previewInvoiceStatementService
} from './server/domain/operationsService.js';

// ═══════════════════════════════════════════════════════════════
// Timesheet MCP Server v2.1 (Audit Hardened + Full Parity)
// - Preserves all 7 original tools + billing + full read/write parity
// - Emits JSON Schema outputSchema on every tool (MCP 2025-03-26)
// - Fast direct get_charge + fast OVERDUE alerts + latency budgets
// - Multi-tenant isolation, concurrency locks, idempotency, artifacts & audit
// ═══════════════════════════════════════════════════════════════

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_SERVER_NAME = 'timesheet-matheus-raffa';
const MCP_SERVER_VERSION = '2.2.0-readonly';
const MCP_OPERATION_MODE = 'read_only_enforced';
const BACKEND_USER_AGENT = 'MatheusRaffa-Timesheet-Backend/2.2.0-readonly (Node.js)';
const TENANT_ID = 'mhb-raffa';

export const LATENCY_BUDGET_MS = {
  get_capabilities: 300,
  list_clients: 1000,
  get_timesheet_report: 1500,
  get_charge_warm: 200,
  get_charge_cold: 2500,
  list_charges: 3000,
  get_billing_by_client: 3000,
  get_financial_summary_single_month: 2500,
  get_financial_alerts: 3500,
  get_dre_breakdown: 3000
};

const VALID_TASK_TRANSITIONS = {
  pending: ['in_progress', 'delivered', 'cancelled'],
  in_progress: ['delivered', 'pending', 'cancelled'],
  delivered: ['paid', 'in_progress'],
  paid: [], // Estado terminal administrativo
  cancelled: ['pending']
};

const apiRateMap = new Map();
const authFailMap = new Map();

function checkApiRateLimit(ip) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const entry = apiRateMap.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  entry.count += 1;
  apiRateMap.set(ip, entry);
  if (entry.count > 240) {
    throw new McpDomainError('RATE_LIMITED', 'Limite de requisições excedido (máx. 240/min por IP).', { statusCode: 429, retryable: true });
  }
}

function checkAuthFailRateLimit(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = authFailMap.get(ip);
  if (entry && now <= entry.resetAt && entry.count >= 15) {
    throw new McpDomainError('AUTH_RATE_LIMITED', 'Muitas tentativas com chave inválida. Tente novamente em 15 minutos.', { statusCode: 429, retryable: true });
  }
}

function recordAuthFail(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = authFailMap.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 1;
    entry.resetAt = now + windowMs;
  } else {
    entry.count += 1;
  }
  authFailMap.set(ip, entry);
}

function timingSafeStrEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function extractBearerOrApiKey(req) {
  const authHeader = String(req.headers?.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) return authHeader.slice(7).trim();
  const xKey = String(req.headers?.['x-api-key'] || '').trim();
  if (xKey) return xKey;
  return '';
}

// Helper padrão de outputSchema compatível com MCP 2025-03-26 (também aceita envelope de erro)
function makeOutputSchema(specificProps = {}, requiredFields = []) {
  return {
    type: 'object',
    properties: {
      metric: { type: 'string' },
      asOf: { type: 'string' },
      requestId: { type: 'string' },
      timezone: { type: 'string' },
      currency: { type: 'string' },
      latencyMs: { type: 'number' },
      ...specificProps
    },
    required: requiredFields,
    additionalProperties: true
  };
}

// ═══════════════════════════════════════════════════════════════
// Catálogo Completo de Tools MCP v2.1 (com outputSchema explícito!)
// ═══════════════════════════════════════════════════════════════

export const MCP_TOOLS = [
  {
    name: 'get_capabilities',
    requiredScope: 'read',
    externalEffect: 'none',
    description: 'Retorna servidor, versão, ambiente, empresa/tenant, escopos efetivos, orçamento de latência, topologia da fonte de dados e ferramentas habilitadas.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: makeOutputSchema({
      server: { type: 'object' },
      tenantId: { type: 'string' },
      identity: { type: 'object' },
      environment: { type: 'string' },
      latencyBudgetMs: { type: 'object' },
      availableToolsCount: { type: 'number' },
      availableTools: { type: 'array' }
    }, ['server', 'tenantId', 'identity', 'environment', 'availableToolsCount'])
  },
  {
    name: 'get_executive_overview',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Visão executiva consolidada de um mês: faturamento bruto financeiro, custos, lucro líquido, horas no Timesheet e resumo de alertas alinhado com list_subscriptions e get_financial_alerts.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (padrão: mês atual).' },
        asOfDate: { type: 'string', description: 'Data de avaliação opcional YYYY-MM-DD para testes determinísticos.' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      month: { type: 'string' },
      activeClientsCount: { type: 'number' },
      timesheet: { type: 'object' },
      financial: { type: 'object' },
      alertsSummary: { type: 'object' }
    }, ['month', 'timesheet', 'financial', 'alertsSummary'])
  },
  {
    name: 'list_clients',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista clientes cadastrados no Timesheet com contrato, fee fixo, valor/hora, versão e status ativo.',
    inputSchema: {
      type: 'object',
      properties: {
        activeOnly: { type: 'boolean', description: 'Se true (padrão), filtra apenas clientes ativos.' },
        search: { type: 'string', description: 'Filtro por nome ou CNPJ.' },
        limit: { type: 'number' },
        cursor: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      totalClients: { type: 'number' },
      totalItems: { type: 'number' },
      returnedCount: { type: 'number' },
      nextCursor: { type: ['string', 'null'] },
      clients: { type: 'array' }
    }, ['totalClients', 'clients'])
  },
  {
    name: 'get_timesheet_report',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Consulta horas do Timesheet por período, cliente, texto, categoria (category ou type legado) e faturabilidade (billability: all|billable|internal ou billable: true|false). Preserva duração exata sem arredondamento cumulativo.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM.' },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        endDate: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        clientName: { type: 'string' },
        clientId: { type: 'string' },
        search: { type: 'string' },
        category: { type: 'string', description: 'Categoria da demanda (ex: Digital, Landing Page / Site).' },
        type: { type: 'string', description: 'Alias legado para category (ex: Digital). Para filtrar faturáveis/internas use billability.' },
        billability: { type: 'string', enum: ['all', 'billable', 'internal'], description: 'Filtro inequívoco de faturabilidade: all, billable ou internal.' },
        billable: { type: 'boolean', description: 'Atalho booleano equivalente a billability=billable (true) ou internal (false).' },
        limit: { type: 'number' },
        cursor: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      period: { type: 'object' },
      unit: { type: 'string' },
      totalEntries: { type: 'number' },
      totalHours: { type: 'number' },
      billableHours: { type: 'number' },
      internalHours: { type: 'number' },
      byClient: { type: 'array' },
      recentEntries: { type: 'array' }
    }, ['period', 'totalHours', 'billableHours', 'internalHours', 'recentEntries'])
  },
  {
    name: 'get_client_profitability',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Rentabilidade por cliente em um mês (competência): horas gastas, fee fixo, jobs extras, receitas extras, faturamento total e taxa efetiva (R$/h).',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string' },
        sortBy: { type: 'string', enum: ['effectiveRate', 'billing', 'hours'] }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      month: { type: 'string' },
      clientsCount: { type: 'number' },
      totalHours: { type: 'number' },
      totalCompetenceBilling: { type: 'number' },
      ranking: { type: 'array' }
    }, ['month', 'clientsCount', 'ranking'])
  },
  {
    name: 'get_financial_summary',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Fluxo de caixa mês a mês (Asaas + fixos fora Asaas + extras - custos). Respeita monthsPast=0 e monthsFuture=0.',
    inputSchema: {
      type: 'object',
      properties: {
        monthsPast: { type: 'number' },
        monthsFuture: { type: 'number' },
        month: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      range: { type: 'object' },
      totals: { type: 'object' },
      months: { type: 'array' }
    }, ['range', 'totals', 'months'])
  },
  {
    name: 'get_financial_alerts',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Alertas financeiros rápidos (usa filtro OVERDUE direto no provedor): faturas vencidas e assinaturas ativas vencendo na janela (separadas de expiradas sem renovação).',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number', description: 'Janela de dias futuros (padrão: 30, máx: 120).' },
        asOfDate: { type: 'string', description: 'Data de avaliação opcional YYYY-MM-DD.' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      overdueCount: { type: 'number' },
      overdueTotalValue: { type: 'number' },
      overduePayments: { type: 'array' },
      activeRenewingInWindowCount: { type: 'number' },
      activeMrrAtRisk: { type: 'number' },
      expiredUnrenewedCount: { type: 'number' },
      expiredUnrenewedMonthlyValue: { type: 'number' }
    }, ['overdueCount', 'overduePayments', 'activeMrrAtRisk'])
  },
  {
    name: 'get_expenses_and_freelancers',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Despesas manuais e custos de freelancers de um mês.',
    inputSchema: {
      type: 'object',
      properties: { month: { type: 'string' } },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      month: { type: 'string' },
      totalExpenses: { type: 'number' },
      manualExpenses: { type: 'array' },
      freelancerCosts: { type: 'array' }
    }, ['month', 'totalExpenses'])
  },
  {
    name: 'list_charges',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista cobranças individuais (Asaas, projeções deduplicadas e receitas fora do Asaas) com agregação no servidor antes da paginação.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string' },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        dateBasis: { type: 'string', enum: ['due_date', 'payment_date', 'competence'] },
        includeEstimatedCompetence: { type: 'boolean', description: 'Opt-in (padrão false): quando dateBasis=competence, inclui cobranças sem competência confiável usando vencimento como estimativa.' },
        clientId: { type: 'string' },
        search: { type: 'string' },
        status: { type: 'string', enum: ['all', 'paid', 'pending', 'overdue', 'projected', 'extra', 'cancelled', 'refunded'] },
        source: { type: 'string', enum: ['all', 'asaas', 'asaas_all', 'off_asaas', 'extra_revenue', 'off_asaas_fixed', 'subscription_projection'] },
        linkStatus: { type: 'string', enum: ['all', 'linked', 'asaas_only', 'local_only'] },
        activeFilter: { type: 'string', enum: ['all', 'active_asaas', 'active_local', 'with_charges_in_period'] },
        includeOffAsaas: { type: 'boolean' },
        includeProjectedSubscriptions: { type: 'boolean' },
        includeLinks: { type: 'boolean' },
        limit: { type: 'number' },
        cursor: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      period: { type: 'object' },
      summary: { type: 'object' },
      totalItems: { type: 'number' },
      returnedCount: { type: 'number' },
      nextCursor: { type: ['string', 'null'] },
      charges: { type: 'array' }
    }, ['period', 'summary', 'charges'])
  },
  {
    name: 'get_charge',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura Rápida] Detalhe de uma cobrança pelo chargeId (cache quente em <200ms ou consulta direta GET /payments/:id no Asaas sem varrer 25 meses). Diferencia NOT_FOUND, OUT_OF_LOADED_WINDOW e SOURCE_UNAVAILABLE.',
    inputSchema: {
      type: 'object',
      properties: {
        chargeId: { type: 'string' },
        cacheOnly: { type: 'boolean', description: 'Se true, consulta apenas o cache carregado e retorna OUT_OF_LOADED_WINDOW se estiver fora da janela.' }
      },
      required: ['chargeId'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      cacheState: { type: 'string' },
      charge: { type: 'object' }
    }, ['cacheState', 'charge'])
  },
  {
    name: 'get_billing_by_client',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Agrupa cobranças e receitas por cliente no servidor sobre todo o conjunto filtrado antes da paginação.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string' },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        dateBasis: { type: 'string', enum: ['due_date', 'payment_date', 'competence'] },
        includeEstimatedCompetence: { type: 'boolean', description: 'Opt-in (padrão false): quando dateBasis=competence, inclui cobranças sem competência confiável usando vencimento como estimativa.' },
        clientId: { type: 'string' },
        search: { type: 'string' },
        status: { type: 'string', enum: ['all', 'paid', 'pending', 'overdue', 'projected', 'extra', 'cancelled', 'refunded'] },
        source: { type: 'string', enum: ['all', 'asaas', 'asaas_all', 'off_asaas', 'extra_revenue', 'off_asaas_fixed', 'subscription_projection'] },
        linkStatus: { type: 'string', enum: ['all', 'linked', 'asaas_only', 'local_only'] },
        activeFilter: { type: 'string', enum: ['all', 'active_asaas', 'active_local', 'with_charges_in_period'] },
        includeOffAsaas: { type: 'boolean' },
        includeProjectedSubscriptions: { type: 'boolean' },
        compact: { type: 'boolean' },
        limit: { type: 'number' },
        cursor: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      period: { type: 'object' },
      summary: { type: 'object' },
      totalItems: { type: 'number' },
      returnedCount: { type: 'number' },
      nextCursor: { type: ['string', 'null'] },
      clients: { type: 'array' }
    }, ['period', 'summary', 'clients'])
  },
  {
    name: 'get_client',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Detalha um cliente: contrato, histórico, regras ISS, vínculo Asaas com procedência, assinaturas e receitas extras.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string' },
        search: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      client: { type: 'object' },
      ambiguousCandidates: { type: 'array' }
    }, ['metric'])
  },
  {
    name: 'get_dashboard_metrics',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Reproduz o Dashboard e reconcilia explicitamente Competência vs Financeiro por vencimento.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string' },
        sortBy: { type: 'string', enum: ['hours', 'billing', 'effectiveRate'] }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      month: { type: 'string' },
      reconciliation: { type: 'object' },
      timesheetIndicators: { type: 'object' },
      costAndMargin: { type: 'object' },
      clientRanking: { type: 'array' }
    }, ['month', 'reconciliation', 'clientRanking'])
  },
  {
    name: 'get_dre_breakdown',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] DRE detalhado com rateio determinístico exato em centavos para intervalos submensais (ex: 1–5 + 6–25 + 26–31 = mês inteiro), separando despesas datadas de referência mensal não aditiva.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string' },
        startDate: { type: 'string' },
        endDate: { type: 'string' },
        includeFreelancers: { type: 'boolean' },
        includeExtraRevenues: { type: 'boolean' },
        includeRecords: { type: 'boolean' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      period: { type: 'object' },
      isSubMonthInterval: { type: 'boolean' },
      dre: { type: 'object' },
      nonAdditiveMonthlyReference: { type: 'object' },
      drillDown: { type: 'object' }
    }, ['period', 'dre', 'nonAdditiveMonthlyReference'])
  },
  {
    name: 'list_subscriptions',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista assinaturas com status original, classificação derivada (active_renewing_soon, expired_unrenewed, already_renewed, cancelled), vínculo de renovação e MRR ativo em risco sem contaminação de expiradas.',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number' },
        onlyExpiring: { type: 'boolean' },
        asOfDate: { type: 'string', description: 'Data de avaliação opcional YYYY-MM-DD.' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      evaluationDate: { type: 'string' },
      summary: { type: 'object' },
      subscriptions: { type: 'array' }
    }, ['evaluationDate', 'summary', 'subscriptions'])
  },
  {
    name: 'list_freelancers_and_tasks',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista prestadores e demandas com filtros de status (pending, in_progress, delivered, awaiting_payment, paid).',
    inputSchema: {
      type: 'object',
      properties: {
        freelancerId: { type: 'string' },
        freelancerName: { type: 'string' },
        month: { type: 'string' },
        status: { type: 'string', enum: ['all', 'pending', 'in_progress', 'delivered', 'awaiting_payment', 'paid'] }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      freelancers: { type: 'array' },
      summary: { type: 'object' },
      tasks: { type: 'array' }
    }, ['summary', 'tasks'])
  },
  {
    name: 'get_system_config_summary',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Categorias, regras padrão, topologia da fonte de dados, estado das integrações e escopos do agente (zero segredos).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: makeOutputSchema({
      agentIdentity: { type: 'object' },
      categories: { type: 'object' },
      billingDefaults: { type: 'object' },
      integrationsAvailability: { type: 'object' }
    }, ['agentIdentity', 'categories', 'integrationsAvailability'])
  },
  {
    name: 'get_financial_sources_status',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Consulta a situação atual das fontes financeiras e operacionais (Supabase, configuração Asaas e janelas em cache no servidor), sem disparar sincronização forçada.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: makeOutputSchema({
      mode: { type: 'string' },
      database: { type: 'object' },
      asaas: { type: 'object' },
      cachedWindows: { type: 'array' }
    }, ['mode', 'database', 'asaas', 'cachedWindows'])
  },
  {
    name: 'get_timesheet_entry',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Recupera um apontamento específico do timesheet pelo entryId, com cliente resolvido e valor calculado.',
    inputSchema: {
      type: 'object',
      properties: { entryId: { type: 'string' } },
      required: ['entryId'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      entry: { type: 'object' }
    }, ['entry'])
  },
  {
    name: 'get_freelancer_task',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Recupera uma demanda específica de prestador pelo taskId, com prestador, cliente, status de pagamento e referência de comprovante.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' } },
      required: ['taskId'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      task: { type: 'object' }
    }, ['task'])
  },
  {
    name: 'analyze_planyway_csv',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Cálculo Puro Somente Leitura] Analisa um CSV do Planyway contra o banco atual (linhas válidas, duplicadas, quadros sem mapeamento e erros), sem guardar prévia nem permitir confirmação.',
    inputSchema: {
      type: 'object',
      properties: {
        csvContent: { type: 'string' },
        csvBase64: { type: 'string' },
        fileName: { type: 'string' },
        boardMappings: { type: 'object' },
        allowPartial: { type: 'boolean' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      readOnlyCalculation: { type: 'boolean' },
      commitSupported: { type: 'boolean' },
      sourceKind: { type: 'string' },
      summary: { type: 'object' },
      validRowsPreview: { type: 'array' },
      duplicateRows: { type: 'array' },
      invalidRows: { type: 'array' }
    }, ['readOnlyCalculation', 'commitSupported', 'sourceKind', 'summary'])
  },
  {
    name: 'get_planyway_import_result',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Consulta o resultado de uma importação Planyway existente pelo importId, distinguindo registro persistido real de histórico indisponível.',
    inputSchema: {
      type: 'object',
      properties: { importId: { type: 'string' } },
      required: ['importId'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      importId: { type: 'string' },
      sourceKind: { type: 'string' },
      available: { type: 'boolean' }
    }, ['importId', 'sourceKind', 'available'])
  },
  {
    name: 'preview_invoice_statement',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Cálculo Somente Leitura] Calcula o demonstrativo de faturamento do cliente para um mês (horas faturáveis, mensalidade, receitas extras, composição fiscal), sem preparar confirmação nem gravar estado.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string' },
        clientName: { type: 'string' },
        month: { type: 'string' },
        dueDate: { type: 'string' },
        includeFixedFeeInCharge: { type: 'boolean' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      readOnlyCalculation: { type: 'boolean' },
      commitSupported: { type: 'boolean' },
      client: { type: 'object' },
      activities: { type: 'object' },
      financialComposition: { type: 'object' }
    }, ['readOnlyCalculation', 'commitSupported', 'client', 'financialComposition'])
  },
  {
    name: 'preview_freelancer_closing',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Cálculo Somente Leitura] Calcula o fechamento de prestador (somente demandas entregues não pagas, horas, valores e rascunho de texto), sem preparar confirmação nem gravar estado.',
    inputSchema: {
      type: 'object',
      properties: {
        freelancerId: { type: 'string' },
        freelancerName: { type: 'string' },
        month: { type: 'string' },
        taskIds: { type: 'array', items: { type: 'string' } }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      readOnlyCalculation: { type: 'boolean' },
      commitSupported: { type: 'boolean' },
      freelancer: { type: 'object' },
      summary: { type: 'object' },
      tasksIncluded: { type: 'array' }
    }, ['readOnlyCalculation', 'commitSupported', 'freelancer', 'summary'])
  },
  {
    name: 'get_audit_log',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Auditoria Somente Leitura] Lista eventos de auditoria do tenant autenticado (ator, operação, requestId, resultado — zero segredos).',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      totalEvents: { type: 'number' },
      events: { type: 'array' }
    }, ['totalEvents', 'events'])
  }
];

export const ALLOWED_READ_TOOL_NAMES = new Set(MCP_TOOLS.map(t => t.name));
const TOOL_BY_NAME = new Map(MCP_TOOLS.map(t => [t.name, t]));

// ═══════════════════════════════════════════════════════════════
// Fábrica do Módulo MCP + AI REST API + Artifacts
// ═══════════════════════════════════════════════════════════════

export function createMcpAndAiHandlers({
  getServerSupabase,
  getServerSettingsMap,
  encryptSecret,
  decryptSecretWithMeta,
  maskSecretToken,
  resolveAsaasConfigOnServer,
  requireAdminSession,
  readRawBodyBuffer,
  // Hooks opcionais para homologação / testes determinísticos
  testDataProvider = null,
  testIdentitiesProvider = null,
  testExternalProvider = null,
  environmentLabel = null
}) {
  const asaasWindowCache = new Map();
  const previewStore = new Map();
  const idempotencyStore = new Map();
  const inFlightLocks = new Map();
  const importResultStore = new Map();
  const artifactStore = new Map(); // artifactId -> { id, tenantId, filename, contentType, contentBuffer, createdAt }
  const auditTrail = [];

  function pushAudit({ actorId, tenantId, operation, requestId, idempotencyKey = null, status = 'ok', externalRefId = null, details = null }) {
    auditTrail.unshift({
      timestamp: new Date().toISOString(),
      actorId,
      tenantId,
      operation,
      requestId,
      idempotencyKey,
      status,
      externalRefId,
      ...(details ? { details } : {})
    });
    if (auditTrail.length > 500) auditTrail.length = 500;
  }

  function createArtifact({ tenantId, filename, contentType, content }) {
    const id = `art_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content || ''), 'utf8');
    artifactStore.set(id, {
      id,
      tenantId,
      filename,
      contentType,
      sizeBytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      contentBuffer: buf,
      createdAt: new Date().toISOString()
    });
    return {
      artifactId: id,
      filename,
      contentType,
      sizeBytes: buf.length,
      downloadPath: `/api/mcp/artifacts/${id}`
    };
  }

  // Concurrency-safe idempotent runner: coalesces simultaneous calls on the same key!
  async function runIdempotent({ tenantId, scopeKey, idempotencyKey, fn }) {
    const cleanKey = String(idempotencyKey || '').trim();
    if (!cleanKey) {
      return fn();
    }
    const fullKey = `${tenantId}:${scopeKey}:${cleanKey}`;
    if (idempotencyStore.has(fullKey)) {
      return { ...idempotencyStore.get(fullKey), idempotentReplay: true };
    }
    if (inFlightLocks.has(fullKey)) {
      const existingResult = await inFlightLocks.get(fullKey);
      return { ...existingResult, idempotentReplay: true, coalescedConcurrentCall: true };
    }
    const promise = (async () => {
      try {
        const res = await fn();
        idempotencyStore.set(fullKey, res);
        return res;
      } finally {
        inFlightLocks.delete(fullKey);
      }
    })();
    inFlightLocks.set(fullKey, promise);
    return promise;
  }

  async function resolveMcpIdentities() {
    if (typeof testIdentitiesProvider === 'function') {
      return testIdentitiesProvider();
    }

    const identities = [];
    const envKey = String(process.env.MCP_API_KEY || '').trim();
    const envScopes = process.env.MCP_API_SCOPES
      ? String(process.env.MCP_API_SCOPES).split(',').map(s => s.trim()).filter(s => ALL_MCP_SCOPES.includes(s))
      : [...DEFAULT_MCP_SCOPES];

    const map = await getServerSettingsMap([
      'raffa_mcp_api_key_enc_v1',
      'raffa_mcp_enabled',
      'raffa_mcp_scopes_v1',
      'raffa_mcp_stats_v1'
    ]).catch(() => ({}));

    const stats = (map.raffa_mcp_stats_v1 && typeof map.raffa_mcp_stats_v1 === 'object')
      ? map.raffa_mcp_stats_v1
      : { totalCalls: 0, lastUsedAt: null, lastTool: null };

    if (envKey) {
      identities.push({
        id: 'env-mcp-key',
        label: 'Environment MCP Key',
        tenantId: TENANT_ID,
        apiKey: envKey,
        enabled: map.raffa_mcp_enabled !== false,
        source: 'env',
        scopes: envScopes.length > 0 ? envScopes : [...DEFAULT_MCP_SCOPES],
        stats
      });
    } else {
      const enc = String(map.raffa_mcp_api_key_enc_v1 || '').trim();
      const meta = enc ? decryptSecretWithMeta(enc) : { value: '', usedLegacyKey: false };
      // Política estritamente somente-leitura: NUNCA executa upsert/migração de credencial durante leitura MCP!
      identities.push({
        id: 'vault-mcp-key',
        label: 'Cofre AES-256 MCP Key',
        tenantId: TENANT_ID,
        apiKey: meta.value || '',
        enabled: Boolean(map.raffa_mcp_enabled) && Boolean(meta.value),
        source: meta.value ? 'vault' : 'none',
        scopes: ['read'],
        stats
      });
    }

    return identities;
  }

  async function authenticateExternalApiRequest(req, requestId) {
    const clientIp = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    checkAuthFailRateLimit(clientIp);
    checkApiRateLimit(clientIp);

    if ((req.url || '').includes('api_key=') || (req.url || '').includes('token=')) {
      throw new McpDomainError('INSECURE_KEY_TRANSPORT', 'Nunca envie a chave de API na URL. Use "Authorization: Bearer <chave>" ou "x-api-key".', { statusCode: 400, requestId });
    }

    const identities = await resolveMcpIdentities();
    const enabledIdentities = identities.filter(i => i.enabled && i.apiKey);
    if (enabledIdentities.length === 0) {
      throw new McpDomainError('MCP_DISABLED', 'A API / MCP está desativada ou sem chave gerada.', { statusCode: 503, requestId });
    }

    const providedKey = extractBearerOrApiKey(req);
    const matched = providedKey ? enabledIdentities.find(i => timingSafeStrEqual(providedKey, i.apiKey)) : null;
    if (!matched) {
      recordAuthFail(clientIp);
      throw new McpDomainError('UNAUTHORIZED', 'Chave de API inválida ou ausente.', { statusCode: 401, requestId });
    }

    return { clientIp, identity: matched };
  }

  async function fetchAllPaginatedRows(db, table, { orderBy = 'id', ascending = true, pageSize = 1000, maxPages = Number(process.env.MCP_DB_MAX_PAGES || 50), requestId = null } = {}) {
    const all = [];
    let offset = 0;
    for (let page = 0; page < maxPages; page++) {
      let q = db.from(table).select('*').order(orderBy, { ascending });
      if (orderBy !== 'id') q = q.order('id', { ascending: true });
      const hasRange = typeof q.range === 'function';
      const res = hasRange ? await q.range(offset, offset + pageSize - 1) : await q;
      if (res.error) {
        throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler ${table}: ${res.error.message}`, { statusCode: 502, retryable: true, requestId });
      }
      const chunk = Array.isArray(res.data) ? res.data : [];
      if (chunk.length === 0) {
        return all;
      }
      all.push(...chunk);
      offset += chunk.length;
      if (!hasRange) return all;
    }
    // Se atingiu maxPages sem receber página vazia, verifica se ainda há mais linhas -> erro explícito (NUNCA trunca silenciosamente!)
    let probeQ = db.from(table).select('*').order(orderBy, { ascending });
    if (orderBy !== 'id') probeQ = probeQ.order('id', { ascending: true });
    const probeRes = typeof probeQ.range === 'function' ? await probeQ.range(offset, offset) : { data: [] };
    if (probeRes.error) {
      throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao verificar cobertura de ${table}: ${probeRes.error.message}`, { statusCode: 502, retryable: true, requestId });
    }
    if ((probeRes.data || []).length > 0) {
      throw new McpDomainError(
        'PAGINATION_COVERAGE_LIMIT_EXCEEDED',
        `A tabela "${table}" excedeu o limite de ${maxPages} páginas (${all.length} registros lidos). Leitura interrompida para evitar truncagem silenciosa.`,
        { statusCode: 502, retryable: false, requestId, details: { table, rowsRead: all.length, maxPages } }
      );
    }
    return all;
  }

  async function loadCoreDbData(identity, requestId) {
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'core', tenantId: identity.tenantId, requestId });
      if (mock?.error) {
        throw new McpDomainError('SOURCE_UNAVAILABLE', mock.error, { statusCode: 502, retryable: true, requestId });
      }
      return mock;
    }

    const db = getServerSupabase();
    const [clientsData, entriesData, freelasData, tasksData, settingsMap] = await Promise.all([
      fetchAllPaginatedRows(db, 'clients', { orderBy: 'name', ascending: true, requestId }),
      fetchAllPaginatedRows(db, 'entries', { orderBy: 'request_date', ascending: false, requestId }),
      fetchAllPaginatedRows(db, 'freelancers', { orderBy: 'name', ascending: true, requestId }),
      fetchAllPaginatedRows(db, 'freelancer_tasks', { orderBy: 'created_at', ascending: false, requestId }),
      getServerSettingsMap([
        'raffa_extra_revenues_v1',
        'raffa_financial_expenses_v1',
        'raffa_financial_excluded_subs_v1',
        'raffa_financial_cancelled_subs_v1',
        'raffa_planyway_board_map_v1',
        'raffa_planyway_imports_v1',
        'raffa_service_categories_v1',
        'raffa_revenue_categories_v1',
        'raffa_expense_categories_v1',
        'raffa_default_hourly_rate',
        'raffa_provider_iss_rate',
        'raffa_asaas_iss_rate',
        'raffa_provider_iss_competencia',
        'raffa_asaas_auto_nfe',
        'raffa_asaas_national_portal',
        'raffa_smtp_host',
        'raffa_smtp_user',
        'raffa_evolution_api_url',
        'raffa_evolution_instance',
        'raffa_financial_whatsapp_alerts_config_v1'
      ])
    ]);

    return {
      clients: clientsData.map(c => ({
        id: c.id,
        name: c.name || '',
        email: c.email || '',
        additionalEmail: c.additional_email || '',
        cnpj: c.cnpj || '',
        phone: c.phone || '',
        address: c.address || '',
        contractType: c.contract_type || 'hybrid',
        fixedFee: parseFloat(c.fixed_fee) || 0,
        hoursIncluded: parseFloat(c.hours_included) || 0,
        hourlyRate: parseFloat(c.hourly_rate) || 150,
        isActive: c.is_active !== false,
        retainIss: Boolean(c.retain_iss),
        issRate: c.iss_rate !== undefined && c.iss_rate !== null ? parseFloat(c.iss_rate) : null,
        asaasId: c.asaas_id || '',
        version: 1
      })),
      entries: entriesData.map(e => ({
        id: e.id,
        clientId: e.client_id,
        date: String(e.delivery_date || e.request_date || '').slice(0, 10),
        requestDate: String(e.request_date || '').slice(0, 10),
        deliveryDate: e.delivery_date ? String(e.delivery_date).slice(0, 10) : null,
        description: e.description || '',
        demand: e.description || '',
        type: e.type || 'Digital',
        requester: e.requester || '',
        hours: parseFloat(e.hours) || 0,
        billable: Boolean(e.billable),
        status: e.status || 'Finalizado',
        version: 1
      })),
      freelancers: freelasData.map(f => ({
        id: f.id,
        name: f.name || '',
        specialty: f.specialty || '',
        hourlyRate: parseFloat(f.hourly_rate) || 0,
        isActive: f.is_active !== false
      })),
      freelancerTasks: tasksData.map(t => ({
        id: t.id,
        freelancerId: t.freelancer_id,
        clientId: t.client_id,
        title: t.title || '',
        category: t.category || 'Digital',
        hours: parseFloat(t.hours) || 0,
        status: t.status || 'pending',
        requestDate: t.request_date ? String(t.request_date).slice(0, 10) : '',
        expectedDueDate: t.expected_due_date ? String(t.expected_due_date).slice(0, 10) : '',
        actualDeliveryDate: t.actual_delivery_date ? String(t.actual_delivery_date).slice(0, 10) : '',
        refDate: String(t.payment_date || t.actual_delivery_date || t.expected_due_date || t.request_date || '').slice(0, 10),
        paymentDate: t.payment_date ? String(t.payment_date).slice(0, 10) : null,
        paymentId: t.payment_id || null,
        paymentReceiptUrl: t.payment_receipt_url || null,
        paymentValue: t.payment_value !== undefined && t.payment_value !== null ? parseFloat(t.payment_value) : null,
        version: 1
      })),
      extraRevenues: Array.isArray(settingsMap.raffa_extra_revenues_v1) ? settingsMap.raffa_extra_revenues_v1 : [],
      expenses: Array.isArray(settingsMap.raffa_financial_expenses_v1) ? settingsMap.raffa_financial_expenses_v1 : [],
      excludedSubs: Array.isArray(settingsMap.raffa_financial_excluded_subs_v1) ? settingsMap.raffa_financial_excluded_subs_v1 : [],
      cancelledSubs: Array.isArray(settingsMap.raffa_financial_cancelled_subs_v1) ? settingsMap.raffa_financial_cancelled_subs_v1 : [],
      boardMap: (settingsMap.raffa_planyway_board_map_v1 && typeof settingsMap.raffa_planyway_board_map_v1 === 'object') ? settingsMap.raffa_planyway_board_map_v1 : {},
      settingsMap
    };
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 12000, requestId = null) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: ctrl.signal });
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new McpDomainError('ASAAS_UPSTREAM_TIMEOUT', `Timeout (${timeoutMs}ms) ao consultar provedor externo Asaas.`, { statusCode: 504, retryable: true, requestId });
      }
      throw new McpDomainError('ASAAS_SOURCE_UNAVAILABLE', `Falha de rede ao consultar Asaas: ${err.message}`, { statusCode: 502, retryable: true, requestId });
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchAsaasWindow({ identity, startDate, endDate, statusOnly = null, force = false, requestId }) {
    const cacheKey = `${identity.tenantId}|${startDate}|${endDate}|${statusOnly || 'all'}`;
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'asaas', tenantId: identity.tenantId, startDate, endDate, statusOnly, requestId });
      if (mock?.error) {
        throw new McpDomainError(mock.code || 'ASAAS_SOURCE_UNAVAILABLE', mock.error, { statusCode: mock.statusCode || 502, retryable: true, requestId });
      }
      asaasWindowCache.set(cacheKey, { at: Date.now(), data: mock });
      return mock;
    }
    const now = Date.now();
    const cached = asaasWindowCache.get(cacheKey);
    if (!force && cached && (now - cached.at) < 90000) {
      return { ...cached.data, cacheState: 'hit', latencyMs: 1 };
    }

    const startedMs = Date.now();
    const { token, env } = await resolveAsaasConfigOnServer();
    if (!token) {
      return { configured: false, env, sourceState: 'asaas_not_configured', cacheState: 'miss', syncedAt: null, latencyMs: Date.now() - startedMs, coverageWindow: { startDate, endDate }, customersMap: {}, subscriptions: [], payments: [] };
    }

    const base = env === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
    const headers = { access_token: token, Accept: 'application/json', 'User-Agent': BACKEND_USER_AGENT };

    const fetchPaginated = async (path, maxItems = 1500) => {
      const all = [];
      let offset = 0;
      const limit = 100;
      while (offset < maxItems) {
        const sep = path.includes('?') ? '&' : '?';
        const res = await fetchWithTimeout(`${base}${path}${sep}offset=${offset}&limit=${limit}`, { method: 'GET', headers }, 12000, requestId);
        if (!res.ok) {
          throw new McpDomainError('ASAAS_UPSTREAM_ERROR', `Erro HTTP ${res.status} ao consultar ${path} no Asaas.`, { statusCode: 502, retryable: res.status >= 500 || res.status === 429, requestId });
        }
        const data = await res.json();
        const batch = data.data || [];
        all.push(...batch);
        if (!data.hasMore || batch.length < limit) break;
        offset += limit;
      }
      return all;
    };

    const paymentQuery = statusOnly
      ? `/payments?status=${encodeURIComponent(statusOnly)}`
      : `/payments?dueDate[ge]=${startDate}&dueDate[le]=${endDate}`;

    const [customersRaw, activeSubsRaw, expiredSubsRaw, paymentsRaw] = await Promise.all([
      fetchPaginated('/customers', 600),
      fetchPaginated('/subscriptions?status=ACTIVE', 400),
      fetchPaginated('/subscriptions?status=EXPIRED', 100).catch(() => []),
      fetchPaginated(paymentQuery, statusOnly ? 300 : 2500)
    ]);

    const customersMap = {};
    customersRaw.forEach(c => {
      customersMap[c.id] = { id: c.id, name: c.name || 'Cliente Asaas', cpfCnpj: c.cpfCnpj || '', email: c.email || '', phone: c.phone || c.mobilePhone || '' };
    });

    const todayIso = getTodayIsoBrt();
    const recentExpired = expiredSubsRaw.filter(s => {
      const ref = s.endDate || s.nextDueDate || '';
      const diff = diffDaysIso(ref, todayIso);
      return diff !== null && diff >= -60;
    });

    const payments = paymentsRaw.map(p => ({
      id: p.id,
      customer: p.customer,
      customerName: customersMap[p.customer]?.name || 'Cliente Asaas',
      subscription: p.subscription || null,
      installment: p.installment || null,
      invoiceNumber: p.invoiceNumber || null,
      billingType: p.billingType || 'UNDEFINED',
      value: parseFloat(p.value) || 0,
      netValue: p.netValue !== undefined && p.netValue !== null ? parseFloat(p.netValue) : null,
      interestValue: p.interestValue !== undefined && p.interestValue !== null ? parseFloat(p.interestValue) : null,
      discountValue: p.discount?.value !== undefined ? parseFloat(p.discount.value) : null,
      status: p.status || 'PENDING',
      deleted: Boolean(p.deleted),
      dueDate: p.dueDate || '',
      dateCreated: p.dateCreated || null,
      paymentDate: p.paymentDate || p.clientPaymentDate || null,
      creditDate: p.creditDate || null,
      description: p.description || 'Cobrança Asaas',
      invoiceUrl: p.invoiceUrl || null,
      bankSlipUrl: p.bankSlipUrl || null,
      transactionReceiptUrl: p.transactionReceiptUrl || null
    }));

    const subscriptions = [...activeSubsRaw, ...recentExpired].map(sub => ({
      id: sub.id,
      customer: sub.customer,
      customerName: customersMap[sub.customer]?.name || 'Cliente Asaas',
      value: parseFloat(sub.value) || 0,
      cycle: sub.cycle || 'MONTHLY',
      billingType: sub.billingType || 'UNDEFINED',
      nextDueDate: sub.nextDueDate || '',
      endDate: sub.endDate || null,
      maxPayments: sub.maxPayments ? Number(sub.maxPayments) : null,
      status: sub.status || 'ACTIVE',
      description: sub.description || 'Assinatura Mensal',
      dateCreated: sub.dateCreated || ''
    }));

    const snap = {
      configured: true,
      env,
      sourceState: 'synced',
      cacheState: 'miss',
      syncedAt: new Date().toISOString(),
      latencyMs: Date.now() - startedMs,
      coverageWindow: { startDate, endDate },
      customersMap,
      subscriptions,
      payments
    };
    asaasWindowCache.set(cacheKey, { at: now, data: snap });
    return snap;
  }

  // Busca direta de 1 cobrança no Asaas (elimina HTTP 504 em get_charge!)
  async function fetchSingleAsaasPaymentDirect({ identity, paymentId, requestId }) {
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'single_payment', tenantId: identity.tenantId, paymentId, requestId });
      if (mock?.error) throw new McpDomainError(mock.code || 'ASAAS_SOURCE_UNAVAILABLE', mock.error, { statusCode: mock.statusCode || 502, retryable: true, requestId });
      return mock;
    }

    const { token, env } = await resolveAsaasConfigOnServer();
    if (!token) return null;
    const base = env === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
    const headers = { access_token: token, Accept: 'application/json', 'User-Agent': BACKEND_USER_AGENT };
    const res = await fetchWithTimeout(`${base}/payments/${encodeURIComponent(paymentId)}`, { method: 'GET', headers }, 10000, requestId);
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new McpDomainError('ASAAS_UPSTREAM_ERROR', `Erro HTTP ${res.status} ao consultar cobrança ${paymentId}.`, { statusCode: 502, retryable: res.status >= 500, requestId });
    }
    const p = await res.json();
    let customerObj = { id: p.customer, name: 'Cliente Asaas', cpfCnpj: '' };
    try {
      const cRes = await fetchWithTimeout(`${base}/customers/${encodeURIComponent(p.customer)}`, { method: 'GET', headers }, 6000, requestId);
      if (cRes.ok) {
        const c = await cRes.json();
        customerObj = { id: c.id, name: c.name || 'Cliente Asaas', cpfCnpj: c.cpfCnpj || '' };
      }
    } catch (_) {}

    return {
      configured: true,
      env,
      sourceState: 'synced',
      syncedAt: new Date().toISOString(),
      customersMap: { [customerObj.id]: customerObj },
      subscriptions: [],
      payments: [{
        id: p.id,
        customer: p.customer,
        customerName: customerObj.name,
        subscription: p.subscription || null,
        installment: p.installment || null,
        invoiceNumber: p.invoiceNumber || null,
        billingType: p.billingType || 'UNDEFINED',
        value: parseFloat(p.value) || 0,
        netValue: p.netValue !== undefined && p.netValue !== null ? parseFloat(p.netValue) : null,
        interestValue: p.interestValue !== undefined && p.interestValue !== null ? parseFloat(p.interestValue) : null,
        discountValue: p.discount?.value !== undefined ? parseFloat(p.discount.value) : null,
        status: p.status || 'PENDING',
        deleted: Boolean(p.deleted),
        dueDate: p.dueDate || '',
        dateCreated: p.dateCreated || null,
        paymentDate: p.paymentDate || p.clientPaymentDate || null,
        creditDate: p.creditDate || null,
        description: p.description || 'Cobrança Asaas',
        invoiceUrl: p.invoiceUrl || null,
        bankSlipUrl: p.bankSlipUrl || null,
        transactionReceiptUrl: p.transactionReceiptUrl || null
      }]
    };
  }

  function buildMonthlySeries({ monthKeys, core, asaas }) {
    const currentYm = getCurrentMonthKey();
    const maxYm = monthKeys[monthKeys.length - 1] || currentYm;
    const monthSet = new Set(monthKeys);
    const excludedSet = new Set([...(core.excludedSubs || []), ...(core.cancelledSubs || [])]);
    const identityIdx = buildClientIdentityIndex(core.clients || [], asaas.customersMap || {});

    const map = {};
    monthKeys.forEach(ym => {
      map[ym] = { month: ym, received: 0, pending: 0, overdue: 0, projected: 0, extraAndOffAsaasFixed: 0, grossRevenue: 0, manualExpenses: 0, freelancerCosts: 0, totalExpenses: 0, netProfit: 0, profitMarginPct: null };
    });

    const emittedSubMonths = new Set();
    const emittedCustFuture = new Set();
    (asaas.payments || []).forEach(p => {
      if (p.deleted || REFUNDED_OR_VOID_STATUSES.includes(p.status)) return;
      if (!p.dueDate) return;
      const ym = p.dueDate.slice(0, 7);
      if (p.subscription) emittedSubMonths.add(`${p.subscription}___${ym}`);
      if (p.customer && ym >= currentYm) emittedCustFuture.add(`${p.customer}___${ym}`);
      if (!monthSet.has(ym)) return;
      if (RECEIVED_STATUSES.includes(p.status)) map[ym].received += p.value;
      else if (p.status === 'OVERDUE') map[ym].overdue += p.value;
      else map[ym].pending += p.value;
    });

    const sortedSubs = [...(asaas.subscriptions || [])].sort((a, b) => (b.dateCreated || '').localeCompare(a.dateCreated || ''));
    const projectedCustMonths = new Set();
    sortedSubs.forEach(sub => {
      if (sub.status !== 'ACTIVE' || excludedSet.has(sub.id) || !sub.nextDueDate || sub.value <= 0) return;
      let cursor = sub.nextDueDate;
      let safety = 0;
      while (cursor && safety < 48) {
        safety++;
        const ym = cursor.slice(0, 7);
        if (ym > maxYm) break;
        if (monthSet.has(ym) && ym >= currentYm) {
          const sk = `${sub.id}___${ym}`;
          const ck = `${sub.customer}___${ym}`;
          const isAfterEnd = Boolean(sub.endDate && cursor > sub.endDate);
          const blocked = isAfterEnd && (emittedCustFuture.has(ck) || projectedCustMonths.has(ck));
          if (!emittedSubMonths.has(sk) && !blocked) {
            map[ym].projected += sub.value;
            emittedSubMonths.add(sk);
            projectedCustMonths.add(ck);
          }
        }
        cursor = advanceDateByCycle(cursor, sub.cycle, 1);
      }
    });

    monthKeys.forEach(ym => {
      (core.extraRevenues || []).forEach(rev => {
        if (isRevenueActiveInMonth(rev, ym)) map[ym].extraAndOffAsaasFixed += parseFloat(rev.amount) || 0;
      });
      (core.clients || []).forEach(c => {
        if (!c.isActive || (c.contractType !== 'fixed' && c.contractType !== 'hybrid') || c.fixedFee <= 0) return;
        if (identityIdx.localToAsaas.has(c.id)) return;
        const dup = (core.extraRevenues || []).some(rev =>
          rev.clientId === c.id && rev.recurrence === 'monthly' && isRevenueActiveInMonth(rev, ym) && Math.abs((parseFloat(rev.amount) || 0) - c.fixedFee) < 0.01
        );
        if (!dup) map[ym].extraAndOffAsaasFixed += c.fixedFee;
      });
      (core.expenses || []).forEach(exp => {
        if (isExpenseActiveInMonth(exp, ym)) map[ym].manualExpenses += parseFloat(exp.amount) || 0;
      });
    });

    const freelaMap = new Map((core.freelancers || []).map(f => [f.id, f]));
    (core.freelancerTasks || []).forEach(t => {
      if (!t.refDate || t.refDate.length < 7) return;
      const ym = t.refDate.slice(0, 7);
      if (!monthSet.has(ym)) return;
      const fr = freelaMap.get(t.freelancerId);
      const val = t.paymentValue !== null ? t.paymentValue : (t.hours * (fr?.hourlyRate || 0));
      if (val > 0) map[ym].freelancerCosts += val;
    });

    return monthKeys.map(ym => {
      const b = map[ym];
      b.grossRevenue = round2(b.received + b.pending + b.overdue + b.projected + b.extraAndOffAsaasFixed);
      b.totalExpenses = round2(b.manualExpenses + b.freelancerCosts);
      b.netProfit = round2(b.grossRevenue - b.totalExpenses);
      b.profitMarginPct = b.grossRevenue > 0 ? round2((b.netProfit / b.grossRevenue) * 100) : null;
      b.received = round2(b.received);
      b.pending = round2(b.pending);
      b.overdue = round2(b.overdue);
      b.projected = round2(b.projected);
      b.extraAndOffAsaasFixed = round2(b.extraAndOffAsaasFixed);
      b.manualExpenses = round2(b.manualExpenses);
      b.freelancerCosts = round2(b.freelancerCosts);
      return b;
    });
  }

  // ── Executor Central de Tools (ESTRITAMENTE SOMENTE LEITURA PARA TODA IDENTIDADE) ──
  async function executeTool(toolName, rawArgs = {}, { identity, requestId }) {
    const startedMs = Date.now();
    if (!ALLOWED_READ_TOOL_NAMES.has(toolName)) {
      throw new McpDomainError(
        'TOOL_NOT_ALLOWED_READ_ONLY',
        `A ferramenta "${toolName}" não está disponível: este servidor MCP opera exclusivamente em modo somente-leitura para todas as identidades (inclusive admin).`,
        { statusCode: 403, retryable: false, requestId, details: { mode: MCP_OPERATION_MODE, allowedToolsCount: MCP_TOOLS.length } }
      );
    }

    assertScope(identity, 'read', requestId);

    const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};
    const curYm = getCurrentMonthKey();

    if (toolName === 'get_capabilities') {
      const asaasCfg = testDataProvider
        ? { env: environmentLabel || 'staging', token: 'mock' }
        : await resolveAsaasConfigOnServer().catch(() => ({ env: 'production', token: '' }));
      const allowedTools = MCP_TOOLS.map(t => ({ name: t.name, requiredScope: 'read', externalEffect: 'none' }));
      return {
        metric: 'capabilities',
        mode: MCP_OPERATION_MODE,
        writesEnabled: false,
        server: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, protocolVersion: MCP_PROTOCOL_VERSION },
        tenantId: identity.tenantId || TENANT_ID,
        identity: { id: identity.id, label: identity.label, scopes: ['read'], effectiveScopes: ['read'] },
        environment: environmentLabel || asaasCfg.env || 'production',
        dataTopology: {
          canonicalDatabase: testDataProvider ? 'In-Memory Staging Fixture (Synthetic)' : 'Supabase PostgreSQL (public.clients, entries, freelancers, freelancer_tasks, system_settings)',
          financialProvider: `Asaas v3 (${environmentLabel || asaasCfg.env || 'production'})`,
          tenantResolution: 'Token MCP vinculado diretamente ao tenantId no servidor; política estrita somente-leitura para toda identidade.'
        },
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        latencyBudgetMs: LATENCY_BUDGET_MS,
        availableToolsCount: allowedTools.length,
        availableTools: allowedTools
      };
    }

    if (toolName === 'list_clients') {
      const core = await loadCoreDbData(identity, requestId);
      const activeOnly = args.activeOnly !== false;
      const q = normalizeText(args.search || '');
      const qDigits = cleanDigits(args.search || '');
      const filtered = core.clients.filter(c => {
        if (activeOnly && !c.isActive) return false;
        if (q && !normalizeText(c.name).includes(q) && !(qDigits.length >= 6 && cleanDigits(c.cnpj).includes(qDigits))) return false;
        return true;
      });
      const page = paginateList(filtered, { limit: args.limit ?? 50, cursor: args.cursor, maxLimit: 200 });
      return {
        metric: 'clients_list',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        totalClients: filtered.length,
        totalAllLocalClients: core.clients.length,
        activeLocalCount: core.clients.filter(c => c.isActive).length,
        inactiveLocalCount: core.clients.filter(c => !c.isActive).length,
        activeOnly,
        totalItems: page.totalItems,
        returnedCount: page.returnedCount,
        nextCursor: page.nextCursor,
        clients: page.items.map(c => ({
          id: c.id,
          name: c.name,
          cpfCnpj: c.cnpj || null,
          contractType: c.contractType,
          fixedFeeMonthly: round2(c.fixedFee),
          fixedFeeMonthlyCents: toCents(c.fixedFee),
          hourlyRate: round2(c.hourlyRate),
          isActive: c.isActive,
          version: c.version || 1
        }))
      };
    }

    if (toolName === 'get_timesheet_report') {
      const core = await loadCoreDbData(identity, requestId);
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const clientFilter = normalizeText(args.clientName || '');
      const clientIdFilter = String(args.clientId || '').trim();
      const textSearch = normalizeText(args.search || '');

      // Item 5: Protege contra confusão type=billable / type=internal com erro acionável!
      const rawType = String(args.type || '').trim();
      const rawCategory = String(args.category || '').trim();
      const reservedBillabilityWords = ['billable', 'faturavel', 'faturáveis', 'internal', 'interno', 'internas', 'non_billable'];
      if (rawType && reservedBillabilityWords.includes(normalizeText(rawType))) {
        const validCategories = Array.from(new Set([
          ...(Array.isArray(core.settingsMap?.raffa_service_categories_v1) ? core.settingsMap.raffa_service_categories_v1 : []),
          ...(core.entries || []).map(e => e.type).filter(Boolean)
        ]));
        throw new McpDomainError(
          'INVALID_FILTER_VALUE',
          `O parâmetro "type" filtra categoria do serviço (ex: "Digital"), não faturabilidade. Use billability: "billable" ou "internal" (ou billable: true/false).`,
          { statusCode: 400, retryable: false, requestId, details: { invalidParam: 'type', receivedValue: rawType, suggestedParam: 'billability', validBillabilityValues: ['all', 'billable', 'internal'], validCategories } }
        );
      }

      const categoryFilter = normalizeText(rawCategory || rawType);
      let billabilityFilter = String(args.billability || 'all').toLowerCase();
      if (args.billable === true) billabilityFilter = 'billable';
      else if (args.billable === false) billabilityFilter = 'internal';
      if (!['all', 'billable', 'internal'].includes(billabilityFilter)) {
        throw new McpDomainError('INVALID_FILTER_VALUE', `Valor inválido para billability: "${billabilityFilter}". Use "all", "billable" ou "internal".`, { statusCode: 400, requestId });
      }

      const clientById = new Map(core.clients.map(c => [c.id, c]));
      const filtered = core.entries.filter(e => {
        if (!e.date || e.date < startDate || e.date > endDate) return false;
        if (clientIdFilter && e.clientId !== clientIdFilter) return false;
        if (clientFilter && !normalizeText(clientById.get(e.clientId)?.name || '').includes(clientFilter)) return false;
        if (textSearch && !normalizeText(e.description).includes(textSearch)) return false;
        if (categoryFilter && normalizeText(e.type) !== categoryFilter) return false;
        if (billabilityFilter === 'billable' && !e.billable) return false;
        if (billabilityFilter === 'internal' && e.billable) return false;
        return true;
      });

      const byClientMap = new Map();
      let totalHours = 0;
      let billableHours = 0;
      let internalHours = 0;

      filtered.forEach(e => {
        const cName = clientById.get(e.clientId)?.name || 'Cliente não identificado';
        totalHours += e.hours;
        if (e.billable) billableHours += e.hours;
        else internalHours += e.hours;
        if (!byClientMap.has(cName)) {
          byClientMap.set(cName, { clientId: e.clientId, clientName: cName, totalHours: 0, billableHours: 0, internalHours: 0, entriesCount: 0 });
        }
        const g = byClientMap.get(cName);
        g.totalHours += e.hours;
        if (e.billable) g.billableHours += e.hours;
        else g.internalHours += e.hours;
        g.entriesCount += 1;
      });

      const byClient = Array.from(byClientMap.values())
        .map(g => ({
          ...g,
          totalHours: Number(g.totalHours.toFixed(6)),
          billableHours: Number(g.billableHours.toFixed(6)),
          internalHours: Number(g.internalHours.toFixed(6)),
          unit: 'hours'
        }))
        .sort((a, b) => b.totalHours - a.totalHours);

      const sortedEntries = [...filtered].sort((a, b) => b.date.localeCompare(a.date));
      const page = paginateList(sortedEntries, { limit: args.limit ?? 50, cursor: args.cursor, maxLimit: 200 });

      return {
        metric: 'timesheet_report',
        period: { startDate, endDate },
        appliedFilters: { category: rawCategory || rawType || null, billability: billabilityFilter, clientId: clientIdFilter || null, clientName: args.clientName || null, search: args.search || null },
        timezone: DEFAULT_TIMEZONE,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        unit: 'hours',
        totalEntries: filtered.length,
        totalHours: Number(totalHours.toFixed(6)),
        billableHours: Number(billableHours.toFixed(6)),
        internalHours: Number(internalHours.toFixed(6)),
        byClient,
        totalItems: page.totalItems,
        returnedCount: page.returnedCount,
        nextCursor: page.nextCursor,
        recentEntries: page.items.map(e => ({
          entryId: e.id,
          clientId: e.clientId,
          date: e.date,
          clientName: clientById.get(e.clientId)?.name || 'Cliente',
          demand: e.description,
          description: e.description,
          category: e.type,
          hours: Number(e.hours.toFixed(6)),
          unit: 'hours',
          billable: e.billable,
          status: e.status,
          version: e.version || 1
        }))
      };
    }

    if (toolName === 'get_client_profitability') {
      const core = await loadCoreDbData(identity, requestId);
      const month = String(args.month || curYm).slice(0, 7);
      const sortBy = ['effectiveRate', 'billing', 'hours'].includes(args.sortBy) ? args.sortBy : 'hours';

      const hoursMap = new Map();
      core.entries.forEach(e => {
        if (!e.date || !e.date.startsWith(month)) return;
        const cur = hoursMap.get(e.clientId) || { total: 0, billable: 0, internal: 0 };
        cur.total += e.hours;
        if (e.billable) cur.billable += e.hours;
        else cur.internal += e.hours;
        hoursMap.set(e.clientId, cur);
      });

      const rows = [];
      core.clients.forEach(c => {
        const hrs = hoursMap.get(c.id) || { total: 0, billable: 0, internal: 0 };
        const fixedBilling = (c.contractType === 'fixed' || c.contractType === 'hybrid') ? c.fixedFee : 0;
        const variableBilling = (c.contractType === 'hourly' || c.contractType === 'hybrid') ? (hrs.billable * c.hourlyRate) : 0;
        let extraRev = 0;
        core.extraRevenues.forEach(rev => {
          if (rev.clientId !== c.id || !isRevenueActiveInMonth(rev, month)) return;
          const amt = parseFloat(rev.amount) || 0;
          const isDup = fixedBilling > 0 && rev.recurrence === 'monthly' && Math.abs(amt - fixedBilling) < 0.01;
          if (!isDup) extraRev += amt;
        });
        if (!c.isActive && hrs.total <= 0 && extraRev <= 0) return;
        const totalBilling = fixedBilling + variableBilling + extraRev;
        rows.push({
          clientId: c.id,
          clientName: c.name,
          contractType: c.contractType,
          totalHours: Number(hrs.total.toFixed(4)),
          billableHours: Number(hrs.billable.toFixed(4)),
          internalHours: Number(hrs.internal.toFixed(4)),
          fixedBilling: round2(fixedBilling),
          variableBilling: round2(variableBilling),
          extraRevenue: round2(extraRev),
          totalBilling: round2(totalBilling),
          effectiveHourlyRate: hrs.total > 0 ? round2(totalBilling / hrs.total) : null,
          effectiveRateNote: hrs.total === 0 && totalBilling > 0 ? 'Horas = 0 (retorno máximo)' : null
        });
      });

      rows.sort((a, b) => sortBy === 'effectiveRate' ? (b.effectiveHourlyRate ?? -1) - (a.effectiveHourlyRate ?? -1) : sortBy === 'billing' ? b.totalBilling - a.totalBilling : b.totalHours - a.totalHours);

      return {
        metric: 'client_profitability_competence',
        dateBasis: 'competence',
        month,
        sortBy,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        clientsCount: rows.length,
        totalHours: Number(rows.reduce((s, r) => s + r.totalHours, 0).toFixed(4)),
        totalCompetenceBilling: round2(rows.reduce((s, r) => s + r.totalBilling, 0)),
        ranking: rows
      };
    }

    if (toolName === 'get_financial_summary') {
      const monthsPast = parseOptionalInt(args.monthsPast, 3, { min: 0, max: 12 });
      const monthsFuture = parseOptionalInt(args.monthsFuture, 6, { min: 0, max: 12 });
      const anchorYm = args.month ? String(args.month).slice(0, 7) : curYm;
      const monthKeys = [];
      for (let i = -monthsPast; i <= monthsFuture; i++) monthKeys.push(addMonthsYm(anchorYm, i));
      const startDate = `${monthKeys[0]}-01`;
      const endDate = getLastDayOfMonth(monthKeys[monthKeys.length - 1]);

      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate, endDate, requestId })
      ]);
      const series = buildMonthlySeries({ monthKeys, core, asaas });
      const totals = series.reduce((acc, m) => ({
        grossRevenue: round2(acc.grossRevenue + m.grossRevenue),
        totalExpenses: round2(acc.totalExpenses + m.totalExpenses),
        netProfit: round2(acc.netProfit + m.netProfit),
        received: round2(acc.received + m.received),
        overdue: round2(acc.overdue + m.overdue)
      }), { grossRevenue: 0, totalExpenses: 0, netProfit: 0, received: 0, overdue: 0 });

      return {
        metric: 'financial_cashflow_by_due_date',
        dateBasis: 'due_date',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        asaasConfigured: asaas.configured,
        asaasEnvironment: asaas.env,
        sourceState: asaas.sourceState,
        cacheState: asaas.cacheState || 'miss',
        lastSyncedAt: asaas.syncedAt,
        range: { from: monthKeys[0], to: monthKeys[monthKeys.length - 1], monthsCount: monthKeys.length },
        totals,
        months: series
      };
    }

    if (toolName === 'get_financial_alerts') {
      // Item 4: Busca direta status=OVERDUE (evita varrer 16 meses e reduz 31s -> ~1s!)
      const windowDays = parseOptionalInt(args.windowDays, 30, { min: 1, max: 120 });
      const evalDate = args.asOfDate ? String(args.asOfDate).slice(0, 10) : getTodayIsoBrt();
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), statusOnly: 'OVERDUE', requestId })
      ]);

      const overduePayments = (asaas.payments || [])
        .filter(p => !p.deleted && p.status === 'OVERDUE')
        .map(p => ({
          chargeId: `asaas:${p.id}`,
          customerName: p.customerName,
          value: round2(p.value),
          valueCents: toCents(p.value),
          dueDate: p.dueDate,
          providerReportedOverdue: true,
          daysPastDue: Math.max(0, diffDaysIso(evalDate, p.dueDate) || 0),
          description: p.description
        }))
        .sort((a, b) => b.daysPastDue - a.daysPastDue);

      // Item 2: Alinhado 100% com listSubscriptionsService (MRR ativo em risco != expiradas!)
      const subsReport = listSubscriptionsService({ windowDays, onlyExpiring: true, asOfDate: evalDate }, { core, asaas, requestId });

      return {
        metric: 'financial_alerts',
        evaluationDate: evalDate,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        latencyBudgetMs: LATENCY_BUDGET_MS.get_financial_alerts,
        sourceState: asaas.sourceState,
        cacheState: asaas.cacheState || 'miss',
        lastSyncedAt: asaas.syncedAt,
        overdueCount: overduePayments.length,
        overdueTotalValue: round2(overduePayments.reduce((s, p) => s + p.value, 0)),
        overduePayments,
        activeRenewingInWindowCount: subsReport.summary.activeRenewingInWindowCount,
        activeMrrAtRisk: subsReport.summary.activeMrrAtRisk,
        activeMrrAtRiskCents: subsReport.summary.activeMrrAtRiskCents,
        expiredUnrenewedCount: subsReport.summary.expiredUnrenewedCount,
        expiredUnrenewedMonthlyValue: subsReport.summary.expiredUnrenewedMonthlyValue,
        expiredUnrenewedMonthlyValueCents: subsReport.summary.expiredUnrenewedMonthlyValueCents,
        // Retrocompatíveis alinhados
        expiringSubscriptionsCount: subsReport.summary.activeRenewingInWindowCount,
        expiringSubscriptionsMrr: subsReport.summary.activeMrrAtRisk,
        expiringSubscriptions: subsReport.subscriptions
      };
    }

    if (toolName === 'get_expenses_and_freelancers') {
      const month = String(args.month || curYm).slice(0, 7);
      const core = await loadCoreDbData(identity, requestId);
      const manualExpenses = core.expenses
        .filter(e => isExpenseActiveInMonth(e, month))
        .map(e => ({
          id: e.id,
          description: e.description,
          category: e.category,
          recurrence: e.recurrence || 'monthly',
          startMonth: e.startMonth || (e.date ? String(e.date).slice(0, 7) : null),
          endMonth: e.endMonth || null,
          monthsCount: e.monthsCount ? Number(e.monthsCount) : null,
          expenseDate: e.dueDate || e.expenseDate || e.date || null,
          amount: round2(e.amount),
          amountCents: toCents(e.amount)
        }));
      const freelaMap = new Map(core.freelancers.map(f => [f.id, f]));
      const freelancerCosts = core.freelancerTasks
        .filter(t => t.refDate && t.refDate.startsWith(month))
        .map(t => {
          const fr = freelaMap.get(t.freelancerId);
          const amount = t.paymentValue !== null ? t.paymentValue : (t.hours * (fr?.hourlyRate || 0));
          return { taskId: t.id, freelancerName: fr?.name || 'Prestador', title: t.title, category: t.category, hours: Number(t.hours.toFixed(4)), status: t.status, amount: round2(amount), amountCents: toCents(amount) };
        })
        .filter(x => x.amountCents > 0);
      const manualTotal = round2(manualExpenses.reduce((s, e) => s + e.amount, 0));
      const freelaTotal = round2(freelancerCosts.reduce((s, e) => s + e.amount, 0));
      return {
        metric: 'expenses_and_freelancers',
        month,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        manualExpensesTotal: manualTotal,
        freelancerCostsTotal: freelaTotal,
        totalExpenses: round2(manualTotal + freelaTotal),
        manualExpenses,
        freelancerCosts
      };
    }

    if (toolName === 'get_executive_overview') {
      const month = String(args.month || curYm).slice(0, 7);
      const evalDate = args.asOfDate ? String(args.asOfDate).slice(0, 10) : getTodayIsoBrt();
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      const [fin] = buildMonthlySeries({ monthKeys: [month], core, asaas });
      const monthEntries = core.entries.filter(e => e.date && e.date.startsWith(month));
      const totalHours = Number(monthEntries.reduce((s, e) => s + e.hours, 0).toFixed(4));
      const billableHours = Number(monthEntries.filter(e => e.billable).reduce((s, e) => s + e.hours, 0).toFixed(4));
      const subsSummary = listSubscriptionsService({ windowDays: 30, onlyExpiring: true, asOfDate: evalDate }, { core, asaas, requestId });

      return {
        metric: 'executive_overview',
        month,
        evaluationDate: evalDate,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        sourceState: asaas.sourceState,
        lastSyncedAt: asaas.syncedAt,
        activeClientsCount: core.clients.filter(c => c.isActive).length,
        timesheet: { entriesCount: monthEntries.length, totalHours, billableHours, internalHours: Number((totalHours - billableHours).toFixed(4)), unit: 'hours' },
        financial: fin,
        alertsSummary: {
          overdueInMonthValue: fin.overdue,
          mrrActive: subsSummary.summary.totalMrr,
          subscriptionsExpiring30d: subsSummary.summary.activeRenewingInWindowCount,
          activeMrrAtRisk30d: subsSummary.summary.activeMrrAtRisk,
          expiredUnrenewedCount: subsSummary.summary.expiredUnrenewedCount,
          expiredUnrenewedMonthlyValue: subsSummary.summary.expiredUnrenewedMonthlyValue
        }
      };
    }

    // ── Cobranças (list_charges, get_charge rápido, get_billing_by_client) ──
    if (toolName === 'list_charges' || toolName === 'get_billing_by_client') {
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const basis = String(args.dateBasis || 'due_date');
      const fetchStartDate = (basis === 'competence' || basis === 'payment_date')
        ? `${addMonthsYm(startDate.slice(0, 7), -2)}-01`
        : startDate;
      const fetchEndDate = basis === 'competence'
        ? getLastDayOfMonth(addMonthsYm(endDate.slice(0, 7), 4))
        : (basis === 'payment_date' ? getLastDayOfMonth(addMonthsYm(endDate.slice(0, 7), 2)) : endDate);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: fetchStartDate, endDate: fetchEndDate, requestId })
      ]);
      const res = toolName === 'list_charges'
        ? listChargesService(args, { core, asaas, requestId })
        : getBillingByClientService(args, { core, asaas, requestId });
      return { ...res, cacheState: asaas.cacheState || 'miss', latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_charge') {
      const chargeId = String(args.chargeId || '').trim();
      if (!chargeId) throw new McpDomainError('INVALID_ARGUMENT', 'Informe "chargeId".', { statusCode: 400, requestId });

      const core = await loadCoreDbData(identity, requestId);

      // 1. Tenta localizar em qualquer janela já aquecida no cache (instantâneo < 5ms!)
      for (const [k, entry] of asaasWindowCache.entries()) {
        if (!k.startsWith(`${identity.tenantId}|`)) continue;
        try {
          const hit = getChargeService({ chargeId }, { core, asaas: entry.data, requestId });
          return { ...hit, cacheState: 'hit', latencyMs: Date.now() - startedMs, latencyBudgetMs: LATENCY_BUDGET_MS.get_charge_warm };
        } catch (_) {}
      }

      if (args.cacheOnly) {
        throw new McpDomainError(
          'OUT_OF_LOADED_WINDOW',
          `Cobrança "${chargeId}" não está na janela atualmente carregada em cache. Chame sem cacheOnly para consulta direta ao provedor.`,
          { statusCode: 404, retryable: true, requestId }
        );
      }

      // 2. Se for cobrança Asaas (asaas:pay_...), consulta DIRETO GET /payments/:id (sem varrer 25 meses!)
      if (chargeId.startsWith('asaas:') || chargeId.startsWith('pay_')) {
        const rawPayId = chargeId.startsWith('asaas:') ? chargeId.slice(6) : chargeId;
        const directAsaas = await fetchSingleAsaasPaymentDirect({ identity, paymentId: rawPayId, requestId });
        if (!directAsaas) {
          throw new McpDomainError('NOT_FOUND', `Cobrança "${chargeId}" não existe no Asaas.`, { statusCode: 404, retryable: false, requestId });
        }
        const res = getChargeService({ chargeId }, { core, asaas: directAsaas, requestId });
        return { ...res, cacheState: 'direct_lookup', latencyMs: Date.now() - startedMs, latencyBudgetMs: LATENCY_BUDGET_MS.get_charge_cold };
      }

      // 3. Cobrança local (extra:... ou local_fixed:... ou proj:...)
      const asaas = await fetchAsaasWindow({ identity, startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId });
      const res = getChargeService({ chargeId }, { core, asaas, requestId });
      return { ...res, cacheState: asaas.cacheState || 'miss', latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_client') {
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId })
      ]);
      return { ...getClientDetailService(args, { core, asaas, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_dashboard_metrics') {
      const month = String(args.month || curYm).slice(0, 7);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      return { ...getDashboardMetricsService(args, { core, asaas, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_dre_breakdown') {
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate, endDate, requestId })
      ]);
      return { ...getDreBreakdownService(args, { core, asaas, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'list_subscriptions') {
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId })
      ]);
      return { ...listSubscriptionsService(args, { core, asaas, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'list_freelancers_and_tasks') {
      const core = await loadCoreDbData(identity, requestId);
      return { ...listFreelancersAndTasksService(args, { core, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_system_config_summary') {
      const core = await loadCoreDbData(identity, requestId);
      const asaas = testDataProvider
        ? await testDataProvider({ type: 'asaas', tenantId: identity.tenantId, startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId })
        : await resolveAsaasConfigOnServer().then(c => ({ configured: Boolean(c.token), env: c.env, sourceState: c.token ? 'configured' : 'not_configured' }));
      return { ...getSystemConfigSummaryService({ settingsMap: core.settingsMap || {}, asaas, identity, requestId }), latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'get_financial_sources_status') {
      const asaasCfg = testDataProvider
        ? { env: environmentLabel || 'staging', token: 'mock', source: 'staging' }
        : await resolveAsaasConfigOnServer().catch(() => ({ env: 'production', token: '', source: 'none' }));
      const core = await loadCoreDbData(identity, requestId).catch(err => ({ _error: err.message }));
      const now = Date.now();
      const cachedWindows = [];
      for (const [k, entry] of asaasWindowCache.entries()) {
        if (!k.startsWith(`${identity.tenantId}|`)) continue;
        const [, startDate, endDate, statusOnly] = k.split('|');
        cachedWindows.push({
          startDate,
          endDate,
          statusOnly: statusOnly || 'all',
          syncedAt: entry.data?.syncedAt || null,
          ageMs: Math.max(0, now - entry.at),
          paymentsCount: (entry.data?.payments || []).length,
          subscriptionsCount: (entry.data?.subscriptions || []).length
        });
      }
      return {
        metric: 'financial_sources_status',
        mode: MCP_OPERATION_MODE,
        forcedSyncExecuted: false,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        database: core?._error
          ? { status: 'error', canonical: false, detail: core._error }
          : {
              status: 'connected',
              canonical: true,
              engine: testDataProvider ? 'Synthetic Local Fixture' : 'Supabase PostgreSQL',
              counts: {
                clients: (core.clients || []).length,
                entries: (core.entries || []).length,
                freelancers: (core.freelancers || []).length,
                freelancerTasks: (core.freelancerTasks || []).length,
                expenses: (core.expenses || []).length,
                extraRevenues: (core.extraRevenues || []).length
              }
            },
        asaas: {
          configured: Boolean(asaasCfg.token),
          environment: asaasCfg.env || 'production',
          credentialSource: asaasCfg.source || 'none',
          cachedWindowsCount: cachedWindows.length
        },
        cachedWindows,
        uiOnlyLocalStorageNotice: [
          'raffa_asaas_billing_<clientId>_<month> (metadados de cobrança de demonstrativo gerados na UI)',
          'raffa_invoice_due_<clientId>_<month> (vencimento customizado na tela de Relatórios)',
          'Histórico de lotes Planyway (a UI grava linhas em public.entries sem tabela de histórico de lote)'
        ]
      };
    }

    if (toolName === 'get_timesheet_entry') {
      const entryId = String(args.entryId || '').trim();
      if (!entryId) throw new McpDomainError('INVALID_ARGUMENT', 'Informe "entryId".', { statusCode: 400, requestId });

      let found = null;
      let client = null;
      let defaultRate = 150;

      if (typeof testDataProvider === 'function') {
        const core = await loadCoreDbData(identity, requestId);
        found = (core.entries || []).find(e => e.id === entryId) || null;
        if (found) client = (core.clients || []).find(c => c.id === found.clientId) || null;
        defaultRate = Number(core.settingsMap?.raffa_default_hourly_rate) || 150;
      } else {
        const db = getServerSupabase();
        const { data: eRow, error: eErr } = await db.from('entries').select('*').eq('id', entryId).maybeSingle();
        if (eErr) throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler entry "${entryId}": ${eErr.message}`, { statusCode: 502, retryable: true, requestId });
        if (eRow) {
          found = {
            id: eRow.id,
            clientId: eRow.client_id,
            date: String(eRow.delivery_date || eRow.request_date || '').slice(0, 10),
            requestDate: String(eRow.request_date || '').slice(0, 10),
            deliveryDate: eRow.delivery_date ? String(eRow.delivery_date).slice(0, 10) : null,
            description: eRow.description || '',
            type: eRow.type || 'Digital',
            requester: eRow.requester || '',
            hours: parseFloat(eRow.hours) || 0,
            billable: Boolean(eRow.billable),
            status: eRow.status || 'Finalizado'
          };
          if (found.clientId) {
            const { data: cRow, error: cErr } = await db.from('clients').select('*').eq('id', found.clientId).maybeSingle();
            if (cErr) throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler cliente "${found.clientId}": ${cErr.message}`, { statusCode: 502, retryable: true, requestId });
            if (cRow) client = { id: cRow.id, name: cRow.name || '', hourlyRate: parseFloat(cRow.hourly_rate) || 150 };
          }
          const sMap = await getServerSettingsMap(['raffa_default_hourly_rate']).catch(() => ({}));
          defaultRate = Number(sMap.raffa_default_hourly_rate) || 150;
        }
      }

      if (!found) throw new McpDomainError('NOT_FOUND', `Apontamento "${entryId}" não encontrado.`, { statusCode: 404, requestId });
      const hourlyRate = client ? client.hourlyRate : defaultRate;
      const estimatedValue = found.billable ? round2(found.hours * hourlyRate) : 0;
      return {
        metric: 'timesheet_entry_detail',
        sourceKind: 'persisted_record',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        entry: {
          entryId: found.id,
          clientId: found.clientId,
          clientName: client?.name || null,
          date: found.date,
          requestDate: found.requestDate || found.date,
          deliveryDate: found.deliveryDate || null,
          description: found.description,
          category: found.type,
          requester: found.requester || null,
          hours: Number(found.hours.toFixed(4)),
          unit: 'hours',
          billable: Boolean(found.billable),
          hourlyRate: round2(hourlyRate),
          estimatedValue,
          estimatedValueCents: toCents(estimatedValue),
          status: found.status || 'Finalizado'
        }
      };
    }

    if (toolName === 'get_freelancer_task') {
      const taskId = String(args.taskId || '').trim();
      if (!taskId) throw new McpDomainError('INVALID_ARGUMENT', 'Informe "taskId".', { statusCode: 400, requestId });

      let found = null;
      let fr = null;
      let cl = null;

      if (typeof testDataProvider === 'function') {
        const core = await loadCoreDbData(identity, requestId);
        found = (core.freelancerTasks || []).find(t => t.id === taskId) || null;
        if (found) {
          fr = (core.freelancers || []).find(f => f.id === found.freelancerId) || null;
          cl = (core.clients || []).find(c => c.id === found.clientId) || null;
        }
      } else {
        const db = getServerSupabase();
        const { data: tRow, error: tErr } = await db.from('freelancer_tasks').select('*').eq('id', taskId).maybeSingle();
        if (tErr) throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler freelancer_task "${taskId}": ${tErr.message}`, { statusCode: 502, retryable: true, requestId });
        if (tRow) {
          found = {
            id: tRow.id,
            freelancerId: tRow.freelancer_id,
            clientId: tRow.client_id,
            title: tRow.title || '',
            category: tRow.category || 'Digital',
            hours: parseFloat(tRow.hours) || 0,
            status: tRow.status || 'pending',
            requestDate: tRow.request_date ? String(tRow.request_date).slice(0, 10) : '',
            expectedDueDate: tRow.expected_due_date ? String(tRow.expected_due_date).slice(0, 10) : '',
            actualDeliveryDate: tRow.actual_delivery_date ? String(tRow.actual_delivery_date).slice(0, 10) : '',
            paymentDate: tRow.payment_date ? String(tRow.payment_date).slice(0, 10) : null,
            paymentId: tRow.payment_id || null,
            paymentReceiptUrl: tRow.payment_receipt_url || null,
            paymentValue: tRow.payment_value !== undefined && tRow.payment_value !== null ? parseFloat(tRow.payment_value) : null
          };
          if (found.freelancerId) {
            const { data: fRow, error: fErr } = await db.from('freelancers').select('*').eq('id', found.freelancerId).maybeSingle();
            if (fErr) throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler freelancer "${found.freelancerId}": ${fErr.message}`, { statusCode: 502, retryable: true, requestId });
            if (fRow) fr = { id: fRow.id, name: fRow.name || '', hourlyRate: parseFloat(fRow.hourly_rate) || 0 };
          }
          if (found.clientId) {
            const { data: cRow, error: cErr } = await db.from('clients').select('*').eq('id', found.clientId).maybeSingle();
            if (cErr) throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler cliente "${found.clientId}": ${cErr.message}`, { statusCode: 502, retryable: true, requestId });
            if (cRow) cl = { id: cRow.id, name: cRow.name || '' };
          }
        }
      }

      if (!found) throw new McpDomainError('NOT_FOUND', `Demanda de prestador "${taskId}" não encontrada.`, { statusCode: 404, requestId });
      const rate = fr?.hourlyRate || 0;
      const amount = found.paymentValue !== null ? found.paymentValue : round2(found.hours * rate);
      return {
        metric: 'freelancer_task_detail',
        sourceKind: 'persisted_record',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        latencyMs: Date.now() - startedMs,
        task: {
          taskId: found.id,
          freelancerId: found.freelancerId,
          freelancerName: fr?.name || null,
          clientId: found.clientId || null,
          clientName: cl?.name || null,
          title: found.title,
          category: found.category,
          hours: Number(found.hours.toFixed(4)),
          unit: 'hours',
          hourlyRate: round2(rate),
          amount: round2(amount),
          amountCents: toCents(amount),
          status: found.status,
          requestDate: found.requestDate || null,
          expectedDueDate: found.expectedDueDate || null,
          actualDeliveryDate: found.actualDeliveryDate || null,
          paymentDate: found.paymentDate || null,
          paymentId: found.paymentId || null,
          paymentReceiptRef: found.paymentReceiptUrl || null
        }
      };
    }

    // ── Planyway: Análise Pura de CSV (sem prévia nem confirmação) & Consulta de Histórico ──
    if (toolName === 'analyze_planyway_csv') {
      const core = await loadCoreDbData(identity, requestId);
      const analysis = analyzePlanywayCsvService(args, { core, boardMap: core.boardMap || {}, requestId });
      const { _allValidRows, ...publicAnalysis } = analysis;
      return {
        ...publicAnalysis,
        readOnlyCalculation: true,
        commitSupported: false,
        sourceKind: 'pure_csv_analysis',
        note: 'Cálculo puro somente-leitura das linhas, duplicidades e erros. Nenhuma prévia foi armazenada e nenhuma importação pode ser confirmada via MCP.',
        latencyMs: Date.now() - startedMs
      };
    }

    if (toolName === 'get_planyway_import_result') {
      const importId = String(args.importId || '').trim();
      if (!importId) throw new McpDomainError('INVALID_ARGUMENT', 'Informe "importId".', { statusCode: 400, requestId });
      const core = await loadCoreDbData(identity, requestId);
      const persistedList = Array.isArray(core.planywayImports)
        ? core.planywayImports
        : (Array.isArray(core.settingsMap?.raffa_planyway_imports_v1) ? core.settingsMap.raffa_planyway_imports_v1 : null);

      if (persistedList) {
        const match = persistedList.find(r => r.importId === importId || r.id === importId);
        if (match) {
          return {
            metric: 'planyway_import_result',
            sourceKind: 'persisted_record',
            available: true,
            asOf: getNowIsoBrt(),
            requestId,
            ...match,
            importId: match.importId || match.id
          };
        }
        throw new McpDomainError('NOT_FOUND', `Importação "${importId}" não encontrada nos registros persistidos.`, { statusCode: 404, requestId });
      }

      // Em produção atual, a UI grava linhas em public.entries sem persistir histórico de lotes Planyway.
      return {
        metric: 'planyway_import_result',
        importId,
        sourceKind: 'history_unavailable',
        available: false,
        asOf: getNowIsoBrt(),
        requestId,
        reason: 'O backend canônico não possui tabela/histórico persistido de lotes de importação Planyway (a UI grava apenas os apontamentos individuais em public.entries). Consulte os apontamentos reais via get_timesheet_report ou get_timesheet_entry.'
      };
    }

    // ── Cálculos Somente-Leitura: Demonstrativo & Fechamento (sem prévia nem commit) ──
    if (toolName === 'preview_invoice_statement') {
      const month = String(args.month || curYm).slice(0, 7);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      const calc = previewInvoiceStatementService(args, { core, asaas, settingsMap: core.settingsMap || {}, requestId });
      return {
        ...calc,
        readOnlyCalculation: true,
        commitSupported: false,
        sourceKind: 'reconstructed_calculation',
        persistenceNote: 'Cálculo reconstruído sob demanda a partir de clients, entries, extraRevenues e system_settings. Metadados de emissão salvos apenas no localStorage da UI (raffa_asaas_billing_*) não residem no servidor.',
        latencyMs: Date.now() - startedMs
      };
    }

    if (toolName === 'preview_freelancer_closing') {
      const core = await loadCoreDbData(identity, requestId);
      const calc = previewFreelancerClosingService(args, { core, requestId });
      return {
        ...calc,
        readOnlyCalculation: true,
        commitSupported: false,
        sourceKind: 'reconstructed_calculation',
        persistenceNote: 'Cálculo reconstruído sob demanda a partir de freelancer_tasks entregues e não pagas. Para consultar tarefas já pagas e seus comprovantes persistidos, use list_freelancers_and_tasks ou get_freelancer_task.',
        latencyMs: Date.now() - startedMs
      };
    }

    if (toolName === 'get_audit_log') {
      const max = parseOptionalInt(args.limit, 50, { min: 1, max: 200 });
      const tenantEvents = auditTrail.filter(e => e.tenantId === identity.tenantId).slice(0, max);
      return {
        metric: 'audit_log',
        sourceKind: tenantEvents.length > 0 ? 'persisted_record' : 'history_unavailable',
        tenantId: identity.tenantId,
        asOf: getNowIsoBrt(),
        requestId,
        totalEvents: tenantEvents.length,
        events: tenantEvents
      };
    }

    throw new McpDomainError('TOOL_NOT_ALLOWED_READ_ONLY', `Ferramenta "${toolName}" não permitida no modo somente-leitura.`, { statusCode: 403, requestId });
  }

  // ── Download Autorizado de Artefatos (PDF/CSV) ───────────────
  async function handleArtifactDownload(req, res, cleanUrl) {
    const requestId = createRequestId();
    const { identity } = await authenticateExternalApiRequest(req, requestId);
    const artifactId = decodeURIComponent(cleanUrl.slice('/api/mcp/artifacts/'.length));
    const art = artifactStore.get(artifactId);
    if (!art || art.tenantId !== identity.tenantId) {
      res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Artefato não encontrado ou sem permissão.', requestId } }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': art.contentType,
      'Content-Disposition': `attachment; filename="${art.filename}"`,
      'Cache-Control': 'no-store'
    });
    res.end(art.contentBuffer);
  }

  // ── Admin Config (/api/mcp/config) ──────────────────────────
  async function handleMcpAdminConfig(req, res, cleanUrl) {
    requireAdminSession(req, ['settings']);

    if (req.method === 'GET' && cleanUrl === '/api/mcp/config') {
      const identities = await resolveMcpIdentities();
      const primary = identities[0] || { enabled: false, apiKey: '', source: 'none', scopes: DEFAULT_MCP_SCOPES, stats: {} };
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        mode: MCP_OPERATION_MODE,
        enabled: primary.enabled,
        configured: Boolean(primary.apiKey),
        source: primary.source,
        scopes: ['read'],
        availableScopes: ['read'],
        maskedKey: maskSecretToken(primary.apiKey),
        stats: primary.stats,
        toolsCount: MCP_TOOLS.length,
        tools: MCP_TOOLS.map(t => ({ name: t.name, requiredScope: 'read', externalEffect: 'none', description: t.description }))
      }));
      return true;
    }

    if (req.method === 'POST' && cleanUrl === '/api/mcp/config') {
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const action = String(payload.action || 'toggle').trim();
      const db = getServerSupabase();
      const nowIso = new Date().toISOString();

      if (action === 'generate') {
        const identities = await resolveMcpIdentities();
        if (identities[0]?.source === 'env') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'A chave MCP está definida pela variável MCP_API_KEY.' }));
          return true;
        }
        const newKey = `ts_mcp_${crypto.randomBytes(28).toString('hex')}`;
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_api_key_enc_v1', value: encryptSecret(newKey), updated_at: nowIso },
          { key: 'raffa_mcp_enabled', value: true, updated_at: nowIso }
        ], { onConflict: 'key' });
        const updated = (await resolveMcpIdentities())[0];
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, plainKeyOnce: newKey, enabled: updated.enabled, configured: true, source: updated.source, scopes: updated.scopes, maskedKey: maskSecretToken(newKey), stats: updated.stats }));
        return true;
      }

      if (action === 'update_scopes') {
        await db.from('system_settings').upsert([{ key: 'raffa_mcp_scopes_v1', value: ['read'], updated_at: nowIso }], { onConflict: 'key' });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, mode: MCP_OPERATION_MODE, scopes: ['read'] }));
        return true;
      }

      if (action === 'revoke') {
        await db.from('system_settings').delete().eq('key', 'raffa_mcp_api_key_enc_v1');
        await db.from('system_settings').upsert([{ key: 'raffa_mcp_enabled', value: false, updated_at: nowIso }], { onConflict: 'key' });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, enabled: false, configured: false, source: 'none', maskedKey: '' }));
        return true;
      }

      if (action === 'toggle') {
        await db.from('system_settings').upsert([{ key: 'raffa_mcp_enabled', value: Boolean(payload.enabled), updated_at: nowIso }], { onConflict: 'key' });
        const updated = (await resolveMcpIdentities())[0];
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, enabled: updated.enabled, configured: Boolean(updated.apiKey), source: updated.source, scopes: updated.scopes, maskedKey: maskSecretToken(updated.apiKey), stats: updated.stats }));
        return true;
      }

      if (action === 'self_test') {
        const requestId = createRequestId();
        const sampleOverview = await executeTool('get_executive_overview', {}, { identity: { id: 'admin-self-test', label: 'Self-Test', tenantId: TENANT_ID, scopes: ['read'] }, requestId });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, toolsCount: MCP_TOOLS.length, sampleOverview }));
        return true;
      }
    }

    return false;
  }

  // ── MCP Streamable HTTP (POST/GET/DELETE /api/mcp) ──────────
  async function handleMcpProtocolRequest(req, res) {
    const requestId = createRequestId();
    const { identity } = await authenticateExternalApiRequest(req, requestId);

    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, requestId }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, protocolVersion: MCP_PROTOCOL_VERSION, transport: 'streamable-http', tenantId: identity.tenantId, scopes: identity.scopes, toolsCount: MCP_TOOLS.length, requestId }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Use POST para chamadas MCP JSON-RPC 2.0.' }, id: null }));
      return;
    }

    const rawBuf = await readRawBodyBuffer(req, 2621440);
    let rpc;
    try {
      rpc = JSON.parse(rawBuf.toString('utf8') || '{}');
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'JSON inválido.' }, id: null }));
      return;
    }

    const id = rpc.id !== undefined ? rpc.id : null;
    const method = String(rpc.method || '');
    const params = rpc.params || {};

    if (method.startsWith('notifications/')) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (method === 'initialize') {
      const clientProto = typeof params.protocolVersion === 'string' ? params.protocolVersion : MCP_PROTOCOL_VERSION;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: clientProto,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
          instructions: 'Servidor MCP v2.1 do Timesheet & Faturamento MHB Raffa. Consulte get_capabilities ao iniciar. Todas as ferramentas anunciam outputSchema e retornam structuredContent + texto.'
        }
      }));
      return;
    }

    if (method === 'ping') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: {} }));
      return;
    }

    if (method === 'tools/list') {
      const visibleTools = MCP_TOOLS.map(({ requiredScope, externalEffect, ...mcpTool }) => ({
        ...mcpTool,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: visibleTools } }));
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(params.name || '').trim();
      const toolArgs = params.arguments || {};
      try {
        const result = await executeTool(toolName, toolArgs, { identity, requestId });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false
          }
        }));
      } catch (toolErr) {
        const domainErr = toolErr instanceof McpDomainError
          ? toolErr
          : new McpDomainError('TOOL_EXECUTION_ERROR', toolErr.message || 'Erro interno ao executar ferramenta.', { statusCode: 500, retryable: true, requestId });
        const errPayload = domainErr.toJSON();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(errPayload, null, 2) }],
            structuredContent: errPayload,
            isError: true
          }
        }));
      }
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: `Método MCP não suportado: ${method}` } }));
  }

  async function handleAiRestRequest(req, res, fullUrl) {
    const requestId = createRequestId();
    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'A API /api/ai/* é estritamente somente-leitura (use GET).', requestId }));
      return;
    }
    const { identity } = await authenticateExternalApiRequest(req, requestId);
    const parsedUrl = new URL(fullUrl, 'http://localhost');
    const path = parsedUrl.pathname;
    const q = Object.fromEntries(parsedUrl.searchParams.entries());
    const routeToTool = {
      '/api/ai/capabilities': 'get_capabilities',
      '/api/ai/overview': 'get_executive_overview',
      '/api/ai/clients': 'list_clients',
      '/api/ai/client': 'get_client',
      '/api/ai/dashboard': 'get_dashboard_metrics',
      '/api/ai/timesheet': 'get_timesheet_report',
      '/api/ai/profitability': 'get_client_profitability',
      '/api/ai/financial': 'get_financial_summary',
      '/api/ai/dre': 'get_dre_breakdown',
      '/api/ai/subscriptions': 'list_subscriptions',
      '/api/ai/charges': 'list_charges',
      '/api/ai/charge': 'get_charge',
      '/api/ai/billing-by-client': 'get_billing_by_client',
      '/api/ai/alerts': 'get_financial_alerts',
      '/api/ai/expenses': 'get_expenses_and_freelancers',
      '/api/ai/freelancers': 'list_freelancers_and_tasks',
      '/api/ai/config': 'get_system_config_summary'
    };
    const toolName = routeToTool[path];
    if (!toolName) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Endpoint não encontrado.', availableEndpoints: Object.keys(routeToTool), requestId }));
      return;
    }
    ['activeOnly', 'includeOffAsaas', 'includeProjectedSubscriptions', 'includeLinks', 'compact', 'onlyExpiring', 'includeFreelancers', 'includeExtraRevenues', 'includeRecords', 'billable', 'cacheOnly'].forEach(k => {
      if (q[k] !== undefined) q[k] = q[k] !== 'false' && q[k] !== '0';
    });
    const data = await executeTool(toolName, q, { identity, requestId });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ success: true, endpoint: path, requestId, data }));
  }

  return {
    handleMcpAdminConfig,
    handleMcpProtocolRequest,
    handleAiRestRequest,
    handleArtifactDownload,
    executeTool
  };
}
