import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  RECEIVED_STATUSES,
  REFUNDED_OR_VOID_STATUSES,
  McpDomainError,
  advanceDateByCycle,
  addMonthsYm,
  buildClientIdentityIndex,
  cleanDigits,
  diffDaysIso,
  fromCents,
  getCurrentMonthKey,
  getLastDayOfMonth,
  getNowIsoBrt,
  getTodayIsoBrt,
  isRevenueActiveInMonth,
  normalizeAsaasChargeStatus,
  normalizeText,
  paginateList,
  round2,
  toCents
} from './mcpContract.js';

function resolvePeriodRange(args = {}) {
  const currentYm = getCurrentMonthKey();
  if (args.startDate || args.endDate) {
    const start = String(args.startDate || `${currentYm}-01`).slice(0, 10);
    const end = String(args.endDate || getLastDayOfMonth(start.slice(0, 7))).slice(0, 10);
    const s = start <= end ? start : end;
    const e = start <= end ? end : start;
    const months = [];
    let ym = s.slice(0, 7);
    const endYm = e.slice(0, 7);
    let guard = 0;
    while (ym <= endYm && guard < 36) {
      months.push(ym);
      ym = addMonthsYm(ym, 1);
      guard++;
    }
    return { startDate: s, endDate: e, months, label: `${s} a ${e}` };
  }
  const month = String(args.month || currentYm).slice(0, 7);
  return {
    startDate: `${month}-01`,
    endDate: getLastDayOfMonth(month),
    months: [month],
    label: month
  };
}

/**
 * Constrói o conjunto unificado de cobranças + receitas fora do Asaas + projeções deduplicadas
 * para o período e filtros solicitados.
 */
/**
 * Resolve a competência confiável de uma cobrança:
 * 1) Campo explícito `competenceMonth` (YYYY-MM) no registro/vínculo
 * 2) Padrão explícito na descrição (ex: "Competência 11/2026", "Ref. 11/2026", "11/2026", "2026-11")
 * 3) Fallback explícito para `dueDate` (YYYY-MM), sinalizado como `due_date_fallback` (NUNCA somado ao confirmado sem opt-in!)
 */
export function resolveChargeCompetence(p) {
  const explicit = String(p?.competenceMonth || p?.competence || '').trim();
  if (/^\d{4}-\d{2}$/.test(explicit)) {
    return { competenceMonth: explicit, competenceSource: 'explicit_field', competenceConfidence: 'high' };
  }
  const desc = String(p?.description || '');
  const mBr = desc.match(/\b(0?[1-9]|1[0-2])\/(20\d{2})\b/);
  if (mBr) {
    const mm = String(mBr[1]).padStart(2, '0');
    return { competenceMonth: `${mBr[2]}-${mm}`, competenceSource: 'description_parsed', competenceConfidence: 'high' };
  }
  const mIso = desc.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
  if (mIso) {
    return { competenceMonth: `${mIso[1]}-${mIso[2]}`, competenceSource: 'description_parsed', competenceConfidence: 'high' };
  }
  const dueYm = p?.dueDate ? String(p.dueDate).slice(0, 7) : null;
  if (dueYm && /^\d{4}-\d{2}$/.test(dueYm)) {
    return { competenceMonth: dueYm, competenceSource: 'due_date_fallback', competenceConfidence: 'fallback' };
  }
  return { competenceMonth: null, competenceSource: 'unavailable', competenceConfidence: 'none' };
}

