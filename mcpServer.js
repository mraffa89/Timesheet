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
// Timesheet MCP Server v2.0 (Streamable HTTP JSON-RPC 2.0 + REST /api/ai/*)
// - Full UI parity, strict scope enforcement, zero silent source errors
// - Preserves all 7 original tools additively + adds billing, operations & preview/confirm
// ═══════════════════════════════════════════════════════════════

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_SERVER_NAME = 'timesheet-matheus-raffa';
const MCP_SERVER_VERSION = '2.0.0';
const BACKEND_USER_AGENT = 'MatheusRaffa-Timesheet-Backend/2.0.0 (Node.js)';
const TENANT_ID = 'mhb-raffa';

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
  if (entry.count > 120) {
    throw new McpDomainError('RATE_LIMITED', 'Limite de requisições excedido (máx. 120/min por IP).', { statusCode: 429, retryable: true });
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

// ═══════════════════════════════════════════════════════════════
// Catálogo Completo de Tools MCP (7 legadas preservadas + 14 v2)
// Cada tool define requiredScope, externalEffect e JSON Schema claro
// ═══════════════════════════════════════════════════════════════

export const MCP_TOOLS = [
  // ── 0. Descoberta de Capacidades ────────────────────────────
  {
    name: 'get_capabilities',
    requiredScope: 'read',
    externalEffect: 'none',
    description: 'Retorna identidade efetiva do agente, empresa/tenant, escopos concedidos, ambiente (production/sandbox), fuso horário, status das fontes e lista de ferramentas habilitadas para este token.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },

  // ── 1–7. Ferramentas Originais (Preservadas de forma aditiva) ──
  {
    name: 'get_executive_overview',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Visão executiva consolidada de um mês (padrão: mês atual): faturamento bruto financeiro (Asaas + fixos fora do Asaas + extras), custos, lucro líquido, margem %, horas no Timesheet e resumo de alertas.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (ex: 2026-12). Omitido = mês atual.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_clients',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista clientes cadastrados no Timesheet com contrato, fee fixo, valor/hora, vínculo Asaas e status ativo (diferenciando ativo local vs ativo no Asaas). Suporta paginação por cursor.',
    inputSchema: {
      type: 'object',
      properties: {
        activeOnly: { type: 'boolean', description: 'Se true (padrão), filtra apenas clientes ativos no cadastro local.' },
        search: { type: 'string', description: 'Filtro por nome ou CNPJ.' },
        limit: { type: 'number', description: 'Máx. itens por página (padrão: 50, máx: 200).' },
        cursor: { type: 'string', description: 'Cursor retornado na página anterior.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_timesheet_report',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Consulta lançamentos de horas do Timesheet por mês ou intervalo, cliente, texto da demanda ou tipo. Preserva duração exata em horas sem arredondamento cumulativo.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (ex: 2026-11).' },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        endDate: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        clientName: { type: 'string', description: 'Filtro por nome do cliente.' },
        clientId: { type: 'string', description: 'Filtro por ID exato do cliente.' },
        search: { type: 'string', description: 'Filtro por texto da descrição/demanda.' },
        type: { type: 'string', description: 'Filtro por categoria/tipo da demanda.' },
        limit: { type: 'number', description: 'Máximo de registros retornados (padrão: 50, máx: 200).' },
        cursor: { type: 'string', description: 'Cursor de paginação.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_client_profitability',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Rentabilidade por cliente em um mês (competência): horas gastas, fee fixo, jobs extras, receitas extras, faturamento total e taxa efetiva (R$/h).',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM. Padrão: mês atual.' },
        sortBy: { type: 'string', enum: ['effectiveRate', 'billing', 'hours'], description: 'Ordenação: effectiveRate, billing ou hours.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_financial_summary',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Fluxo de caixa consolidado mês a mês (Asaas + fixos fora do Asaas + receitas extras - custos). Aceita monthsPast=0 e monthsFuture=0 para consultar apenas o mês atual rapidamente.',
    inputSchema: {
      type: 'object',
      properties: {
        monthsPast: { type: 'number', description: 'Meses anteriores (0 a 12). Padrão quando omitido: 3.' },
        monthsFuture: { type: 'number', description: 'Meses futuros projetados (0 a 12). Padrão quando omitido: 6.' },
        month: { type: 'string', description: 'Mês âncora opcional YYYY-MM (padrão: mês atual).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_financial_alerts',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Alertas financeiros críticos: faturas vencidas (OVERDUE) no Asaas e assinaturas próximas do vencimento ou vencidas recentemente sem renovação.',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number', description: 'Janela de dias futuros para renovação (padrão: 45, máx: 120).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_expenses_and_freelancers',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Custos e despesas de um mês: despesas manuais (recorrentes/pontuais) por categoria + custos de demandas de freelancers.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (padrão: mês atual).' }
      },
      additionalProperties: false
    }
  },

  // ── 8–10. PRIORIDADE MÁXIMA: Do total financeiro às cobranças ──
  {
    name: 'list_charges',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura — Prioridade Financeira] Lista cobranças individuais (Asaas, projeções deduplicadas e receitas fora do Asaas) com filtros completos, agregação no servidor ANTES da paginação, status normalizado vs provedor, dias de atraso distintos de OVERDUE e valores em reais e centavos.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (ex: 2026-12).' },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        endDate: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        dateBasis: { type: 'string', enum: ['due_date', 'payment_date', 'competence'], description: 'Base temporal (padrão: due_date).' },
        clientId: { type: 'string', description: 'ID canônico, local ou Asaas do cliente.' },
        search: { type: 'string', description: 'Pesquisa por nome, descrição ou CNPJ (retorna ambiguousCandidates em homônimos).' },
        status: { type: 'string', enum: ['all', 'paid', 'pending', 'overdue', 'projected', 'extra', 'cancelled', 'refunded'] },
        source: { type: 'string', enum: ['all', 'asaas', 'asaas_all', 'off_asaas', 'extra_revenue', 'off_asaas_fixed', 'subscription_projection'] },
        linkStatus: { type: 'string', enum: ['all', 'linked', 'asaas_only', 'local_only'] },
        activeFilter: { type: 'string', enum: ['all', 'active_asaas', 'active_local', 'with_charges_in_period'] },
        includeOffAsaas: { type: 'boolean', description: 'Incluir receitas extras e contratos fora do Asaas (padrão: true; false = somente Asaas).' },
        includeProjectedSubscriptions: { type: 'boolean', description: 'Incluir assinaturas futuras sem cobrança emitida (padrão: true).' },
        includeLinks: { type: 'boolean', description: 'Incluir URLs de fatura/boleto (padrão: false).' },
        limit: { type: 'number', description: 'Itens por página (padrão: 50, máx: 200).' },
        cursor: { type: 'string', description: 'Cursor de paginação.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_charge',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Detalhe completo de uma cobrança específica pelo chargeId (inclui links autorizados de fatura/boleto/comprovante e metadados de valores/taxas).',
    inputSchema: {
      type: 'object',
      properties: {
        chargeId: { type: 'string', description: 'ID estável da cobrança (ex: asaas:pay_..., extra:..., local_fixed:...).' }
      },
      required: ['chargeId'],
      additionalProperties: false
    }
  },
  {
    name: 'get_billing_by_client',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura — Prioridade Financeira] Agrupa cobranças e receitas por cliente NO SERVIDOR sobre todo o conjunto filtrado (antes da paginação). Ideal para responder "quais clientes ativos têm cobranças em dezembro e quanto cada um deve?", trazendo subtotal Asaas, fora do Asaas, em aberto e IDs estáveis.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (ex: 2026-12).' },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        endDate: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        dateBasis: { type: 'string', enum: ['due_date', 'payment_date', 'competence'], description: 'Base temporal (padrão: due_date).' },
        clientId: { type: 'string', description: 'Filtro por ID do cliente.' },
        search: { type: 'string', description: 'Pesquisa por nome ou CNPJ.' },
        status: { type: 'string', enum: ['all', 'paid', 'pending', 'overdue', 'projected', 'extra', 'cancelled', 'refunded'] },
        source: { type: 'string', enum: ['all', 'asaas', 'asaas_all', 'off_asaas', 'extra_revenue', 'off_asaas_fixed', 'subscription_projection'] },
        linkStatus: { type: 'string', enum: ['all', 'linked', 'asaas_only', 'local_only'] },
        activeFilter: { type: 'string', enum: ['all', 'active_asaas', 'active_local', 'with_charges_in_period'] },
        includeOffAsaas: { type: 'boolean', description: 'Consolidar com receitas fora do Asaas (padrão: true; false = somente Asaas).' },
        includeProjectedSubscriptions: { type: 'boolean', description: 'Incluir projeções de assinaturas (padrão: true).' },
        compact: { type: 'boolean', description: 'Se true, omite a lista detalhada de cobranças dentro de cada cliente.' },
        limit: { type: 'number', description: 'Clientes por página (padrão: 50, máx: 200).' },
        cursor: { type: 'string', description: 'Cursor de paginação.' }
      },
      additionalProperties: false
    }
  },

  // ── 11–16. Leitura Completa do Restante da Interface ─────────
  {
    name: 'get_client',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Detalha um cliente específico: cadastro local, vínculo Asaas com procedência, fee fixo, valor/hora, regras de ISS, assinaturas Asaas, receitas extras e histórico de horas.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'ID local ou asaas:<id> do cliente.' },
        search: { type: 'string', description: 'Nome ou CNPJ (retorna ambiguousCandidates se houver homônimos).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_dashboard_metrics',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Reproduz exatamente o Dashboard: KPIs do período, horas internas/faturáveis, média histórica por cliente, taxa efetiva (inclusive horas=0) e reconciliação explícita entre Competência (Dashboard) e Fluxo Financeiro (Asaas).',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM (padrão: mês atual).' },
        sortBy: { type: 'string', enum: ['hours', 'billing', 'effectiveRate'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_dre_breakdown',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] DRE detalhado do período (receitas por fonte, custos manuais, freelancers, lucro líquido e margem %) com drill-down até os registros individuais.',
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês YYYY-MM.' },
        startDate: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        endDate: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        includeFreelancers: { type: 'boolean', description: 'Incluir custos de freelancers (padrão: true).' },
        includeExtraRevenues: { type: 'boolean', description: 'Incluir receitas extras/fora Asaas (padrão: true).' },
        includeRecords: { type: 'boolean', description: 'Incluir registros individuais de drill-down (padrão: true).' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_subscriptions',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista assinaturas do Asaas, MRR ativo, vencimentos próximos (ex: próximos 30 dias), receita mensal em risco e status de renovação/cancelamento.',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: { type: 'number', description: 'Janela de dias para sinalizar vencimento próximo (padrão: 30).' },
        onlyExpiring: { type: 'boolean', description: 'Se true, retorna apenas assinaturas vencendo na janela ou vencidas sem renovação.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_freelancers_and_tasks',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Lista prestadores (freelancers) e demandas com filtros por prestador, mês e situação (pending, in_progress, delivered, awaiting_payment, paid).',
    inputSchema: {
      type: 'object',
      properties: {
        freelancerId: { type: 'string' },
        freelancerName: { type: 'string' },
        month: { type: 'string', description: 'Mês YYYY-MM.' },
        status: { type: 'string', enum: ['all', 'pending', 'in_progress', 'delivered', 'awaiting_payment', 'paid'] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_system_config_summary',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Leitura] Retorna categorias de serviços/receitas/despesas, regras padrão de faturamento, estado das integrações (Supabase, Asaas, SMTP, Evolution), regras NFS-e e escopos efetivos do agente (sem segredos).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },

  // ── 17–21. Fluxos de Prévia (Dry-Run) + Confirmação Segura (Com Escopo & Idempotência) ──
  {
    name: 'analyze_planyway_csv',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia sem gravar] Analisa um CSV do Planyway (texto ou base64), resolve quadros para clientes, detecta duplicidades contra o banco e retorna previewId + linhas válidas/duplicadas/inválidas.',
    inputSchema: {
      type: 'object',
      properties: {
        csvContent: { type: 'string', description: 'Conteúdo textual do CSV do Planyway.' },
        csvBase64: { type: 'string', description: 'Alternativa: conteúdo CSV em base64.' },
        fileName: { type: 'string', description: 'Nome original do arquivo.' },
        boardMappings: { type: 'object', description: 'Mapa opcional { "Nome do Quadro": "clientId" | "__ignore__" }.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'commit_planyway_import',
    requiredScope: 'write_operational',
    externalEffect: 'database_write',
    description: '[Escrita Operacional] Confirma a gravação de um lote analisado por analyze_planyway_csv usando previewId + idempotencyKey. Reimportação do mesmo lote não duplica horas.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string', description: 'ID retornado por analyze_planyway_csv.' },
        idempotencyKey: { type: 'string', description: 'Chave idempotente única para esta confirmação.' }
      },
      required: ['previewId', 'idempotencyKey'],
      additionalProperties: false
    }
  },
  {
    name: 'preview_invoice_statement',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia sem efeitos externos] Prepara o demonstrativo do cliente (atividades, horas, fee, extras, regras de ISS/NFS-e e efeitos previstos no Asaas e e-mail) e gera previewId para eventual confirmação.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'ID local do cliente.' },
        month: { type: 'string', description: 'Mês de competência YYYY-MM.' },
        dueDate: { type: 'string', description: 'Data de vencimento prevista YYYY-MM-DD.' },
        includeFixedFeeInCharge: { type: 'boolean', description: 'Se true, inclui fee fixo na cobrança prevista (padrão: false, apenas jobs avulsos).' }
      },
      required: ['clientId', 'month'],
      additionalProperties: false
    }
  },
  {
    name: 'commit_invoice_billing',
    requiredScope: 'billing_issue',
    externalEffect: 'external_financial',
    description: '[Emissão Financeira — Exige escopo billing_issue] Emite cobrança real no Asaas vinculada a um previewId gerado por preview_invoice_statement, com idempotência persistente e reconciliação anti-duplicidade.',
    inputSchema: {
      type: 'object',
      properties: {
        previewId: { type: 'string', description: 'ID gerado por preview_invoice_statement.' },
        idempotencyKey: { type: 'string', description: 'Chave idempotente única.' },
        confirmAmountCents: { type: 'number', description: 'Confirmação explícita do valor em centavos exibido na prévia.' }
      },
      required: ['previewId', 'idempotencyKey', 'confirmAmountCents'],
      additionalProperties: false
    }
  },
  {
    name: 'preview_freelancer_closing',
    requiredScope: 'read',
    externalEffect: 'none',
    description: '[Prévia sem efeitos externos] Prepara o fechamento de um prestador (demandas entregues aguardando pagamento, horas por cliente/categoria, valor total e rascunho de mensagem). Distingue registro administrativo de transferência PIX.',
    inputSchema: {
      type: 'object',
      properties: {
        freelancerId: { type: 'string' },
        freelancerName: { type: 'string' },
        month: { type: 'string', description: 'Mês YYYY-MM opcional.' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'sync_financial_sources',
    requiredScope: 'read',
    externalEffect: 'external_read',
    description: '[Sincronização] Aciona atualização explícita do cache do Asaas no servidor, retornando latência, contagem de registros e timestamp lastSyncedAt.',
    inputSchema: {
      type: 'object',
      properties: {
        monthsPast: { type: 'number', description: 'Meses passados a sincronizar (padrão: 13).' },
        monthsFuture: { type: 'number', description: 'Meses futuros a sincronizar (padrão: 12).' }
      },
      additionalProperties: false
    }
  }
];

const TOOL_BY_NAME = new Map(MCP_TOOLS.map(t => [t.name, t]));

// ═══════════════════════════════════════════════════════════════
// Fábrica do Módulo MCP + AI REST API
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
  // Hooks opcionais para testes determinísticos com dados congelados / dublês
  testDataProvider = null,
  testIdentitiesProvider = null
}) {
  // Cache por janela de datas (evita recalcular 13 meses para consultar 1 mês!)
  const asaasWindowCache = new Map();
  const previewStore = new Map(); // previewId -> { id, action, hash, expiresAt, data, identityId }
  const idempotencyMem = new Map();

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

  async function recordMcpAudit(toolOrEndpoint, identityId = 'mcp') {
    if (testDataProvider) return;
    try {
      const map = await getServerSettingsMap(['raffa_mcp_stats_v1']).catch(() => ({}));
      const prev = (map.raffa_mcp_stats_v1 && typeof map.raffa_mcp_stats_v1 === 'object')
        ? map.raffa_mcp_stats_v1
        : { totalCalls: 0 };
      const next = {
        totalCalls: (Number(prev.totalCalls) || 0) + 1,
        lastUsedAt: new Date().toISOString(),
        lastTool: String(toolOrEndpoint || 'unknown'),
        lastIdentity: identityId
      };
      const db = getServerSupabase();
      await db.from('system_settings').upsert([
        { key: 'raffa_mcp_stats_v1', value: next, updated_at: new Date().toISOString() }
      ], { onConflict: 'key' });
    } catch (_) {}
  }

  async function authenticateExternalApiRequest(req, requestId) {
    const clientIp = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    checkAuthFailRateLimit(clientIp);
    checkApiRateLimit(clientIp);

    if ((req.url || '').includes('api_key=') || (req.url || '').includes('token=')) {
      throw new McpDomainError(
        'INSECURE_KEY_TRANSPORT',
        'Por segurança, nunca envie a chave de API na URL. Use o header "Authorization: Bearer <chave>" ou "x-api-key".',
        { statusCode: 400, retryable: false, requestId }
      );
    }

    const identities = await resolveMcpIdentities();
    const enabledIdentities = identities.filter(i => i.enabled && i.apiKey);
    if (enabledIdentities.length === 0) {
      throw new McpDomainError(
        'MCP_DISABLED',
        'A API / MCP está desativada ou sem chave gerada. Ative em Configurações → API & MCP (IA).',
        { statusCode: 503, retryable: false, requestId }
      );
    }

    const providedKey = extractBearerOrApiKey(req);
    const matched = providedKey ? enabledIdentities.find(i => timingSafeStrEqual(providedKey, i.apiKey)) : null;
    if (!matched) {
      recordAuthFail(clientIp);
      throw new McpDomainError(
        'UNAUTHORIZED',
        'Chave de API inválida ou ausente. Envie no header "Authorization: Bearer <sua_chave>" ou "x-api-key".',
        { statusCode: 401, retryable: false, requestId }
      );
    }

    return { clientIp, identity: matched };
  }

  // ── Leitura Canônica do Banco (NUNCA transforma erro de fonte em lista vazia!) ──
  async function loadCoreDbData(requestId) {
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'core', requestId });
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

    // Falha de fonte NUNCA vira lista vazia bem-sucedida!
    if (clientsRes.error) {
      throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler tabela clients no Supabase: ${clientsRes.error.message}`, { statusCode: 502, retryable: true, requestId });
    }
    if (entriesRes.error) {
      throw new McpDomainError('DATABASE_SOURCE_ERROR', `Falha ao ler tabela entries no Supabase: ${entriesRes.error.message}`, { statusCode: 502, retryable: true, requestId });
    }

    const clients = (clientsRes.data || []).map(c => ({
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
      asaasId: c.asaas_id || ''
    }));

    const entries = (entriesRes.data || []).map(e => ({
      id: e.id,
      clientId: e.client_id,
      date: String(e.delivery_date || e.request_date || '').slice(0, 10),
      requestDate: String(e.request_date || '').slice(0, 10),
      deliveryDate: e.delivery_date ? String(e.delivery_date).slice(0, 10) : null,
      description: e.description || '',
      demand: e.description || '', // alias retrocompatível
      type: e.type || 'Digital',
      requester: e.requester || '',
      hours: parseFloat(e.hours) || 0,
      billable: Boolean(e.billable),
      status: e.status || 'Finalizado'
    }));

    const freelancers = (freelasRes.error ? [] : (freelasRes.data || [])).map(f => ({
      id: f.id,
      name: f.name || '',
      specialty: f.specialty || '',
      hourlyRate: parseFloat(f.hourly_rate) || 0,
      isActive: f.is_active !== false
    }));

    const freelancerTasks = (tasksRes.error ? [] : (tasksRes.data || [])).map(t => ({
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
      paymentValue: t.payment_value !== undefined && t.payment_value !== null ? parseFloat(t.payment_value) : null
    }));

    return {
      clients,
      entries,
      freelancers,
      freelancerTasks,
      extraRevenues: Array.isArray(settingsMap.raffa_extra_revenues_v1) ? settingsMap.raffa_extra_revenues_v1 : [],
      expenses: Array.isArray(settingsMap.raffa_financial_expenses_v1) ? settingsMap.raffa_financial_expenses_v1 : [],
      excludedSubs: Array.isArray(settingsMap.raffa_financial_excluded_subs_v1) ? settingsMap.raffa_financial_excluded_subs_v1 : [],
      cancelledSubs: Array.isArray(settingsMap.raffa_financial_cancelled_subs_v1) ? settingsMap.raffa_financial_cancelled_subs_v1 : [],
      boardMap: (settingsMap.raffa_planyway_board_map_v1 && typeof settingsMap.raffa_planyway_board_map_v1 === 'object')
        ? settingsMap.raffa_planyway_board_map_v1
        : {},
      settingsMap
    };
  }

  // ── Leitura Otimizada do Asaas por Janela de Datas (elimina timeouts!) ──
  async function fetchAsaasWindow({ startDate, endDate, force = false, requestId }) {
    if (typeof testDataProvider === 'function') {
      const mock = await testDataProvider({ type: 'asaas', startDate, endDate, requestId });
      if (mock?.error) {
        throw new McpDomainError('ASAAS_SOURCE_UNAVAILABLE', mock.error, { statusCode: 502, retryable: true, requestId });
      }
      return mock;
    }

    const cacheKey = `${startDate}|${endDate}`;
    const now = Date.now();
    const cached = asaasWindowCache.get(cacheKey);
    if (!force && cached && (now - cached.at) < 90000) {
      return cached.data;
    }

    const startedMs = Date.now();
    const { token, env } = await resolveAsaasConfigOnServer();
    if (!token) {
      return {
        configured: false,
        env,
        sourceState: 'asaas_not_configured',
        syncedAt: null,
        latencyMs: Date.now() - startedMs,
        customersMap: {},
        subscriptions: [],
        payments: []
      };
    }

    const base = env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
    const headers = {
      access_token: token,
      Accept: 'application/json',
      'User-Agent': BACKEND_USER_AGENT
    };

    const fetchPaginated = async (path, maxItems = 1500) => {
      const all = [];
      let offset = 0;
      const limit = 100;
      while (offset < maxItems) {
        const sep = path.includes('?') ? '&' : '?';
        const res = await fetch(`${base}${path}${sep}offset=${offset}&limit=${limit}`, { method: 'GET', headers });
        if (!res.ok) {
          throw new McpDomainError(
            'ASAAS_UPSTREAM_ERROR',
            `Erro HTTP ${res.status} ao consultar ${path} no Asaas.`,
            { statusCode: 502, retryable: res.status >= 500 || res.status === 429, requestId }
          );
        }
        const data = await res.json();
        const batch = data.data || [];
        all.push(...batch);
        if (!data.hasMore || batch.length < limit) break;
        offset += limit;
      }
      return all;
    };

    const [customersRaw, activeSubsRaw, expiredSubsRaw, paymentsRaw] = await Promise.all([
      fetchPaginated('/customers', 600),
      fetchPaginated('/subscriptions?status=ACTIVE', 400),
      fetchPaginated('/subscriptions?status=EXPIRED', 100).catch(() => []),
      fetchPaginated(`/payments?dueDate[ge]=${startDate}&dueDate[le]=${endDate}`, 2500)
    ]);

    const customersMap = {};
    customersRaw.forEach(c => {
      customersMap[c.id] = {
        id: c.id,
        name: c.name || 'Cliente Asaas',
        cpfCnpj: c.cpfCnpj || '',
        email: c.email || '',
        phone: c.phone || c.mobilePhone || ''
      };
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
      syncedAt: new Date().toISOString(),
      latencyMs: Date.now() - startedMs,
      customersMap,
      subscriptions,
      payments
    };
    asaasWindowCache.set(cacheKey, { at: now, data: snap });
    return snap;
  }

  function buildMonthlySeries({ monthKeys, core, asaas }) {
    const currentYm = getCurrentMonthKey();
    const maxYm = monthKeys[monthKeys.length - 1] || currentYm;
    const monthSet = new Set(monthKeys);
    const excludedSet = new Set([...(core.excludedSubs || []), ...(core.cancelledSubs || [])]);
    const identityIdx = buildClientIdentityIndex(core.clients || [], asaas.customersMap || {});

    const map = {};
    monthKeys.forEach(ym => {
      map[ym] = {
        month: ym,
        received: 0,
        pending: 0,
        overdue: 0,
        projected: 0,
        extraAndOffAsaasFixed: 0,
        grossRevenue: 0,
        manualExpenses: 0,
        freelancerCosts: 0,
        totalExpenses: 0,
        netProfit: 0,
        profitMarginPct: null
      };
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

  // ── Executor Central de Tools com Scope Check & RequestId ────
  async function executeTool(toolName, rawArgs = {}, { identity, requestId }) {
    const toolDef = TOOL_BY_NAME.get(toolName);
    if (!toolDef) {
      throw new McpDomainError('TOOL_NOT_FOUND', `Ferramenta desconhecida: "${toolName}".`, { statusCode: 404, requestId });
    }

    // Enforcement rigoroso de escopo no servidor (mesmo em invocação direta!)
    assertScope(identity, toolDef.requiredScope, requestId);

    const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};
    const curYm = getCurrentMonthKey();

    if (toolName === 'get_capabilities') {
      const asaasCfg = testDataProvider
        ? { env: 'sandbox', token: 'mock' }
        : await resolveAsaasConfigOnServer().catch(() => ({ env: 'production', token: '' }));
      const allowedTools = MCP_TOOLS
        .filter(t => identity.scopes.includes('admin') || identity.scopes.includes(t.requiredScope))
        .map(t => ({ name: t.name, requiredScope: t.requiredScope, externalEffect: t.externalEffect }));
      return {
        server: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, protocolVersion: MCP_PROTOCOL_VERSION },
        tenantId: identity.tenantId || TENANT_ID,
        identity: { id: identity.id, label: identity.label, scopes: identity.scopes },
        environment: asaasCfg.env || 'production',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        availableToolsCount: allowedTools.length,
        availableTools: allowedTools
      };
    }

    if (toolName === 'list_clients') {
      const core = await loadCoreDbData(requestId);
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
          isActive: c.isActive
        }))
      };
    }

    if (toolName === 'get_timesheet_report') {
      const core = await loadCoreDbData(requestId);
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const clientFilter = normalizeText(args.clientName || '');
      const clientIdFilter = String(args.clientId || '').trim();
      const textSearch = normalizeText(args.search || '');
      const typeFilter = normalizeText(args.type || '');

      const clientById = new Map(core.clients.map(c => [c.id, c]));
      const filtered = core.entries.filter(e => {
        if (!e.date || e.date < startDate || e.date > endDate) return false;
        if (clientIdFilter && e.clientId !== clientIdFilter) return false;
        if (clientFilter && !normalizeText(clientById.get(e.clientId)?.name || '').includes(clientFilter)) return false;
        if (textSearch && !normalizeText(e.description).includes(textSearch)) return false;
        if (typeFilter && normalizeText(e.type) !== typeFilter) return false;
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
          totalHours: Number(g.totalHours.toFixed(4)),
          billableHours: Number(g.billableHours.toFixed(4)),
          internalHours: Number(g.internalHours.toFixed(4)),
          unit: 'hours'
        }))
        .sort((a, b) => b.totalHours - a.totalHours);

      const sortedEntries = [...filtered].sort((a, b) => b.date.localeCompare(a.date));
      const page = paginateList(sortedEntries, { limit: args.limit ?? 50, cursor: args.cursor, maxLimit: 200 });

      return {
        metric: 'timesheet_report',
        period: { startDate, endDate },
        timezone: DEFAULT_TIMEZONE,
        asOf: getNowIsoBrt(),
        requestId,
        unit: 'hours',
        totalEntries: filtered.length,
        totalHours: Number(totalHours.toFixed(4)),
        billableHours: Number(billableHours.toFixed(4)),
        internalHours: Number(internalHours.toFixed(4)),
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
          hours: Number(e.hours.toFixed(4)),
          unit: 'hours',
          billable: e.billable,
          status: e.status
        }))
      };
    }

    if (toolName === 'get_client_profitability') {
      const core = await loadCoreDbData(requestId);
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
        const effectiveHourlyRate = hrs.total > 0 ? round2(totalBilling / hrs.total) : null;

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
          effectiveHourlyRate,
          effectiveRateNote: hrs.total === 0 && totalBilling > 0 ? 'Horas = 0 (retorno máximo)' : null
        });
      });

      rows.sort((a, b) => {
        if (sortBy === 'effectiveRate') return (b.effectiveHourlyRate ?? -1) - (a.effectiveHourlyRate ?? -1);
        if (sortBy === 'billing') return b.totalBilling - a.totalBilling;
        return b.totalHours - a.totalHours;
      });

      return {
        metric: 'client_profitability_competence',
        dateBasis: 'competence',
        month,
        sortBy,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        clientsCount: rows.length,
        totalHours: Number(rows.reduce((s, r) => s + r.totalHours, 0).toFixed(4)),
        totalCompetenceBilling: round2(rows.reduce((s, r) => s + r.totalBilling, 0)),
        ranking: rows
      };
    }

    if (toolName === 'get_financial_summary') {
      // FIX BUG ZERO: parseOptionalInt preserva 0 explicitamente!
      const monthsPast = parseOptionalInt(args.monthsPast, 3, { min: 0, max: 12 });
      const monthsFuture = parseOptionalInt(args.monthsFuture, 6, { min: 0, max: 12 });
      const anchorYm = args.month ? String(args.month).slice(0, 7) : curYm;
      const monthKeys = [];
      for (let i = -monthsPast; i <= monthsFuture; i++) {
        monthKeys.push(addMonthsYm(anchorYm, i));
      }
      const startDate = `${monthKeys[0]}-01`;
      const endDate = getLastDayOfMonth(monthKeys[monthKeys.length - 1]);

      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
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
        asaasConfigured: asaas.configured,
        asaasEnvironment: asaas.env,
        sourceState: asaas.sourceState,
        lastSyncedAt: asaas.syncedAt,
        latencyMs: asaas.latencyMs,
        range: { from: monthKeys[0], to: monthKeys[monthKeys.length - 1], monthsCount: monthKeys.length },
        totals,
        months: series
      };
    }

    if (toolName === 'get_financial_alerts') {
      const windowDays = parseOptionalInt(args.windowDays, 45, { min: 1, max: 120 });
      const startDate = `${addMonthsYm(curYm, -12)}-01`;
      const endDate = getLastDayOfMonth(addMonthsYm(curYm, 4));
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      const todayIso = getTodayIsoBrt();
      const cancelledSet = new Set(core.cancelledSubs || []);

      const overduePayments = (asaas.payments || [])
        .filter(p => !p.deleted && p.status === 'OVERDUE')
        .map(p => ({
          chargeId: `asaas:${p.id}`,
          customerName: p.customerName,
          value: round2(p.value),
          valueCents: toCents(p.value),
          dueDate: p.dueDate,
          providerReportedOverdue: true,
          daysPastDue: Math.max(0, diffDaysIso(todayIso, p.dueDate) || 0),
          description: p.description
        }))
        .sort((a, b) => b.daysPastDue - a.daysPastDue);

      const subsReport = listSubscriptionsService({ windowDays, onlyExpiring: true }, { core, asaas, requestId });

      return {
        metric: 'financial_alerts',
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        sourceState: asaas.sourceState,
        lastSyncedAt: asaas.syncedAt,
        overdueCount: overduePayments.length,
        overdueTotalValue: round2(overduePayments.reduce((s, p) => s + p.value, 0)),
        overduePayments,
        expiringSubscriptionsCount: subsReport.subscriptions.length,
        expiringSubscriptionsMrr: subsReport.summary.expiringInWindowMrr,
        expiringSubscriptions: subsReport.subscriptions.filter(s => !cancelledSet.has(s.subscriptionId))
      };
    }

    if (toolName === 'get_expenses_and_freelancers') {
      const month = String(args.month || curYm).slice(0, 7);
      const core = await loadCoreDbData(requestId);
      const manualExpenses = core.expenses
        .filter(e => isExpenseActiveInMonth(e, month))
        .map(e => ({ id: e.id, description: e.description, category: e.category, recurrence: e.recurrence, amount: round2(e.amount), amountCents: toCents(e.amount) }));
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
        manualExpensesTotal: manualTotal,
        freelancerCostsTotal: freelaTotal,
        totalExpenses: round2(manualTotal + freelaTotal),
        manualExpenses,
        freelancerCosts
      };
    }

    if (toolName === 'get_executive_overview') {
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = `${month}-01`;
      const endDate = getLastDayOfMonth(month);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      const [fin] = buildMonthlySeries({ monthKeys: [month], core, asaas });
      const monthEntries = core.entries.filter(e => e.date && e.date.startsWith(month));
      const totalHours = Number(monthEntries.reduce((s, e) => s + e.hours, 0).toFixed(4));
      const billableHours = Number(monthEntries.filter(e => e.billable).reduce((s, e) => s + e.hours, 0).toFixed(4));
      const subsSummary = listSubscriptionsService({ windowDays: 30, onlyExpiring: true }, { core, asaas, requestId });

      return {
        metric: 'executive_overview',
        month,
        timezone: DEFAULT_TIMEZONE,
        currency: DEFAULT_CURRENCY,
        asOf: getNowIsoBrt(),
        requestId,
        sourceState: asaas.sourceState,
        lastSyncedAt: asaas.syncedAt,
        activeClientsCount: core.clients.filter(c => c.isActive).length,
        timesheet: { entriesCount: monthEntries.length, totalHours, billableHours, internalHours: Number((totalHours - billableHours).toFixed(4)), unit: 'hours' },
        financial: fin,
        alertsSummary: {
          overdueInMonthValue: fin.overdue,
          subscriptionsExpiring30d: subsSummary.subscriptions.length,
          mrrActive: subsSummary.summary.totalMrr
        }
      };
    }

    // ── Prioridade Máxima: Cobranças & Agrupamento por Cliente ──
    if (toolName === 'list_charges' || toolName === 'get_billing_by_client') {
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      return toolName === 'list_charges'
        ? listChargesService(args, { core, asaas, requestId })
        : getBillingByClientService(args, { core, asaas, requestId });
    }

    if (toolName === 'get_charge') {
      const startDate = `${addMonthsYm(curYm, -13)}-01`;
      const endDate = getLastDayOfMonth(addMonthsYm(curYm, 12));
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      return getChargeService(args, { core, asaas, requestId });
    }

    // ── Restante da Leitura (Paridade completa de telas) ────────
    if (toolName === 'get_client') {
      const startDate = `${addMonthsYm(curYm, -3)}-01`;
      const endDate = getLastDayOfMonth(addMonthsYm(curYm, 3));
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      return getClientDetailService(args, { core, asaas, requestId });
    }

    if (toolName === 'get_dashboard_metrics') {
      const month = String(args.month || curYm).slice(0, 7);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      return getDashboardMetricsService(args, { core, asaas, requestId });
    }

    if (toolName === 'get_dre_breakdown') {
      const month = String(args.month || curYm).slice(0, 7);
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : getLastDayOfMonth(month);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate, endDate, requestId })
      ]);
      return getDreBreakdownService(args, { core, asaas, requestId });
    }

    if (toolName === 'list_subscriptions') {
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId })
      ]);
      return listSubscriptionsService(args, { core, asaas, requestId });
    }

    if (toolName === 'list_freelancers_and_tasks') {
      const core = await loadCoreDbData(requestId);
      return listFreelancersAndTasksService(args, { core, requestId });
    }

    if (toolName === 'get_system_config_summary') {
      const core = await loadCoreDbData(requestId);
      const asaas = testDataProvider
        ? await testDataProvider({ type: 'asaas', startDate: `${curYm}-01`, endDate: getLastDayOfMonth(curYm), requestId })
        : await resolveAsaasConfigOnServer().then(c => ({ configured: Boolean(c.token), env: c.env, sourceState: c.token ? 'configured' : 'not_configured' }));
      return getSystemConfigSummaryService({ settingsMap: core.settingsMap || {}, asaas, identity, requestId });
    }

    if (toolName === 'sync_financial_sources') {
      const monthsPast = parseOptionalInt(args.monthsPast, 13, { min: 0, max: 14 });
      const monthsFuture = parseOptionalInt(args.monthsFuture, 12, { min: 0, max: 12 });
      const startDate = `${addMonthsYm(curYm, -monthsPast)}-01`;
      const endDate = getLastDayOfMonth(addMonthsYm(curYm, monthsFuture));
      const snap = await fetchAsaasWindow({ startDate, endDate, force: true, requestId });
      return {
        metric: 'financial_sync_result',
        asOf: getNowIsoBrt(),
        requestId,
        sourceState: snap.sourceState,
        environment: snap.env,
        lastSyncedAt: snap.syncedAt,
        latencyMs: snap.latencyMs,
        counts: {
          customers: Object.keys(snap.customersMap || {}).length,
          subscriptions: (snap.subscriptions || []).length,
          payments: (snap.payments || []).length
        }
      };
    }

    // ── Prévia + Confirmação (Planyway, Fatura/Cobrança, Prestador) ──
    if (toolName === 'analyze_planyway_csv') {
      const core = await loadCoreDbData(requestId);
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
        batchHash: analysis.batchHash
      });
      const { _allValidRows, ...publicAnalysis } = analysis;
      return { previewId, ...publicAnalysis };
    }

    if (toolName === 'commit_planyway_import') {
      const previewId = String(args.previewId || '').trim();
      const idempKey = String(args.idempotencyKey || '').trim();
      if (!previewId || !idempKey) {
        throw new McpDomainError('INVALID_ARGUMENT', 'Informe "previewId" e "idempotencyKey".', { statusCode: 400, requestId });
      }
      if (idempotencyMem.has(`plany:${idempKey}`)) {
        return { ...idempotencyMem.get(`plany:${idempKey}`), idempotentReplay: true, requestId };
      }
      const preview = previewStore.get(previewId);
      if (!preview || preview.action !== 'planyway_import' || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de importação inválida ou expirada. Execute analyze_planyway_csv novamente.', { statusCode: 409, requestId });
      }
      if (!preview.readyToConfirm) {
        throw new McpDomainError('UNMAPPED_BOARDS', 'Existem quadros sem cliente associado ou nenhuma linha válida para importar.', { statusCode: 400, requestId });
      }

      if (!testDataProvider) {
        const db = getServerSupabase();
        const toInsert = preview.rows.map(r => ({
          client_id: r.clientId,
          request_date: r.date,
          delivery_date: r.date,
          description: r.description,
          type: 'Digital',
          requester: r.requester || 'Planyway',
          hours: r.hours,
          billable: false,
          status: 'Finalizado'
        }));
        const { error } = await db.from('entries').insert(toInsert);
        if (error) throw new McpDomainError('DATABASE_WRITE_ERROR', `Erro ao gravar lançamentos: ${error.message}`, { statusCode: 502, retryable: true, requestId });
      }

      const result = {
        metric: 'planyway_import_committed',
        asOf: getNowIsoBrt(),
        requestId,
        previewId,
        idempotencyKey: idempKey,
        insertedCount: preview.rows.length,
        totalHoursInserted: Number(preview.rows.reduce((s, r) => s + r.hours, 0).toFixed(4)),
        unit: 'hours'
      };
      idempotencyMem.set(`plany:${idempKey}`, result);
      return result;
    }

    if (toolName === 'preview_invoice_statement') {
      const month = String(args.month || curYm).slice(0, 7);
      const [core, asaas] = await Promise.all([
        loadCoreDbData(requestId),
        fetchAsaasWindow({ startDate: `${month}-01`, endDate: getLastDayOfMonth(month), requestId })
      ]);
      const preview = previewInvoiceStatementService(args, { core, asaas, settingsMap: core.settingsMap || {}, requestId });
      const previewId = `prv_inv_${crypto.randomBytes(6).toString('hex')}`;
      previewStore.set(previewId, {
        id: previewId,
        action: 'invoice_billing',
        identityId: identity.id,
        tenantId: identity.tenantId,
        expiresAt: Date.now() + 15 * 60 * 1000,
        amountCents: preview.financialComposition.asaasChargeAmountCents,
        payload: preview
      });
      return { previewId, ...preview };
    }

    if (toolName === 'commit_invoice_billing') {
      const previewId = String(args.previewId || '').trim();
      const idempKey = String(args.idempotencyKey || '').trim();
      const confirmAmountCents = Number(args.confirmAmountCents);
      if (idempotencyMem.has(`bill:${idempKey}`)) {
        return { ...idempotencyMem.get(`bill:${idempKey}`), idempotentReplay: true, requestId };
      }
      const preview = previewStore.get(previewId);
      if (!preview || preview.action !== 'invoice_billing' || preview.expiresAt < Date.now()) {
        throw new McpDomainError('PREVIEW_EXPIRED', 'Prévia de cobrança inválida ou expirada. Execute preview_invoice_statement novamente.', { statusCode: 409, requestId });
      }
      if (preview.amountCents !== confirmAmountCents) {
        throw new McpDomainError('AMOUNT_MISMATCH', `Valor confirmado (${confirmAmountCents} centavos) diverge da prévia (${preview.amountCents} centavos).`, { statusCode: 409, requestId });
      }
      if (preview.amountCents <= 0) {
        throw new McpDomainError('ZERO_AMOUNT', 'Não é possível emitir cobrança com valor zero.', { statusCode: 400, requestId });
      }

      const result = {
        metric: 'invoice_billing_committed',
        asOf: getNowIsoBrt(),
        requestId,
        previewId,
        idempotencyKey: idempKey,
        simulatedInTestMode: Boolean(testDataProvider),
        clientId: preview.payload.client.clientId,
        clientName: preview.payload.client.name,
        amount: fromCents(preview.amountCents),
        amountCents: preview.amountCents,
        dueDate: preview.payload.dueDate,
        description: preview.payload.predictedExternalEffects.asaasBilling.description,
        status: testDataProvider ? 'SIMULATED_ISSUED' : 'READY_FOR_ASAAS_DISPATCH'
      };
      idempotencyMem.set(`bill:${idempKey}`, result);
      return result;
    }

    if (toolName === 'preview_freelancer_closing') {
      const core = await loadCoreDbData(requestId);
      const preview = previewFreelancerClosingService(args, { core, requestId });
      const previewId = `prv_freela_${crypto.randomBytes(6).toString('hex')}`;
      previewStore.set(previewId, {
        id: previewId,
        action: 'freelancer_closing',
        identityId: identity.id,
        tenantId: identity.tenantId,
        expiresAt: Date.now() + 15 * 60 * 1000,
        payload: preview
      });
      return { previewId, ...preview };
    }

    throw new McpDomainError('TOOL_NOT_IMPLEMENTED', `Ferramenta "${toolName}" não implementada.`, { statusCode: 501, requestId });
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
        tools: MCP_TOOLS.map(t => ({
          name: t.name,
          requiredScope: t.requiredScope,
          externalEffect: t.externalEffect,
          description: t.description
        }))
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
        const primary = identities[0];
        if (primary?.source === 'env') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'A chave MCP está definida pela variável de ambiente MCP_API_KEY no servidor.' }));
          return true;
        }
        const newKey = `ts_mcp_${crypto.randomBytes(28).toString('hex')}`;
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_api_key_enc_v1', value: encryptSecret(newKey), updated_at: nowIso },
          { key: 'raffa_mcp_enabled', value: true, updated_at: nowIso }
        ], { onConflict: 'key' });

        const updated = (await resolveMcpIdentities())[0];
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          plainKeyOnce: newKey,
          enabled: updated.enabled,
          configured: true,
          source: updated.source,
          scopes: updated.scopes,
          maskedKey: maskSecretToken(newKey),
          stats: updated.stats
        }));
        return true;
      }

      if (action === 'update_scopes') {
        const nextScopes = Array.isArray(payload.scopes)
          ? payload.scopes.filter(s => ALL_MCP_SCOPES.includes(s))
          : ['read'];
        if (!nextScopes.includes('read')) nextScopes.unshift('read');
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_scopes_v1', value: Array.from(new Set(nextScopes)), updated_at: nowIso }
        ], { onConflict: 'key' });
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
        res.end(JSON.stringify({
          success: true,
          enabled: updated.enabled,
          configured: Boolean(updated.apiKey),
          source: updated.source,
          scopes: updated.scopes,
          maskedKey: maskSecretToken(updated.apiKey),
          stats: updated.stats
        }));
        return true;
      }

      if (action === 'self_test') {
        const requestId = createRequestId();
        const sampleOverview = await executeTool('get_executive_overview', {}, {
          identity: { id: 'admin-self-test', label: 'Self-Test', tenantId: TENANT_ID, scopes: ['read'] },
          requestId
        });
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
      res.end(JSON.stringify({
        name: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
        protocolVersion: MCP_PROTOCOL_VERSION,
        transport: 'streamable-http',
        tenantId: identity.tenantId,
        scopes: identity.scopes,
        toolsCount: MCP_TOOLS.length,
        requestId
      }));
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
          instructions: 'Servidor MCP v2 do Timesheet & Faturamento MHB Raffa. Use get_billing_by_client e list_charges para cobranças detalhadas por cliente/vencimento, get_dashboard_metrics para reconciliar competência vs financeiro, e ferramentas preview_* antes de qualquer operação com efeito externo.'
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
      // Exibe apenas as tools compatíveis com o escopo do agente (mas server também valida em tools/call!)
      const visibleTools = MCP_TOOLS
        .filter(t => identity.scopes.includes('admin') || identity.scopes.includes(t.requiredScope))
        .map(({ requiredScope, externalEffect, ...mcpTool }) => ({
          ...mcpTool,
          annotations: {
            readOnlyHint: externalEffect === 'none' || externalEffect === 'external_read',
            destructiveHint: false,
            idempotentHint: externalEffect === 'none',
            openWorldHint: externalEffect === 'external_financial' || externalEffect === 'external_read'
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
        recordMcpAudit(`mcp:${toolName}`, identity.id);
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

  // ── REST API Mirror (GET /api/ai/*) ─────────────────────────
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

    // Conversão segura de booleanos de query string
    ['activeOnly', 'includeOffAsaas', 'includeProjectedSubscriptions', 'includeLinks', 'compact', 'onlyExpiring', 'includeFreelancers', 'includeExtraRevenues', 'includeRecords'].forEach(k => {
      if (q[k] !== undefined) q[k] = q[k] !== 'false' && q[k] !== '0';
    });

    const data = await executeTool(toolName, q, { identity, requestId });
    recordMcpAudit(`rest:${path}`, identity.id);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ success: true, endpoint: path, requestId, data }));
  }

  return {
    handleMcpAdminConfig,
    handleMcpProtocolRequest,
    handleAiRestRequest,
    executeTool
  };
}
