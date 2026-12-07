import crypto from 'crypto';
import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  McpDomainError,
  advanceDateByCycle,
  allocateMonthlyCentsForInterval,
  buildClientIdentityIndex,
  cleanDigits,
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
} from './mcpContract.js';
import { buildUnifiedCharges } from './billingService.js';

// ═══════════════════════════════════════════════════════════════
// Domain Services for UI Parity:
// Clients, Dashboard, Timesheet, Planyway CSV, Reports/Invoices,
// Financial DRE & Subscriptions, Freelancers Closing, Settings
// ═══════════════════════════════════════════════════════════════

/**
 * 1. CLIENTES — Detalhe completo com vínculo Asaas, regras fiscais e histórico
 */
export function getClientDetailService(args, { core, asaas, requestId }) {
  const clientId = String(args.clientId || '').trim();
  const search = normalizeText(args.search || '');
  if (!clientId && !search) {
    throw new McpDomainError('INVALID_ARGUMENT', 'Informe "clientId" ou "search" para consultar o cliente.', { statusCode: 400, requestId });
  }

  const identityIdx = buildClientIdentityIndex(core.clients || [], asaas.customersMap || {});
  let matched = [];

  if (clientId) {
    const byLocal = (core.clients || []).find(c => c.id === clientId);
    if (byLocal) matched = [identityIdx.resolveFromLocal(byLocal.id)];
    else if (clientId.startsWith('asaas:') && asaas.customersMap?.[clientId.slice(6)]) {
      matched = [identityIdx.resolveFromAsaas(clientId.slice(6))];
    } else if (asaas.customersMap?.[clientId]) {
      matched = [identityIdx.resolveFromAsaas(clientId)];
    }
  } else {
    const seen = new Set();
    (core.clients || []).forEach(c => {
      if (normalizeText(c.name).includes(search) || (cleanDigits(args.search).length >= 6 && cleanDigits(c.cnpj).includes(cleanDigits(args.search)))) {
        const res = identityIdx.resolveFromLocal(c.id);
        if (!seen.has(res.canonicalClientId)) {
          seen.add(res.canonicalClientId);
          matched.push(res);
        }
      }
    });
    Object.values(asaas.customersMap || {}).forEach(ac => {
      if (normalizeText(ac.name).includes(search) || (cleanDigits(args.search).length >= 6 && cleanDigits(ac.cpfCnpj).includes(cleanDigits(args.search)))) {
        const res = identityIdx.resolveFromAsaas(ac.id);
        if (!seen.has(res.canonicalClientId)) {
          seen.add(res.canonicalClientId);
          matched.push(res);
        }
      }
    });
  }

  if (matched.length === 0) {
    throw new McpDomainError('NOT_FOUND', 'Nenhum cliente encontrado para o critério informado.', { statusCode: 404, requestId });
  }
  if (matched.length > 1) {
    return {
      metric: 'client_detail_ambiguous',
      asOf: getNowIsoBrt(),
      requestId,
      ambiguousCandidates: matched.map(m => ({
        clientId: m.canonicalClientId,
        localClientId: m.localClientId,
        asaasCustomerId: m.asaasCustomerId,
        clientName: m.clientName,
        cpfCnpj: m.cpfCnpj || null,
        linkProvenance: m.linkProvenance
      })),
      message: `Foram encontrados ${matched.length} clientes correspondentes. Informe o "clientId" exato.`
    };
  }

  const target = matched[0];
  const lc = target.localClient;
  const subs = (asaas.subscriptions || []).filter(s => s.customer && s.customer === target.asaasCustomerId);
  const activeSubs = subs.filter(s => s.status === 'ACTIVE');
  const clientEntries = target.localClientId
    ? (core.entries || []).filter(e => e.clientId === target.localClientId)
    : [];
  const clientExtras = target.localClientId
    ? (core.extraRevenues || []).filter(r => r.clientId === target.localClientId)
    : [];

  return {
    metric: 'client_detail',
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    client: {
      clientId: target.canonicalClientId,
      localClientId: target.localClientId,
      asaasCustomerId: target.asaasCustomerId,
      name: target.clientName,
      cpfCnpj: target.cpfCnpj || null,
      email: lc?.email || target.asaasCustomer?.email || null,
      phone: lc?.phone || target.asaasCustomer?.phone || null,
      linkProvenance: target.linkProvenance,
      isActiveLocal: lc ? lc.isActive !== false : null,
      isActiveAsaas: activeSubs.length > 0,
      contract: lc ? {
        contractType: lc.contractType,
        fixedFeeMonthly: round2(lc.fixedFee),
        fixedFeeMonthlyCents: toCents(lc.fixedFee),
        hourlyRate: round2(lc.hourlyRate),
        hourlyRateCents: toCents(lc.hourlyRate),
        hoursIncluded: round2(lc.hoursIncluded || 0),
        retainIss: Boolean(lc.retainIss),
        issRate: lc.issRate !== null && lc.issRate !== undefined ? Number(lc.issRate) : null
      } : null,
      asaasSubscriptions: subs.map(s => ({
        subscriptionId: s.id,
        status: s.status,
        value: round2(s.value),
        valueCents: toCents(s.value),
        cycle: s.cycle,
        nextDueDate: s.nextDueDate || null,
        endDate: s.endDate || null,
        description: s.description || ''
      })),
      extraRevenues: clientExtras.map(r => ({
        id: r.id,
        description: r.description,
        category: r.category,
        amount: round2(r.amount),
        recurrence: r.recurrence || 'once',
        startMonth: r.startMonth,
        endMonth: r.endMonth || null,
        monthsCount: r.monthsCount || 1
      })),
      timesheetSummary: {
        totalHistoricalEntries: clientEntries.length,
        totalHistoricalHours: round2(clientEntries.reduce((s, e) => s + e.hours, 0))
      }
    }
  };
}

/**
 * 2. DASHBOARD — Paridade completa (Competência vs Caixa, horas, média histórica, taxa efetiva)
 */