export function buildUnifiedCharges({ args = {}, core, asaas, includeLinks = false }) {
  const todayIso = getTodayIsoBrt();
  const currentYm = getCurrentMonthKey();
  const period = resolvePeriodRange(args);
  const dateBasis = ['due_date', 'payment_date', 'competence'].includes(args.dateBasis) ? args.dateBasis : 'due_date';
  const includeEstimatedCompetence = Boolean(args.includeEstimatedCompetence);
  const includeOffAsaas = args.includeOffAsaas !== false;
  const includeProjected = args.includeProjectedSubscriptions !== false;
  const includeVoided = Boolean(args.includeVoided);

  const identityIdx = buildClientIdentityIndex(core.clients || [], asaas.customersMap || {});
  const excludedSet = new Set([...(core.excludedSubs || []), ...(core.cancelledSubs || [])]);

  // Determina quais clientes Asaas são considerados "ativos no Asaas"
  // (mesma definição da UI: possui assinatura ACTIVE ou cobrança válida emitida)
  const activeAsaasCustomerSet = new Set();
  (asaas.subscriptions || []).forEach(s => {
    if (s.status === 'ACTIVE' && !excludedSet.has(s.id) && s.customer) {
      activeAsaasCustomerSet.add(s.customer);
    }
  });
  (asaas.payments || []).forEach(p => {
    if (!p.deleted && !REFUNDED_OR_VOID_STATUSES.includes(p.status) && p.customer && p.dueDate >= `${currentYm}-01`) {
      activeAsaasCustomerSet.add(p.customer);
    }
  });

  const allItems = [];
  const unconfirmedCompetenceRecords = [];
  const emittedSubMonths = new Set();
  const emittedCustFuture = new Set();

  // 1. Cobranças reais emitidas no Asaas
  (asaas.payments || []).forEach(p => {
    const isVoid = Boolean(p.deleted) || REFUNDED_OR_VOID_STATUSES.includes(p.status);
    if (isVoid && !includeVoided) return;

    if (p.dueDate) {
      const dueYm = p.dueDate.slice(0, 7);
      if (p.subscription) emittedSubMonths.add(`${p.subscription}___${dueYm}`);
      if (p.customer && dueYm >= currentYm) emittedCustFuture.add(`${p.customer}___${dueYm}`);
    }

    const compInfo = resolveChargeCompetence(p);
    const isReliableCompetence = compInfo.competenceConfidence === 'high';
    let inPeriod = false;
    let isEstimatedCompetence = false;

    if (dateBasis === 'competence') {
      if (isReliableCompetence) {
        inPeriod = Boolean(compInfo.competenceMonth && period.months.includes(compInfo.competenceMonth));
      } else {
        const fallbackYm = p.dueDate ? String(p.dueDate).slice(0, 7) : null;
        if (fallbackYm && period.months.includes(fallbackYm)) {
          const resolvedTmp = identityIdx.resolveFromAsaas(p.customer);
          const faceTmp = toCents(p.value);
          unconfirmedCompetenceRecords.push({
            chargeId: `asaas:${p.id}`,
            providerChargeId: p.id,
            clientId: resolvedTmp.canonicalClientId,
            clientName: resolvedTmp.clientName,
            description: p.description || 'Cobrança Asaas',
            dueDate: p.dueDate || null,
            estimatedCompetenceMonth: fallbackYm,
            competenceSource: compInfo.competenceSource,
            amount: fromCents(faceTmp),
            amountCents: faceTmp,
            reason: 'Sem competência confiável no registro ou descrição; fallback por vencimento excluído do total confirmado (use includeEstimatedCompetence=true para estimativa).'
          });
          if (includeEstimatedCompetence) {
            inPeriod = true;
            isEstimatedCompetence = true;
          }
        }
      }
    } else if (dateBasis === 'payment_date') {
      const payRef = p.paymentDate || p.creditDate || '';
      inPeriod = Boolean(payRef && payRef >= period.startDate && payRef <= period.endDate);
    } else {
      const dueRef = p.dueDate || '';
      inPeriod = Boolean(dueRef && dueRef >= period.startDate && dueRef <= period.endDate);
    }

    if (!inPeriod) return;

    const resolved = identityIdx.resolveFromAsaas(p.customer);
    const normStatus = normalizeAsaasChargeStatus(p.status);
    const faceCents = toCents(p.value);
    const paidCents = normStatus === 'paid' ? faceCents : 0;
    const openCents = (normStatus === 'pending' || normStatus === 'overdue') ? faceCents : 0;
    const netVal = p.netValue !== undefined && p.netValue !== null ? round2(p.netValue) : null;
    const feeVal = netVal !== null ? round2(Math.max(0, fromCents(faceCents) - netVal)) : null;

    // Distinção rigorosa: status "OVERDUE" do provedor vs dias após vencimento
    const rawDaysDiff = p.dueDate ? diffDaysIso(todayIso, p.dueDate) : null; // positivo se já passou do vencimento
    const daysPastDue = (normStatus !== 'paid' && rawDaysDiff !== null && rawDaysDiff > 0) ? rawDaysDiff : 0;
    const providerReportedOverdue = String(p.status || '').toUpperCase() === 'OVERDUE';

    const unavailableFields = {};
    if (!p.dateCreated) unavailableFields.issueDate = 'Campo dateCreated não retornado pelo provedor.';
    if (normStatus !== 'paid') {
      unavailableFields.paymentDate = 'Cobrança ainda não quitada.';
      unavailableFields.creditDate = 'Cobrança ainda não liquidada.';
    }

    const item = {
      chargeId: `asaas:${p.id}`,
      providerChargeId: p.id,
      source: 'asaas',
      isProjected: false,
      clientId: resolved.canonicalClientId,
      localClientId: resolved.localClientId,
      asaasCustomerId: resolved.asaasCustomerId,
      clientName: resolved.clientName,
      cpfCnpj: resolved.cpfCnpj || null,
      linkProvenance: resolved.linkProvenance,
      isActiveLocal: resolved.localClient ? resolved.localClient.isActive !== false : null,
      isActiveAsaas: activeAsaasCustomerSet.has(p.customer),
      description: p.description || 'Cobrança Asaas',
      invoiceId: p.invoiceNumber || null,
      subscriptionId: p.subscription || null,
      installmentId: p.installment || null,
      billingType: p.billingType || 'UNDEFINED',
      dueDate: p.dueDate || null,
      issueDate: p.dateCreated || null,
      paymentDate: p.paymentDate || null,
      creditDate: p.creditDate || null,
      competenceMonth: compInfo.competenceMonth,
      competenceSource: compInfo.competenceSource,
      competenceConfidence: compInfo.competenceConfidence,
      isEstimatedCompetence,
      originalStatus: p.status || 'PENDING',
      normalizedStatus: normStatus,
      providerReportedOverdue,
      daysPastDue,
      currency: DEFAULT_CURRENCY,
      faceValue: fromCents(faceCents),
      faceValueCents: faceCents,
      paidValue: fromCents(paidCents),
      paidValueCents: paidCents,
      openValue: fromCents(openCents),
      openValueCents: openCents,
      interestValue: p.interestValue !== undefined && p.interestValue !== null ? round2(p.interestValue) : null,
      discountValue: p.discountValue !== undefined && p.discountValue !== null ? round2(p.discountValue) : null,
      feeValue: feeVal,
      netValue: netVal,
      cancelledAt: p.deleted ? (p.deletedAt || null) : null,
      refundedValue: REFUNDED_OR_VOID_STATUSES.includes(p.status) ? fromCents(faceCents) : 0,
      unavailableFields: Object.keys(unavailableFields).length > 0 ? unavailableFields : null
    };

    if (includeLinks) {
      item.invoiceUrl = p.invoiceUrl || null;
      item.bankSlipUrl = p.bankSlipUrl || null;
      item.transactionReceiptUrl = p.transactionReceiptUrl || null;
    }

    allItems.push(item);
  });

  // 2. Projeções futuras de assinaturas ativas (distinguíveis de cobranças emitidas e deduplicadas)
  if (includeProjected && dateBasis !== 'payment_date') {
    const maxYm = period.months[period.months.length - 1] || currentYm;
    const monthSet = new Set(period.months);
    const sortedSubs = [...(asaas.subscriptions || [])].sort((a, b) => (b.dateCreated || '').localeCompare(a.dateCreated || ''));
    const projectedCustMonths = new Set();

    sortedSubs.forEach(sub => {
      if (sub.status !== 'ACTIVE' || excludedSet.has(sub.id) || !sub.nextDueDate || (parseFloat(sub.value) || 0) <= 0) return;
      let cursor = sub.nextDueDate;
      let guard = 0;
      while (cursor && guard < 48) {
        guard++;
        const ym = cursor.slice(0, 7);
        if (ym > maxYm) break;

        if (monthSet.has(ym) && ym >= currentYm && cursor >= period.startDate && cursor <= period.endDate) {
          const sk = `${sub.id}___${ym}`;
          const ck = `${sub.customer}___${ym}`;
          const isAfterEnd = Boolean(sub.endDate && cursor > sub.endDate);
          const blocked = isAfterEnd && (emittedCustFuture.has(ck) || projectedCustMonths.has(ck));

          if (!emittedSubMonths.has(sk) && !blocked) {
            const resolved = identityIdx.resolveFromAsaas(sub.customer);
            const faceCents = toCents(sub.value);
            allItems.push({
              chargeId: `proj:${sub.id}:${ym}`,
              providerChargeId: null,
              source: 'subscription_projection',
              isProjected: true,
              assumedRenewal: isAfterEnd,
              clientId: resolved.canonicalClientId,
              localClientId: resolved.localClientId,
              asaasCustomerId: resolved.asaasCustomerId,
              clientName: resolved.clientName,
              cpfCnpj: resolved.cpfCnpj || null,
              linkProvenance: resolved.linkProvenance,
              isActiveLocal: resolved.localClient ? resolved.localClient.isActive !== false : null,
              isActiveAsaas: true,
              description: `${sub.description || 'Assinatura Mensal'} (Projeção ${sub.cycle || 'MONTHLY'})`,
              invoiceId: null,
              subscriptionId: sub.id,
              installmentId: null,
              billingType: sub.billingType || 'UNDEFINED',
              dueDate: cursor,
              issueDate: null,
              paymentDate: null,
              creditDate: null,
              originalStatus: 'PROJECTED',
              normalizedStatus: 'projected',
              providerReportedOverdue: false,
              daysPastDue: 0,
              currency: DEFAULT_CURRENCY,
              faceValue: fromCents(faceCents),
              faceValueCents: faceCents,
              paidValue: 0,
              paidValueCents: 0,
              openValue: fromCents(faceCents),
              openValueCents: faceCents,
              interestValue: null,
              discountValue: null,
              feeValue: null,
              netValue: null,
              cancelledAt: null,
              refundedValue: 0,
              unavailableFields: { issueDate: 'Assinatura projetada (cobrança ainda não emitida no Asaas).' }
            });
            emittedSubMonths.add(sk);
            projectedCustMonths.add(ck);
          }
        }
        cursor = advanceDateByCycle(cursor, sub.cycle, 1);
      }
    });
  }

  // 3. Receitas fora do Asaas (Receitas Extras + Contratos Fixos locais sem vínculo Asaas)
  if (includeOffAsaas && dateBasis !== 'payment_date') {
    period.months.forEach(ym => {
      const synthDue = `${ym}-10`;
      if (synthDue < period.startDate || synthDue > period.endDate) return;

      // 3a. Receitas Extras cadastradas
      (core.extraRevenues || []).forEach(rev => {
        if (!isRevenueActiveInMonth(rev, ym)) return;
        const faceCents = toCents(rev.amount);
        if (faceCents <= 0) return;
        const resolved = identityIdx.resolveFromLocal(rev.clientId);
        allItems.push({
          chargeId: `extra:${rev.id}:${ym}`,
          providerChargeId: null,
          source: 'extra_revenue',
          isProjected: false,
          clientId: resolved.canonicalClientId,
          localClientId: resolved.localClientId,
          asaasCustomerId: resolved.asaasCustomerId,
          clientName: resolved.clientName,
          cpfCnpj: resolved.cpfCnpj || null,
          linkProvenance: resolved.linkProvenance,
          isActiveLocal: resolved.localClient ? resolved.localClient.isActive !== false : null,
          isActiveAsaas: resolved.asaasCustomerId ? activeAsaasCustomerSet.has(resolved.asaasCustomerId) : false,
          description: `${rev.description || 'Receita Extra'} (${rev.category || 'Extra'})`,
          category: rev.category || 'Extra',
          invoiceId: null,
          subscriptionId: null,
          installmentId: null,
          billingType: 'OFF_ASAAS',
          dueDate: synthDue,
          issueDate: rev.createdAt ? String(rev.createdAt).slice(0, 10) : null,
          paymentDate: null,
          creditDate: null,
          originalStatus: 'EXTRA_REVENUE',
          normalizedStatus: 'extra',
          providerReportedOverdue: false,
          daysPastDue: 0,
          currency: DEFAULT_CURRENCY,
          faceValue: fromCents(faceCents),
          faceValueCents: faceCents,
          paidValue: 0,
          paidValueCents: 0,
          openValue: fromCents(faceCents),
          openValueCents: faceCents,
          interestValue: null,
          discountValue: null,
          feeValue: 0,
          netValue: fromCents(faceCents),
          cancelledAt: null,
          refundedValue: 0,
          unavailableFields: { paymentDate: 'Receita fora do Asaas sem conciliação bancária automática.' }
        });
      });

      // 3b. Contratos Fixos locais de clientes ativos sem vínculo no Asaas (ex: Blue Smoke)
      (core.clients || []).forEach(lc => {
        if (lc.isActive === false) return;
        if (lc.contractType !== 'fixed' && lc.contractType !== 'hybrid') return;
        const feeCents = toCents(lc.fixedFee);
        if (feeCents <= 0) return;
        if (identityIdx.localToAsaas.has(lc.id)) return;

        // Evita duplicidade caso exista receita extra recorrente mensal de mesmo valor
        const hasDup = (core.extraRevenues || []).some(rev =>
          rev.clientId === lc.id &&
          rev.recurrence === 'monthly' &&
          isRevenueActiveInMonth(rev, ym) &&
          Math.abs(toCents(rev.amount) - feeCents) === 0
        );
        if (hasDup) return;

        const resolved = identityIdx.resolveFromLocal(lc.id);
        allItems.push({
          chargeId: `local_fixed:${lc.id}:${ym}`,
          providerChargeId: null,
          source: 'off_asaas_fixed',
          isProjected: false,
          clientId: resolved.canonicalClientId,
          localClientId: resolved.localClientId,
          asaasCustomerId: null,
          clientName: resolved.clientName,
          cpfCnpj: resolved.cpfCnpj || null,
          linkProvenance: 'local_only',
          isActiveLocal: true,
          isActiveAsaas: false,
          description: 'Fee Fixo Mensal (Contrato fora do Asaas)',
          category: 'Fixo Recorrente (Fora do Asaas)',
          invoiceId: null,
          subscriptionId: null,
          installmentId: null,
          billingType: 'OFF_ASAAS',
          dueDate: synthDue,
          issueDate: null,
          paymentDate: null,
          creditDate: null,
          originalStatus: 'LOCAL_FIXED',
          normalizedStatus: 'extra',
          providerReportedOverdue: false,
          daysPastDue: 0,
          currency: DEFAULT_CURRENCY,
          faceValue: fromCents(feeCents),
          faceValueCents: feeCents,
          paidValue: 0,
          paidValueCents: 0,
          openValue: fromCents(feeCents),
          openValueCents: feeCents,
          interestValue: null,
          discountValue: null,
          feeValue: 0,
          netValue: fromCents(feeCents),
          cancelledAt: null,
          refundedValue: 0,
          unavailableFields: { paymentDate: 'Contrato fixo fora do Asaas.' }
        });
      });
    });
  }

  // 4. Aplicação dos filtros sobre TODO o conjunto antes de agrupar/paginar
  const sourceFilter = String(args.source || 'all').toLowerCase();
  const statusFilter = String(args.status || 'all').toLowerCase();
  const linkFilter = String(args.linkStatus || 'all').toLowerCase();
  const activeFilter = String(args.activeFilter || 'all').toLowerCase();
  const clientIdFilter = String(args.clientId || '').trim();
  const searchRaw = String(args.search || '').trim();
  const searchNorm = normalizeText(searchRaw);
  const searchDigits = cleanDigits(searchRaw);

  // Detecta homônimos / candidatos múltiplos quando há pesquisa por nome
  let ambiguousCandidates = [];
  if (searchNorm && !clientIdFilter) {
    const matchedClientsMap = new Map();
    allItems.forEach(item => {
      const nameMatch = normalizeText(item.clientName).includes(searchNorm);
      const docMatch = searchDigits.length >= 6 && cleanDigits(item.cpfCnpj || '').includes(searchDigits);
      if (nameMatch || docMatch) {
        if (!matchedClientsMap.has(item.clientId)) {
          matchedClientsMap.set(item.clientId, {
            clientId: item.clientId,
            localClientId: item.localClientId,
            asaasCustomerId: item.asaasCustomerId,
            clientName: item.clientName,
            cpfCnpj: item.cpfCnpj,
            linkProvenance: item.linkProvenance
          });
        }
      }
    });
    if (matchedClientsMap.size > 1) {
      ambiguousCandidates = Array.from(matchedClientsMap.values());
    }
  }

  const filtered = allItems.filter(item => {
    if (sourceFilter !== 'all') {
      if (sourceFilter === 'off_asaas') {
        if (item.source !== 'extra_revenue' && item.source !== 'off_asaas_fixed') return false;
      } else if (sourceFilter === 'asaas_all') {
        if (item.source !== 'asaas' && item.source !== 'subscription_projection') return false;
      } else if (item.source !== sourceFilter) {
        return false;
      }
    }

    if (statusFilter !== 'all' && item.normalizedStatus !== statusFilter) return false;

    if (linkFilter !== 'all') {
      if (linkFilter === 'linked' && !['asaas_id', 'cpf_cnpj'].includes(item.linkProvenance)) return false;
      if (linkFilter === 'asaas_only' && item.linkProvenance !== 'asaas_only') return false;
      if (linkFilter === 'local_only' && item.linkProvenance !== 'local_only') return false;
    }

    if (activeFilter === 'active_asaas' && !item.isActiveAsaas) return false;
    if (activeFilter === 'active_local' && item.isActiveLocal !== true) return false;

    if (clientIdFilter) {
      const matchesId =
        item.clientId === clientIdFilter ||
        item.localClientId === clientIdFilter ||
        item.asaasCustomerId === clientIdFilter;
      if (!matchesId) return false;
    }

    if (searchNorm) {
      const nameMatch = normalizeText(item.clientName).includes(searchNorm);
      const descMatch = normalizeText(item.description).includes(searchNorm);
      const docMatch = searchDigits.length >= 6 && cleanDigits(item.cpfCnpj || '').includes(searchDigits);
      if (!nameMatch && !descMatch && !docMatch) return false;
    }

    return true;
  });

  filtered.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '') || a.clientName.localeCompare(b.clientName));

  // Totais agregados sobre TODO o conjunto filtrado (ANTES da paginação!)
  const summary = filtered.reduce((acc, item) => {
    acc.totalChargesCount += 1;
    acc.totalFaceValueCents += item.faceValueCents;
    acc.totalPaidValueCents += item.paidValueCents;
    acc.totalOpenValueCents += item.openValueCents;
    if (item.normalizedStatus === 'overdue') acc.totalOverdueCents += item.faceValueCents;
    if (item.normalizedStatus === 'projected') acc.totalProjectedCents += item.faceValueCents;

    if (item.source === 'asaas') {
      acc.asaasIssuedCount += 1;
      acc.asaasIssuedCents += item.faceValueCents;
    } else if (item.source === 'subscription_projection') {
      acc.projectedSubscriptionsCount += 1;
      acc.projectedSubscriptionsCents += item.faceValueCents;
    } else {
      acc.offAsaasCount += 1;
      acc.offAsaasCents += item.faceValueCents;
    }

    if (item.linkProvenance === 'asaas_only') {
      acc.asaasOnlyUnlinkedCount += 1;
      acc.asaasOnlyUnlinkedCents += item.faceValueCents;
    } else if (item.linkProvenance === 'local_only') {
      acc.localOnlyCount += 1;
      acc.localOnlyCents += item.faceValueCents;
    }

    if (item.competenceSource === 'explicit_field') {
      acc.compExplicitCount += 1;
      acc.compConfirmedCents += item.faceValueCents;
    } else if (item.competenceSource === 'description_parsed') {
      acc.compParsedCount += 1;
      acc.compConfirmedCents += item.faceValueCents;
    } else if (item.competenceSource === 'due_date_fallback') {
      acc.compFallbackCount += 1;
      acc.compFallbackCents += item.faceValueCents;
    }

    return acc;
  }, {
    totalChargesCount: 0,
    totalFaceValueCents: 0,
    totalPaidValueCents: 0,
    totalOpenValueCents: 0,
    totalOverdueCents: 0,
    totalProjectedCents: 0,
    asaasIssuedCount: 0,
    asaasIssuedCents: 0,
    projectedSubscriptionsCount: 0,
    projectedSubscriptionsCents: 0,
    offAsaasCount: 0,
    offAsaasCents: 0,
    asaasOnlyUnlinkedCount: 0,
    asaasOnlyUnlinkedCents: 0,
    localOnlyCount: 0,
    localOnlyCents: 0,
    compExplicitCount: 0,
    compParsedCount: 0,
    compFallbackCount: 0,
    compConfirmedCents: 0,
    compFallbackCents: 0
  });

  const unconfirmedCompCents = unconfirmedCompetenceRecords.reduce((s, r) => s + r.amountCents, 0);

  return {
    period,
    dateBasis,
    includeEstimatedCompetence,
    filtered,
    unconfirmedCompetence: {
      includedInTotals: includeEstimatedCompetence,
      count: unconfirmedCompetenceRecords.length,
      totalAmount: fromCents(unconfirmedCompCents),
      totalAmountCents: unconfirmedCompCents,
      records: unconfirmedCompetenceRecords,
      note: includeEstimatedCompetence
        ? 'Opt-in ativo (includeEstimatedCompetence=true): registros sem competência confiável incluídos como estimativa por vencimento e detalhados em competenceCoverage.'
        : 'Registros sem competência confiável foram excluídos do total confirmado. Use includeEstimatedCompetence=true para incluir estimativa por vencimento.'
    },
    ambiguousCandidates,
    activeDefinitionUsed:
      activeFilter === 'active_asaas'
        ? 'Clientes com assinatura ACTIVE ou cobrança válida no Asaas (mesma definição do badge "Ativos no Asaas")'
        : activeFilter === 'active_local'
          ? 'Clientes com is_active = true no cadastro local'
          : 'Todos os clientes com cobranças/receitas no período filtrado',
    summary: {
      totalChargesCount: summary.totalChargesCount,
      totalAmount: fromCents(summary.totalFaceValueCents),
      totalAmountCents: summary.totalFaceValueCents,
      paidAmount: fromCents(summary.totalPaidValueCents),
      paidAmountCents: summary.totalPaidValueCents,
      openAmount: fromCents(summary.totalOpenValueCents),
      openAmountCents: summary.totalOpenValueCents,
      overdueAmount: fromCents(summary.totalOverdueCents),
      overdueAmountCents: summary.totalOverdueCents,
      bySource: {
        asaasIssued: { count: summary.asaasIssuedCount, amount: fromCents(summary.asaasIssuedCents), amountCents: summary.asaasIssuedCents },
        subscriptionProjection: { count: summary.projectedSubscriptionsCount, amount: fromCents(summary.projectedSubscriptionsCents), amountCents: summary.projectedSubscriptionsCents },
        offAsaas: { count: summary.offAsaasCount, amount: fromCents(summary.offAsaasCents), amountCents: summary.offAsaasCents }
      },
      unlinkedBuckets: {
        asaasOnlyUnlinked: { count: summary.asaasOnlyUnlinkedCount, amount: fromCents(summary.asaasOnlyUnlinkedCents), amountCents: summary.asaasOnlyUnlinkedCents },
        localOnly: { count: summary.localOnlyCount, amount: fromCents(summary.localOnlyCents), amountCents: summary.localOnlyCents }
      },
      competenceCoverage: {
        includeEstimatedCompetence,
        explicitFieldCount: summary.compExplicitCount,
        parsedFromDescriptionCount: summary.compParsedCount,
        fallbackToDueDateCount: summary.compFallbackCount,
        unconfirmedExcludedCount: includeEstimatedCompetence ? 0 : unconfirmedCompetenceRecords.length,
        confirmedAmount: fromCents(summary.compConfirmedCents),
        confirmedAmountCents: summary.compConfirmedCents,
        estimatedFallbackAmount: fromCents(summary.compFallbackCents),
        estimatedFallbackAmountCents: summary.compFallbackCents,
        reliableCoveragePct: (summary.totalChargesCount + (includeEstimatedCompetence ? 0 : unconfirmedCompetenceRecords.length)) > 0
          ? round2(((summary.compExplicitCount + summary.compParsedCount) / (summary.totalChargesCount + (includeEstimatedCompetence ? 0 : unconfirmedCompetenceRecords.length))) * 100)
          : 100
      }
    }
  };
}

