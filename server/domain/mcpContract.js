import crypto from 'crypto';

// ═══════════════════════════════════════════════════════════════
// MCP Domain Contract Helpers:
// - Exact money (cents + 2dp decimal), timezone America/Sao_Paulo
// - Stable error codes + requestId + retryable flag
// - Cursor pagination, strict identity linking (ID / CNPJ only)
// - Scope enforcement, preview/confirm tokens, idempotency & audit
// ═══════════════════════════════════════════════════════════════

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';
export const DEFAULT_CURRENCY = 'BRL';
export const RECEIVED_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];
export const REFUNDED_OR_VOID_STATUSES = ['REFUNDED', 'REFUND_REQUESTED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE'];

export const ALL_MCP_SCOPES = [
  'read',
  'write_operational',
  'billing_issue',
  'external_send',
  'export',
  'admin'
];

export const DEFAULT_MCP_SCOPES = ['read'];

export function createRequestId() {
  return `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function toCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100);
}

export function fromCents(cents) {
  return round2((Number(cents) || 0) / 100);
}

export function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanDigits(str) {
  return String(str || '').replace(/\D/g, '');
}

export function getNowIsoBrt() {
  return new Date().toISOString();
}

export function getTodayIsoBrt(nowDate = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(nowDate);
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const d = parts.find(p => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

export function getCurrentMonthKey(nowDate = new Date()) {
  return getTodayIsoBrt(nowDate).slice(0, 7);
}

export function addMonthsYm(ym, delta) {
  const [y, m] = String(ym || getCurrentMonthKey()).split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1 + delta, 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function getLastDayOfMonth(ym) {
  const [y, m] = String(ym || getCurrentMonthKey()).split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

export function getMonthDiff(startYm, targetYm) {
  if (!startYm || !targetYm || !startYm.includes('-') || !targetYm.includes('-')) return -999;
  const [sY, sM] = startYm.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  return (tY - sY) * 12 + (tM - sM);
}

export function diffDaysIso(targetIso, baseIso) {
  if (!targetIso || !baseIso || !targetIso.includes('-') || !baseIso.includes('-')) return null;
  const [ty, tm, td] = targetIso.slice(0, 10).split('-').map(Number);
  const [by, bm, bd] = baseIso.slice(0, 10).split('-').map(Number);
  if ([ty, tm, td, by, bm, bd].some(isNaN)) return null;
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(by, bm - 1, bd)) / (1000 * 60 * 60 * 24));
}

export function advanceDateByCycle(isoDate, cycle = 'MONTHLY', steps = 1) {
  if (!isoDate || !isoDate.includes('-')) return null;
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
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

export function isRevenueActiveInMonth(rev, targetYm) {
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

export function isExpenseActiveInMonth(exp, targetYm) {
  if (!exp || !targetYm) return false;
  if (exp.isActive === false || exp.deleted === true || exp.paused === true) return false;
  const effectiveStart = exp.startMonth || (exp.date ? String(exp.date).slice(0, 7) : null);
  if (!effectiveStart) return false;
  const diff = getMonthDiff(effectiveStart, targetYm);
  if (diff < 0) return false;
  if (exp.endMonth && targetYm > exp.endMonth) return false;
  if (exp.recurrence === 'once') return diff === 0;
  if (exp.recurrence === 'period') {
    const count = Math.max(1, parseInt(exp.monthsCount, 10) || 1);
    return diff < count;
  }
  return true;
}

// Strict integer parsing that preserves 0 (fixes 0 || default bug!)
export function parseOptionalInt(raw, fallback, { min = 0, max = 1000 } = {}) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

// Stable Cursor Pagination
export function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ o: Math.max(0, Number(offset) || 0) }), 'utf8').toString('base64url');
}

export function decodeCursor(cursor) {
  if (!cursor) return 0;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    return Math.max(0, Number(parsed?.o) || 0);
  } catch (_) {
    return 0;
  }
}

export function paginateList(items, { limit = 50, cursor = null, maxLimit = 200 } = {}) {
  const safeLimit = parseOptionalInt(limit, 50, { min: 1, max: maxLimit });
  const offset = decodeCursor(cursor);
  const slice = items.slice(offset, offset + safeLimit);
  const nextOffset = offset + slice.length;
  return {
    items: slice,
    totalItems: items.length,
    returnedCount: slice.length,
    limit: safeLimit,
    nextCursor: nextOffset < items.length ? encodeCursor(nextOffset) : null
  };
}

// Structured Domain Error (never silently swallow source errors!)
export class McpDomainError extends Error {
  constructor(code, message, { statusCode = 400, retryable = false, details = null, requestId = null } = {}) {
    super(message);
    this.name = 'McpDomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = Boolean(retryable);
    this.details = details;
    this.requestId = requestId || createRequestId();
  }

  toJSON() {
    return {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        requestId: this.requestId,
        ...(this.details ? { details: this.details } : {})
      }
    };
  }
}

export function assertScope(identity, requiredScope, requestId) {
  const scopes = Array.isArray(identity?.scopes) ? identity.scopes : [];
  if (scopes.includes('admin') || scopes.includes(requiredScope)) return;
  throw new McpDomainError(
    'FORBIDDEN_SCOPE',
    `Escopo insuficiente: esta operação exige "${requiredScope}", mas sua identidade possui [${scopes.join(', ') || 'nenhum'}].`,
    { statusCode: 403, retryable: false, requestId, details: { requiredScope, grantedScopes: scopes } }
  );
}

/**
 * STRICT identity linker between Local Clients and Asaas Customers.
 * Rules (per security & parity spec):
 * 1. Explicit asaasId match -> provenance: 'asaas_id'
 * 2. Exact CPF/CNPJ digits match (>= 11 digits) -> provenance: 'cpf_cnpj'
 * 3. NO automatic linking by name similarity! Clients only in Asaas stay 'asaas_only',
 *    clients only in local DB stay 'local_only'.
 */
export function buildClientIdentityIndex(localClients = [], asaasCustomersMap = {}) {
  const asaasList = Object.values(asaasCustomersMap || {});
  const asaasById = new Map(asaasList.map(c => [c.id, c]));
  const asaasByDoc = new Map();
  asaasList.forEach(c => {
    const doc = cleanDigits(c.cpfCnpj);
    if (doc.length >= 11) {
      const arr = asaasByDoc.get(doc) || [];
      arr.push(c);
      asaasByDoc.set(doc, arr);
    }
  });

  const localById = new Map();
  const localToAsaas = new Map();
  const asaasToLocal = new Map();

  localClients.forEach(lc => {
    localById.set(lc.id, lc);
    if (lc.asaasId && asaasById.has(lc.asaasId)) {
      localToAsaas.set(lc.id, { asaasCustomer: asaasById.get(lc.asaasId), provenance: 'asaas_id' });
      asaasToLocal.set(lc.asaasId, { localClient: lc, provenance: 'asaas_id' });
      return;
    }
    const doc = cleanDigits(lc.cnpj);
    if (doc.length >= 11) {
      const matches = asaasByDoc.get(doc) || [];
      if (matches.length === 1) {
        localToAsaas.set(lc.id, { asaasCustomer: matches[0], provenance: 'cpf_cnpj' });
        asaasToLocal.set(matches[0].id, { localClient: lc, provenance: 'cpf_cnpj' });
      }
    }
  });

  return {
    localById,
    asaasById,
    localToAsaas,
    asaasToLocal,
    resolveFromAsaas(asaasCustomerId) {
      const link = asaasToLocal.get(asaasCustomerId);
      const asaasCust = asaasById.get(asaasCustomerId) || null;
      if (link) {
        return {
          canonicalClientId: link.localClient.id,
          localClientId: link.localClient.id,
          asaasCustomerId,
          clientName: link.localClient.name || asaasCust?.name || 'Cliente',
          cpfCnpj: link.localClient.cnpj || asaasCust?.cpfCnpj || '',
          linkProvenance: link.provenance,
          localClient: link.localClient,
          asaasCustomer: asaasCust
        };
      }
      return {
        canonicalClientId: `asaas:${asaasCustomerId}`,
        localClientId: null,
        asaasCustomerId,
        clientName: asaasCust?.name || 'Cliente Asaas',
        cpfCnpj: asaasCust?.cpfCnpj || '',
        linkProvenance: 'asaas_only',
        localClient: null,
        asaasCustomer: asaasCust
      };
    },
    resolveFromLocal(localClientId) {
      const lc = localById.get(localClientId) || null;
      const link = localToAsaas.get(localClientId);
      if (link) {
        return {
          canonicalClientId: localClientId,
          localClientId,
          asaasCustomerId: link.asaasCustomer.id,
          clientName: lc?.name || link.asaasCustomer.name || 'Cliente',
          cpfCnpj: lc?.cnpj || link.asaasCustomer.cpfCnpj || '',
          linkProvenance: link.provenance,
          localClient: lc,
          asaasCustomer: link.asaasCustomer
        };
      }
      return {
        canonicalClientId: localClientId,
        localClientId,
        asaasCustomerId: null,
        clientName: lc?.name || 'Cliente Local',
        cpfCnpj: lc?.cnpj || '',
        linkProvenance: 'local_only',
        localClient: lc,
        asaasCustomer: null
      };
    }
  };
}

export function hashCanonicalPayload(obj) {
  const canonical = JSON.stringify(obj, Object.keys(obj || {}).sort());
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Distribuição determinística de centavos em rateio diário por subperíodo de um mês.
 * Garante que a soma das parcelas (ex: 1–5 + 6–25 + 26–31) recompõe EXATAMENTE o total mensal em centavos!
 */
export function allocateMonthlyCentsForInterval(fullMonthlyCents, monthYm, intervalStartDate, intervalEndDate) {
  const [y, m] = String(monthYm).split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const monthStart = `${monthYm}-01`;
  const monthEnd = `${monthYm}-${String(daysInMonth).padStart(2, '0')}`;

  const effStart = intervalStartDate > monthStart ? intervalStartDate : monthStart;
  const effEnd = intervalEndDate < monthEnd ? intervalEndDate : monthEnd;
  if (effStart > effEnd) {
    return { allocatedCents: 0, daysInInterval: 0, daysInMonth, isFullMonth: false };
  }

  const startDay = Number(effStart.slice(8, 10));
  const endDay = Number(effEnd.slice(8, 10));
  const daysInInterval = endDay - startDay + 1;
  const isFullMonth = daysInInterval === daysInMonth;

  if (isFullMonth) {
    return { allocatedCents: fullMonthlyCents, daysInInterval, daysInMonth, isFullMonth: true };
  }

  // Distribuição cumulativa exata: cum(endDay) - cum(startDay - 1) garante soma telescópica exata!
  const cumEnd = Math.round((fullMonthlyCents * endDay) / daysInMonth);
  const cumBeforeStart = Math.round((fullMonthlyCents * (startDay - 1)) / daysInMonth);
  return {
    allocatedCents: cumEnd - cumBeforeStart,
    daysInInterval,
    daysInMonth,
    isFullMonth: false
  };
}

export function normalizeAsaasChargeStatus(rawStatus) {
  const s = String(rawStatus || 'PENDING').toUpperCase();
  if (RECEIVED_STATUSES.includes(s)) return 'paid';
  if (s === 'OVERDUE') return 'overdue';
  if (s === 'PENDING' || s === 'AWAITING_RISK_ANALYSIS') return 'pending';
  if (REFUNDED_OR_VOID_STATUSES.includes(s)) return 'refunded';
  if (s === 'DELETED' || s === 'CANCELLED') return 'cancelled';
  return 'pending';
}