export function getDashboardMetricsService(args, { core, asaas, requestId }) {
  const month = String(args.month || getCurrentMonthKey()).slice(0, 7);
  const sortBy = ['hours', 'billing', 'effectiveRate'].includes(args.sortBy) ? args.sortBy : 'hours';

  // Média histórica de horas por cliente (mesma lógica do Dashboard.jsx)
  const histByClientMonth = new Map();
  (core.entries || []).forEach(e => {
    if (!e.date || e.date.length < 7 || !e.clientId) return;
    const ym = e.date.slice(0, 7);
    if (!histByClientMonth.has(e.clientId)) histByClientMonth.set(e.clientId, new Map());
    const mMap = histByClientMonth.get(e.clientId);
    mMap.set(ym, (mMap.get(ym) || 0) + e.hours);
  });

  const periodHoursByClient = new Map();
  let totalHours = 0;
  let billableHours = 0;
  let internalHours = 0;
  let billableDemandsCount = 0;

  (core.entries || []).forEach(e => {
    if (!e.date || !e.date.startsWith(month)) return;
    totalHours += e.hours;
    if (e.billable) {
      billableHours += e.hours;
      billableDemandsCount += 1;
    } else {
      internalHours += e.hours;
    }
    const cur = periodHoursByClient.get(e.clientId) || { total: 0, billable: 0, internal: 0 };
    cur.total += e.hours;
    if (e.billable) cur.billable += e.hours;
    else cur.internal += e.hours;
    periodHoursByClient.set(e.clientId, cur);
  });

  let competenceFixedCents = 0;
  let competenceVariableCents = 0;
  let competenceExtraCents = 0;
  const clientRanking = [];

  (core.clients || []).forEach(c => {
    const hrs = periodHoursByClient.get(c.id) || { total: 0, billable: 0, internal: 0 };
    const fixedCents = (c.contractType === 'fixed' || c.contractType === 'hybrid') ? toCents(c.fixedFee) : 0;
    const varCents = (c.contractType === 'hourly' || c.contractType === 'hybrid') ? toCents(hrs.billable * c.hourlyRate) : 0;

    let extraCents = 0;
    (core.extraRevenues || []).forEach(rev => {
      if (rev.clientId !== c.id || !isRevenueActiveInMonth(rev, month)) return;
      const amtCents = toCents(rev.amount);
      const isDup = fixedCents > 0 && rev.recurrence === 'monthly' && Math.abs(amtCents - fixedCents) === 0;
      if (!isDup) extraCents += amtCents;
    });

    if (!c.isActive && hrs.total <= 0 && extraCents <= 0) return;

    const totalCents = fixedCents + varCents + extraCents;
    competenceFixedCents += fixedCents;
    competenceVariableCents += varCents;
    competenceExtraCents += extraCents;

    const histMap = histByClientMonth.get(c.id);
    const histMonths = histMap ? histMap.size : 0;
    const histSum = histMap ? Array.from(histMap.values()).reduce((a, b) => a + b, 0) : 0;
    const histAvg = histMonths > 0 ? round2(histSum / histMonths) : 0;

    let effectiveRate = null;
    let effectiveRateNote = null;
    if (hrs.total > 0) {
      effectiveRate = round2(fromCents(totalCents) / hrs.total);
    } else if (totalCents > 0) {
      effectiveRate = null;
      effectiveRateNote = 'Horas = 0 no período (retorno máximo / receita sem esforço operacional lançado neste mês).';
    } else {
      effectiveRate = null;
      effectiveRateNote = 'Sem horas e sem faturamento no período.';
    }

    clientRanking.push({
      clientId: c.id,
      clientName: c.name,
      contractType: c.contractType,
      isActiveLocal: c.isActive,
      hours: {
        total: round2(hrs.total),
        billable: round2(hrs.billable),
        internal: round2(hrs.internal),
        historicalMonthlyAvg: histAvg,
        unit: 'hours'
      },
      competenceBilling: {
        fixedFee: fromCents(fixedCents),
        variableJobs: fromCents(varCents),
        extraRevenue: fromCents(extraCents),
        total: fromCents(totalCents),
        totalCents
      },
      effectiveHourlyRate: effectiveRate,
      effectiveRateNote
    });
  });

  clientRanking.sort((a, b) => {
    if (sortBy === 'billing') return b.competenceBilling.totalCents - a.competenceBilling.totalCents;
    if (sortBy === 'effectiveRate') return (b.effectiveHourlyRate ?? -1) - (a.effectiveHourlyRate ?? -1);
    return b.hours.total - a.hours.total;
  });

  const competenceTotalCents = competenceFixedCents + competenceVariableCents + competenceExtraCents;

  // Visão Financeira (Caixa/Vencimento Asaas + Fora do Asaas) para explicar diferença lado a lado!
  const finBuilt = buildUnifiedCharges({
    args: { month, dateBasis: 'due_date', includeOffAsaas: true, includeProjectedSubscriptions: true },
    core,
    asaas
  });
  const financialTotalCents = finBuilt.summary.totalAmountCents;

  // Custos do mês para margem (trata margem como indisponível se faltar base de custo)
  const manualExpCents = (core.expenses || [])
    .filter(e => isExpenseActiveInMonth(e, month))
    .reduce((s, e) => s + toCents(e.amount), 0);
  const freelaMap = new Map((core.freelancers || []).map(f => [f.id, f]));
  const freelaExpCents = (core.freelancerTasks || [])
    .filter(t => t.refDate && t.refDate.startsWith(month))
    .reduce((s, t) => {
      const fr = freelaMap.get(t.freelancerId);
      const val = t.paymentValue !== null ? t.paymentValue : (t.hours * (fr?.hourlyRate || 0));
      return s + toCents(val);
    }, 0);
  const totalCostCents = manualExpCents + freelaExpCents;
  const hasCostBase = totalCostCents > 0;

  return {
    metric: 'dashboard_and_reconciliation',
    month,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || (asaas.configured ? 'synced' : 'asaas_not_configured'),
    lastSyncedAt: asaas.syncedAt || null,
    formulas: {
      dashboardCompetence: 'Fee Fixo (cadastro local de clientes ativos) + Jobs faturáveis lançados no Timesheet do mês + Receitas Extras vigentes (sem duplicar fee fixo).',
      financialByDueDate: 'Cobranças Asaas com vencimento no mês + Projeções de assinaturas ativas sem cobrança emitida + Receitas Extras + Contratos fixos fora do Asaas.'
    },
    reconciliation: {
      dashboardCompetenceTotal: fromCents(competenceTotalCents),
      dashboardCompetenceTotalCents: competenceTotalCents,
      dashboardBreakdown: {
        fixedFees: fromCents(competenceFixedCents),
        variableJobs: fromCents(competenceVariableCents),
        extraRevenues: fromCents(competenceExtraCents)
      },
      financialCashflowTotal: fromCents(financialTotalCents),
      financialCashflowTotalCents: financialTotalCents,
      financialBreakdown: finBuilt.summary.bySource,
      differenceAmount: fromCents(financialTotalCents - competenceTotalCents),
      differenceAmountCents: financialTotalCents - competenceTotalCents,
      explanation: financialTotalCents === competenceTotalCents
        ? 'As visões de competência e financeiro coincidem neste mês.'
        : 'A diferença ocorre porque o Financeiro considera cobranças reais emitidas no Asaas por data de vencimento (incluindo jobs avulsos de meses anteriores vencendo neste mês e valores exatos de assinaturas Asaas), enquanto a competência do Dashboard soma Fee Fixo local + horas faturáveis executadas neste mês + receitas extras.'
    },
    timesheetIndicators: {
      totalHours: round2(totalHours),
      billableHours: round2(billableHours),
      internalHours: round2(internalHours),
      billableDemandsCount,
      activeClientsInDashboard: clientRanking.length,
      unit: 'hours'
    },
    costAndMargin: {
      hasCostBase,
      totalCosts: fromCents(totalCostCents),
      totalCostsCents: totalCostCents,
      netProfitOnFinancial: hasCostBase ? fromCents(financialTotalCents - totalCostCents) : null,
      profitMarginPct: hasCostBase && financialTotalCents > 0
        ? round2(((financialTotalCents - totalCostCents) / financialTotalCents) * 100)
        : null,
      marginNote: hasCostBase ? null : 'Margem indisponível: nenhum custo/despesa ou pagamento de prestador registrado para este mês.'
    },
    clientRanking
  };
}