export function listChargesService(args, { core, asaas, requestId }) {
  const built = buildUnifiedCharges({ args, core, asaas, includeLinks: Boolean(args.includeLinks) });
  const page = paginateList(built.filtered, { limit: args.limit ?? 50, cursor: args.cursor, maxLimit: 200 });

  return {
    metric: 'charges_list',
    dateBasis: built.dateBasis,
    period: built.period,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || (asaas.configured ? 'synced' : 'asaas_not_configured'),
    lastSyncedAt: asaas.syncedAt || null,
    activeDefinitionUsed: built.activeDefinitionUsed,
    appliedFilters: {
      month: args.month || null,
      startDate: built.period.startDate,
      endDate: built.period.endDate,
      dateBasis: built.dateBasis,
      includeEstimatedCompetence: built.includeEstimatedCompetence,
      source: args.source || 'all',
      status: args.status || 'all',
      linkStatus: args.linkStatus || 'all',
      activeFilter: args.activeFilter || 'all',
      includeOffAsaas: args.includeOffAsaas !== false,
      includeProjectedSubscriptions: args.includeProjectedSubscriptions !== false,
      clientId: args.clientId || null,
      search: args.search || null
    },
    summary: built.summary,
    unconfirmedCompetence: built.unconfirmedCompetence,
    ...(built.ambiguousCandidates.length > 0 ? { ambiguousCandidates: built.ambiguousCandidates } : {}),
    totalItems: page.totalItems,
    returnedCount: page.returnedCount,
    nextCursor: page.nextCursor,
    charges: page.items
  };
}

