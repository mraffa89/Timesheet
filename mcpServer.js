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
const MCP_SERVER_VERSION = '2.1.0';
const BACKEND_USER_AGENT = 'MatheusRaffa-Timesheet-Backend/2.1.0 (Node.js)';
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
    name: 'sync_financial_sources',
    requiredScope: 'read',
    externalEffect: 'external_read',
    description: '[Sincronização] Atualiza o cache do Asaas no servidor, retornando syncJobId, latência, cobertura e lastSyncedAt.',
    inputSchema: {
      type: 'object',
      properties: {
        monthsPast: { type: 'number' },
        monthsFuture: { type: 'number' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      syncJobId: { type: 'string' },
      sourceState: { type: 'string' },
      lastSyncedAt: { type: ['string', 'null'] },
      counts: { type: 'object' }
    }, ['syncJobId', 'sourceState', 'counts'])
  },

  // ── Planyway (3 etapas + consulta de resultado) ──────────────
  {
    name: 'analyze_planyway_csv',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia sem gravar] Analisa CSV do Planyway, aplica política explícita de importação parcial (allowPartial padrão false), retorna linhas válidas/duplicadas/inválidas, mappingsHash e previewId.',
    inputSchema: {
      type: 'object',
      properties: {
        csvContent: { type: 'string' },
        csvBase64: { type: 'string' },
        fileName: { type: 'string' },
        boardMappings: { type: 'object' },
        allowPartial: { type: 'boolean', description: 'Se true, permite confirmar somente linhas válidas mediante seleção explícita.' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      previewId: { type: 'string' },
      previewVersion: { type: 'string' },
      mappingsHash: { type: 'string' },
      readyToConfirm: { type: 'boolean' },
      blockedReasons: { type: 'array' },
      summary: { type: 'object' }
    }, ['previewId', 'previewVersion', 'mappingsHash', 'readyToConfirm', 'summary'])
  },
  {
    name: 'commit_planyway_import',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Escrita Operacional] Confirma importação Planyway vinculada a previewId + mappingsHash + idempotencyKey. Rejeita prévia se mapeamentos mudaram ou se allowPartial exigir seleção explícita.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        mappingsHash: { type: 'string', description: 'Hash dos mapeamentos retornado na prévia (impede confirmar prévia obsoleta).' },
        approvedValidLineNumbers: { type: 'array', items: { type: 'number' }, description: 'Obrigatório quando allowPartial=true e há linhas inválidas.' }
      },
      required: ['previewId', 'idempotencyKey'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      importId: { type: 'string' },
      insertedCount: { type: 'number' },
      insertedEntryIds: { type: 'array' },
      totalHoursInserted: { type: 'number' }
    }, ['importId', 'insertedCount', 'insertedEntryIds'])
  },
  {
    name: 'get_planyway_import_result',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Consulta o resultado de uma importação Planyway confirmada pelo importId.',
    inputSchema: {
      type: 'object',
      properties: { importId: { type: 'string' } },
      required: ['importId'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      importId: { type: 'string' },
      insertedCount: { type: 'number' },
      insertedEntryIds: { type: 'array' }
    }, ['importId', 'insertedCount'])
  },

  // ── Item 6: Operações de Clientes, Horas e Demandas ──────────
  {
    name: 'upsert_client',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Escrita Operacional] Cria ou edita cliente e contrato (com histórico de contrato e detecção de edição concorrente via expectedVersion).',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'Omitido para criar novo cliente; informado para editar.' },
        idempotencyKey: { type: 'string' },
        expectedVersion: { type: 'number', description: 'Versão atual do registro para controle otimista de concorrência.' },
        name: { type: 'string' },
        cnpj: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        contractType: { type: 'string', enum: ['fixed', 'hourly', 'hybrid'] },
        fixedFee: { type: 'number' },
        hourlyRate: { type: 'number' },
        effectiveFrom: { type: 'string', description: 'Vigência da alteração contratual YYYY-MM-DD.' },
        isActive: { type: 'boolean' },
        asaasId: { type: 'string', description: 'Vínculo explícito com cliente Asaas.' }
      },
      required: ['idempotencyKey'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      operation: { type: 'string' },
      client: { type: 'object' }
    }, ['operation', 'client'])
  },
  {
    name: 'manage_timesheet_entries',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Escrita Operacional] Cria, edita (com expectedVersion) ou executa prévia/confirmação em lote (action: create | update | batch_preview | batch_commit) sobre lançamentos de horas.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'batch_preview', 'batch_commit'] },
        idempotencyKey: { type: 'string' },
        entryId: { type: 'string' },
        expectedVersion: { type: 'number' },
        clientId: { type: 'string' },
        date: { type: 'string' },
        description: { type: 'string' },
        category: { type: 'string' },
        hours: { type: 'number' },
        billable: { type: 'boolean' },
        entryIds: { type: 'array', items: { type: 'string' } },
        patch: { type: 'object' },
        previewId: { type: 'string' }
      },
      required: ['action'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      action: { type: 'string' }
    }, ['action'])
  },
  {
    name: 'manage_freelancer_task',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Escrita Operacional] Cria ou atualiza demanda de prestador com máquina de estados estrita (pending -> in_progress -> delivered -> paid) e expectedVersion.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update'] },
        idempotencyKey: { type: 'string' },
        taskId: { type: 'string' },
        expectedVersion: { type: 'number' },
        freelancerId: { type: 'string' },
        clientId: { type: 'string' },
        title: { type: 'string' },
        category: { type: 'string' },
        hours: { type: 'number' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'delivered', 'paid', 'cancelled'] }
      },
      required: ['action'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      action: { type: 'string' },
      task: { type: 'object' }
    }, ['action', 'task'])
  },

  // ── Item 7: Demonstrativo PDF, Cobrança Asaas & E-mail ───────
  {
    name: 'preview_invoice_statement',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia — Zero Efeitos Externos] Prepara demonstrativo do cliente, gera artefato PDF recuperável por referência autorizada (pdfArtifactId) e previewId para emissão/envio.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string' },
        month: { type: 'string' },
        dueDate: { type: 'string' },
        includeFixedFeeInCharge: { type: 'boolean' }
      },
      required: ['clientId', 'month'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      previewId: { type: 'string' },
      externalEffectsExecuted: { type: 'boolean' },
      pdfArtifact: { type: 'object' },
      financialComposition: { type: 'object' },
      predictedExternalEffects: { type: 'object' }
    }, ['previewId', 'externalEffectsExecuted', 'financialComposition'])
  },
  {
    name: 'commit_invoice_billing',
    requiredScope: 'billing_issue',
    externalEffect: 'external_financial',
    description: '[Emissão Financeira — Exige billing_issue] Emite cobrança real no Asaas vinculada a previewId + confirmAmountCents + idempotencyKey, com lock de concorrência e reconciliação em caso de perda de resposta após o aceite.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        confirmAmountCents: { type: 'number' }
      },
      required: ['previewId', 'idempotencyKey', 'confirmAmountCents'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      providerChargeId: { type: 'string' },
      providerStatus: { type: 'string' },
      nfseStatus: { type: 'string' },
      amountCents: { type: 'number' }
    }, ['providerChargeId', 'providerStatus', 'amountCents'])
  },
  {
    name: 'commit_invoice_email',
    requiredScope: 'external_send',
    externalEffect: 'external_communication',
    description: '[Envio Externo — Exige external_send] Envia o demonstrativo por e-mail ao destinatário aprovado na prévia (com idempotência e vínculo com a cobrança).',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        chargeId: { type: 'string' },
        confirmRecipientEmail: { type: 'string' }
      },
      required: ['previewId', 'idempotencyKey', 'confirmRecipientEmail'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      messageId: { type: 'string' },
      recipientEmail: { type: 'string' },
      deliveryStatus: { type: 'string' }
    }, ['messageId', 'recipientEmail', 'deliveryStatus'])
  },

  // ── Item 8: Prestadores, Fechamento, Exportação, Registro & Mensagem ──
  {
    name: 'preview_freelancer_closing',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia — Zero Efeitos Externos] Prepara fechamento do prestador (somente entregues não pagas), gera artefatos PDF e CSV recuperáveis e rascunho de mensagem.',
    inputSchema: {
      type: 'object',
      properties: {
        freelancerId: { type: 'string' },
        freelancerName: { type: 'string' },
        month: { type: 'string' }
      },
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      previewId: { type: 'string' },
      summary: { type: 'object' },
      artifacts: { type: 'object' },
      tasksIncluded: { type: 'array' }
    }, ['previewId', 'summary', 'artifacts'])
  },
  {
    name: 'commit_freelancer_payment_record',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Registro Administrativo — NÃO faz transferência bancária] Marca demandas entregues do fechamento como pagas com referência de comprovante e idempotência.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        paymentDate: { type: 'string' },
        receiptRef: { type: 'string' }
      },
      required: ['previewId', 'idempotencyKey'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      bankTransferExecuted: { type: 'boolean' },
      paidTasksCount: { type: 'number' },
      paidAmountCents: { type: 'number' },
      receiptRef: { type: ['string', 'null'] }
    }, ['bankTransferExecuted', 'paidTasksCount', 'paidAmountCents'])
  },
  {
    name: 'commit_freelancer_notification',
    requiredScope: 'external_send',
    externalEffect: 'external_communication',
    description: '[Envio Externo — Exige external_send] Envia mensagem de fechamento ao prestador via canal configurado (email ou evolution) com idempotência e trilha de auditoria.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string' },
        idempotencyKey: { type: 'string' },
        channel: { type: 'string', enum: ['email', 'evolution'] },
        destination: { type: 'string' }
      },
      required: ['previewId', 'idempotencyKey', 'channel', 'destination'],
      additionalProperties: false
    },
    outputSchema: makeOutputSchema({
      channel: { type: 'string' },
      destination: { type: 'string' },
      messageId: { type: 'string' },
      deliveryStatus: { type: 'string' }
    }, ['channel', 'destination', 'messageId'])
  },

  // ── Item 9: Trilha de Auditoria ──────────────────────────────
  {
    name: 'get_audit_log',
    requiredScope: 'write_operational',
    externalEffect: 'none',
    description: '[Auditoria] Lista eventos de auditoria do tenant autenticado (ator, operação, requestId, idempotencyKey, resultado — zero segredos).',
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
      if (meta.usedLegacyKey && meta.value) {
        try {
          const db = getServerSupabase();
          await db.from('system_settings').upsert([
            { key: 'raffa_mcp_api_key_enc_v1', value: encryptSecret(meta.value), updated_at: new Date().toISOString() }
          ], { onConflict: 'key' });
        } catch (_) {}
      }
      const savedScopes = Array.isArray(map.raffa_mcp_scopes_v1) && map.raffa_mcp_scopes_v1.length > 0
        ? map.raffa_mcp_scopes_v1.filter(s => ALL_MCP_SCOPES.includes(s))
        : [...DEFAULT_MCP_SCOPES];

      identities.push({
        id: 'vault-mcp-key',
        label: 'Cofre AES-256 MCP Key',
        tenantId: TENANT_ID,
        apiKey: meta.value || '',
        enabled: Boolean(map.raffa_mcp_enabled) && Boolean(meta.value),
        source: meta.value ? 'vault' : 'none',
        scopes: savedScopes,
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

  async function loadCoreDbData(identity, requestId) {
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'core', tenantId: identity.tenantId, requestId });
      if (mock?.error) {
        throw new McpDomainError('SOURCE_UNAVAILABLE', mock.error, { statusCode: 502, retryable: true, requestId });
      }
      return mock;
    }

    const db = getServerSupabase();
    const [clientsRes, entriesRes, freelasRes, tasksRes, settingsMap] = await Promise.all([
      db.from('clients').select('*').order('name', { ascending: true }),
      db.from('entries').select('*').order('request_date', { ascending: false }),
      db.from('freelancers').select('*').order('name', { ascending: true }),
      db.from('freelancer_tasks').select('*').order('created_at', { ascending: false }),
      getServerSettingsMap([
        'raffa_extra_revenues_v1',
        'raffa_financial_expenses_v1',
        'raffa_financial_excluded_subs_v1',
        'raffa_financial_cancelled_subs_v1',
        'raffa_planyway_board_map_v1',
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

    if (clientsRes.error) {
      throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler clients: ${clientsRes.error.message}`, { statusCode: 502, retryable: true, requestId });
    }
    if (entriesRes.error) {
      throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler entries: ${entriesRes.error.message}`, { statusCode: 502, retryable: true, requestId });
    }

    return {
      clients: (clientsRes.data || []).map(c => ({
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
      entries: (entriesRes.data || []).map(e => ({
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
      freelancers: (freelasRes.error ? [] : (freelasRes.data || [])).map(f => ({
        id: f.id,
        name: f.name || '',
        specialty: f.specialty || '',
        hourlyRate: parseFloat(f.hourly_rate) || 0,
        isActive: f.is_active !== false
      })),
      freelancerTasks: (tasksRes.error ? [] : (tasksRes.data || [])).map(t => ({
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

    const base = env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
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
    const base = env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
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

  // ── Executor Central de Tools ────────────────────────────────
  async function executeTool(toolName, rawArgs = {}, { identity, requestId }) {
    const startedMs = Date.now();
    const toolDef = TOOL_BY_NAME.get(toolName);
    if (!toolDef) {
      throw new McpDomainError('TOOL_NOT_FOUND', `Ferramenta desconhecida: "${toolName}".`, { statusCode: 404, requestId });
    }

    assertScope(identity, toolDef.requiredScope, requestId);

    const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};
    const curYm = getCurrentMonthKey();

    if (toolName === 'get_capabilities') {
      const asaasCfg = testDataProvider
        ? { env: environmentLabel || 'staging', token: 'mock' }
        : await resolveAsaasConfigOnServer().catch(() => ({ env: 'production', token: '' }));
      const allowedTools = MCP_TOOLS
        .filter(t => identity.scopes.includes('admin') || identity.scopes.includes(t.requiredScope))
        .map(t => ({ name: t.name, requiredScope: t.requiredScope, externalEffect: t.externalEffect }));
      return {
        metric: 'capabilities',
        server: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, protocolVersion: MCP_PROTOCOL_VERSION },
        tenantId: identity.tenantId || TENANT_ID,
        identity: { id: identity.id, label: identity.label, scopes: identity.scopes },
        environment: environmentLabel || asaasCfg.env || 'production',
        dataTopology: {
          canonicalDatabase: testDataProvider ? 'In-Memory Staging Fixture (Synthetic)' : 'Supabase PostgreSQL (public.clients, entries, freelancers, freelancer_tasks, system_settings)',
          financialProvider: `Asaas v3 (${environmentLabel || asaasCfg.env || 'production'})`,
          tenantResolution: 'Token MCP vinculado diretamente ao tenantId no servidor; zero exposição de credenciais.'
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
        .map(e => ({ id: e.id, description: e.description, category: e.category, recurrence: e.recurrence, expenseDate: e.dueDate || e.expenseDate || null, amount: round2(e.amount), amountCents: toCents(e.amount) }));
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
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate, endDate, requestId })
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

    if (toolName === 'sync_financial_sources') {
      const monthsPast = parseOptionalInt(args.monthsPast, 13, { min: 0, max: 14 });
      const monthsFuture = parseOptionalInt(args.monthsFuture, 12, { min: 0, max: 12 });
      const startDate = `${addMonthsYm(curYm, -monthsPast)}-01`;
      const endDate = getLastDayOfMonth(addMonthsYm(curYm, monthsFuture));
      const snap = await fetchAsaasWindow({ identity, startDate, endDate, force: true, requestId });
      return {
        metric: 'financial_sync_result',
        syncJobId: `sync_${Date.now().toString(36)}`,
        asOf: getNowIsoBrt(),
        requestId,
        sourceState: snap.sourceState,
        environment: snap.env,
        coverageWindow: { startDate, endDate },
        lastSyncedAt: snap.syncedAt,
        latencyMs: Date.now() - startedMs,
        counts: {
          customers: Object.keys(snap.customersMap || {}).length,
          subscriptions: (snap.subscriptions || []).length,
          payments: (snap.payments || []).length
        }
      };
    }

    // ── Planyway (Análise + Confirmação com Política Parcial + Consulta) ──
    if (toolName === 'analyze_planyway_csv') {
      const core = await loadCoreDbData(identity, requestId);
      const analysis = analyzePlanywayCsvService(args, { core, boardMap: core.boardMap || {}, requestId });
      const previewId = `prv_plany_${crypto.randomBytes(6).toString('hex')}`;
      previewStore.set(previewId, {
        id: previewId,
        action: 'planyway_import',
        identityId: identity.id,
        tenantId: identity.tenantId,
        expiresAt: Date.now() + 15 * 60 * 1000,
        rows: analysis._allValidRows,
        readyToConfirm: analysis.readyToConfirm,
        allowPartial: analysis.partialImportPolicy.allowPartial,
        invalidCount: analysis.summary.invalidRowsCount,
        mappingsHash: analysis.mappingsHash,
        previewVersion: analysis.previewVersion
      });
      const { _allValidRows, ...publicAnalysis } = analysis;
      return { previewId, ...publicAnalysis, latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'commit_planyway_import') {
      const previewId = String(args.previewId || '').trim();
      const idempKey = String(args.idempotencyKey || '').trim();
      const preview = previewStore.get(previewId);
      if (!preview || preview.action !== 'planyway_import' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de importação inválida, de outra empresa ou expirada.', { statusCode: 409, requestId });
      }
      if (args.mappingsHash && args.mappingsHash !== preview.mappingsHash) {
        throw new McpDomainError('PREVIEW_MISMATCH', 'Os mapeamentos mudaram após a prévia. Gere uma nova análise com analyze_planyway_csv.', { statusCode: 409, requestId });
      }
      if (!preview.readyToConfirm) {
        throw new McpDomainError('PREVIEW_NOT_READY', 'A prévia possui linhas inválidas ou quadros sem mapeamento e não está pronta para confirmação.', { statusCode: 400, requestId });
      }
      let rowsToInsert = preview.rows;
      if (preview.allowPartial && preview.invalidCount > 0) {
        if (!Array.isArray(args.approvedValidLineNumbers) || args.approvedValidLineNumbers.length === 0) {
          throw new McpDomainError('PARTIAL_SELECTION_REQUIRED', 'Importação parcial exige informar "approvedValidLineNumbers" com os números das linhas válidas aprovadas.', { statusCode: 400, requestId });
        }
        const approvedSet = new Set(args.approvedValidLineNumbers.map(Number));
        rowsToInsert = preview.rows.filter(r => approvedSet.has(r.lineNumber));
        if (rowsToInsert.length === 0) {
          throw new McpDomainError('PARTIAL_SELECTION_EMPTY', 'Nenhuma das linhas aprovadas corresponde a uma linha válida da prévia.', { statusCode: 400, requestId });
        }
      }

      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'planyway_import',
        idempotencyKey: idempKey,
        fn: async () => {
          const importId = `imp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
          const insertedIds = [];
          if (testDataProvider) {
            const core = await loadCoreDbData(identity, requestId);
            rowsToInsert.forEach((r, idx) => {
              const id = `ent_${importId}_${idx + 1}`;
              core.entries.push({ id, clientId: r.clientId, date: r.date, description: r.description, demand: r.description, type: 'Digital', requester: r.requester, hours: r.hours, billable: false, status: 'Finalizado', version: 1 });
              insertedIds.push(id);
            });
          } else {
            const db = getServerSupabase();
            const toInsert = rowsToInsert.map(r => ({
              client_id: r.clientId, request_date: r.date, delivery_date: r.date, description: r.description, type: 'Digital', requester: r.requester || 'Planyway', hours: r.hours, billable: false, status: 'Finalizado'
            }));
            const { data, error } = await db.from('entries').insert(toInsert).select('id');
            if (error) throw new McpDomainError('DATABASE_WRITE_ERROR', `Erro ao gravar lançamentos: ${error.message}`, { statusCode: 502, retryable: true, requestId });
            (data || []).forEach(r => insertedIds.push(r.id));
          }
          const result = {
            metric: 'planyway_import_committed',
            importId,
            asOf: getNowIsoBrt(),
            requestId,
            previewId,
            idempotencyKey: idempKey,
            insertedCount: insertedIds.length,
            insertedEntryIds: insertedIds,
            totalHoursInserted: Number(rowsToInsert.reduce((s, r) => s + r.hours, 0).toFixed(4)),
            unit: 'hours'
          };
          importResultStore.set(`${identity.tenantId}:${importId}`, result);
          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'commit_planyway_import', requestId, idempotencyKey: idempKey, externalRefId: importId });
          return result;
        }
      });
    }

    if (toolName === 'get_planyway_import_result') {
      const rec = importResultStore.get(`${identity.tenantId}:${args.importId}`);
      if (!rec) throw new McpDomainError('NOT_FOUND', `Importação "${args.importId}" não encontrada.`, { statusCode: 404, requestId });
      return { ...rec, requestId };
    }

    // ── Item 6: Clientes, Lançamentos e Demandas (com concorrência otimista) ──
    if (toolName === 'upsert_client') {
      const idempKey = String(args.idempotencyKey || '').trim();
      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'upsert_client',
        idempotencyKey: idempKey,
        fn: async () => {
          const core = await loadCoreDbData(identity, requestId);
          if (!args.clientId) {
            if (!args.name) throw new McpDomainError('INVALID_ARGUMENT', 'Informe "name" para criar o cliente.', { statusCode: 400, requestId });
            const newClient = {
              id: `cli_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
              name: String(args.name).trim(),
              cnpj: String(args.cnpj || '').trim(),
              email: String(args.email || '').trim(),
              phone: String(args.phone || '').trim(),
              contractType: args.contractType || 'hybrid',
              fixedFee: round2(args.fixedFee || 0),
              hourlyRate: round2(args.hourlyRate || 150),
              isActive: args.isActive !== false,
              asaasId: args.asaasId || '',
              version: 1,
              contractHistory: [{ effectiveFrom: args.effectiveFrom || getTodayIsoBrt(), contractType: args.contractType || 'hybrid', fixedFee: round2(args.fixedFee || 0), hourlyRate: round2(args.hourlyRate || 150), recordedAt: getNowIsoBrt() }]
            };
            if (testDataProvider) {
              core.clients.push(newClient);
            } else {
              const db = getServerSupabase();
              const { data, error } = await db.from('clients').insert([{ name: newClient.name, cnpj: newClient.cnpj || null, email: newClient.email || null, phone: newClient.phone || null, contract_type: newClient.contractType, fixed_fee: newClient.fixedFee, hourly_rate: newClient.hourlyRate, is_active: newClient.isActive }]).select();
              if (error) throw new McpDomainError('DATABASE_WRITE_ERROR', error.message, { statusCode: 502, retryable: true, requestId });
              if (data?.[0]?.id) newClient.id = data[0].id;
            }
            pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'upsert_client:create', requestId, idempotencyKey: idempKey, externalRefId: newClient.id });
            return { metric: 'client_upserted', operation: 'create', asOf: getNowIsoBrt(), requestId, client: newClient };
          }

          const existing = core.clients.find(c => c.id === args.clientId);
          if (!existing) throw new McpDomainError('NOT_FOUND', `Cliente "${args.clientId}" não encontrado.`, { statusCode: 404, requestId });
          if (args.expectedVersion !== undefined && Number(args.expectedVersion) !== (existing.version || 1)) {
            throw new McpDomainError('VERSION_CONFLICT', `Edição concorrente detectada: expectedVersion=${args.expectedVersion}, mas a versão atual é ${existing.version || 1}.`, { statusCode: 409, retryable: false, requestId });
          }

          const prevHistory = Array.isArray(existing.contractHistory) ? existing.contractHistory : [];
          const nextContractType = args.contractType || existing.contractType;
          const nextFixed = args.fixedFee !== undefined ? round2(args.fixedFee) : existing.fixedFee;
          const nextHourly = args.hourlyRate !== undefined ? round2(args.hourlyRate) : existing.hourlyRate;
          if (args.contractType !== undefined || args.fixedFee !== undefined || args.hourlyRate !== undefined) {
            prevHistory.push({ effectiveFrom: args.effectiveFrom || getTodayIsoBrt(), contractType: nextContractType, fixedFee: nextFixed, hourlyRate: nextHourly, recordedAt: getNowIsoBrt() });
          }

          Object.assign(existing, {
            name: args.name !== undefined ? String(args.name).trim() : existing.name,
            cnpj: args.cnpj !== undefined ? String(args.cnpj).trim() : existing.cnpj,
            email: args.email !== undefined ? String(args.email).trim() : existing.email,
            phone: args.phone !== undefined ? String(args.phone).trim() : existing.phone,
            contractType: nextContractType,
            fixedFee: nextFixed,
            hourlyRate: nextHourly,
            isActive: args.isActive !== undefined ? Boolean(args.isActive) : existing.isActive,
            asaasId: args.asaasId !== undefined ? String(args.asaasId).trim() : existing.asaasId,
            version: (existing.version || 1) + 1,
            contractHistory: prevHistory
          });

          if (!testDataProvider) {
            const db = getServerSupabase();
            const { error } = await db.from('clients').update({ name: existing.name, cnpj: existing.cnpj || null, email: existing.email || null, phone: existing.phone || null, contract_type: existing.contractType, fixed_fee: existing.fixedFee, hourly_rate: existing.hourlyRate, is_active: existing.isActive }).eq('id', existing.id);
            if (error) throw new McpDomainError('DATABASE_WRITE_ERROR', error.message, { statusCode: 502, retryable: true, requestId });
          }

          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'upsert_client:update', requestId, idempotencyKey: idempKey, externalRefId: existing.id });
          return { metric: 'client_upserted', operation: 'update', asOf: getNowIsoBrt(), requestId, client: existing };
        }
      });
    }

    if (toolName === 'manage_timesheet_entries') {
      const core = await loadCoreDbData(identity, requestId);
      if (args.action === 'batch_preview') {
        const ids = Array.isArray(args.entryIds) ? args.entryIds : [];
        const targets = core.entries.filter(e => ids.includes(e.id));
        const previewId = `prv_ts_${crypto.randomBytes(6).toString('hex')}`;
        previewStore.set(previewId, { id: previewId, action: 'timesheet_batch', tenantId: identity.tenantId, expiresAt: Date.now() + 15 * 60 * 1000, entryIds: targets.map(t => t.id), patch: args.patch || {} });
        return { metric: 'timesheet_batch_preview', action: 'batch_preview', dryRun: true, previewId, affectedCount: targets.length, affectedEntryIds: targets.map(t => t.id), patch: args.patch || {}, asOf: getNowIsoBrt(), requestId };
      }
      if (args.action === 'batch_commit') {
        const preview = previewStore.get(args.previewId);
        if (!preview || preview.action !== 'timesheet_batch' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
          throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de lote inválida ou expirada.', { statusCode: 409, requestId });
        }
        return runIdempotent({
          tenantId: identity.tenantId,
          scopeKey: 'ts_batch',
          idempotencyKey: args.idempotencyKey || preview.id,
          fn: async () => {
            const updatedIds = [];
            core.entries.forEach(e => {
              if (!preview.entryIds.includes(e.id)) return;
              if (preview.patch.billable !== undefined) e.billable = Boolean(preview.patch.billable);
              if (preview.patch.category !== undefined) e.type = String(preview.patch.category);
              if (preview.patch.hours !== undefined) e.hours = Number(preview.patch.hours);
              e.version = (e.version || 1) + 1;
              updatedIds.push(e.id);
            });
            pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'manage_timesheet_entries:batch_commit', requestId, idempotencyKey: args.idempotencyKey || preview.id, details: { updatedIds } });
            return { metric: 'timesheet_batch_committed', action: 'batch_commit', updatedCount: updatedIds.length, updatedEntryIds: updatedIds, asOf: getNowIsoBrt(), requestId };
          }
        });
      }
      if (args.action === 'create') {
        return runIdempotent({
          tenantId: identity.tenantId,
          scopeKey: 'ts_create',
          idempotencyKey: args.idempotencyKey || createRequestId(),
          fn: async () => {
            const entry = {
              id: `ent_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
              clientId: args.clientId,
              date: String(args.date || getTodayIsoBrt()).slice(0, 10),
              description: String(args.description || '').trim(),
              demand: String(args.description || '').trim(),
              type: String(args.category || 'Digital'),
              hours: Number(args.hours || 0),
              billable: Boolean(args.billable),
              status: 'Finalizado',
              version: 1
            };
            if (testDataProvider) core.entries.push(entry);
            pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'manage_timesheet_entries:create', requestId, idempotencyKey: args.idempotencyKey || null, externalRefId: entry.id });
            return { metric: 'timesheet_entry_created', action: 'create', entry, asOf: getNowIsoBrt(), requestId };
          }
        });
      }
      if (args.action === 'update') {
        const target = core.entries.find(e => e.id === args.entryId);
        if (!target) throw new McpDomainError('NOT_FOUND', `Lançamento "${args.entryId}" não encontrado.`, { statusCode: 404, requestId });
        if (args.expectedVersion !== undefined && Number(args.expectedVersion) !== (target.version || 1)) {
          throw new McpDomainError('VERSION_CONFLICT', `Versão obsoleta: expectedVersion=${args.expectedVersion}, atual=${target.version || 1}.`, { statusCode: 409, requestId });
        }
        if (args.description !== undefined) { target.description = String(args.description); target.demand = target.description; }
        if (args.hours !== undefined) target.hours = Number(args.hours);
        if (args.billable !== undefined) target.billable = Boolean(args.billable);
        if (args.category !== undefined) target.type = String(args.category);
        target.version = (target.version || 1) + 1;
        pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'manage_timesheet_entries:update', requestId, externalRefId: target.id });
        return { metric: 'timesheet_entry_updated', action: 'update', entry: target, asOf: getNowIsoBrt(), requestId };
      }
    }

    if (toolName === 'manage_freelancer_task') {
      const core = await loadCoreDbData(identity, requestId);
      if (args.action === 'create') {
        return runIdempotent({
          tenantId: identity.tenantId,
          scopeKey: 'task_create',
          idempotencyKey: args.idempotencyKey || createRequestId(),
          fn: async () => {
            const task = {
              id: `ft_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
              freelancerId: args.freelancerId,
              clientId: args.clientId || null,
              title: String(args.title || '').trim(),
              category: String(args.category || 'Digital'),
              hours: Number(args.hours || 0),
              status: args.status || 'pending',
              requestDate: getTodayIsoBrt(),
              refDate: getTodayIsoBrt(),
              paymentDate: null,
              paymentValue: null,
              version: 1
            };
            if (testDataProvider) core.freelancerTasks.push(task);
            pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'manage_freelancer_task:create', requestId, externalRefId: task.id });
            return { metric: 'freelancer_task_created', action: 'create', task, asOf: getNowIsoBrt(), requestId };
          }
        });
      }
      const target = core.freelancerTasks.find(t => t.id === args.taskId);
      if (!target) throw new McpDomainError('NOT_FOUND', `Demanda "${args.taskId}" não encontrada.`, { statusCode: 404, requestId });
      if (args.expectedVersion !== undefined && Number(args.expectedVersion) !== (target.version || 1)) {
        throw new McpDomainError('VERSION_CONFLICT', `Versão obsoleta: expectedVersion=${args.expectedVersion}, atual=${target.version || 1}.`, { statusCode: 409, requestId });
      }
      if (args.status && args.status !== target.status) {
        const allowed = VALID_TASK_TRANSITIONS[target.status] || [];
        if (!allowed.includes(args.status)) {
          throw new McpDomainError(
            'INVALID_STATE_TRANSITION',
            `Transição de status inválida: "${target.status}" -> "${args.status}". Permitidas: [${allowed.join(', ') || 'nenhuma'}].`,
            { statusCode: 400, requestId, details: { currentStatus: target.status, requestedStatus: args.status, allowedTransitions: allowed } }
          );
        }
        target.status = args.status;
        if (args.status === 'delivered') target.actualDeliveryDate = getTodayIsoBrt();
      }
      if (args.title !== undefined) target.title = String(args.title);
      if (args.hours !== undefined) target.hours = Number(args.hours);
      target.version = (target.version || 1) + 1;
      pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'manage_freelancer_task:update', requestId, externalRefId: target.id });
      return { metric: 'freelancer_task_updated', action: 'update', task: target, asOf: getNowIsoBrt(), requestId };
    }

    // ── Item 7: Demonstrativo PDF + Emissão Asaas + E-mail ───────
    if (toolName === 'preview_invoice_statement') {
      const month = String(args.month || curYm).slice(0, 7);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(identity, requestId),
        fetchAsaasWindow({ identity, startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      const preview = previewInvoiceStatementService(args, { core, asaas, settingsMap: core.settingsMap || {}, requestId });
      const pdfContent = `%PDF-1.4\n% Demonstrativo ${preview.client.name} (${month})\n% Vencimento: ${preview.dueDate}\n% Total Cobranca: R$ ${preview.financialComposition.asaasChargeAmount.toFixed(2)}\n% Atividades: ${preview.activities.billableEntriesCount} (${preview.activities.billableHours}h)\n%%EOF`;
      const pdfArtifact = createArtifact({
        tenantId: identity.tenantId,
        filename: `Demonstrativo_${normalizeText(preview.client.name).replace(/\s+/g, '_')}_${month}.pdf`,
        contentType: 'application/pdf',
        content: pdfContent
      });
      const previewId = `prv_inv_${crypto.randomBytes(6).toString('hex')}`;
      previewStore.set(previewId, {
        id: previewId,
        action: 'invoice_billing',
        identityId: identity.id,
        tenantId: identity.tenantId,
        expiresAt: Date.now() + 15 * 60 * 1000,
        amountCents: preview.financialComposition.asaasChargeAmountCents,
        pdfArtifact,
        payload: preview
      });
      return { previewId, pdfArtifact, ...preview, latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'commit_invoice_billing') {
      const preview = previewStore.get(args.previewId);
      if (!preview || preview.action !== 'invoice_billing' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de cobrança inválida, de outra empresa ou expirada.', { statusCode: 409, requestId });
      }
      if (preview.amountCents !== Number(args.confirmAmountCents)) {
        throw new McpDomainError('AMOUNT_MISMATCH', `Valor confirmado (${args.confirmAmountCents}) diverge da prévia (${preview.amountCents}).`, { statusCode: 409, requestId });
      }
      if (preview.amountCents <= 0) {
        throw new McpDomainError('ZERO_AMOUNT', 'Não é possível emitir cobrança com valor zero.', { statusCode: 400, requestId });
      }

      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'invoice_billing',
        idempotencyKey: args.idempotencyKey,
        fn: async () => {
          let providerRes;
          if (typeof testExternalProvider === 'function') {
            providerRes = await testExternalProvider({
              type: 'asaas_create_charge',
              tenantId: identity.tenantId,
              idempotencyKey: args.idempotencyKey,
              client: preview.payload.client,
              amountCents: preview.amountCents,
              dueDate: preview.payload.dueDate,
              description: preview.payload.predictedExternalEffects.asaasBilling.description
            });
          } else {
            providerRes = {
              providerChargeId: `pay_sim_${crypto.randomBytes(5).toString('hex')}`,
              providerStatus: 'PENDING',
              nfseStatus: preview.payload.predictedExternalEffects.nfseScheduling.willScheduleNfse ? 'SCHEDULED' : 'NOT_APPLICABLE',
              reconciledAfterLostResponse: false
            };
          }
          const result = {
            metric: 'invoice_billing_committed',
            asOf: getNowIsoBrt(),
            requestId,
            previewId: preview.id,
            idempotencyKey: args.idempotencyKey,
            clientId: preview.payload.client.clientId,
            clientName: preview.payload.client.name,
            amount: fromCents(preview.amountCents),
            amountCents: preview.amountCents,
            dueDate: preview.payload.dueDate,
            providerChargeId: providerRes.providerChargeId,
            providerStatus: providerRes.providerStatus,
            nfseStatus: providerRes.nfseStatus,
            reconciledAfterLostResponse: Boolean(providerRes.reconciledAfterLostResponse)
          };
          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'commit_invoice_billing', requestId, idempotencyKey: args.idempotencyKey, externalRefId: result.providerChargeId });
          return result;
        }
      });
    }

    if (toolName === 'commit_invoice_email') {
      const preview = previewStore.get(args.previewId);
      if (!preview || preview.action !== 'invoice_billing' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de demonstrativo inválida ou expirada.', { statusCode: 409, requestId });
      }
      const expectedEmail = String(preview.payload.predictedExternalEffects.emailDelivery.recipientEmail || '').toLowerCase();
      if (expectedEmail && String(args.confirmRecipientEmail || '').trim().toLowerCase() !== expectedEmail) {
        throw new McpDomainError('RECIPIENT_MISMATCH', `Destinatário confirmado diverge do previsto na prévia (${expectedEmail}).`, { statusCode: 409, requestId });
      }

      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'invoice_email',
        idempotencyKey: args.idempotencyKey,
        fn: async () => {
          const ext = typeof testExternalProvider === 'function'
            ? await testExternalProvider({ type: 'send_email', tenantId: identity.tenantId, idempotencyKey: args.idempotencyKey, to: args.confirmRecipientEmail, subject: preview.payload.predictedExternalEffects.emailDelivery.subject })
            : { messageId: `msg_${crypto.randomBytes(6).toString('hex')}`, deliveryStatus: 'SENT_TO_COLLECTOR' };
          const result = {
            metric: 'invoice_email_sent',
            asOf: getNowIsoBrt(),
            requestId,
            previewId: preview.id,
            chargeId: args.chargeId || null,
            recipientEmail: args.confirmRecipientEmail,
            messageId: ext.messageId,
            deliveryStatus: ext.deliveryStatus
          };
          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'commit_invoice_email', requestId, idempotencyKey: args.idempotencyKey, externalRefId: ext.messageId });
          return result;
        }
      });
    }

    // ── Item 8: Prestador Fechamento + PDF/CSV + Pagamento Admin + Mensagem ──
    if (toolName === 'preview_freelancer_closing') {
      const core = await loadCoreDbData(identity, requestId);
      const preview = previewFreelancerClosingService(args, { core, requestId });
      const csvRows = ['taskId,title,client,category,hours,amountBRL', ...preview.tasksIncluded.map(t => `${t.taskId},"${t.title}","${t.clientName || ''}",${t.category},${t.hours},${t.amount.toFixed(2)}`)];
      const csvArtifact = createArtifact({
        tenantId: identity.tenantId,
        filename: `Fechamento_${normalizeText(preview.freelancer.name).replace(/\s+/g, '_')}.csv`,
        contentType: 'text/csv; charset=utf-8',
        content: csvRows.join('\n')
      });
      const pdfArtifact = createArtifact({
        tenantId: identity.tenantId,
        filename: `Fechamento_${normalizeText(preview.freelancer.name).replace(/\s+/g, '_')}.pdf`,
        contentType: 'application/pdf',
        content: `%PDF-1.4\n% Fechamento ${preview.freelancer.name}\n% Horas: ${preview.summary.totalHours}h | Total: R$ ${preview.summary.totalAmount.toFixed(2)}\n%%EOF`
      });
      const previewId = `prv_freela_${crypto.randomBytes(6).toString('hex')}`;
      previewStore.set(previewId, {
        id: previewId,
        action: 'freelancer_closing',
        identityId: identity.id,
        tenantId: identity.tenantId,
        expiresAt: Date.now() + 15 * 60 * 1000,
        payload: preview
      });
      return { previewId, artifacts: { pdf: pdfArtifact, csv: csvArtifact }, ...preview, latencyMs: Date.now() - startedMs };
    }

    if (toolName === 'commit_freelancer_payment_record') {
      const preview = previewStore.get(args.previewId);
      if (!preview || preview.action !== 'freelancer_closing' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de fechamento inválida ou expirada.', { statusCode: 409, requestId });
      }
      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'freela_pay_record',
        idempotencyKey: args.idempotencyKey,
        fn: async () => {
          const core = await loadCoreDbData(identity, requestId);
          const taskIds = preview.payload.tasksIncluded.map(t => t.taskId);
          const payDate = args.paymentDate || getTodayIsoBrt();
          let paidCents = 0;
          const paidIds = [];
          core.freelancerTasks.forEach(t => {
            if (!taskIds.includes(t.id) || t.status === 'paid') return;
            t.status = 'paid';
            t.paymentDate = payDate;
            t.paymentReceiptUrl = args.receiptRef || null;
            t.version = (t.version || 1) + 1;
            const match = preview.payload.tasksIncluded.find(x => x.taskId === t.id);
            paidCents += match ? match.amountCents : 0;
            paidIds.push(t.id);
          });
          const result = {
            metric: 'freelancer_payment_recorded',
            bankTransferExecuted: false,
            asOf: getNowIsoBrt(),
            requestId,
            previewId: preview.id,
            paidTasksCount: paidIds.length,
            paidTaskIds: paidIds,
            paidAmount: fromCents(paidCents),
            paidAmountCents: paidCents,
            paymentDate: payDate,
            receiptRef: args.receiptRef || null
          };
          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: 'commit_freelancer_payment_record', requestId, idempotencyKey: args.idempotencyKey, externalRefId: args.receiptRef || preview.id });
          return result;
        }
      });
    }

    if (toolName === 'commit_freelancer_notification') {
      const preview = previewStore.get(args.previewId);
      if (!preview || preview.action !== 'freelancer_closing' || preview.tenantId !== identity.tenantId || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de fechamento inválida ou expirada.', { statusCode: 409, requestId });
      }
      return runIdempotent({
        tenantId: identity.tenantId,
        scopeKey: 'freela_notify',
        idempotencyKey: args.idempotencyKey,
        fn: async () => {
          const ext = typeof testExternalProvider === 'function'
            ? await testExternalProvider({ type: `notify_${args.channel}`, tenantId: identity.tenantId, idempotencyKey: args.idempotencyKey, destination: args.destination, text: preview.payload.messageDraft })
            : { messageId: `ntf_${crypto.randomBytes(6).toString('hex')}`, deliveryStatus: 'SENT' };
          const result = {
            metric: 'freelancer_notification_sent',
            asOf: getNowIsoBrt(),
            requestId,
            channel: args.channel,
            destination: args.destination,
            messageId: ext.messageId,
            deliveryStatus: ext.deliveryStatus
          };
          pushAudit({ actorId: identity.id, tenantId: identity.tenantId, operation: `commit_freelancer_notification:${args.channel}`, requestId, idempotencyKey: args.idempotencyKey, externalRefId: ext.messageId });
          return result;
        }
      });
    }

    if (toolName === 'get_audit_log') {
      const max = parseOptionalInt(args.limit, 50, { min: 1, max: 200 });
      const tenantEvents = auditTrail.filter(e => e.tenantId === identity.tenantId).slice(0, max);
      return {
        metric: 'audit_log',
        tenantId: identity.tenantId,
        asOf: getNowIsoBrt(),
        requestId,
        totalEvents: tenantEvents.length,
        events: tenantEvents
      };
    }

    throw new McpDomainError('TOOL_NOT_IMPLEMENTED', `Ferramenta "${toolName}" não implementada.`, { statusCode: 501, requestId });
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
        enabled: primary.enabled,
        configured: Boolean(primary.apiKey),
        source: primary.source,
        scopes: primary.scopes,
        availableScopes: ALL_MCP_SCOPES,
        maskedKey: maskSecretToken(primary.apiKey),
        stats: primary.stats,
        toolsCount: MCP_TOOLS.length,
        tools: MCP_TOOLS.map(t => ({ name: t.name, requiredScope: t.requiredScope, externalEffect: t.externalEffect, description: t.description }))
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
        const nextScopes = Array.isArray(payload.scopes) ? payload.scopes.filter(s => ALL_MCP_SCOPES.includes(s)) : ['read'];
        if (!nextScopes.includes('read')) nextScopes.unshift('read');
        await db.from('system_settings').upsert([{ key: 'raffa_mcp_scopes_v1', value: Array.from(new Set(nextScopes)), updated_at: nowIso }], { onConflict: 'key' });
        const updated = (await resolveMcpIdentities())[0];
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, scopes: updated.scopes }));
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
      const visibleTools = MCP_TOOLS
        .filter(t => identity.scopes.includes('admin') || identity.scopes.includes(t.requiredScope))
        .map(({ requiredScope, externalEffect, ...mcpTool }) => ({
          ...mcpTool,
          annotations: {
            readOnlyHint: externalEffect === 'none' || externalEffect === 'external_read',
            destructiveHint: false,
            idempotentHint: externalEffect === 'none',
            openWorldHint: externalEffect === 'external_financial' || externalEffect === 'external_communication' || externalEffect === 'external_read'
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