/**
 * 3. PLANYWAY CSV — Etapa 1 (Análise sem gravar, 100% compatível com MCP remoto)
 */
function parseCsvLine(line, delimiter = ',') {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function parsePlanywayDurationToHours(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return null;
  if (s.includes(':')) {
    const parts = s.split(':').map(Number);
    if (parts.some(isNaN)) return null;
    if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) / 3600;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) / 60;
  }
  const num = Number(s.replace(',', '.'));
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function normalizeDateToIso(rawDate) {
  const s = String(rawDate || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slash) return `${slash[3]}-${slash[2].padStart(2, '0')}-${slash[1].padStart(2, '0')}`;
  return '';
}

export function analyzePlanywayCsvService(args, { core, boardMap = {}, requestId }) {
  let csvText = String(args.csvContent || '');
  if (!csvText && args.csvBase64) {
    csvText = Buffer.from(String(args.csvBase64), 'base64').toString('utf8');
  }
  csvText = csvText.replace(/^\uFEFF/, '').trim();
  if (!csvText) {
    throw new McpDomainError('INVALID_ARGUMENT', 'Informe "csvContent" (texto CSV) ou "csvBase64".', { statusCode: 400, requestId });
  }
  if (csvText.length > 2 * 1024 * 1024) {
    throw new McpDomainError('PAYLOAD_TOO_LARGE', 'CSV excede o limite de 2MB.', { statusCode: 413, requestId });
  }

  const lines = csvText.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) {
    throw new McpDomainError('INVALID_CSV', 'O CSV precisa conter cabeçalho e ao menos uma linha de dados.', { statusCode: 400, requestId });
  }

  const headerLine = lines[0];
  const delimiter = (headerLine.split(';').length > headerLine.split(',').length) ? ';' : ',';
  const headers = parseCsvLine(headerLine, delimiter).map(h => normalizeText(h));

  const findCol = (candidates) => headers.findIndex(h => candidates.some(c => h === c || h.includes(c)));
  const boardIdx = findCol(['board', 'quadro']);
  const cardIdx = findCol(['card', 'cartao', 'task', 'demanda', 'description', 'titulo']);
  const hoursIdx = findCol(['trackedtimehours', 'duration', 'duracao', 'hours', 'horas', 'tempo']);
  const dateIdx = findCol(['date', 'data', 'start', 'inicio', 'created']);
  const memberIdx = findCol(['member', 'membro', 'user', 'usuario', 'requester']);

  if (boardIdx === -1 || hoursIdx === -1) {
    throw new McpDomainError(
      'INVALID_CSV_HEADERS',
      'Cabeçalhos obrigatórios ausentes: o CSV do Planyway precisa conter colunas de Quadro/Board e Duração/Horas.',
      { statusCode: 400, requestId, details: { detectedHeaders: headers } }
    );
  }

  // Índice de registros já existentes no banco para deduplicação determinística
  const existingKeys = new Set();
  (core.entries || []).forEach(e => {
    const key = `${e.clientId}|${e.date}|${normalizeText(e.description)}|${Math.round(e.hours * 100)}`;
    existingKeys.add(key);
  });

  const clientById = new Map((core.clients || []).map(c => [c.id, c]));
  const overrides = (args.boardMappings && typeof args.boardMappings === 'object') ? args.boardMappings : {};
  const mergedBoardMap = { ...boardMap, ...overrides };

  const validRows = [];
  const duplicateRows = [];
  const invalidRows = [];
  const unmappedBoardsSet = new Set();
  const seenInBatch = new Set();

  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i], delimiter);
    const board = (cols[boardIdx] || '').trim();
    const rawCard = cardIdx >= 0 ? (cols[cardIdx] || '').trim() : '';
    const description = (!rawCard || normalizeText(rawCard) === 'sem cartao') ? `Atividades — ${board}` : rawCard;
    const hoursExact = parsePlanywayDurationToHours(cols[hoursIdx]);
    const dateIso = dateIdx >= 0 ? normalizeDateToIso(cols[dateIdx]) : getTodayIsoBrt();
    const requester = memberIdx >= 0 ? (cols[memberIdx] || 'Planyway').trim() : 'Planyway';

    if (!board || hoursExact === null || hoursExact <= 0 || !dateIso) {
      invalidRows.push({
        lineNumber: i + 1,
        board: board || null,
        description: description || null,
        rawDuration: cols[hoursIdx] || null,
        rawDate: dateIdx >= 0 ? (cols[dateIdx] || null) : null,
        reason: !board ? 'Quadro vazio' : (hoursExact === null || hoursExact <= 0 ? 'Duração inválida ou zero' : 'Data inválida')
      });
      continue;
    }

    const mappedTarget = mergedBoardMap[board] || mergedBoardMap[normalizeText(board)] || null;
    if (mappedTarget === '__ignore__') {
      continue;
    }

    const resolvedClient = mappedTarget && clientById.has(mappedTarget) ? clientById.get(mappedTarget) : null;
    if (!resolvedClient) {
      unmappedBoardsSet.add(board);
      invalidRows.push({
        lineNumber: i + 1,
        board,
        description,
        rawDuration: cols[hoursIdx] || null,
        rawDate: dateIdx >= 0 ? (cols[dateIdx] || null) : null,
        reason: `Quadro "${board}" sem cliente mapeado.`
      });
      continue;
    }

    const dedupKey = `${resolvedClient?.id || `board:${normalizeText(board)}`}|${dateIso}|${normalizeText(description)}|${Math.round(hoursExact * 100)}`;
    const rowObj = {
      lineNumber: i + 1,
      board,
      clientId: resolvedClient?.id || null,
      clientName: resolvedClient?.name || null,
      date: dateIso,
      description,
      requester,
      hours: Number(hoursExact.toFixed(6)),
      unit: 'hours',
      billable: false
    };

    if (existingKeys.has(dedupKey) || seenInBatch.has(dedupKey)) {
      duplicateRows.push({
        ...rowObj,
        duplicateSource: existingKeys.has(dedupKey) ? 'already_in_database' : 'duplicate_in_csv'
      });
    } else {
      seenInBatch.add(dedupKey);
      validRows.push(rowObj);
    }
  }

  const totalValidHours = validRows.reduce((s, r) => s + r.hours, 0);
  const allowPartial = Boolean(args.allowPartial);
  const mappingsHash = hashCanonicalPayload(mergedBoardMap);
  const fileHash = hashCanonicalPayload({ fileName: args.fileName || 'planyway.csv', csvText });
  const batchHash = hashCanonicalPayload({ fileHash, mappingsHash, rows: validRows });
  const previewVersion = `pv_${batchHash.slice(0, 12)}`;

  const blockedReasons = [];
  if (unmappedBoardsSet.size > 0) {
    blockedReasons.push(`${unmappedBoardsSet.size} quadro(s) sem cliente associado: ${Array.from(unmappedBoardsSet).join(', ')}.`);
  }
  if (invalidRows.length > 0 && !allowPartial) {
    blockedReasons.push(`${invalidRows.length} linha(s) inválida(s) bloqueiam a importação integral. Corrija o CSV ou habilite allowPartial=true com seleção explícita das linhas válidas.`);
  }
  if (validRows.length === 0) {
    blockedReasons.push('Nenhuma linha válida nova para importar (todas são duplicadas ou inválidas).');
  }

  const readyToConfirm =
    validRows.length > 0 &&
    ((unmappedBoardsSet.size === 0 && invalidRows.length === 0) || allowPartial);

  return {
    metric: 'planyway_csv_analysis',
    dryRun: true,
    asOf: getNowIsoBrt(),
    requestId,
    fileName: args.fileName || 'planyway.csv',
    fileHash,
    mappingsHash,
    batchHash,
    previewVersion,
    partialImportPolicy: {
      allowPartial,
      mode: allowPartial ? 'partial_explicit_selection' : 'strict_all_or_nothing',
      rule: allowPartial
        ? 'Importação parcial autorizada: na confirmação, informe approvedValidLineNumbers (ou approvePartial=true) e o mesmo mappingsHash.'
        : 'Política padrão estrita: linhas inválidas ou quadros não mapeados bloqueiam a confirmação até correção ou allowPartial=true.'
    },
    resolvedBoardMappings: mergedBoardMap,
    summary: {
      totalDataLines: lines.length - 1,
      validRowsCount: validRows.length,
      willImportCount: validRows.length,
      duplicateRowsCount: duplicateRows.length,
      willIgnoreDuplicateCount: duplicateRows.length,
      invalidRowsCount: invalidRows.length,
      blockedInvalidCount: invalidRows.length,
      unmappedBoardsCount: unmappedBoardsSet.size,
      totalValidHours: Number(totalValidHours.toFixed(4)),
      unit: 'hours'
    },
    unmappedBoards: Array.from(unmappedBoardsSet),
    readyToConfirm,
    blockedReasons,
    validLineNumbers: validRows.map(r => r.lineNumber),
    validRowsPreview: validRows.slice(0, 50),
    duplicateRows: duplicateRows.slice(0, 50),
    invalidRows: invalidRows.slice(0, 50),
    _allValidRows: validRows
  };
}