export function getChargeService(args, { core, asaas, requestId }) {
  const chargeId = String(args.chargeId || '').trim();
  if (!chargeId) {
    throw new McpDomainError('INVALID_ARGUMENT', 'Informe "chargeId" (ex: asaas:pay_..., extra:..., local_fixed:...).', { statusCode: 400, requestId });
  }
  // Busca em janela ampla — e se houver pagamento já carregado (ex: lookup direto), expande a janela para incluí-lo!
  const curYm = getCurrentMonthKey();
  let startDate = `${addMonthsYm(curYm, -13)}-01`;
  let endDate = getLastDayOfMonth(addMonthsYm(curYm, 12));
  const rawId = chargeId.startsWith('asaas:') ? chargeId.slice(6) : chargeId;
  const directMatch = (asaas.payments || []).find(p => p.id === rawId || `asaas:${p.id}` === chargeId);
  if (directMatch) {
    const dRef = String(directMatch.dueDate || directMatch.originalDueDate || directMatch.paymentDate || '').slice(0, 10);
    if (dRef && dRef < startDate) startDate = dRef;
    if (dRef && dRef > endDate) endDate = dRef;
  }
  const wideArgs = {
    startDate,
    endDate,
    includeOffAsaas: true,
    includeProjectedSubscriptions: true,
    includeVoided: true
  };
  const built = buildUnifiedCharges({ args: wideArgs, core, asaas, includeLinks: true });
  const found = built.filtered.find(c => c.chargeId === chargeId || c.providerChargeId === chargeId);
  if (!found) {
    throw new McpDomainError('NOT_FOUND', `Cobrança "${chargeId}" não encontrada na janela carregada.`, { statusCode: 404, requestId });
  }
  return {
    metric: 'charge_detail',
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || 'synced',
    lastSyncedAt: asaas.syncedAt || null,
    charge: found
  };
}

