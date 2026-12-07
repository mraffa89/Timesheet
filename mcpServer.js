import crypto from 'crypto';

// ═══════════════════════════════════════════════════════════════
// Timesheet AI REST API & Model Context Protocol (MCP) Server
// 100% READ-ONLY • Authenticated via dedicated AES-256-GCM API Key
// Supports MCP Streamable HTTP (JSON-RPC 2.0) + REST /api/ai/*
// ═══════════════════════════════════════════════════════════════

const MCP_PROTOCOL_VERSION = '2025-03-26';
const MCP_SERVER_NAME = 'timesheet-matheus-raffa';
const MCP_SERVER_VERSION = '1.13.0';
const BACKEND_USER_AGENT = 'MatheusRaffa-Timesheet-Backend/1.13.0 (Node.js)';
const RECEIVED_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

// Rate limiting em memória (por IP): 60 req/min geral + 15 falhas auth / 15 min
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
  if (entry.count > 60) {
    const err = new Error('Limite de requisições excedido (máx. 60/min por IP).');
    err.statusCode = 429;
    throw err;
  }
}

function checkAuthFailRateLimit(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = authFailMap.get(ip);
  if (entry && now <= entry.resetAt && entry.count >= 15) {
    const err = new Error('Muitas tentativas com chave inválida. Tente novamente em 15 minutos.');
    err.statusCode = 429;
    throw err;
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

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDigits(str) {
  return String(str || '').replace(/\D/g, '');
}

function getCurrentMonthKey() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  return `${y}-${m}`;
}

function getTodayIsoBrt() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const d = parts.find(p => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function addMonthsYm(ym, delta) {
  const [y, m] = String(ym || getCurrentMonthKey()).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthDiff(startYm, targetYm) {
  if (!startYm || !targetYm || !startYm.includes('-') || !targetYm.includes('-')) return -999;
  const [sY, sM] = startYm.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  return (tY - sY) * 12 + (tM - sM);
}

function diffDaysIso(targetIso, baseIso) {
  if (!targetIso || !baseIso || !targetIso.includes('-') || !baseIso.includes('-')) return null;
  const [ty, tm, td] = targetIso.split('-').map(Number);
  const [by, bm, bd] = baseIso.split('-').map(Number);
  const t = Date.UTC(ty, tm - 1, td);
  const b = Date.UTC(by, bm - 1, bd);
  return Math.round((t - b) / (1000 * 60 * 60 * 24));
}

function isRevenueActiveInMonth(rev, targetYm) {
  if (!rev?.startMonth || !targetYm) return false;
  const diff = getMonthDiff(rev.startMonth, targetYm);
  if (diff < 0) return false;
  if (rev.recurrence === 'monthly') {
    if (rev.endMonth && targetYm > rev.endMonth) return false;
    return true;
  }
  const count = Math.max(1, parseInt(rev.monthsCount, 10) || 1);
  return diff < count;
}

function isExpenseActiveInMonth(exp, targetYm) {
  if (!exp?.startMonth || !targetYm) return false;
  const diff = getMonthDiff(exp.startMonth, targetYm);
  if (diff < 0) return false;
  if (exp.recurrence === 'once') return diff === 0;
  if (exp.recurrence === 'period') {
    const count = Math.max(1, parseInt(exp.monthsCount, 10) || 1);
    return diff < count;
  }
  if (exp.endMonth && targetYm > exp.endMonth) return false;
  return true;
}

function advanceDateByCycle(isoDate, cycle = 'MONTHLY', steps = 1) {
  if (!isoDate || !isoDate.includes('-')) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  if ([y, m, d].some(isNaN)) return null;
  const dt = new Date(y, m - 1, d);
  const s = Number(steps) || 1;
  switch (String(cycle || 'MONTHLY').toUpperCase()) {
    case 'WEEKLY': dt.setDate(dt.getDate() + 7 * s); break;
    case 'BIWEEKLY': dt.setDate(dt.getDate() + 14 * s); break;
    case 'BIMONTHLY': dt.setMonth(dt.getMonth() + 2 * s); break;
    case 'QUARTERLY': dt.setMonth(dt.getMonth() + 3 * s); break;
    case 'SEMIANNUALLY': dt.setMonth(dt.getMonth() + 6 * s); break;
    case 'YEARLY': dt.setFullYear(dt.getFullYear() + s); break;
    default: dt.setMonth(dt.getMonth() + s); break;
  }
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function round2(n) {
  return Number((Number(n) || 0).toFixed(2));
}

function extractBearerOrApiKey(req) {
  const authHeader = String(req.headers?.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const xKey = String(req.headers?.['x-api-key'] || '').trim();
  if (xKey) return xKey;
  return '';
}

// ═══════════════════════════════════════════════════════════════
// Definição das 7 Ferramentas MCP (100% Somente Leitura)
// ═══════════════════════════════════════════════════════════════

export const MCP_TOOLS = [
  {
    name: 'get_executive_overview',
    description: 'Retorna visão executiva consolidada de um mês específico (ou mês atual): faturamento bruto (Asaas + contratos fixos fora do Asaas + receitas extras), custos (despesas manuais + freelancers), lucro líquido, margem %, horas trabalhadas no Timesheet, faturas vencidas e assinaturas próximas do vencimento.',
    inputSchema: {
      type: 'object',
      properties: {
        month: {
          type: 'string',
          description: 'Mês no formato YYYY-MM (ex: 2026-12). Se omitido, usa o mês atual.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'list_clients',
    description: 'Lista os clientes cadastrados no Timesheet com tipo de contrato (fixed, hourly, hybrid), valor fixo mensal (fee), taxa por hora e status ativo/inativo.',
    inputSchema: {
      type: 'object',
      properties: {
        activeOnly: {
          type: 'boolean',
          description: 'Se true, retorna apenas clientes ativos (padrão: true).'
        },
        search: {
          type: 'string',
          description: 'Filtro opcional por nome ou CNPJ do cliente.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_timesheet_report',
    description: 'Consulta registros de horas trabalhadas no Timesheet, com totais de horas faturáveis vs internas, agrupamento por cliente e lista detalhada das demandas.',
    inputSchema: {
      type: 'object',
      properties: {
        month: {
          type: 'string',
          description: 'Mês no formato YYYY-MM (ex: 2026-11). Se startDate/endDate não forem informados, usa este mês (ou mês atual).'
        },
        startDate: {
          type: 'string',
          description: 'Data inicial opcional YYYY-MM-DD.'
        },
        endDate: {
          type: 'string',
          description: 'Data final opcional YYYY-MM-DD.'
        },
        clientName: {
          type: 'string',
          description: 'Filtro opcional por parte do nome do cliente.'
        },
        limit: {
          type: 'number',
          description: 'Máximo de registros detalhados retornados (padrão: 50, máx: 200).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_client_profitability',
    description: 'Calcula a rentabilidade por cliente em um mês: horas gastas (faturáveis e internas), fee fixo, jobs extras, receitas extras, faturamento total e taxa efetiva real (R$/hora) ordenada para identificar clientes mais e menos rentáveis.',
    inputSchema: {
      type: 'object',
      properties: {
        month: {
          type: 'string',
          description: 'Mês no formato YYYY-MM (ex: 2026-11). Padrão: mês atual.'
        },
        sortBy: {
          type: 'string',
          enum: ['effectiveRate', 'billing', 'hours'],
          description: 'Critério de ordenação: effectiveRate (R$/h), billing (faturamento) ou hours (horas gastas). Padrão: hours.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_financial_summary',
    description: 'Retorna o fluxo de caixa consolidado mês a mês (histórico e projeção futura) cruzando Asaas (recebido, a receber, atrasado, projeções de assinaturas), contratos fixos fora do Asaas, receitas extras, custos manuais e freelancers, com faturamento bruto, custos totais, lucro líquido e margem %.',
    inputSchema: {
      type: 'object',
      properties: {
        monthsPast: {
          type: 'number',
          description: 'Quantos meses para trás incluir (0 a 12, padrão: 3).'
        },
        monthsFuture: {
          type: 'number',
          description: 'Quantos meses futuros projetar (0 a 12, padrão: 6).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_financial_alerts',
    description: 'Lista alertas financeiros críticos em tempo real: faturas vencidas/em atraso (OVERDUE) no Asaas com valor e dias de atraso, além de assinaturas próximas do vencimento ou vencidas recentemente sem renovação.',
    inputSchema: {
      type: 'object',
      properties: {
        windowDays: {
          type: 'number',
          description: 'Janela de dias futuros para alertas de renovação de assinatura (padrão: 45, máx: 120).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_expenses_and_freelancers',
    description: 'Detalha todos os custos e despesas de um mês: despesas fixas/pontuais cadastradas por categoria + demandas e pagamentos de freelancers/prestadores.',
    inputSchema: {
      type: 'object',
      properties: {
        month: {
          type: 'string',
          description: 'Mês no formato YYYY-MM (padrão: mês atual).'
        }
      },
      additionalProperties: false
    }
  }
];

// ═══════════════════════════════════════════════════════════════
// Fábrica do Módulo MCP + AI REST API (injeta helpers do server.js)
// ═══════════════════════════════════════════════════════════════

export function createMcpAndAiHandlers({
  getServerSupabase,
  getServerSettingsMap,
  encryptSecret,
  decryptSecretWithMeta,
  maskSecretToken,
  resolveAsaasConfigOnServer,
  requireAdminSession,
  readRawBodyBuffer
}) {
  // Cache leve de snapshot Asaas (90s) para respostas super rápidas aos agentes de IA
  let cachedAsaasSnap = null;
  let cachedAsaasAt = 0;

  async function resolveMcpConfigOnServer() {
    const envKey = String(process.env.MCP_API_KEY || '').trim();
    const map = await getServerSettingsMap([
      'raffa_mcp_api_key_enc_v1',
      'raffa_mcp_enabled',
      'raffa_mcp_stats_v1'
    ]).catch(() => ({}));

    const stats = (map.raffa_mcp_stats_v1 && typeof map.raffa_mcp_stats_v1 === 'object')
      ? map.raffa_mcp_stats_v1
      : { totalCalls: 0, lastUsedAt: null, lastTool: null };

    if (envKey) {
      return {
        apiKey: envKey,
        enabled: map.raffa_mcp_enabled !== false,
        source: 'env',
        stats
      };
    }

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

    return {
      apiKey: meta.value || '',
      enabled: Boolean(map.raffa_mcp_enabled) && Boolean(meta.value),
      source: meta.value ? 'vault' : 'none',
      stats
    };
  }

  async function recordMcpAudit(toolOrEndpoint) {
    try {
      const map = await getServerSettingsMap(['raffa_mcp_stats_v1']).catch(() => ({}));
      const prev = (map.raffa_mcp_stats_v1 && typeof map.raffa_mcp_stats_v1 === 'object')
        ? map.raffa_mcp_stats_v1
        : { totalCalls: 0 };
      const next = {
        totalCalls: (Number(prev.totalCalls) || 0) + 1,
        lastUsedAt: new Date().toISOString(),
        lastTool: String(toolOrEndpoint || 'unknown')
      };
      const db = getServerSupabase();
      await db.from('system_settings').upsert([
        { key: 'raffa_mcp_stats_v1', value: next, updated_at: new Date().toISOString() }
      ], { onConflict: 'key' });
    } catch (_) {}
  }

  async function authenticateExternalApiRequest(req) {
    const clientIp = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    checkAuthFailRateLimit(clientIp);
    checkApiRateLimit(clientIp);

    // Bloqueia explicitamente chave na query string por segurança (não vazar em logs)
    if ((req.url || '').includes('api_key=') || (req.url || '').includes('token=')) {
      const err = new Error('Por segurança, nunca envie a chave de API na URL. Use o header "Authorization: Bearer <chave>" ou "x-api-key".');
      err.statusCode = 400;
      throw err;
    }

    const cfg = await resolveMcpConfigOnServer();
    if (!cfg.enabled || !cfg.apiKey) {
      const err = new Error('A API / MCP está desativada ou sem chave gerada. Ative em Configurações → API & MCP (IA).');
      err.statusCode = 503;
      throw err;
    }

    const providedKey = extractBearerOrApiKey(req);
    if (!providedKey || !timingSafeStrEqual(providedKey, cfg.apiKey)) {
      recordAuthFail(clientIp);
      const err = new Error('Chave de API inválida ou ausente. Envie no header "Authorization: Bearer <sua_chave>" ou "x-api-key".');
      err.statusCode = 401;
      throw err;
    }

    return { clientIp, cfg };
  }

  // ── Leitores de Dados (Supabase + Asaas Backend-Only) ────────
  async function loadCoreDbData() {
    const db = getServerSupabase();
    const [clientsRes, entriesRes, freelasRes, tasksRes, settingsMap] = await Promise.all([
      db.from('clients').select('id, name, cnpj, contract_type, fixed_fee, hourly_rate, is_active, asaas_id').order('name', { ascending: true }),
      db.from('entries').select('id, client_id, delivery_date, request_date, demand, type, hours, billable'),
      db.from('freelancers').select('id, name, specialty, hourly_rate, is_active'),
      db.from('freelancer_tasks').select('id, freelancer_id, client_id, title, category, hours, status, request_date, expected_due_date, actual_delivery_date, payment_date, payment_value'),
      getServerSettingsMap([
        'raffa_extra_revenues_v1',
        'raffa_financial_expenses_v1',
        'raffa_financial_excluded_subs_v1',
        'raffa_financial_cancelled_subs_v1'
      ]).catch(() => ({}))
    ]);

    const clients = (clientsRes.data || []).map(c => ({
      id: c.id,
      name: c.name || '',
      cnpj: c.cnpj || '',
      contractType: c.contract_type || 'fixed',
      fixedFee: parseFloat(c.fixed_fee) || 0,
      hourlyRate: parseFloat(c.hourly_rate) || 150,
      isActive: c.is_active !== false,
      asaasId: c.asaas_id || ''
    }));

    const entries = (entriesRes.data || []).map(e => ({
      id: e.id,
      clientId: e.client_id,
      date: String(e.delivery_date || e.request_date || '').slice(0, 10),
      demand: e.demand || '',
      type: e.type || '',
      hours: parseFloat(e.hours) || 0,
      billable: Boolean(e.billable)
    }));

    const freelancers = (freelasRes.data || []).map(f => ({
      id: f.id,
      name: f.name || '',
      specialty: f.specialty || '',
      hourlyRate: parseFloat(f.hourly_rate) || 0,
      isActive: f.is_active !== false
    }));

    const freelancerTasks = (tasksRes.data || []).map(t => ({
      id: t.id,
      freelancerId: t.freelancer_id,
      clientId: t.client_id,
      title: t.title || '',
      category: t.category || '',
      hours: parseFloat(t.hours) || 0,
      status: t.status || '',
      refDate: String(t.payment_date || t.actual_delivery_date || t.expected_due_date || t.request_date || '').slice(0, 10),
      paymentValue: t.payment_value ? parseFloat(t.payment_value) : null
    }));

    return {
      clients,
      entries,
      freelancers,
      freelancerTasks,
      extraRevenues: Array.isArray(settingsMap.raffa_extra_revenues_v1) ? settingsMap.raffa_extra_revenues_v1 : [],
      expenses: Array.isArray(settingsMap.raffa_financial_expenses_v1) ? settingsMap.raffa_financial_expenses_v1 : [],
      excludedSubs: Array.isArray(settingsMap.raffa_financial_excluded_subs_v1) ? settingsMap.raffa_financial_excluded_subs_v1 : [],
      cancelledSubs: Array.isArray(settingsMap.raffa_financial_cancelled_subs_v1) ? settingsMap.raffa_financial_cancelled_subs_v1 : []
    };
  }

  async function fetchAsaasSnapshotServerSide() {
    const now = Date.now();
    if (cachedAsaasSnap && (now - cachedAsaasAt) < 90000) {
      return cachedAsaasSnap;
    }

    const { token, env } = await resolveAsaasConfigOnServer();
    if (!token) {
      return { configured: false, env, customersMap: {}, subscriptions: [], payments: [] };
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
        if (!res.ok) break;
        const data = await res.json();
        const batch = data.data || [];
        all.push(...batch);
        if (!data.hasMore || batch.length < limit) break;
        offset += limit;
      }
      return all;
    };

    const curYm = getCurrentMonthKey();
    const startStr = `${addMonthsYm(curYm, -13)}-01`;
    const endStr = `${addMonthsYm(curYm, 12)}-28`;

    const [customersRaw, activeSubsRaw, expiredSubsRaw, paymentsRaw] = await Promise.all([
      fetchPaginated('/customers', 600),
      fetchPaginated('/subscriptions?status=ACTIVE', 400),
      fetchPaginated('/subscriptions?status=EXPIRED', 100).catch(() => []),
      fetchPaginated(`/payments?dueDate[ge]=${startStr}&dueDate[le]=${endStr}`, 2500)
    ]);

    const customersMap = {};
    customersRaw.forEach(c => {
      customersMap[c.id] = { id: c.id, name: c.name || 'Cliente Asaas', cpfCnpj: c.cpfCnpj || '' };
    });

    const todayIso = getTodayIsoBrt();
    const recentExpired = expiredSubsRaw.filter(s => {
      const ref = s.endDate || s.nextDueDate || '';
      const diff = diffDaysIso(ref, todayIso);
      return diff !== null && diff >= -60;
    });

    const payments = paymentsRaw
      .filter(p => !p.deleted && !['REFUNDED', 'REFUND_REQUESTED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'].includes(p.status))
      .map(p => ({
        id: p.id,
        customer: p.customer,
        customerName: customersMap[p.customer]?.name || 'Cliente Asaas',
        subscription: p.subscription || null,
        value: parseFloat(p.value) || 0,
        status: p.status || 'PENDING',
        dueDate: p.dueDate || '',
        description: p.description || 'Cobrança Asaas'
      }));

    const subscriptions = [...activeSubsRaw, ...recentExpired].map(sub => ({
      id: sub.id,
      customer: sub.customer,
      customerName: customersMap[sub.customer]?.name || 'Cliente Asaas',
      value: parseFloat(sub.value) || 0,
      cycle: sub.cycle || 'MONTHLY',
      nextDueDate: sub.nextDueDate || '',
      endDate: sub.endDate || null,
      maxPayments: sub.maxPayments ? Number(sub.maxPayments) : null,
      status: sub.status || 'ACTIVE',
      description: sub.description || 'Assinatura Mensal',
      dateCreated: sub.dateCreated || ''
    }));

    const snap = { configured: true, env, customersMap, subscriptions, payments };
    cachedAsaasSnap = snap;
    cachedAsaasAt = now;
    return snap;
  }

  function resolveAsaasCustomerIdForClient(localClient, customersMap) {
    if (!localClient || !customersMap) return null;
    if (localClient.asaasId && customersMap[localClient.asaasId]) return localClient.asaasId;
    const entries = Object.values(customersMap);
    const doc = cleanDigits(localClient.cnpj);
    if (doc.length >= 11) {
      const m = entries.find(c => cleanDigits(c.cpfCnpj) === doc);
      if (m?.id) return m.id;
    }
    const ln = normalizeText(localClient.name);
    if (ln.length >= 4) {
      const exact = entries.find(c => normalizeText(c.name) === ln);
      if (exact?.id) return exact.id;
    }
    return null;
  }

  function buildMonthlyFinancialSeries({ monthKeys, core, asaas }) {
    const currentYm = getCurrentMonthKey();
    const maxYm = monthKeys[monthKeys.length - 1] || currentYm;
    const monthSet = new Set(monthKeys);
    const excludedSet = new Set([...(core.excludedSubs || []), ...(core.cancelledSubs || [])]);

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
        profitMarginPct: 0
      };
    });

    const emittedSubMonths = new Set();
    const emittedCustFuture = new Set();
    (asaas.payments || []).forEach(p => {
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

    // Extra revenues + off-Asaas fixed fees
    const localToAsaas = new Map();
    core.clients.forEach(c => {
      const m = resolveAsaasCustomerIdForClient(c, asaas.customersMap);
      if (m) localToAsaas.set(c.id, m);
    });

    monthKeys.forEach(ym => {
      core.extraRevenues.forEach(rev => {
        if (isRevenueActiveInMonth(rev, ym)) {
          map[ym].extraAndOffAsaasFixed += parseFloat(rev.amount) || 0;
        }
      });

      core.clients.forEach(c => {
        if (!c.isActive || (c.contractType !== 'fixed' && c.contractType !== 'hybrid') || c.fixedFee <= 0) return;
        if (localToAsaas.has(c.id)) return;
        const dup = core.extraRevenues.some(rev =>
          rev.clientId === c.id && rev.recurrence === 'monthly' && isRevenueActiveInMonth(rev, ym) && Math.abs((parseFloat(rev.amount) || 0) - c.fixedFee) < 0.01
        );
        if (!dup) map[ym].extraAndOffAsaasFixed += c.fixedFee;
      });

      core.expenses.forEach(exp => {
        if (isExpenseActiveInMonth(exp, ym)) {
          map[ym].manualExpenses += parseFloat(exp.amount) || 0;
        }
      });
    });

    const freelaMap = new Map(core.freelancers.map(f => [f.id, f]));
    core.freelancerTasks.forEach(t => {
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
      b.profitMarginPct = b.grossRevenue > 0 ? round2((b.netProfit / b.grossRevenue) * 100) : 0;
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

  // ── Executor unificado das 7 Tools (usado por MCP e REST) ────
  async function executeTool(toolName, rawArgs = {}) {
    const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};

    if (toolName === 'list_clients') {
      const core = await loadCoreDbData();
      const activeOnly = args.activeOnly !== false;
      const q = normalizeText(args.search || '');
      const list = core.clients.filter(c => {
        if (activeOnly && !c.isActive) return false;
        if (q && !normalizeText(c.name).includes(q) && !cleanDigits(c.cnpj).includes(cleanDigits(q))) return false;
        return true;
      });
      return {
        totalClients: list.length,
        activeOnly,
        clients: list.map(c => ({
          id: c.id,
          name: c.name,
          contractType: c.contractType,
          fixedFeeMonthly: round2(c.fixedFee),
          hourlyRate: round2(c.hourlyRate),
          isActive: c.isActive
        }))
      };
    }

    if (toolName === 'get_timesheet_report') {
      const core = await loadCoreDbData();
      const month = String(args.month || getCurrentMonthKey()).trim();
      const startDate = args.startDate ? String(args.startDate).slice(0, 10) : `${month}-01`;
      const endDate = args.endDate ? String(args.endDate).slice(0, 10) : `${month}-31`;
      const clientFilter = normalizeText(args.clientName || '');
      const maxRows = Math.min(200, Math.max(1, parseInt(args.limit, 10) || 50));

      const clientById = new Map(core.clients.map(c => [c.id, c]));
      const filtered = core.entries.filter(e => {
        if (!e.date || e.date < startDate || e.date > endDate) return false;
        if (clientFilter) {
          const cName = normalizeText(clientById.get(e.clientId)?.name || '');
          if (!cName.includes(clientFilter)) return false;
        }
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
          byClientMap.set(cName, { clientName: cName, totalHours: 0, billableHours: 0, internalHours: 0, entriesCount: 0 });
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
          totalHours: round2(g.totalHours),
          billableHours: round2(g.billableHours),
          internalHours: round2(g.internalHours)
        }))
        .sort((a, b) => b.totalHours - a.totalHours);

      return {
        period: { startDate, endDate },
        totalEntries: filtered.length,
        totalHours: round2(totalHours),
        billableHours: round2(billableHours),
        internalHours: round2(internalHours),
        byClient,
        recentEntries: filtered
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, maxRows)
          .map(e => ({
            date: e.date,
            clientName: clientById.get(e.clientId)?.name || 'Cliente',
            demand: e.demand,
            category: e.type,
            hours: round2(e.hours),
            billable: e.billable
          }))
      };
    }

    if (toolName === 'get_client_profitability') {
      const core = await loadCoreDbData();
      const month = String(args.month || getCurrentMonthKey()).trim();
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
          clientName: c.name,
          contractType: c.contractType,
          totalHours: round2(hrs.total),
          billableHours: round2(hrs.billable),
          internalHours: round2(hrs.internal),
          fixedBilling: round2(fixedBilling),
          variableBilling: round2(variableBilling),
          extraRevenue: round2(extraRev),
          totalBilling: round2(totalBilling),
          effectiveHourlyRate
        });
      });

      rows.sort((a, b) => {
        if (sortBy === 'effectiveRate') return (b.effectiveHourlyRate ?? -1) - (a.effectiveHourlyRate ?? -1);
        if (sortBy === 'billing') return b.totalBilling - a.totalBilling;
        return b.totalHours - a.totalHours;
      });

      return {
        month,
        sortBy,
        clientsCount: rows.length,
        totalHours: round2(rows.reduce((s, r) => s + r.totalHours, 0)),
        totalCompetenceBilling: round2(rows.reduce((s, r) => s + r.totalBilling, 0)),
        ranking: rows
      };
    }

    if (toolName === 'get_financial_summary') {
      const monthsPast = Math.min(12, Math.max(0, parseInt(args.monthsPast, 10) || 3));
      const monthsFuture = Math.min(12, Math.max(0, parseInt(args.monthsFuture, 10) || 6));
      const curYm = getCurrentMonthKey();
      const monthKeys = [];
      for (let i = -monthsPast; i <= monthsFuture; i++) {
        monthKeys.push(addMonthsYm(curYm, i));
      }
      const [core, asaas] = await Promise.all([loadCoreDbData(), fetchAsaasSnapshotServerSide()]);
      const series = buildMonthlyFinancialSeries({ monthKeys, core, asaas });
      const totals = series.reduce((acc, m) => ({
        grossRevenue: round2(acc.grossRevenue + m.grossRevenue),
        totalExpenses: round2(acc.totalExpenses + m.totalExpenses),
        netProfit: round2(acc.netProfit + m.netProfit),
        received: round2(acc.received + m.received),
        overdue: round2(acc.overdue + m.overdue)
      }), { grossRevenue: 0, totalExpenses: 0, netProfit: 0, received: 0, overdue: 0 });

      return {
        asaasConfigured: asaas.configured,
        asaasEnvironment: asaas.env,
        range: { from: monthKeys[0], to: monthKeys[monthKeys.length - 1] },
        totals,
        months: series
      };
    }

    if (toolName === 'get_financial_alerts') {
      const windowDays = Math.min(120, Math.max(1, parseInt(args.windowDays, 10) || 45));
      const [core, asaas] = await Promise.all([loadCoreDbData(), fetchAsaasSnapshotServerSide()]);
      const todayIso = getTodayIsoBrt();
      const cancelledSet = new Set(core.cancelledSubs || []);

      const overduePayments = (asaas.payments || [])
        .filter(p => p.status === 'OVERDUE')
        .map(p => ({
          customerName: p.customerName,
          value: round2(p.value),
          dueDate: p.dueDate,
          daysOverdue: Math.abs(diffDaysIso(p.dueDate, todayIso) || 0),
          description: p.description
        }))
        .sort((a, b) => b.daysOverdue - a.daysOverdue);

      const activeSubs = (asaas.subscriptions || []).filter(s => s.status === 'ACTIVE');
      const expiringSubscriptions = (asaas.subscriptions || [])
        .filter(sub => !cancelledSet.has(sub.id))
        .map(sub => {
          const endRef = sub.endDate || (sub.status === 'EXPIRED' ? sub.nextDueDate : null);
          if (!endRef) return null;
          const daysUntilEnd = diffDaysIso(endRef, todayIso);
          if (daysUntilEnd === null || daysUntilEnd > windowDays) return null;
          const alreadyRenewed = activeSubs.some(other =>
            other.id !== sub.id && other.customer === sub.customer &&
            ((other.nextDueDate && other.nextDueDate > endRef) || (other.dateCreated && sub.dateCreated && other.dateCreated > sub.dateCreated))
          );
          if (alreadyRenewed) return null;
          return {
            customerName: sub.customerName,
            value: round2(sub.value),
            cycle: sub.cycle,
            endDate: endRef,
            daysUntilEnd,
            status: daysUntilEnd < 0 ? 'EXPIRED_UNRENEWED' : 'EXPIRING_SOON',
            description: sub.description
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.daysUntilEnd - b.daysUntilEnd);

      return {
        asOf: todayIso,
        overdueCount: overduePayments.length,
        overdueTotalValue: round2(overduePayments.reduce((s, p) => s + p.value, 0)),
        overduePayments,
        expiringSubscriptionsCount: expiringSubscriptions.length,
        expiringSubscriptions
      };
    }

    if (toolName === 'get_expenses_and_freelancers') {
      const month = String(args.month || getCurrentMonthKey()).trim();
      const core = await loadCoreDbData();

      const manualExpenses = core.expenses
        .filter(e => isExpenseActiveInMonth(e, month))
        .map(e => ({
          description: e.description,
          category: e.category,
          recurrence: e.recurrence,
          amount: round2(e.amount)
        }));

      const freelaMap = new Map(core.freelancers.map(f => [f.id, f]));
      const freelancerCosts = core.freelancerTasks
        .filter(t => t.refDate && t.refDate.startsWith(month))
        .map(t => {
          const fr = freelaMap.get(t.freelancerId);
          const amount = t.paymentValue !== null ? t.paymentValue : (t.hours * (fr?.hourlyRate || 0));
          return {
            freelancerName: fr?.name || 'Prestador',
            title: t.title,
            category: t.category,
            hours: round2(t.hours),
            status: t.status,
            amount: round2(amount)
          };
        })
        .filter(x => x.amount > 0);

      const manualTotal = round2(manualExpenses.reduce((s, e) => s + e.amount, 0));
      const freelaTotal = round2(freelancerCosts.reduce((s, e) => s + e.amount, 0));

      return {
        month,
        manualExpensesTotal: manualTotal,
        freelancerCostsTotal: freelaTotal,
        totalExpenses: round2(manualTotal + freelaTotal),
        manualExpenses,
        freelancerCosts
      };
    }

    if (toolName === 'get_executive_overview') {
      const month = String(args.month || getCurrentMonthKey()).trim();
      const [core, asaas, alerts] = await Promise.all([
        loadCoreDbData(),
        fetchAsaasSnapshotServerSide(),
        executeTool('get_financial_alerts', { windowDays: 30 })
      ]);
      const [fin] = buildMonthlyFinancialSeries({ monthKeys: [month], core, asaas });
      const monthEntries = core.entries.filter(e => e.date && e.date.startsWith(month));
      const totalHours = round2(monthEntries.reduce((s, e) => s + e.hours, 0));
      const billableHours = round2(monthEntries.filter(e => e.billable).reduce((s, e) => s + e.hours, 0));

      return {
        month,
        activeClientsCount: core.clients.filter(c => c.isActive).length,
        timesheet: {
          entriesCount: monthEntries.length,
          totalHours,
          billableHours,
          internalHours: round2(totalHours - billableHours)
        },
        financial: fin,
        alertsSummary: {
          overdueInvoicesCount: alerts.overdueCount,
          overdueTotalValue: alerts.overdueTotalValue,
          subscriptionsExpiring30d: alerts.expiringSubscriptionsCount
        }
      };
    }

    const err = new Error(`Ferramenta desconhecida: ${toolName}`);
    err.statusCode = 404;
    throw err;
  }

  // ── Handler Admin de Configuração da API & MCP (/api/mcp/config) ──
  async function handleMcpAdminConfig(req, res, cleanUrl) {
    requireAdminSession(req, ['settings']);

    if (req.method === 'GET' && cleanUrl === '/api/mcp/config') {
      const cfg = await resolveMcpConfigOnServer();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        success: true,
        enabled: cfg.enabled,
        configured: Boolean(cfg.apiKey),
        source: cfg.source,
        maskedKey: maskSecretToken(cfg.apiKey),
        stats: cfg.stats,
        toolsCount: MCP_TOOLS.length,
        tools: MCP_TOOLS.map(t => ({ name: t.name, description: t.description }))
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
        const currentCfg = await resolveMcpConfigOnServer();
        if (currentCfg.source === 'env') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'A chave MCP está definida pela variável de ambiente MCP_API_KEY no servidor.' }));
          return true;
        }
        const newKey = `ts_mcp_${crypto.randomBytes(28).toString('hex')}`;
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_api_key_enc_v1', value: encryptSecret(newKey), updated_at: nowIso },
          { key: 'raffa_mcp_enabled', value: true, updated_at: nowIso }
        ], { onConflict: 'key' });

        const updated = await resolveMcpConfigOnServer();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          plainKeyOnce: newKey, // Exibida 1 única vez para cópia imediata
          enabled: updated.enabled,
          configured: true,
          source: updated.source,
          maskedKey: maskSecretToken(newKey),
          stats: updated.stats
        }));
        return true;
      }

      if (action === 'revoke') {
        await db.from('system_settings').delete().eq('key', 'raffa_mcp_api_key_enc_v1');
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_enabled', value: false, updated_at: nowIso }
        ], { onConflict: 'key' });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ success: true, enabled: false, configured: false, source: 'none', maskedKey: '' }));
        return true;
      }

      if (action === 'toggle') {
        const nextEnabled = Boolean(payload.enabled);
        await db.from('system_settings').upsert([
          { key: 'raffa_mcp_enabled', value: nextEnabled, updated_at: nowIso }
        ], { onConflict: 'key' });
        const updated = await resolveMcpConfigOnServer();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          enabled: updated.enabled,
          configured: Boolean(updated.apiKey),
          source: updated.source,
          maskedKey: maskSecretToken(updated.apiKey),
          stats: updated.stats
        }));
        return true;
      }

      if (action === 'self_test') {
        const overview = await executeTool('get_executive_overview', {});
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          success: true,
          toolsCount: MCP_TOOLS.length,
          sampleOverview: overview
        }));
        return true;
      }
    }

    return false;
  }

  // ── Handler MCP Streamable HTTP (POST/GET/DELETE /api/mcp) ──
  async function handleMcpProtocolRequest(req, res) {
    await authenticateExternalApiRequest(req);

    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        name: MCP_SERVER_NAME,
        version: MCP_SERVER_VERSION,
        protocolVersion: MCP_PROTOCOL_VERSION,
        transport: 'streamable-http',
        mode: 'read-only',
        toolsCount: MCP_TOOLS.length
      }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32600, message: 'Use POST para chamadas MCP JSON-RPC 2.0.' }, id: null }));
      return;
    }

    const rawBuf = await readRawBodyBuffer(req, 524288);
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

    // Notifications (sem id)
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
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION
          },
          instructions: 'Servidor MCP somente-leitura do Timesheet & Financeiro da MHB Raffa. Use as ferramentas para consultar faturamento, lucro, rentabilidade por hora, horas do timesheet, despesas, faturas em atraso e assinaturas vencendo.'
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
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id,
        result: { tools: MCP_TOOLS }
      }));
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(params.name || '').trim();
      const toolArgs = params.arguments || {};
      try {
        const result = await executeTool(toolName, toolArgs);
        recordMcpAudit(`mcp:${toolName}`);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: false
          }
        }));
      } catch (toolErr) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Erro ao executar ${toolName}: ${toolErr.message}` }],
            isError: true
          }
        }));
      }
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Método MCP não suportado: ${method}` }
    }));
  }

  // ── Handler REST API Somente Leitura (GET /api/ai/*) ─────────
  async function handleAiRestRequest(req, res, fullUrl) {
    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'A API /api/ai/* é estritamente somente-leitura (use GET).' }));
      return;
    }

    await authenticateExternalApiRequest(req);
    const parsedUrl = new URL(fullUrl, 'http://localhost');
    const path = parsedUrl.pathname;
    const q = Object.fromEntries(parsedUrl.searchParams.entries());

    const routeToTool = {
      '/api/ai/overview': 'get_executive_overview',
      '/api/ai/clients': 'list_clients',
      '/api/ai/timesheet': 'get_timesheet_report',
      '/api/ai/profitability': 'get_client_profitability',
      '/api/ai/financial': 'get_financial_summary',
      '/api/ai/alerts': 'get_financial_alerts',
      '/api/ai/expenses': 'get_expenses_and_freelancers'
    };

    const toolName = routeToTool[path];
    if (!toolName) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: false,
        error: 'Endpoint não encontrado.',
        availableEndpoints: Object.keys(routeToTool)
      }));
      return;
    }

    if (q.activeOnly !== undefined) {
      q.activeOnly = q.activeOnly !== 'false' && q.activeOnly !== '0';
    }

    const data = await executeTool(toolName, q);
    recordMcpAudit(`rest:${path}`);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ success: true, endpoint: path, data }));
  }

  return {
    handleMcpAdminConfig,
    handleMcpProtocolRequest,
    handleAiRestRequest
  };
}