/**
 * 4. RELATÓRIOS / FATURAS — Prévia completa do Demonstrativo (ZERO efeitos externos!)
 */
export function previewInvoiceStatementService(args, { core, asaas, settingsMap, requestId }) {
  const clientId = String(args.clientId || '').trim();
  const clientName = normalizeText(args.clientName || '');
  const month = String(args.month || getCurrentMonthKey()).slice(0, 7);
  if (!clientId && !clientName) {
    throw new McpDomainError('INVALID_ARGUMENT', 'Informe "clientId" ou "clientName" para preparar a prévia do demonstrativo.', { statusCode: 400, requestId });
  }

  let client = clientId ? (core.clients || []).find(c => c.id === clientId) : null;
  if (!client && clientName) {
    const matches = (core.clients || []).filter(c => normalizeText(c.name).includes(clientName));
    if (matches.length > 1) {
      throw new McpDomainError('AMBIGUOUS_CLIENT', `Mais de um cliente corresponde a "${args.clientName}". Informe "clientId".`, { statusCode: 409, requestId, details: { candidates: matches.map(m => ({ id: m.id, name: m.name })) } });
    }
    client = matches[0] || null;
  }
  if (!client) {
    throw new McpDomainError('NOT_FOUND', `Cliente "${clientId || args.clientName}" não encontrado no cadastro local.`, { statusCode: 404, requestId });
  }

  const dueDate = args.dueDate ? String(args.dueDate).slice(0, 10) : `${getCurrentMonthKey()}-10`;
  const entries = (core.entries || []).filter(e => e.clientId === client.id && e.date && e.date.startsWith(month));
  const billableEntries = entries.filter(e => e.billable);
  const internalEntries = entries.filter(e => !e.billable);

  const billableHours = billableEntries.reduce((s, e) => s + e.hours, 0);
  const internalHours = internalEntries.reduce((s, e) => s + e.hours, 0);
  const fixedFeeCents = (client.contractType === 'fixed' || client.contractType === 'hybrid') ? toCents(client.fixedFee) : 0;
  const variableJobsCents = (client.contractType === 'hourly' || client.contractType === 'hybrid') ? toCents(billableHours * client.hourlyRate) : 0;

  const extraItems = (core.extraRevenues || [])
    .filter(r => r.clientId === client.id && isRevenueActiveInMonth(r, month))
    .map(r => ({
      id: r.id,
      description: r.description,
      category: r.category,
      amount: round2(r.amount),
      amountCents: toCents(r.amount)
    }));
  const extraTotalCents = extraItems.reduce((s, i) => s + i.amountCents, 0);

  // Valor que entra na cobrança avulsa de Jobs do demonstrativo vs Total consolidado
  const jobsStatementCents = args.includeFixedFeeInCharge ? (fixedFeeCents + variableJobsCents) : variableJobsCents;
  const providerIssRate = Number(String(settingsMap?.raffa_provider_iss_rate || settingsMap?.raffa_asaas_iss_rate || '2').replace(',', '.')) || 2;
  const retainIss = Boolean(client.retainIss);
  const effectiveIssRate = retainIss && client.issRate ? Number(client.issRate) : providerIssRate;
  const autoNfeEnabled = String(settingsMap?.raffa_asaas_auto_nfe ?? 'true') !== 'false';
  const nationalPortal = String(settingsMap?.raffa_asaas_national_portal ?? 'true') !== 'false';

  const identityIdx = buildClientIdentityIndex(core.clients || [], asaas.customersMap || {});
  const resolved = identityIdx.resolveFromLocal(client.id);
  const [yr, mo] = month.split('-');
  const chargeDescription = `PRESTAÇÃO DE SERVIÇOS DE MARKETING - JOBS AVULSOS - ${mo}/${yr}`;

  return {
    metric: 'invoice_statement_preview',
    dryRun: true,
    externalEffectsExecuted: false,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    client: {
      clientId: client.id,
      name: client.name,
      cpfCnpj: client.cnpj || null,
      email: client.email || null,
      asaasCustomerId: resolved.asaasCustomerId,
      linkProvenance: resolved.linkProvenance
    },
    competenceMonth: month,
    dueDate,
    activities: {
      totalEntries: entries.length,
      billableEntriesCount: billableEntries.length,
      internalEntriesCount: internalEntries.length,
      billableHours: Number(billableHours.toFixed(4)),
      internalHours: Number(internalHours.toFixed(4)),
      unit: 'hours',
      billableItems: billableEntries.map(e => ({
        entryId: e.id,
        date: e.date,
        description: e.description,
        category: e.type,
        hours: Number(e.hours.toFixed(4)),
        value: round2(e.hours * client.hourlyRate)
      }))
    },
    financialComposition: {
      fixedFeeMonthly: fromCents(fixedFeeCents),
      variableJobsAmount: fromCents(variableJobsCents),
      extraRevenuesAmount: fromCents(extraTotalCents),
      extraRevenues: extraItems,
      totalCompetenceValue: fromCents(fixedFeeCents + variableJobsCents + extraTotalCents),
      asaasChargeAmount: fromCents(jobsStatementCents),
      asaasChargeAmountCents: jobsStatementCents
    },
    predictedExternalEffects: {
      asaasBilling: {
        willCreatePayment: jobsStatementCents > 0,
        environment: asaas.env || 'production',
        billingType: 'BOLETO',
        pixQrCodeIncluded: true,
        dueDate,
        description: chargeDescription,
        amount: fromCents(jobsStatementCents),
        amountCents: jobsStatementCents
      },
      nfseScheduling: {
        willScheduleNfse: autoNfeEnabled && jobsStatementCents > 0,
        portalNacional: nationalPortal,
        retainIssByTomador: retainIss,
        effectiveIssRatePct: effectiveIssRate,
        issEnquadramento: retainIss ? 'Retido pelo Tomador (cliente)' : 'Recolhido pelo Prestador'
      },
      emailDelivery: {
        recipientEmail: client.email || null,
        additionalEmail: client.additionalEmail || null,
        subject: `Demonstrativo de Serviços Técnicos - ${client.name} (${mo}/${yr})`
      }
    }
  };
}