export function getBillingByClientService(args, { core, asaas, requestId }) {
  const built = buildUnifiedCharges({ args, core, asaas, includeLinks: false });

  // Agrupamento no servidor sobre TODO o conjunto filtrado (ANTES de paginar!)
  const groupedMap = new Map();
  built.filtered.forEach(item => {
    if (!groupedMap.has(item.clientId)) {
      groupedMap.set(item.clientId, {
        clientId: item.clientId,
        localClientId: item.localClientId,
        asaasCustomerId: item.asaasCustomerId,
        clientName: item.clientName,
        cpfCnpj: item.cpfCnpj,
        linkProvenance: item.linkProvenance,
        isActiveLocal: item.isActiveLocal,
        isActiveAsaas: item.isActiveAsaas,
        chargesCount: 0,
        asaasSubtotalCents: 0,
        projectedSubtotalCents: 0,
        offAsaasSubtotalCents: 0,
        totalAmountCents: 0,
        paidAmountCents: 0,
        openAmountCents: 0,
        overdueAmountCents: 0,
        charges: []
      });
    }
    const g = groupedMap.get(item.clientId);
    g.chargesCount += 1;
    g.totalAmountCents += item.faceValueCents;
    g.paidAmountCents += item.paidValueCents;
    g.openAmountCents += item.openValueCents;
    if (item.normalizedStatus === 'overdue') g.overdueAmountCents += item.faceValueCents;

    if (item.source === 'asaas') g.asaasSubtotalCents += item.faceValueCents;
    else if (item.source === 'subscription_projection') g.projectedSubtotalCents += item.faceValueCents;
    else g.offAsaasSubtotalCents += item.faceValueCents;

    g.charges.push({
      chargeId: item.chargeId,
      source: item.source,
      isProjected: item.isProjected,
      dueDate: item.dueDate,
      description: item.description,
      normalizedStatus: item.normalizedStatus,
      originalStatus: item.originalStatus,
      faceValue: item.faceValue,
      faceValueCents: item.faceValueCents,
      openValue: item.openValue,
      openValueCents: item.openValueCents
    });
  });

  const allClients = Array.from(groupedMap.values())
    .map(g => ({
      clientId: g.clientId,
      localClientId: g.localClientId,
      asaasCustomerId: g.asaasCustomerId,
      clientName: g.clientName,
      cpfCnpj: g.cpfCnpj,
      linkProvenance: g.linkProvenance,
      isActiveLocal: g.isActiveLocal,
      isActiveAsaas: g.isActiveAsaas,
      chargesCount: g.chargesCount,
      asaasSubtotal: fromCents(g.asaasSubtotalCents),
      asaasSubtotalCents: g.asaasSubtotalCents,
      projectedSubtotal: fromCents(g.projectedSubtotalCents),
      projectedSubtotalCents: g.projectedSubtotalCents,
      offAsaasSubtotal: fromCents(g.offAsaasSubtotalCents),
      offAsaasSubtotalCents: g.offAsaasSubtotalCents,
      totalAmount: fromCents(g.totalAmountCents),
      totalAmountCents: g.totalAmountCents,
      paidAmount: fromCents(g.paidAmountCents),
      paidAmountCents: g.paidAmountCents,
      openAmount: fromCents(g.openAmountCents),
      openAmountCents: g.openAmountCents,
      overdueAmount: fromCents(g.overdueAmountCents),
      overdueAmountCents: g.overdueAmountCents,
      charges: args.compact ? undefined : g.charges
    }))
    .sort((a, b) => b.totalAmountCents - a.totalAmountCents || a.clientName.localeCompare(b.clientName));

  const page = paginateList(allClients, { limit: args.limit ?? 50, cursor: args.cursor, maxLimit: 200 });

  return {
    metric: 'billing_by_client',
    dateBasis: built.dateBasis,
    period: built.period,
    timezone: DEFAULT_TIMEZONE,
    currency: DEFAULT_CURRENCY,
    asOf: getNowIsoBrt(),
    requestId,
    sourceState: asaas.sourceState || (asaas.configured ? 'synced' : 'asaas_not_configured'),
    lastSyncedAt: asaas.syncedAt || null,
    activeDefinitionUsed: built.activeDefinitionUsed,
    appliedFilters: {
      month: args.month || null,
      startDate: built.period.startDate,
      endDate: built.period.endDate,
      dateBasis: built.dateBasis,
      includeEstimatedCompetence: built.includeEstimatedCompetence,
      source: args.source || 'all',
      status: args.status || 'all',
      linkStatus: args.linkStatus || 'all',
      activeFilter: args.activeFilter || 'all',
      includeOffAsaas: args.includeOffAsaas !== false,
      includeProjectedSubscriptions: args.includeProjectedSubscriptions !== false,
      clientId: args.clientId || null,
      search: args.search || null
    },
    summary: {
      clientsCount: allClients.length,
      ...built.summary
    },
    unconfirmedCompetence: built.unconfirmedCompetence,
    ...(built.ambiguousCandidates.length > 0 ? { ambiguousCandidates: built.ambiguousCandidates } : {}),
    totalItems: page.totalItems,
    returnedCount: page.returnedCount,
    nextCursor: page.nextCursor,
    clients: page.items
  };
}
