import { advanceDateByAsaasCycle } from './asaasIntegration';

export const FINANCIAL_SNAPSHOT_CACHE_KEY = 'raffa_asaas_financial_snapshot_v1';
export const RECEIVED_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

export function normalizeTextKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanDocDigits(str) {
  return String(str || '').replace(/\D/g, '');
}

export function resolveAsaasCustomerId(localClient, customersMap) {
  if (!localClient || !customersMap) return null;
  if (localClient.asaasId && customersMap[localClient.asaasId]) {
    return localClient.asaasId;
  }
  const entries = Object.values(customersMap);
  const localDoc = cleanDocDigits(localClient.cnpj);
  if (localDoc.length >= 11) {
    const byDoc = entries.find(c => cleanDocDigits(c.cpfCnpj) === localDoc);
    if (byDoc?.id) return byDoc.id;
  }
  const localName = normalizeTextKey(localClient.name);
  if (localName.length >= 4) {
    const exact = entries.find(c => normalizeTextKey(c.name) === localName);
    if (exact?.id) return exact.id;
    const partial = entries.find(c => {
      const cn = normalizeTextKey(c.name);
      return cn.length >= 6 && (cn.includes(localName) || localName.includes(cn));
    });
    if (partial?.id) return partial.id;
  }
  return null;
}

function getMonthDiff(startYm, targetYm) {
  if (!startYm || !targetYm || !startYm.includes('-') || !targetYm.includes('-')) return -999;
  const [sY, sM] = startYm.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  return (tY - sY) * 12 + (tM - sM);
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

/**
 * Calcula exatamente o mesmo Faturamento Bruto mensal do módulo Financeiro
 * (Cobranças Asaas + Projeção de Assinaturas + Receitas Extras + Fixos fora do Asaas),
 * garantindo paridade exata entre o card principal do Dashboard e o Financeiro.
 */
export function computeFinancialMonthSummary({
  monthKey,
  snapshot,
  clients = [],
  extraRevenues = [],
  excludedProjectionSubs = [],
  cancelledSubs = [],
  includeExtraRevenues = true
}) {
  if (!monthKey || !snapshot) {
    return {
      hasFinancialSnapshot: false,
      grossTotal: 0,
      received: 0,
      pending: 0,
      overdue: 0,
      projected: 0,
      extra: 0,
      asaasTotal: 0
    };
  }

  const now = new Date();
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const payments = snapshot.payments || [];
  const subscriptions = snapshot.subscriptions || [];
  const customersMap = snapshot.customersMap || {};
  const excludedSubSet = new Set(excludedProjectionSubs || []);
  const cancelledSubSet = new Set(cancelledSubs || []);

  let received = 0;
  let pending = 0;
  let overdue = 0;
  let projected = 0;
  let extra = 0;

  const emittedSubMonths = new Set();
  const emittedCustomerFutureMonths = new Set();

  // 1. Cobranças reais do Asaas
  payments.forEach(p => {
    if (!p.dueDate) return;
    const ym = p.dueDate.slice(0, 7);
    if (p.subscription) emittedSubMonths.add(`${p.subscription}___${ym}`);
    if (p.customer && ym >= currentMonthKey) {
      emittedCustomerFutureMonths.add(`${p.customer}___${ym}`);
    }
    if (ym !== monthKey) return;

    const val = parseFloat(p.value) || 0;
    if (RECEIVED_STATUSES.includes(p.status)) {
      received += val;
    } else if (p.status === 'OVERDUE') {
      overdue += val;
    } else {
      pending += val;
    }
  });

  // 2. Projeção futura das assinaturas ativas (mesma regra contínua do Financeiro)
  const sortedSubsForProj = [...subscriptions].sort((a, b) => (b.dateCreated || '').localeCompare(a.dateCreated || ''));
  const projectedCustomerSubMonths = new Set();

  sortedSubsForProj.forEach(sub => {
    if (sub.status !== 'ACTIVE' || excludedSubSet.has(sub.id) || cancelledSubSet.has(sub.id)) return;
    const val = parseFloat(sub.value) || 0;
    if (!sub.nextDueDate || val <= 0) return;

    let cursorDate = sub.nextDueDate;
    let safety = 0;
    while (cursorDate && safety < 48) {
      safety++;
      const ym = cursorDate.slice(0, 7);
      if (ym > monthKey) break;

      if (ym === monthKey && ym >= currentMonthKey) {
        const subKey = `${sub.id}___${ym}`;
        const custKey = `${sub.customer}___${ym}`;
        const endDateRef = sub.endDate || sub.computedEndDate || null;
        const isAfterEnd = Boolean(endDateRef && cursorDate > endDateRef);
        const blockedByNewerCustomerSub = isAfterEnd && (emittedCustomerFutureMonths.has(custKey) || projectedCustomerSubMonths.has(custKey));

        if (!emittedSubMonths.has(subKey) && !blockedByNewerCustomerSub) {
          projected += val;
          emittedSubMonths.add(subKey);
          projectedCustomerSubMonths.add(custKey);
        }
      }

      cursorDate = advanceDateByAsaasCycle(cursorDate, sub.cycle, 1);
    }
  });

  // 3. Receitas Extras locais
  const localClientToAsaasMap = new Map();
  (clients || []).forEach(c => {
    const matchedId = resolveAsaasCustomerId(c, customersMap);
    if (matchedId) localClientToAsaasMap.set(c.id, matchedId);
  });

  if (includeExtraRevenues && Array.isArray(extraRevenues)) {
    extraRevenues.forEach(rev => {
      if (!isRevenueActiveInMonth(rev, monthKey)) return;
      // Se esta projeção já foi conciliada com um pagamento real do Asaas neste mês, não soma em duplicidade
      if (rev.reconciledMonths && rev.reconciledMonths[monthKey]) return;
      const val = parseFloat(rev.amount) || 0;
      if (val <= 0) return;
      extra += val;
    });
  }

  // 4. Contratos Fixos Locais (clientes ativos fora do Asaas, ex: Blue Smoke)
  if (includeExtraRevenues && Array.isArray(clients)) {
    clients.forEach(localClient => {
      if (localClient.isActive === false) return;
      if (localClient.contractType !== 'fixed' && localClient.contractType !== 'hybrid') return;
      const fee = parseFloat(localClient.fixedFee) || 0;
      if (fee <= 0) return;
      if (localClientToAsaasMap.has(localClient.id)) return;

      const hasMatchingRecurringExtra = (extraRevenues || []).some(rev =>
        rev.clientId === localClient.id &&
        rev.recurrence === 'monthly' &&
        isRevenueActiveInMonth(rev, monthKey) &&
        Math.abs((parseFloat(rev.amount) || 0) - fee) < 0.01
      );
      if (hasMatchingRecurringExtra) return;

      extra += fee;
    });
  }

  const asaasTotal = received + pending + overdue + projected;
  const grossTotal = asaasTotal + extra;

  return {
    hasFinancialSnapshot: true,
    grossTotal,
    received,
    pending,
    overdue,
    projected,
    extra,
    asaasTotal
  };
}