/**
 * 5. FINANCEIRO — DRE detalhado com drill-down até registros + Assinaturas & MRR
 */
export function getDreBreakdownService(args, { core, asaas, requestId }) {
  const built = buildUnifiedCharges({
    args: {
      month: args.month,
      startDate: args.startDate,
      endDate: args.endDate,
      dateBasis: args.dateBasis || 'due_date',
      includeOffAsaas: args.includeExtraRevenues !== false,
      includeProjectedSubscriptions: true
    },
    core,
    asaas
  });

  const includeFreelancers = args.includeFreelancers !== false;
  const manualExpenses = [];
  let datedExpensesCents = 0;
  let proratedMonthlyExpensesCents = 0;
  let fullMonthlyReferenceCents = 0;
  let hasSubMonthRange = false;

  built.period.months.forEach(ym => {
    const [y, m] = ym.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    const isFullMonthForYm = built.period.startDate <= `${ym}-01` && built.period.endDate >= `${ym}-${String(daysInMonth).padStart(2, '0')}`;
    if (!isFullMonthForYm) hasSubMonthRange = true;

    (core.expenses || []).forEach(e => {
      if (!isExpenseActiveInMonth(e, ym)) return;
      const fullCents = toCents(e.amount);
      if (fullCents <= 0) return;

      const exactDate = e.dueDate || e.expenseDate || e.date || null;
      if (exactDate && /^\d{4}-\d{2}-\d{2}$/.test(String(exactDate))) {
        // Despesa pontual com data exata: entra SOMENTE se a data estiver dentro do intervalo!
        const iso = String(exactDate).slice(0, 10);
        if (iso < built.period.startDate || iso > built.period.endDate) return;
        datedExpensesCents += fullCents;
        manualExpenses.push({
          id: e.id,
          month: ym,
          expenseDate: iso,
          description: e.description,
          category: e.category,
          recurrence: e.recurrence || 'once',
          startMonth: e.startMonth || iso.slice(0, 7),
          endMonth: e.endMonth || null,
          monthsCount: e.monthsCount ? Number(e.monthsCount) : null,
          allocationBasis: 'exact_date',
          isAdditive: true,
          fullMonthlyAmount: fromCents(fullCents),
          fullMonthlyAmountCents: fullCents,
          amount: fromCents(fullCents),
          amountCents: fullCents,
          daysInInterval: 1,
          daysInMonth
        });
      } else {
        // Despesa de competência mensal (sem dia exato): rateio diário determinístico em centavos!
        const alloc = allocateMonthlyCentsForInterval(fullCents, ym, built.period.startDate, built.period.endDate);
        proratedMonthlyExpensesCents += alloc.allocatedCents;
        fullMonthlyReferenceCents += fullCents;
        manualExpenses.push({
          id: e.id,
          month: ym,
          expenseDate: null,
          description: e.description,
          category: e.category,
          recurrence: e.recurrence || 'monthly',
          startMonth: e.startMonth || null,
          endMonth: e.endMonth || null,
          monthsCount: e.monthsCount ? Number(e.monthsCount) : null,
          allocationBasis: alloc.isFullMonth ? 'full_month_competence' : 'prorated_by_days',
          isAdditive: true,
          fullMonthlyAmount: fromCents(fullCents),
          fullMonthlyAmountCents: fullCents,
          amount: fromCents(alloc.allocatedCents),
          amountCents: alloc.allocatedCents,
          daysInInterval: alloc.daysInInterval,
          daysInMonth: alloc.daysInMonth
        });
      }
    });
  });

  const freelaMap = new Map((core.freelancers || []).map(f => [f.id, f]));
  const freelancerCosts = includeFreelancers
    ? (core.freelancerTasks || [])
        .filter(t => t.refDate && t.refDate >= built.period.startDate && t.refDate <= built.period.endDate)
        .map(t => {
          const fr = freelaMap.get(t.freelancerId);
          const amt = t.paymentValue !== null ? t.paymentValue : (t.hours * (fr?.hourlyRate || 0));
          return {
            taskId: t.id,
            freelancerId: t.freelancerId,
            freelancerName: fr?.name || 'Prestador',
            title: t.title,
            category: t.category,
            date: t.refDate,
            allocationBasis: 'exact_date',
            isAdditive: true,
            hours: Number(t.hours.toFixed(4)),
            status: t.status,
            amount: round2(amt),
            amountCents: toCents(amt)
          };
        })
        .filter(x => x.amountCents > 0)
    : [];

  const manualExpCents = datedExpensesCents + proratedMonthlyExpensesCents;
  const freelaExpCents = freelancerCosts.reduce((s, e) => s + e.amountCents, 0);
  const totalExpCents = manualExpCents + freelaExpCents;
  const grossCents = built.summary.totalAmountCents;
  const netCents = grossCents - totalExpCents;

  return {
    metric: 'financial_dre_breakdown',
    period: built.period,
    dateBasis: built.dateBasis,
    isSubMonthInterval: hasSubMonthRange,
    expenseAllocationPolicy: {
      datedExpenses: 'Despesas pontuais com data exata e pagamentos de freelancers entram exclusivamente nos intervalos que contêm sua data.',
      monthlyCompetenceExpenses: 'Despesas sem dia fixo (competência mensal/recorrentes) são rateadas proporcionalmente aos dias do intervalo com distribuição cumulativa exata em centavos, garantindo que subperíodos (ex: 1–5 + 6–25 + 26–31) somem exatamente o total mensal.'
    },
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || (asaas.configured ? 'synced' : 'asaas_not_configured'),
    lastSyncedAt: asaas.syncedAt || null,
    dre: {
      grossRevenue: fromCents(grossCents),
      grossRevenueCents: grossCents,
      revenueLines: built.summary.bySource,
      datedExpenses: fromCents(datedExpensesCents),
      datedExpensesCents,
      proratedMonthlyExpenses: fromCents(proratedMonthlyExpensesCents),
      proratedMonthlyExpensesCents,
      manualExpenses: fromCents(manualExpCents),
      manualExpensesCents: manualExpCents,
      freelancerCosts: fromCents(freelaExpCents),
      freelancerCostsCents: freelaExpCents,
      totalExpenses: fromCents(totalExpCents),
      totalExpensesCents: totalExpCents,
      netProfit: fromCents(netCents),
      netProfitCents: netCents,
      profitMarginPct: grossCents > 0 ? round2((netCents / grossCents) * 100) : null
    },
    nonAdditiveMonthlyReference: {
      isAdditive: false,
      fullMonthlyCompetenceExpenses: fromCents(fullMonthlyReferenceCents),
      fullMonthlyCompetenceExpensesCents: fullMonthlyReferenceCents,
      note: 'Referência integral das despesas de competência mensal nos meses tocados pelo intervalo. NÃO somar este campo entre subperíodos do mesmo mês.'
    },
    drillDown: args.includeRecords !== false ? {
      revenueRecordsCount: built.filtered.length,
      revenueRecords: built.filtered.slice(0, 100).map(r => ({
        chargeId: r.chargeId,
        clientName: r.clientName,
        source: r.source,
        dueDate: r.dueDate,
        normalizedStatus: r.normalizedStatus,
        amount: r.faceValue,
        amountCents: r.faceValueCents
      })),
      manualExpenseRecords: manualExpenses,
      freelancerCostRecords: freelancerCosts
    } : undefined
  };
}

export function listSubscriptionsService(args, { core, asaas, requestId }) {
  const evaluationDate = args.asOfDate ? String(args.asOfDate).slice(0, 10) : getTodayIsoBrt();
  const windowDays = parseOptionalInt(args.windowDays, 30, { min: 1, max: 365 });
  const onlyExpiring = Boolean(args.onlyExpiring);
  const cancelledSet = new Set(core.cancelledSubs || []);
  const excludedSet = new Set(core.excludedSubs || []);

  const cycleMonthlyMultiplier = {
    WEEKLY: 4.33,
    BIWEEKLY: 2.16,
    MONTHLY: 1,
    BIMONTHLY: 0.5,
    QUARTERLY: 1 / 3,
    SEMIANNUALLY: 1 / 6,
    YEARLY: 1 / 12
  };

  const activeOnly = (asaas.subscriptions || []).filter(s => String(s.status || '').toUpperCase() === 'ACTIVE');
  let activeMrrCents = 0;
  let activeMrrAtRiskCents = 0;
  let expiredUnrenewedMonthlyCents = 0;

  const enriched = (asaas.subscriptions || []).map(sub => {
    const originalStatus = String(sub.status || 'ACTIVE').toUpperCase();
    const isCancelled = cancelledSet.has(sub.id) || originalStatus === 'INACTIVE' || originalStatus === 'CANCELLED';
    const isExcluded = isCancelled || excludedSet.has(sub.id);
    const mult = cycleMonthlyMultiplier[String(sub.cycle || 'MONTHLY').toUpperCase()] || 1;
    const monthlyEquivCents = Math.round(toCents(sub.value) * mult);

    const endRef = sub.endDate || sub.computedEndDate || (originalStatus === 'EXPIRED' ? sub.nextDueDate : null);
    const daysUntilEnd = endRef ? diffDaysIso(endRef, evaluationDate) : null;

    // Vínculo explícito com assinatura substituta mais nova para o mesmo cliente
    const replacementSub = endRef
      ? activeOnly.find(other =>
          other.id !== sub.id &&
          other.customer === sub.customer &&
          ((other.nextDueDate && other.nextDueDate > endRef) || (other.dateCreated && sub.dateCreated && other.dateCreated > sub.dateCreated))
        )
      : null;
    const alreadyRenewed = Boolean(replacementSub);

    // Classificação derivada estrita (separa MRR ativo em risco de expiradas/canceladas/substituídas!)
    let derivedClassification = 'active_healthy';
    let classificationReason = 'Assinatura ativa fora da janela de renovação.';
    let mrrActiveContributionCents = 0;
    let activeMrrAtRiskContributionCents = 0;
    let expiredUnrenewedContributionCents = 0;

    if (isCancelled) {
      derivedClassification = 'cancelled';
      classificationReason = 'Assinatura marcada como cancelada/inativa.';
    } else if (alreadyRenewed) {
      derivedClassification = 'already_renewed';
      classificationReason = `Substituída pela assinatura ativa ${replacementSub.id}.`;
    } else if (originalStatus === 'EXPIRED') {
      derivedClassification = 'expired_unrenewed';
      classificationReason = 'Assinatura expirada no provedor sem nova assinatura ativa substituta (NÃO entra no MRR ativo em risco).';
      if (daysUntilEnd !== null && daysUntilEnd >= -60 && daysUntilEnd <= windowDays) {
        expiredUnrenewedContributionCents = monthlyEquivCents;
        expiredUnrenewedMonthlyCents += monthlyEquivCents;
      }
    } else if (originalStatus === 'ACTIVE') {
      if (!isExcluded) {
        mrrActiveContributionCents = monthlyEquivCents;
        activeMrrCents += monthlyEquivCents;
      }
      if (daysUntilEnd !== null && daysUntilEnd >= 0 && daysUntilEnd <= windowDays) {
        derivedClassification = 'active_renewing_soon';
        classificationReason = `Assinatura ativa com término em ${daysUntilEnd} dia(s) (dentro da janela de ${windowDays}d).`;
        if (!isExcluded) {
          activeMrrAtRiskContributionCents = monthlyEquivCents;
          activeMrrAtRiskCents += monthlyEquivCents;
        }
      } else if (daysUntilEnd !== null && daysUntilEnd < 0) {
        derivedClassification = 'active_past_end_date';
        classificationReason = `Assinatura ainda marcada ACTIVE no provedor com data final há ${Math.abs(daysUntilEnd)} dia(s).`;
        if (!isExcluded) {
          activeMrrAtRiskContributionCents = monthlyEquivCents;
          activeMrrAtRiskCents += monthlyEquivCents;
        }
      }
    }

    const isExpiringInWindow = ['active_renewing_soon', 'active_past_end_date'].includes(derivedClassification);

    return {
      subscriptionId: sub.id,
      asaasCustomerId: sub.customer,
      clientName: sub.customerName || 'Cliente Asaas',
      originalStatus,
      status: originalStatus, // retrocompatível
      derivedClassification,
      classificationReason,
      renewedBySubscriptionId: replacementSub?.id || null,
      isCancelled,
      isExcludedFromProjection: isExcluded,
      alreadyRenewed,
      cycle: sub.cycle || 'MONTHLY',
      value: round2(sub.value),
      valueCents: toCents(sub.value),
      mrrContribution: fromCents(mrrActiveContributionCents),
      mrrContributionCents: mrrActiveContributionCents,
      activeMrrAtRiskContribution: fromCents(activeMrrAtRiskContributionCents),
      activeMrrAtRiskContributionCents,
      expiredUnrenewedContribution: fromCents(expiredUnrenewedContributionCents),
      expiredUnrenewedContributionCents,
      nextDueDate: sub.nextDueDate || null,
      endDate: endRef || null,
      daysUntilEnd,
      isExpiringInWindow,
      description: sub.description || 'Assinatura Mensal'
    };
  });

  const filtered = onlyExpiring
    ? enriched.filter(s => ['active_renewing_soon', 'active_past_end_date', 'expired_unrenewed'].includes(s.derivedClassification))
    : enriched;
  filtered.sort((a, b) => (a.daysUntilEnd ?? 9999) - (b.daysUntilEnd ?? 9999));

  const countsByClassification = {
    active_healthy: enriched.filter(s => s.derivedClassification === 'active_healthy').length,
    active_renewing_soon: enriched.filter(s => s.derivedClassification === 'active_renewing_soon').length,
    active_past_end_date: enriched.filter(s => s.derivedClassification === 'active_past_end_date').length,
    expired_unrenewed: enriched.filter(s => s.derivedClassification === 'expired_unrenewed').length,
    already_renewed: enriched.filter(s => s.derivedClassification === 'already_renewed').length,
    cancelled: enriched.filter(s => s.derivedClassification === 'cancelled').length
  };

  return {
    metric: 'subscriptions_and_mrr',
    evaluationDate,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || (asaas.configured ? 'synced' : 'asaas_not_configured'),
    lastSyncedAt: asaas.syncedAt || null,
    mrrDefinition: {
      activeMrr: 'Soma mensalizada apenas de assinaturas ACTIVE não canceladas e não excluídas.',
      activeMrrAtRisk: 'Subconjunto do activeMrr com término dentro da janela (active_renewing_soon ou active_past_end_date). Expiradas, canceladas ou já renovadas NUNCA entram aqui.',
      expiredUnrenewedMonthlyValue: 'Subtotal separado de assinaturas com status EXPIRED sem substituta ativa.'
    },
    summary: {
      activeSubscriptionsCount: countsByClassification.active_healthy + countsByClassification.active_renewing_soon + countsByClassification.active_past_end_date,
      totalMrr: fromCents(activeMrrCents),
      totalMrrCents: activeMrrCents,
      windowDays,
      activeRenewingInWindowCount: countsByClassification.active_renewing_soon + countsByClassification.active_past_end_date,
      activeMrrAtRisk: fromCents(activeMrrAtRiskCents),
      activeMrrAtRiskCents,
      expiredUnrenewedCount: countsByClassification.expired_unrenewed,
      expiredUnrenewedMonthlyValue: fromCents(expiredUnrenewedMonthlyCents),
      expiredUnrenewedMonthlyValueCents: expiredUnrenewedMonthlyCents,
      // Aliases retrocompatíveis (agora usando estritamente MRR ativo em risco!)
      expiringInWindowCount: countsByClassification.active_renewing_soon + countsByClassification.active_past_end_date,
      expiringInWindowMrr: fromCents(activeMrrAtRiskCents),
      expiringInWindowMrrCents: activeMrrAtRiskCents,
      countsByClassification
    },
    subscriptions: filtered
  };
}

/**
 * 6. PRESTADORES (FREELANCERS) — Demandas, status de pagamento e prévia de fechamento
 */
export function listFreelancersAndTasksService(args, { core, requestId }) {
  const freelaMap = new Map((core.freelancers || []).map(f => [f.id, f]));
  const clientMap = new Map((core.clients || []).map(c => [c.id, c]));

  const freelancerId = String(args.freelancerId || '').trim();
  const freelancerSearch = normalizeText(args.freelancerName || '');
  const statusFilter = String(args.status || 'all').toLowerCase(); // 'all' | 'pending' | 'in_progress' | 'delivered' | 'paid' | 'awaiting_payment'
  const month = args.month ? String(args.month).slice(0, 7) : null;

  let tasks = (core.freelancerTasks || []).map(t => {
    const fr = freelaMap.get(t.freelancerId);
    const cl = clientMap.get(t.clientId);
    const rate = fr?.hourlyRate || 0;
    const computedAmount = t.paymentValue !== null ? t.paymentValue : (t.hours * rate);
    const isPaid = t.status === 'paid' || Boolean(t.paymentDate);
    const isDelivered = t.status === 'delivered' || t.status === 'completed' || Boolean(t.actualDeliveryDate);
    return {
      taskId: t.id,
      freelancerId: t.freelancerId,
      freelancerName: fr?.name || 'Prestador',
      freelancerSpecialty: fr?.specialty || null,
      clientId: t.clientId || null,
      clientName: cl?.name || null,
      title: t.title,
      category: t.category,
      requestDate: t.requestDate || null,
      expectedDueDate: t.expectedDueDate || null,
      actualDeliveryDate: t.actualDeliveryDate || null,
      hours: Number(t.hours.toFixed(4)),
      unit: 'hours',
      hourlyRate: round2(rate),
      amount: round2(computedAmount),
      amountCents: toCents(computedAmount),
      status: t.status,
      isDelivered,
      isPaid,
      paymentDate: t.paymentDate || null,
      paymentRecordId: t.paymentId || null,
      hasPaymentReceipt: Boolean(t.paymentReceiptUrl)
    };
  });

  tasks = tasks.filter(t => {
    if (freelancerId && t.freelancerId !== freelancerId) return false;
    if (freelancerSearch && !normalizeText(t.freelancerName).includes(freelancerSearch)) return false;
    if (month && !(t.actualDeliveryDate || t.paymentDate || t.expectedDueDate || t.requestDate || '').startsWith(month)) return false;
    if (statusFilter === 'awaiting_payment') return t.isDelivered && !t.isPaid;
    if (statusFilter === 'paid') return t.isPaid;
    if (statusFilter === 'delivered') return t.isDelivered;
    if (statusFilter !== 'all' && t.status !== statusFilter) return false;
    return true;
  });

  const totalCents = tasks.reduce((s, t) => s + t.amountCents, 0);
  const totalHours = tasks.reduce((s, t) => s + t.hours, 0);

  return {
    metric: 'freelancers_and_tasks',
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    freelancersCount: (core.freelancers || []).length,
    freelancers: (core.freelancers || []).map(f => ({
      freelancerId: f.id,
      name: f.name,
      specialty: f.specialty || null,
      hourlyRate: round2(f.hourlyRate),
      isActive: f.isActive
    })),
    summary: {
      tasksCount: tasks.length,
      totalHours: Number(totalHours.toFixed(4)),
      unit: 'hours',
      totalAmount: fromCents(totalCents),
      totalAmountCents: totalCents
    },
    tasks
  };
}

export function previewFreelancerClosingService(args, { core, requestId }) {
  const freelancerId = String(args.freelancerId || '').trim();
  const freelancerName = normalizeText(args.freelancerName || '');
  const month = args.month ? String(args.month).slice(0, 7) : null;

  const freela = (core.freelancers || []).find(f =>
    (freelancerId && f.id === freelancerId) ||
    (freelancerName && normalizeText(f.name).includes(freelancerName))
  );
  if (!freela) {
    throw new McpDomainError('NOT_FOUND', 'Prestador não encontrado. Informe "freelancerId" ou "freelancerName".', { statusCode: 404, requestId });
  }

  const listed = listFreelancersAndTasksService({
    freelancerId: freela.id,
    month,
    status: 'awaiting_payment'
  }, { core, requestId });

  const requestedIds = Array.isArray(args.taskIds) && args.taskIds.length > 0 ? new Set(args.taskIds.map(String)) : null;
  const eligibleTasks = requestedIds ? listed.tasks.filter(t => requestedIds.has(t.taskId)) : listed.tasks;
  const selectedHours = Number(eligibleTasks.reduce((s, t) => s + t.hours, 0).toFixed(4));
  const selectedAmountCents = eligibleTasks.reduce((s, t) => s + t.amountCents, 0);

  const byClient = {};
  const byCategory = {};
  eligibleTasks.forEach(t => {
    const ck = t.clientName || 'Sem cliente';
    byClient[ck] = round2((byClient[ck] || 0) + t.hours);
    const cat = t.category || 'Geral';
    byCategory[cat] = round2((byCategory[cat] || 0) + t.hours);
  });

  const totalAmount = fromCents(selectedAmountCents);
  const totalHours = selectedHours;
  const periodLabel = month || 'Demandas entregues pendentes';
  const taskLines = eligibleTasks.map(t => `• ${t.title} (${t.clientName || 'Interno'}) — ${t.hours}h — R$ ${t.amount.toFixed(2).replace('.', ',')}`);

  const messageDraft =
    `Olá, ${freela.name.split(' ')[0]}!\n\n` +
    `Segue o fechamento de demandas (${periodLabel}):\n` +
    `• Quantidade de demandas: ${eligibleTasks.length}\n` +
    `• Total de horas: ${totalHours}h\n` +
    `• Valor total a quitar: R$ ${totalAmount.toFixed(2).replace('.', ',')}\n\n` +
    (taskLines.length > 0 ? `Demandas incluídas:\n${taskLines.join('\n')}` : 'Nenhuma demanda entregue aguardando pagamento.');

  return {
    metric: 'freelancer_closing_preview',
    dryRun: true,
    externalEffectsExecuted: false,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    freelancer: {
      freelancerId: freela.id,
      name: freela.name,
      specialty: freela.specialty || null,
      hourlyRate: round2(freela.hourlyRate)
    },
    period: periodLabel,
    summary: {
      tasksCount: eligibleTasks.length,
      totalHours,
      unit: 'hours',
      totalAmount,
      totalAmountCents: selectedAmountCents
    },
    hoursByClient: byClient,
    hoursByCategory: byCategory,
    tasksIncluded: eligibleTasks,
    messageDraft,
    paymentActionDistinction: {
      administrativeRecord: 'Marca as demandas como "paid" no banco (registro administrativo sem movimentação bancária).',
      bankPixTransfer: 'Transferência bancária PIX real via Asaas — exige confirmação explícita separada e escopo billing_issue.'
    }
  };
}

/**
 * 7. CONFIGURAÇÕES — Resumo seguro (ZERO segredos, senhas, tokens ou reset)
 */
export function getSystemConfigSummaryService({ settingsMap, asaas, identity, requestId }) {
  return {
    metric: 'system_config_summary',
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    agentIdentity: {
      id: identity?.id || 'mcp-client',
      label: identity?.label || 'MCP Agent',
      scopes: identity?.scopes || ['read']
    },
    categories: {
      serviceCategories: Array.isArray(settingsMap?.raffa_service_categories_v1) ? settingsMap.raffa_service_categories_v1 : [],
      revenueCategories: Array.isArray(settingsMap?.raffa_revenue_categories_v1) ? settingsMap.raffa_revenue_categories_v1 : [],
      expenseCategories: Array.isArray(settingsMap?.raffa_expense_categories_v1) ? settingsMap.raffa_expense_categories_v1 : []
    },
    billingDefaults: {
      defaultHourlyRate: Number(settingsMap?.raffa_default_hourly_rate || 150),
      providerIssRatePct: Number(String(settingsMap?.raffa_provider_iss_rate || settingsMap?.raffa_asaas_iss_rate || '2').replace(',', '.')) || 2,
      providerIssCompetencia: settingsMap?.raffa_provider_iss_competencia || null,
      autoScheduleNfse: String(settingsMap?.raffa_asaas_auto_nfe ?? 'true') !== 'false',
      nfsePortalNacional: String(settingsMap?.raffa_asaas_national_portal ?? 'true') !== 'false'
    },
    integrationsAvailability: {
      database: { provider: 'Supabase (PostgreSQL)', connected: true },
      asaas: { configured: Boolean(asaas?.configured), environment: asaas?.env || 'production', sourceState: asaas?.sourceState || 'unknown' },
      smtp: { configured: Boolean(settingsMap?.raffa_smtp_host && settingsMap?.raffa_smtp_user) },
      evolutionWhatsApp: { configured: Boolean(settingsMap?.raffa_evolution_api_url && settingsMap?.raffa_evolution_instance) },
      whatsappFinancialAlertsEnabled: Boolean(settingsMap?.raffa_financial_whatsapp_alerts_config_v1?.enabled)
    },
    securityNote: 'Segredos (chaves de API, senhas, strings de conexão e reset global) são omitidos por política de segurança.'
  };
}
