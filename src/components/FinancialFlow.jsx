import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Clock,
  TrendingUp,
  TrendingDown,
  Calendar,
  ExternalLink,
  Search,
  X,
  CreditCard,
  Repeat,
  ChevronRight,
  AlertCircle,
  BellRing,
  Plus,
  Edit3,
  Trash2,
  Percent,
  Receipt,
  EyeOff,
  Eye,
  RotateCcw,
  MessageCircle,
  Ban,
  Download,
  ArrowDownUp
} from 'lucide-react';
import {
  syncAsaasSnapshotIfNeeded,
  ASAAS_SNAPSHOT_UPDATED_EVENT,
  fetchAsaasFinancialTransactions,
  advanceDateByAsaasCycle,
  fetchLatestIpca12m,
  renewAsaasSubscription
} from '../utils/asaasIntegration';
import { formatCpfCnpj } from '../utils/cnpjLookup';
import PrivacyToggle from './PrivacyToggle';
import ExtraRevenueModal, { DEFAULT_REVENUE_CATEGORIES, DEFAULT_EXPENSE_CATEGORIES } from './ExtraRevenueModal';
import AsaasReconciliationModal, { IGNORED_TX_STORAGE_KEY } from './AsaasReconciliationModal';

const SNAPSHOT_CACHE_KEY = 'raffa_asaas_financial_snapshot_v1';

const EXPENSE_CATEGORIES = DEFAULT_EXPENSE_CATEGORIES;

const CYCLE_LABELS = {
  WEEKLY: 'Semanal',
  BIWEEKLY: 'Quinzenal',
  MONTHLY: 'Mensal',
  BIMONTHLY: 'Bimestral',
  QUARTERLY: 'Trimestral',
  SEMIANNUALLY: 'Semestral',
  YEARLY: 'Anual'
};

const BILLING_TYPE_LABELS = {
  BOLETO: 'Boleto / PIX',
  PIX: 'PIX',
  CREDIT_CARD: 'Cartão de Crédito',
  DEBIT_CARD: 'Cartão de Débito',
  TRANSFER: 'Transferência',
  DEPOSIT: 'Depósito',
  UNDEFINED: 'A escolher'
};

const RECEIVED_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

function formatCurrency(val) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);
}

function formatDateBr(iso) {
  if (!iso || !iso.includes('-')) return '-';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatMonthLabelPT(ym, short = false) {
  if (!ym || !ym.includes('-')) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  if (isNaN(y) || isNaN(m)) return ym;
  const d = new Date(y, m - 1, 1);
  if (short) {
    const mon = d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
    return `${mon.charAt(0).toUpperCase() + mon.slice(1)}/${String(y).slice(-2)}`;
  }
  const full = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return full.charAt(0).toUpperCase() + full.slice(1);
}

function getDaysUntil(isoDate) {
  if (!isoDate || !isoDate.includes('-')) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function getMonthRangeKeys(monthsPast = 3, monthsFuture = 6) {
  const now = new Date();
  const keys = [];
  for (let i = -monthsPast; i <= monthsFuture; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

function getMonthDiff(startYm, targetYm) {
  if (!startYm || !targetYm || !startYm.includes('-') || !targetYm.includes('-')) return -999;
  const [sY, sM] = startYm.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  return (tY - sY) * 12 + (tM - sM);
}

function addMonthsYm(startYm, delta) {
  if (!startYm || !startYm.includes('-')) return '';
  const [y, m] = startYm.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function getMonthsBetween(startYm, endYm) {
  if (!startYm || !endYm) return [];
  const diff = getMonthDiff(startYm, endYm);
  if (diff < 0) return [startYm];
  const capped = Math.min(diff, 36);
  const list = [];
  for (let i = 0; i <= capped; i++) {
    list.push(addMonthsYm(startYm, i));
  }
  return list;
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
  // 'monthly' (recorrente contínuo, com endMonth opcional)
  if (exp.endMonth && targetYm > exp.endMonth) return false;
  return true;
}

function normalizeTextKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanDocDigits(str) {
  return String(str || '').replace(/\D/g, '');
}

function resolveAsaasCustomerId(localClient, customersMap) {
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

function getStatusBadge(item) {
  if (item.source === 'projection') {
    return {
      label: item.assumedRenewal ? 'Projeção (Renovação)' : 'Projeção Assinatura',
      className: 'bg-indigo-50 text-indigo-700 border-indigo-200'
    };
  }
  if (item.subSource === 'local_fixed') {
    return {
      label: 'Fixo (Fora Asaas)',
      className: 'bg-teal-50 text-teal-800 border-teal-200'
    };
  }
  if (item.source === 'extra_revenue') {
    return {
      label: 'Receita Extra',
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200'
    };
  }
  if (RECEIVED_STATUSES.includes(item.status)) {
    return {
      label: 'Recebido',
      className: 'bg-green-50 text-green-700 border-green-200'
    };
  }
  if (item.status === 'OVERDUE') {
    return {
      label: 'Em Atraso',
      className: 'bg-red-50 text-red-700 border-red-200'
    };
  }
  return {
    label: 'A Receber',
    className: 'bg-amber-50 text-amber-800 border-amber-200'
  };
}

function buildFirstRenewalDescription({ baseDescription, oldValue, newValue, ipcaPct, extraPct, ipcaCompetencia }) {
  const totalPct = (Number(ipcaPct) || 0) + (Number(extraPct) || 0);
  const pctStr = totalPct.toFixed(2).replace('.', ',');
  const ipcaStr = (Number(ipcaPct) || 0).toFixed(2).replace('.', ',');
  const extraStr = (Number(extraPct) || 0).toFixed(2).replace('.', ',');
  const compPart = ipcaCompetencia ? ` ref. ${ipcaCompetencia}` : '';
  const detailPct = (Number(extraPct) || 0) > 0
    ? `IPCA 12m${compPart}: ${ipcaStr}% + ${extraStr}% adicional`
    : `IPCA 12m${compPart}: ${ipcaStr}%`;

  const base = (baseDescription || 'Prestação de Serviços Mensal').trim();
  return `RENOVAÇÃO CONTRATUAL — Reajuste aplicado: ${pctStr}% (${detailPct}) | Valor anterior: ${formatCurrency(oldValue)} -> Novo valor: ${formatCurrency(newValue)}. ${base}`;
}

export default function FinancialFlow({
  clients = [],
  extraRevenues = [],
  revenueCategories = DEFAULT_REVENUE_CATEGORIES,
  expenseCategories = DEFAULT_EXPENSE_CATEGORIES,
  asaasConfigured = false,
  onAddExtraRevenue,
  onAddExtraRevenuesBulk,
  onUpdateExtraRevenue,
  onDeleteExtraRevenue,
  expenses = [],
  onAddExpense,
  onAddExpensesBulk,
  onUpdateExpense,
  onDeleteExpense,
  excludedProjectionSubs = [],
  onToggleExcludeProjectionSub,
  cancelledSubs = [],
  onMarkSubCancelled,
  whatsappAlertsConfig = {},
  onSaveWhatsappAlertsConfig,
  companyPhone = '',
  freelancers = [],
  freelancerTasks = [],
  onNavigateToTab,
  onRenewalAlertCountChange
}) {
  const activeExpenseCategories = (Array.isArray(expenseCategories) && expenseCategories.length > 0)
    ? expenseCategories
    : EXPENSE_CATEGORIES;
  const [isExtraRevenueModalOpen, setIsExtraRevenueModalOpen] = useState(false);
  const [reconcileModalMode, setReconcileModalMode] = useState(null); // null | 'expenses' | 'revenues'
  const [showExitedPrevMonth, setShowExitedPrevMonth] = useState(true);
  const [reconcilingExtraItemId, setReconcilingExtraItemId] = useState(null);
  const [selectedPaymentToReconcile, setSelectedPaymentToReconcile] = useState('');
  const [pendingAsaasExpensesInfo, setPendingAsaasExpensesInfo] = useState(null);
  const [isAutoReconcilePromptOpen, setIsAutoReconcilePromptOpen] = useState(false);
  const nowObj = useMemo(() => new Date(), []);
  const currentYear = nowObj.getFullYear();
  const currentMonthKey = `${currentYear}-${String(nowObj.getMonth() + 1).padStart(2, '0')}`;
  const prevMonthKey = useMemo(() => addMonthsYm(currentMonthKey, -1), [currentMonthKey]);

  const [snapshot, setSnapshot] = useState(() => {
    try {
      const raw = localStorage.getItem(SNAPSHOT_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');

  // Filtros gerais do topo: 'current_month' | 'prev_month' | 'select_month' | 'custom_range'
  const [periodFilter, setPeriodFilter] = useState('current_month');
  const [selectedMonth, setSelectedMonth] = useState(currentMonthKey);
  const [customStartDate, setCustomStartDate] = useState(`${currentYear}-01-01`);
  const [customEndDate, setCustomEndDate] = useState(`${currentYear}-12-31`);

  // Horizonte do gráfico de linhas (padrão: 3 meses atrás e 6 meses à frente)
  const [futureHorizon, setFutureHorizon] = useState(6); // 6 | 12
  const [activeSubTab, setActiveSubTab] = useState('month'); // 'month' | 'subscriptions' | 'expenses' | 'dre'
  const [monthViewMode, setMonthViewMode] = useState('clients'); // 'clients' | 'charges'
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [renewalWindowDays, setRenewalWindowDays] = useState(30); // 30 | 60
  const [includeExtraRevenues, setIncludeExtraRevenues] = useState(true);
  const [includeFreelancerCosts, setIncludeFreelancerCosts] = useState(true);

  // Popup de detalhes ao clicar em um ponto do gráfico (sem hover instável!)
  const [chartMonthModalData, setChartMonthModalData] = useState(null);

  // Modal de configuração de Alertas Automáticos WhatsApp
  const [isAlertsModalOpen, setIsAlertsModalOpen] = useState(false);
  const [alertEnabled, setAlertEnabled] = useState(Boolean(whatsappAlertsConfig?.enabled));
  const [alertPhone, setAlertPhone] = useState(whatsappAlertsConfig?.phone || companyPhone || '');
  const [alertOverdue, setAlertOverdue] = useState(whatsappAlertsConfig?.notifyOverdue !== false);
  const [alertRenewals, setAlertRenewals] = useState(whatsappAlertsConfig?.notifyRenewals !== false);
  const [isTestingAlerts, setIsTestingAlerts] = useState(false);
  const [alertFeedback, setAlertFeedback] = useState(null);

  useEffect(() => {
    setAlertEnabled(Boolean(whatsappAlertsConfig?.enabled));
    setAlertPhone(whatsappAlertsConfig?.phone || companyPhone || '');
    setAlertOverdue(whatsappAlertsConfig?.notifyOverdue !== false);
    setAlertRenewals(whatsappAlertsConfig?.notifyRenewals !== false);
  }, [whatsappAlertsConfig, companyPhone]);

  const detailsSectionRef = React.useRef(null);
  const scrollToDetails = () => {
    setTimeout(() => {
      detailsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // Modal de detalhes de cliente
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);
  const [customerModalScope, setCustomerModalScope] = useState('period'); // 'period' | 'all'

  // Modal de Renovação de Assinatura (com IPCA 12m automático)
  const [renewingSub, setRenewingSub] = useState(null);
  const [ipcaLoading, setIpcaLoading] = useState(false);
  const [ipcaInfo, setIpcaInfo] = useState(null); // { value, competencia, date }
  const [renewIpcaPct, setRenewIpcaPct] = useState('0');
  const [renewExtraPct, setRenewExtraPct] = useState('0');
  const [renewNewValue, setRenewNewValue] = useState('');
  const [renewCustomValueEdited, setRenewCustomValueEdited] = useState(false);
  const [renewPaymentsCount, setRenewPaymentsCount] = useState('12');
  const [renewFirstDueDate, setRenewFirstDueDate] = useState('');
  const [renewCycle, setRenewCycle] = useState('MONTHLY');
  const [renewBillingType, setRenewBillingType] = useState('BOLETO');
  const [renewFirstDesc, setRenewFirstDesc] = useState('');
  const [renewFirstDescEdited, setRenewFirstDescEdited] = useState(false);
  const [renewStandardDesc, setRenewStandardDesc] = useState('');
  const [isSubmittingRenewal, setIsSubmittingRenewal] = useState(false);

  // Modal / Form de Custos & Despesas
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState(null);
  const [expDesc, setExpDesc] = useState('');
  const [expCategory, setExpCategory] = useState(EXPENSE_CATEGORIES[1]);
  const [expAmount, setExpAmount] = useState('');
  const [expRecurrence, setExpRecurrence] = useState('monthly'); // 'monthly' | 'once' | 'period'
  const [expStartMonth, setExpStartMonth] = useState(currentMonthKey);
  const [expEndMonth, setExpEndMonth] = useState('');
  const [expMonthsCount, setExpMonthsCount] = useState('3');

  const hasAsaasToken = Boolean(asaasConfigured);
  const excludedSubSet = useMemo(() => new Set(excludedProjectionSubs || []), [excludedProjectionSubs]);
  const cancelledSubSet = useMemo(() => new Set(cancelledSubs || []), [cancelledSubs]);

  const handleSyncAsaas = async (force = true) => {
    setIsSyncing(true);
    setSyncError('');
    try {
      const stamped = await syncAsaasSnapshotIfNeeded({ force });
      if (stamped) setSnapshot(stamped);
    } catch (err) {
      setSyncError(err.message || 'Erro ao sincronizar dados financeiros do Asaas.');
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    const onSnapshotUpdated = (ev) => {
      if (ev?.detail) setSnapshot(ev.detail);
    };
    window.addEventListener(ASAAS_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    return () => window.removeEventListener(ASAAS_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
  }, []);

  useEffect(() => {
    // Sincroniza automaticamente ao abrir a aba (se cache ausente ou com mais de 3 min)
    if (hasAsaasToken && !isSyncing) {
      handleSyncAsaas(false);
    }
  }, [hasAsaasToken]);

  // Lista de meses para o seletor amigável (14 meses atrás até +12 meses à frente)
  const selectableMonthsList = useMemo(() => getMonthRangeKeys(14, 12), []);

  // 3 meses para trás + 6 (ou 12) meses para frente no gráfico
  const chartMonthKeys = useMemo(() => getMonthRangeKeys(3, futureHorizon), [futureHorizon]);

  // Meses ativos e intervalo exato de datas conforme o filtro geral do topo
  const { activePeriodMonths, customDateRange } = useMemo(() => {
    if (periodFilter === 'current_month') {
      return { activePeriodMonths: [currentMonthKey], customDateRange: null };
    }
    if (periodFilter === 'prev_month') {
      return { activePeriodMonths: [prevMonthKey], customDateRange: null };
    }
    if (periodFilter === 'select_month') {
      return { activePeriodMonths: [selectedMonth || currentMonthKey], customDateRange: null };
    }
    const sDate = customStartDate <= customEndDate ? customStartDate : customEndDate;
    const eDate = customStartDate <= customEndDate ? customEndDate : customStartDate;
    const sYm = (sDate || currentMonthKey).slice(0, 7);
    const eYm = (eDate || currentMonthKey).slice(0, 7);
    return {
      activePeriodMonths: getMonthsBetween(sYm, eYm),
      customDateRange: { start: sDate, end: eDate }
    };
  }, [periodFilter, currentMonthKey, prevMonthKey, selectedMonth, customStartDate, customEndDate]);

  const activePeriodLabel = useMemo(() => {
    if (periodFilter === 'custom_range' && customDateRange) {
      return `${formatDateBr(customDateRange.start)} até ${formatDateBr(customDateRange.end)}`;
    }
    if (activePeriodMonths.length === 1) {
      return formatMonthLabelPT(activePeriodMonths[0]);
    }
    const first = activePeriodMonths[0];
    const last = activePeriodMonths[activePeriodMonths.length - 1];
    return `${formatMonthLabelPT(first, true)} até ${formatMonthLabelPT(last, true)} (${activePeriodMonths.length} meses)`;
  }, [periodFilter, customDateRange, activePeriodMonths]);

  // União de todos os meses que precisamos calcular (gráfico + período filtrado + mês anterior para radar de saídas)
  const allComputedMonthKeys = useMemo(() => {
    const set = new Set([...chartMonthKeys, ...activePeriodMonths]);
    if (activePeriodMonths.length === 1) {
      set.add(addMonthsYm(activePeriodMonths[0], -1));
    }
    return Array.from(set).sort();
  }, [chartMonthKeys, activePeriodMonths]);

  // Assinaturas enriquecidas + alertas de renovação (inclui vencidas não renovadas e para automaticamente quando renovada ou marcada como cancelada)
  const { subscriptionsWithAlerts, expiringSoonCount30, expiringSoonList, mrrTotal } = useMemo(() => {
    const subs = snapshot?.subscriptions || [];
    const activeOnlySubs = subs.filter(s => s.status === 'ACTIVE');
    let mrr = 0;

    const enriched = subs.map(sub => {
      const isCancelled = cancelledSubSet.has(sub.id);
      const isExcluded = isCancelled || excludedSubSet.has(sub.id);
      const cycleMultiplier = {
        WEEKLY: 4.33,
        BIWEEKLY: 2.16,
        MONTHLY: 1,
        BIMONTHLY: 0.5,
        QUARTERLY: 1 / 3,
        SEMIANNUALLY: 1 / 6,
        YEARLY: 1 / 12
      }[String(sub.cycle || 'MONTHLY').toUpperCase()] || 1;
      if (sub.status === 'ACTIVE' && !isExcluded) {
        mrr += (parseFloat(sub.value) || 0) * cycleMultiplier;
      }

      const endDateRef = sub.endDate || sub.computedEndDate || (sub.status !== 'ACTIVE' ? (sub.lastPaymentDueDate || sub.nextDueDate) : null) || null;
      const daysUntilEnd = endDateRef ? getDaysUntil(endDateRef) : null;

      // Verifica se o cliente JÁ tem outra assinatura ACTIVE que realmente substitui/renova ESTA assinatura
      // (evita que uma assinatura menor paralela do mesmo cliente, ex: hospedagem, esconda o alerta de renovação da assinatura maior!)
      const subVal = parseFloat(sub.value) || 0;
      const endRefMs = endDateRef ? Date.parse(`${endDateRef}T12:00:00`) : null;
      const alreadyRenewed = !!(endDateRef && activeOnlySubs.some(other => {
        if (other.id === sub.id || other.customer !== sub.customer) return false;
        const otherVal = parseFloat(other.value) || 0;
        // Valor compatível com renovação (entre 65% e 200% do contrato original)
        if (subVal > 0 && (otherVal < subVal * 0.65 || otherVal > subVal * 2.0)) return false;
        // Assinatura paralela criada muito antes (> 60 dias antes do término) não é renovação
        if (other.dateCreated && endRefMs) {
          const otherCreatedMs = Date.parse(`${String(other.dateCreated).slice(0, 10)}T12:00:00`);
          if (Number.isFinite(otherCreatedMs) && (endRefMs - otherCreatedMs) > 60 * 86400000) {
            return false;
          }
        }
        return Boolean(
          (other.nextDueDate && other.nextDueDate > endDateRef) ||
          (other.dateCreated && sub.dateCreated && other.dateCreated > sub.dateCreated)
        );
      }));

      const isExpiring30 = !isCancelled && !alreadyRenewed && daysUntilEnd !== null && daysUntilEnd <= 30;
      const isExpiringWindow = !isCancelled && !alreadyRenewed && daysUntilEnd !== null && daysUntilEnd <= renewalWindowDays;

      return {
        ...sub,
        isCancelled,
        isExcluded,
        alreadyRenewed,
        endDateRef,
        daysUntilEnd,
        isExpiring30,
        isExpiringWindow
      };
    });

    enriched.sort((a, b) => {
      if (a.isCancelled !== b.isCancelled) return a.isCancelled ? 1 : -1;
      if (a.isExcluded !== b.isExcluded) return a.isExcluded ? 1 : -1;
      if (a.daysUntilEnd !== null && b.daysUntilEnd === null) return -1;
      if (a.daysUntilEnd === null && b.daysUntilEnd !== null) return 1;
      if (a.daysUntilEnd !== null && b.daysUntilEnd !== null && a.daysUntilEnd !== b.daysUntilEnd) {
        return a.daysUntilEnd - b.daysUntilEnd;
      }
      return (b.value || 0) - (a.value || 0);
    });

    return {
      subscriptionsWithAlerts: enriched,
      expiringSoonCount30: enriched.filter(s => s.isExpiring30).length,
      expiringSoonList: enriched.filter(s => s.isExpiringWindow),
      mrrTotal: mrr
    };
  }, [snapshot, renewalWindowDays, excludedSubSet, cancelledSubSet]);

  useEffect(() => {
    if (onRenewalAlertCountChange) {
      onRenewalAlertCountChange(expiringSoonCount30);
    }
  }, [expiringSoonCount30, onRenewalAlertCountChange]);

  // Motor completo: Receitas (Asaas + Projeção contínua + Receitas Extras) + Custos (Manuais + Freelancers)
  const { monthlyDataMap, chartSeries, allFlowItems } = useMemo(() => {
    const payments = snapshot?.payments || [];
    const subscriptions = snapshot?.subscriptions || [];
    const monthSet = new Set(allComputedMonthKeys);
    const maxYm = allComputedMonthKeys[allComputedMonthKeys.length - 1] || currentMonthKey;

    const map = {};
    allComputedMonthKeys.forEach(ym => {
      map[ym] = {
        monthKey: ym,
        label: formatMonthLabelPT(ym),
        shortLabel: formatMonthLabelPT(ym, true),
        received: 0,
        pending: 0,
        overdue: 0,
        projected: 0,
        extra: 0,
        grossTotal: 0,
        expensesManual: 0,
        expensesFreelancers: 0,
        expensesTotal: 0,
        netProfit: 0,
        profitMargin: 0,
        items: [],
        expenseItems: []
      };
    });

    // Mapeia clientes locais -> Asaas e conciliações já vinculadas (projeção manual <-> pagamento real Asaas)
    const customersMap = snapshot?.customersMap || {};
    const localClientToAsaasMap = new Map();
    (clients || []).forEach(c => {
      const matchedId = resolveAsaasCustomerId(c, customersMap);
      if (matchedId) localClientToAsaasMap.set(c.id, matchedId);
    });

    const reconciledPaymentOverrideMap = new Map();
    if (Array.isArray(extraRevenues)) {
      extraRevenues.forEach(rev => {
        if (!rev?.reconciledMonths || typeof rev.reconciledMonths !== 'object') return;
        const localClient = (clients || []).find(c => c.id === rev.clientId);
        const matchedAsaasId = localClient ? localClientToAsaasMap.get(localClient.id) : null;
        const asaasCust = matchedAsaasId ? customersMap[matchedAsaasId] : null;
        const targetCustomerId = matchedAsaasId || (rev.clientId ? `local-${rev.clientId}` : null);
        const targetCustomerName = asaasCust?.name || localClient?.name || null;
        const targetCustomerCnpj = asaasCust?.cpfCnpj || localClient?.cnpj || '';

        Object.entries(rev.reconciledMonths).forEach(([recYm, recInfo]) => {
          if (recInfo?.paymentId) {
            reconciledPaymentOverrideMap.set(recInfo.paymentId, {
              extraRevenueId: rev.id,
              extraDescription: rev.description,
              monthKey: recYm,
              targetCustomerId,
              targetCustomerName,
              targetCustomerCnpj
            });
          }
        });
      });
    }

    // Rastreia cobranças já emitidas por assinatura e por cliente+mês para evitar duplicar quando houver renovação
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
      if (!monthSet.has(ym)) return;

      const val = parseFloat(p.value) || 0;
      const bucket = map[ym];
      const recOverride = reconciledPaymentOverrideMap.get(p.id);
      const itemObj = recOverride && recOverride.targetCustomerId
        ? {
            ...p,
            customer: recOverride.targetCustomerId,
            customerName: recOverride.targetCustomerName || p.customerName,
            customerCnpj: recOverride.targetCustomerCnpj || p.customerCnpj,
            originalPayerName: p.customerName,
            reconciledFromExtraId: recOverride.extraRevenueId,
            reconciledMonthKey: recOverride.monthKey || ym,
            monthKey: ym,
            source: 'payment'
          }
        : { ...p, monthKey: ym, source: 'payment' };

      bucket.items.push(itemObj);

      if (RECEIVED_STATUSES.includes(p.status)) {
        bucket.received += val;
      } else if (p.status === 'OVERDUE') {
        bucket.overdue += val;
      } else {
        bucket.pending += val;
      }
    });

    // 2. Projeção futura das assinaturas ativas:
    // Por padrão, TODAS as assinaturas (mesmo as que vão vencer) continuam projetadas com valor atual,
    // a menos que o usuário exclua da projeção ou já tenha renovado (outra assinatura/cobrança futura para o mesmo cliente).
    // Ordenamos assinaturas por nextDueDate mais recente / maior valor para que, em caso de renovação, a nova prevaleça.
    const sortedSubsForProj = [...subscriptions].sort((a, b) => (b.dateCreated || '').localeCompare(a.dateCreated || ''));
    const projectedCustomerSubMonths = new Set();

    sortedSubsForProj.forEach(sub => {
      if (sub.status !== 'ACTIVE' || excludedSubSet.has(sub.id) || cancelledSubSet.has(sub.id)) return;
      const val = parseFloat(sub.value) || 0;
      if (!sub.nextDueDate || val <= 0) return;

      const endLimitDate = sub.endDate || sub.computedEndDate || null;
      let cursorDate = sub.nextDueDate;

      for (let step = 0; step < 36; step++) {
        if (!cursorDate) break;
        const ym = cursorDate.slice(0, 7);
        if (ym > maxYm) break;

        if (monthSet.has(ym) && ym >= currentMonthKey) {
          const isAfterEnd = !!(endLimitDate && cursorDate > endLimitDate);
          const subKey = `${sub.id}___${ym}`;
          const custKey = `${sub.customer}___${ym}`;

          // Se já passou do fim do contrato antigo, só projeta renovação presumida se o cliente ainda não tiver nova assinatura/cobrança naquele mês
          const skipBecauseAlreadyRenewed = isAfterEnd && (emittedCustomerFutureMonths.has(custKey) || projectedCustomerSubMonths.has(custKey));

          if (!emittedSubMonths.has(subKey) && !skipBecauseAlreadyRenewed) {
            map[ym].projected += val;
            map[ym].items.push({
              id: `proj-${sub.id}-${cursorDate}`,
              customer: sub.customer,
              customerName: sub.customerName,
              customerCnpj: sub.customerCnpj,
              subscription: sub.id,
              value: val,
              billingType: sub.billingType,
              status: 'PROJECTED',
              dueDate: cursorDate,
              description: `${sub.description || 'Assinatura Mensal'} (${CYCLE_LABELS[sub.cycle] || 'Mensal'})`,
              invoiceUrl: '',
              monthKey: ym,
              source: 'projection',
              assumedRenewal: isAfterEnd
            });
            emittedSubMonths.add(subKey);
            projectedCustomerSubMonths.add(custKey);
          }
        }

        cursorDate = advanceDateByAsaasCycle(cursorDate, sub.cycle, 1);
      }
    });

    // 2b. Calcula numeração da parcela da assinatura (ex: 1/10 ou #3) para cobranças e projeções
    const subById = new Map(subscriptions.map(s => [s.id, s]));
    const subSequenceItems = new Map();
    payments.forEach(p => {
      if (!p.subscription || !p.dueDate) return;
      if (!subSequenceItems.has(p.subscription)) subSequenceItems.set(p.subscription, []);
      subSequenceItems.get(p.subscription).push({ id: p.id, dueDate: p.dueDate, source: 'payment' });
    });
    allComputedMonthKeys.forEach(ym => {
      map[ym].items.forEach(item => {
        if (item.source === 'projection' && item.subscription && item.dueDate) {
          if (!subSequenceItems.has(item.subscription)) subSequenceItems.set(item.subscription, []);
          subSequenceItems.get(item.subscription).push({ id: item.id, dueDate: item.dueDate, source: 'projection' });
        }
      });
    });

    const itemInstallmentLabelMap = new Map();
    subSequenceItems.forEach((list, subId) => {
      const sub = subById.get(subId);
      const sorted = [...list].sort((a, b) => {
        const cmp = (a.dueDate || '').localeCompare(b.dueDate || '');
        if (cmp !== 0) return cmp;
        return String(a.id || '').localeCompare(String(b.id || ''));
      });
      const maxP = Number(sub?.maxPayments) > 0 ? Number(sub.maxPayments) : null;
      let seqOffset = 0;
      if (maxP && typeof sub?.remainingPayments === 'number' && sub.remainingPayments >= 0 && sub.nextDueDate) {
        const paidBeforeNext = Math.max(0, maxP - sub.remainingPayments);
        const knownBeforeNext = sorted.filter(x => x.source === 'payment' && x.dueDate < sub.nextDueDate).length;
        seqOffset = Math.max(0, paidBeforeNext - knownBeforeNext);
      }
      sorted.forEach((entry, idx) => {
        const seqNum = idx + 1 + seqOffset;
        const label = maxP ? `${seqNum}/${maxP}` : `#${seqNum}`;
        itemInstallmentLabelMap.set(entry.id, label);
      });
    });

    allComputedMonthKeys.forEach(ym => {
      map[ym].items.forEach(item => {
        if (item.subscription && itemInstallmentLabelMap.has(item.id)) {
          item.subInstallmentLabel = itemInstallmentLabelMap.get(item.id);
        }
      });
    });

    // 3. Receitas Extras locais (unificadas ao cliente Asaas quando houver correspondência por ID/CNPJ/Nome)
    if (includeExtraRevenues && Array.isArray(extraRevenues)) {
      allComputedMonthKeys.forEach(ym => {
        extraRevenues.forEach(rev => {
          if (!isRevenueActiveInMonth(rev, ym)) return;
          // Se esta projeção já foi conciliada com uma cobrança real do Asaas neste mês, não duplica
          if (rev.reconciledMonths && rev.reconciledMonths[ym]) return;
          const val = parseFloat(rev.amount) || 0;
          if (val <= 0) return;
          const localClient = clients.find(c => c.id === rev.clientId);
          const matchedAsaasId = localClient ? localClientToAsaasMap.get(localClient.id) : null;
          const asaasCust = matchedAsaasId ? customersMap[matchedAsaasId] : null;
          map[ym].extra += val;
          map[ym].items.push({
            id: `extra-${rev.id}-${ym}`,
            extraRevenueId: rev.id,
            customer: matchedAsaasId || `local-${rev.clientId}`,
            customerName: asaasCust?.name || localClient?.name || 'Cliente Local',
            customerCnpj: asaasCust?.cpfCnpj || localClient?.cnpj || '',
            subscription: null,
            value: val,
            billingType: 'UNDEFINED',
            status: 'EXTRA',
            dueDate: `${ym}-10`,
            description: `${rev.description} (${rev.category})`,
            invoiceUrl: '',
            monthKey: ym,
            source: 'extra_revenue'
          });
        });
      });
    }

    // 3b. Contratos Fixos Locais (clientes ativos com Fee Fixo que NÃO estão no Asaas, ex: Blue Smoke)
    if (includeExtraRevenues && Array.isArray(clients)) {
      const offAsaasFixedClients = clients.filter(c => {
        if (c.isActive === false) return false;
        if (c.contractType !== 'fixed' && c.contractType !== 'hybrid') return false;
        const fee = parseFloat(c.fixedFee) || 0;
        if (fee <= 0) return false;
        return !localClientToAsaasMap.has(c.id);
      });

      allComputedMonthKeys.forEach(ym => {
        offAsaasFixedClients.forEach(localClient => {
          const fee = parseFloat(localClient.fixedFee) || 0;
          // Evita duplicidade caso o usuário já tenha lançado uma receita recorrente mensal de mesmo valor
          const hasMatchingRecurringExtra = (extraRevenues || []).some(rev =>
            rev.clientId === localClient.id &&
            rev.recurrence === 'monthly' &&
            isRevenueActiveInMonth(rev, ym) &&
            Math.abs((parseFloat(rev.amount) || 0) - fee) < 0.01
          );
          if (hasMatchingRecurringExtra) return;

          map[ym].extra += fee;
          map[ym].items.push({
            id: `local-fixed-${localClient.id}-${ym}`,
            customer: `local-${localClient.id}`,
            customerName: localClient.name || 'Cliente Local',
            customerCnpj: localClient.cnpj || '',
            subscription: null,
            value: fee,
            billingType: 'UNDEFINED',
            status: 'EXTRA',
            dueDate: `${ym}-10`,
            description: 'Fee Fixo Mensal (Contrato fora do Asaas)',
            invoiceUrl: '',
            monthKey: ym,
            source: 'extra_revenue',
            subSource: 'local_fixed'
          });
        });
      });
    }

    // 4. Custos / Despesas manuais (recorrentes e pontuais)
    allComputedMonthKeys.forEach(ym => {
      (expenses || []).forEach(exp => {
        if (!isExpenseActiveInMonth(exp, ym)) return;
        const val = parseFloat(exp.amount) || 0;
        if (val <= 0) return;
        map[ym].expensesManual += val;
        map[ym].expenseItems.push({
          ...exp,
          amount: val,
          monthKey: ym,
          source: 'manual'
        });
      });
    });

    // 5. Custos automáticos de Freelancers (módulo Prestadores)
    if (includeFreelancerCosts && Array.isArray(freelancerTasks) && freelancerTasks.length > 0) {
      const freelaMap = new Map((freelancers || []).map(f => [f.id, f]));
      freelancerTasks.forEach(task => {
        const refDate = task.paymentDate || task.actualDeliveryDate || task.expectedDueDate || task.requestDate;
        if (!refDate || !String(refDate).includes('-')) return;
        const ym = String(refDate).slice(0, 7);
        if (!monthSet.has(ym)) return;

        const freela = freelaMap.get(task.freelancerId);
        const rate = parseFloat(freela?.hourlyRate) || 0;
        const hrs = parseFloat(task.hours) || 0;
        const val = task.paymentValue ? parseFloat(task.paymentValue) : (hrs * rate);
        if (!val || val <= 0) return;

        map[ym].expensesFreelancers += val;
        map[ym].expenseItems.push({
          id: `freela-task-${task.id}`,
          description: `${task.title || 'Demanda Freelancer'} (${freela?.name || 'Prestador'})`,
          category: 'Freelancers / Prestadores',
          amount: val,
          recurrence: 'once',
          startMonth: ym,
          monthKey: ym,
          source: 'freelancer_task',
          status: task.status
        });
      });
    }

    // Consolida totais de cada mês
    allComputedMonthKeys.forEach(ym => {
      const b = map[ym];
      b.grossTotal = b.received + b.pending + b.overdue + b.projected + b.extra;
      b.expensesTotal = b.expensesManual + b.expensesFreelancers;
      b.netProfit = b.grossTotal - b.expensesTotal;
      b.profitMargin = b.grossTotal > 0 ? (b.netProfit / b.grossTotal) * 100 : 0;
      b.items.sort((a, bItem) => (a.dueDate || '').localeCompare(bItem.dueDate || ''));
    });

    const chartList = chartMonthKeys.map(ym => map[ym]).filter(Boolean);
    const flatItems = allComputedMonthKeys.flatMap(ym => map[ym]?.items || []);
    return { monthlyDataMap: map, chartSeries: chartList, allFlowItems: flatItems };
  }, [
    snapshot,
    allComputedMonthKeys,
    chartMonthKeys,
    currentMonthKey,
    excludedSubSet,
    cancelledSubSet,
    includeExtraRevenues,
    extraRevenues,
    clients,
    expenses,
    includeFreelancerCosts,
    freelancers,
    freelancerTasks
  ]);

  // Agregado do período selecionado nos filtros gerais do topo (respeitando datas exatas no Período Personalizado)
  const activePeriodData = useMemo(() => {
    const agg = {
      received: 0,
      pending: 0,
      overdue: 0,
      projected: 0,
      extra: 0,
      grossTotal: 0,
      expensesManual: 0,
      expensesFreelancers: 0,
      expensesTotal: 0,
      netProfit: 0,
      profitMargin: 0,
      items: [],
      expenseItems: []
    };

    activePeriodMonths.forEach(ym => {
      const m = monthlyDataMap[ym];
      if (!m) return;

      const filteredItemsForMonth = customDateRange
        ? m.items.filter(item => {
            if (!item.dueDate) return true;
            return item.dueDate >= customDateRange.start && item.dueDate <= customDateRange.end;
          })
        : m.items;

      filteredItemsForMonth.forEach(item => {
        const val = parseFloat(item.value) || 0;
        if (item.source === 'projection') agg.projected += val;
        else if (item.source === 'extra_revenue') agg.extra += val;
        else if (RECEIVED_STATUSES.includes(item.status)) agg.received += val;
        else if (item.status === 'OVERDUE') agg.overdue += val;
        else agg.pending += val;
      });

      agg.items.push(...filteredItemsForMonth);
      agg.expensesManual += m.expensesManual;
      agg.expensesFreelancers += m.expensesFreelancers;
      agg.expensesTotal += m.expensesTotal;
      agg.expenseItems.push(...m.expenseItems);
    });

    agg.grossTotal = agg.received + agg.pending + agg.overdue + agg.projected + agg.extra;
    agg.netProfit = agg.grossTotal - agg.expensesTotal;
    agg.profitMargin = agg.grossTotal > 0 ? (agg.netProfit / agg.grossTotal) * 100 : 0;
    agg.items.sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));
    return agg;
  }, [activePeriodMonths, monthlyDataMap, customDateRange]);

  // Filtragem dos itens do período selecionado
  const filteredPeriodItems = useMemo(() => {
    return (activePeriodData.items || []).filter(item => {
      if (statusFilter === 'received' && !RECEIVED_STATUSES.includes(item.status)) return false;
      if (statusFilter === 'pending' && !(item.source === 'payment' && !RECEIVED_STATUSES.includes(item.status) && item.status !== 'OVERDUE')) return false;
      if (statusFilter === 'overdue' && item.status !== 'OVERDUE') return false;
      if (statusFilter === 'projection' && item.source !== 'projection' && item.source !== 'extra_revenue') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return (item.customerName || '').toLowerCase().includes(q) || (item.description || '').toLowerCase().includes(q);
      }
      return true;
    });
  }, [activePeriodData.items, statusFilter, searchQuery]);

  // Agrupamento por cliente no período selecionado
  const groupedPeriodClients = useMemo(() => {
    const map = new Map();
    filteredPeriodItems.forEach(item => {
      const key = item.customer || item.customerName;
      if (!map.has(key)) {
        map.set(key, {
          customerId: item.customer,
          customerName: item.customerName,
          customerCnpj: item.customerCnpj,
          total: 0,
          received: 0,
          pending: 0,
          overdue: 0,
          projected: 0,
          subscriptionBadges: [],
          items: []
        });
      }
      const g = map.get(key);
      g.total += item.value;
      if (item.source === 'projection' || item.source === 'extra_revenue') g.projected += item.value;
      else if (RECEIVED_STATUSES.includes(item.status)) g.received += item.value;
      else if (item.status === 'OVERDUE') g.overdue += item.value;
      else g.pending += item.value;
      if (item.subInstallmentLabel && !g.subscriptionBadges.includes(item.subInstallmentLabel)) {
        g.subscriptionBadges.push(item.subInstallmentLabel);
      }
      g.items.push(item);
    });
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filteredPeriodItems]);

  // Receitas / assinaturas presentes no mês anterior que NÃO aparecem no mês atual (churn total OU saída de assinatura específica)
  const exitedFromPrevMonth = useMemo(() => {
    if (activePeriodMonths.length !== 1 || statusFilter !== 'all') return [];
    const curYm = activePeriodMonths[0];
    const prevYm = addMonthsYm(curYm, -1);
    const prevBucket = monthlyDataMap[prevYm];
    const curBucket = monthlyDataMap[curYm];
    if (!prevBucket || !Array.isArray(prevBucket.items) || prevBucket.items.length === 0) return [];

    const curItems = (curBucket?.items || []).filter(item => (parseFloat(item.value) || 0) > 0);
    const activeCurKeys = new Set();
    const activeCurNames = new Set();
    const activeCurSubs = new Set();
    const curItemsByCustomer = new Map();

    curItems.forEach(item => {
      if (item.customer) {
        activeCurKeys.add(item.customer);
        if (!curItemsByCustomer.has(item.customer)) curItemsByCustomer.set(item.customer, []);
        curItemsByCustomer.get(item.customer).push(item);
      }
      if (item.customerName) activeCurNames.add(normalizeTextKey(item.customerName));
      if (item.subscription) activeCurSubs.add(item.subscription);
    });

    const exitedMap = new Map();
    const prevMonthLabel = formatMonthLabelPT(prevYm);
    const curMonthStart = `${curYm}-01`;

    prevBucket.items.forEach(item => {
      const val = parseFloat(item.value) || 0;
      if (val <= 0) return;
      const custKey = item.customer || item.customerName;
      const normName = normalizeTextKey(item.customerName);
      const clientStillActiveInCur = (item.customer && activeCurKeys.has(item.customer)) || (normName && activeCurNames.has(normName));

      if (!clientStillActiveInCur) {
        // Caso 1: Cliente inteiro saiu do mês
        const mapKey = `client::${custKey}`;
        if (!exitedMap.has(mapKey)) {
          exitedMap.set(mapKey, {
            key: mapKey,
            exitType: 'client',
            customerId: item.customer,
            customerName: item.customerName,
            customerCnpj: item.customerCnpj,
            exitedSubId: null,
            exitedDescription: '',
            prevTotal: 0,
            prevMonthLabel,
            items: []
          });
        }
        const g = exitedMap.get(mapKey);
        g.prevTotal += val;
        g.items.push(item);
      } else if (item.subscription && !activeCurSubs.has(item.subscription)) {
        // Caso 2: Cliente ainda tem outra cobrança/assinatura menor ativa no mês, mas ESTA assinatura saiu!
        // Evita falso positivo se houve renovação (nova cobrança/assinatura de valor semelhante no mês atual)
        const custCurItems = curItemsByCustomer.get(item.customer) || [];
        const hasReplacementInCur = custCurItems.some(ci => {
          if (ci.subscription === item.subscription) return true;
          const ciVal = parseFloat(ci.value) || 0;
          // Se há outra cobrança no mês atual com valor compatível (renovação com IPCA), considera substituída
          return ciVal >= val * 0.65 && ciVal <= val * 2.0 && ci.subscription !== item.subscription && !prevBucket.items.some(pi => pi.subscription && pi.subscription === ci.subscription);
        });
        if (hasReplacementInCur) return;

        const mapKey = `sub::${item.subscription}`;
        if (!exitedMap.has(mapKey)) {
          exitedMap.set(mapKey, {
            key: mapKey,
            exitType: 'subscription',
            customerId: item.customer,
            customerName: item.customerName,
            customerCnpj: item.customerCnpj,
            exitedSubId: item.subscription,
            exitedDescription: item.description || 'Assinatura',
            prevTotal: 0,
            prevMonthLabel,
            items: []
          });
        }
        const g = exitedMap.get(mapKey);
        g.prevTotal += val;
        g.items.push(item);
      }
    });

    const q = searchQuery.toLowerCase().trim();

    return Array.from(exitedMap.values())
      .filter(g => !q || (g.customerName || '').toLowerCase().includes(q) || (g.exitedDescription || '').toLowerCase().includes(q))
      .map(g => {
        const targetSubs = g.exitedSubId
          ? subscriptionsWithAlerts.filter(s => s.id === g.exitedSubId)
          : subscriptionsWithAlerts.filter(s => s.customer === g.customerId);
        let reason = 'Sem cobrança neste mês';
        if (targetSubs.some(s => s.isCancelled)) {
          reason = 'Assinatura cancelada';
        } else if (targetSubs.some(s => s.isExcluded)) {
          reason = 'Removida da projeção';
        } else if (targetSubs.some(s => s.endDateRef && s.endDateRef < curMonthStart)) {
          reason = 'Assinatura encerrada';
        } else if (g.items.every(i => i.source === 'extra_revenue')) {
          reason = 'Receita pontual no mês anterior';
        }
        return { ...g, reason };
      })
      .sort((a, b) => b.prevTotal - a.prevTotal);
  }, [activePeriodMonths, statusFilter, monthlyDataMap, searchQuery, subscriptionsWithAlerts]);

  // Intervalo de datas e IDs rastreados para o Modal de Conciliação do Extrato Asaas
  const reconcilePeriodBounds = useMemo(() => {
    if (customDateRange?.start && customDateRange?.end) {
      return { startDate: customDateRange.start, endDate: customDateRange.end };
    }
    const firstYm = activePeriodMonths[0] || currentMonthKey;
    const lastYm = activePeriodMonths[activePeriodMonths.length - 1] || firstYm;
    const [ly, lm] = lastYm.split('-').map(Number);
    const lastDay = new Date(ly, lm, 0).getDate();
    return {
      startDate: `${firstYm}-01`,
      endDate: `${lastYm}-${String(lastDay).padStart(2, '0')}`
    };
  }, [customDateRange, activePeriodMonths, currentMonthKey]);

  // Verifica automaticamente despesas pendentes do extrato Asaas para o período ativo (e abre popup no 1º acesso)
  useEffect(() => {
    if (!hasAsaasToken || !reconcilePeriodBounds?.startDate || !reconcilePeriodBounds?.endDate) return;
    let cancelled = false;
    const { startDate, endDate } = reconcilePeriodBounds;

    fetchAsaasFinancialTransactions({ startDate, finishDate: endDate, maxPages: 4 })
      .then(res => {
        if (cancelled) return;
        const importedIds = new Set((expenses || []).map(e => e.asaasTransactionId).filter(Boolean));
        let ignoredIds = [];
        try {
          const raw = localStorage.getItem(IGNORED_TX_STORAGE_KEY);
          ignoredIds = raw ? JSON.parse(raw) : [];
        } catch (_) {}
        const ignoredSet = new Set(Array.isArray(ignoredIds) ? ignoredIds : []);

        const pendingOutflows = (res.transactions || []).filter(tx =>
          tx.value < 0 && !importedIds.has(tx.id) && !ignoredSet.has(tx.id)
        );
        const total = pendingOutflows.reduce((acc, tx) => acc + Math.abs(tx.value), 0);
        setPendingAsaasExpensesInfo({
          checked: true,
          count: pendingOutflows.length,
          total,
          monthLabel: activePeriodLabel,
          preview: pendingOutflows.slice(0, 4)
        });

        const promptKey = `raffa_asaas_auto_reconcile_prompted_${currentMonthKey}`;
        if (pendingOutflows.length > 0 && !sessionStorage.getItem(promptKey)) {
          sessionStorage.setItem(promptKey, '1');
          setIsAutoReconcilePromptOpen(true);
        }
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [hasAsaasToken, reconcilePeriodBounds.startDate, reconcilePeriodBounds.endDate, expenses.length]);

  const trackedPaymentIds = useMemo(
    () => new Set((snapshot?.payments || []).map(p => p.id).filter(Boolean)),
    [snapshot]
  );

  // Detecta automaticamente possíveis duplicidades entre projeções manuais (Receitas Extras) e cobranças reais do Asaas no mesmo mês
  const projectionReconciliationSuggestions = useMemo(() => {
    const items = activePeriodData.items || [];
    const extraItems = items.filter(i => i.source === 'extra_revenue' && i.subSource !== 'local_fixed' && i.extraRevenueId);
    const realPayments = items.filter(i => i.source === 'payment' && !i.reconciledFromExtraId && !i.subscription);
    if (extraItems.length === 0 || realPayments.length === 0) return [];

    const suggestions = [];
    const usedPayments = new Set();
    extraItems.forEach(ex => {
      const match = realPayments.find(p =>
        !usedPayments.has(p.id) &&
        p.monthKey === ex.monthKey &&
        Math.abs((parseFloat(p.value) || 0) - (parseFloat(ex.value) || 0)) <= 1.0
      );
      if (match) {
        usedPayments.add(match.id);
        suggestions.push({
          id: `${ex.extraRevenueId}__${match.id}`,
          extraItem: ex,
          paymentItem: match
        });
      }
    });
    return suggestions;
  }, [activePeriodData.items]);

  const handleReconcileExtraWithPayment = (extraRevenueId, monthKey, paymentItem) => {
    if (!onUpdateExtraRevenue || !extraRevenueId || !monthKey || !paymentItem?.id) return;
    const rev = (extraRevenues || []).find(r => r.id === extraRevenueId);
    if (!rev) return;
    const nextReconciled = {
      ...(rev.reconciledMonths || {}),
      [monthKey]: {
        paymentId: paymentItem.id,
        payerName: paymentItem.originalPayerName || paymentItem.customerName || '',
        value: parseFloat(paymentItem.value) || 0,
        reconciledAt: new Date().toISOString()
      }
    };
    onUpdateExtraRevenue({ ...rev, reconciledMonths: nextReconciled });
    setReconcilingExtraItemId(null);
    setSelectedPaymentToReconcile('');
  };

  const handleUndoReconcileExtra = (extraRevenueId, monthKey) => {
    if (!onUpdateExtraRevenue || !extraRevenueId || !monthKey) return;
    const rev = (extraRevenues || []).find(r => r.id === extraRevenueId);
    if (!rev || !rev.reconciledMonths?.[monthKey]) return;
    const nextReconciled = { ...rev.reconciledMonths };
    delete nextReconciled[monthKey];
    onUpdateExtraRevenue({ ...rev, reconciledMonths: nextReconciled });
  };

  // Modal de detalhes do cliente (respeita o período filtrado por padrão, com opção de ver histórico completo)
  useEffect(() => {
    if (selectedCustomerId) {
      setCustomerModalScope('period');
    }
  }, [selectedCustomerId]);

  const selectedCustomerDetail = useMemo(() => {
    if (!selectedCustomerId) return null;
    const customerObj = snapshot?.customersMap?.[selectedCustomerId] || null;
    const customerSubs = subscriptionsWithAlerts.filter(s => s.customer === selectedCustomerId);
    const sourcePool = customerModalScope === 'period' ? (activePeriodData.items || []) : allFlowItems;
    const customerItems = sourcePool
      .filter(i => i.customer === selectedCustomerId)
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));

    const anyFallbackItem = customerItems[0] || allFlowItems.find(i => i.customer === selectedCustomerId);
    const name = customerObj?.name || customerSubs[0]?.customerName || anyFallbackItem?.customerName || 'Cliente';
    const cnpj = customerObj?.cpfCnpj || customerSubs[0]?.customerCnpj || anyFallbackItem?.customerCnpj || '';
    const email = customerObj?.email || '';

    const totals = customerItems.reduce((acc, item) => {
      acc.total += item.value;
      if (item.source === 'projection' || item.source === 'extra_revenue') acc.projected += item.value;
      else if (RECEIVED_STATUSES.includes(item.status)) acc.received += item.value;
      else if (item.status === 'OVERDUE') acc.overdue += item.value;
      else acc.pending += item.value;
      return acc;
    }, { total: 0, received: 0, pending: 0, overdue: 0, projected: 0 });

    return { customerId: selectedCustomerId, name, cnpj, email, subscriptions: customerSubs, items: customerItems, totals };
  }, [selectedCustomerId, customerModalScope, snapshot, subscriptionsWithAlerts, activePeriodData.items, allFlowItems]);

  // Abrir Modal de Renovação de Assinatura + buscar IPCA 12m do Banco Central
  const handleOpenRenewalModal = async (sub) => {
    setRenewingSub(sub);
    setRenewCustomValueEdited(false);
    setRenewFirstDescEdited(false);
    setRenewExtraPct('0');
    // Se a assinatura anterior tinha 11 parcelas (padrão de renovação 1 avulsa + 11 na assinatura), sugere 12 no total novamente
    const suggestedCount = sub.maxPayments === 11 ? 12 : (sub.maxPayments || 12);
    setRenewPaymentsCount(String(suggestedCount));
    setRenewCycle(sub.cycle || 'MONTHLY');
    setRenewBillingType(sub.billingType || 'BOLETO');
    setRenewStandardDesc(sub.description || 'Prestação de Serviços Mensal');

    const baseDate = sub.endDateRef || sub.nextDueDate || new Date().toISOString().split('T')[0];
    const suggestedFirstDue = advanceDateByAsaasCycle(baseDate, sub.cycle || 'MONTHLY', 1) || baseDate;
    setRenewFirstDueDate(suggestedFirstDue);

    // Se já temos IPCA carregado em memória, usa imediatamente; caso contrário consulta BCB
    if (ipcaInfo) {
      const ipcaVal = ipcaInfo.value;
      setRenewIpcaPct(String(ipcaVal).replace('.', ','));
      const calcNewVal = Number((sub.value * (1 + ipcaVal / 100)).toFixed(2));
      setRenewNewValue(String(calcNewVal).replace('.', ','));
      setRenewFirstDesc(buildFirstRenewalDescription({
        baseDescription: sub.description,
        oldValue: sub.value,
        newValue: calcNewVal,
        ipcaPct: ipcaVal,
        extraPct: 0,
        ipcaCompetencia: ipcaInfo.competencia
      }));
      return;
    }

    setRenewIpcaPct('0');
    setRenewNewValue(String(sub.value).replace('.', ','));
    setRenewFirstDesc(buildFirstRenewalDescription({
      baseDescription: sub.description,
      oldValue: sub.value,
      newValue: sub.value,
      ipcaPct: 0,
      extraPct: 0,
      ipcaCompetencia: ''
    }));

    setIpcaLoading(true);
    try {
      const data = await fetchLatestIpca12m();
      setIpcaInfo(data);
      const ipcaVal = Number(data.value) || 0;
      setRenewIpcaPct(String(ipcaVal).replace('.', ','));
      const calcNewVal = Number((sub.value * (1 + ipcaVal / 100)).toFixed(2));
      setRenewNewValue(String(calcNewVal).replace('.', ','));
      setRenewFirstDesc(buildFirstRenewalDescription({
        baseDescription: sub.description,
        oldValue: sub.value,
        newValue: calcNewVal,
        ipcaPct: ipcaVal,
        extraPct: 0,
        ipcaCompetencia: data.competencia
      }));
    } catch (err) {
      console.warn('Aviso ao consultar IPCA 12m:', err);
    } finally {
      setIpcaLoading(false);
    }
  };

  // Recalcula novo valor e descrição da 1ª fatura quando IPCA ou % extra mudam
  useEffect(() => {
    if (!renewingSub) return;
    const ipcaNum = parseFloat(String(renewIpcaPct || '0').replace(',', '.')) || 0;
    const extraNum = parseFloat(String(renewExtraPct || '0').replace(',', '.')) || 0;
    const totalPct = ipcaNum + extraNum;
    const computedVal = Number((renewingSub.value * (1 + totalPct / 100)).toFixed(2));

    if (!renewCustomValueEdited) {
      setRenewNewValue(String(computedVal).replace('.', ','));
    }

    const effectiveNewVal = renewCustomValueEdited
      ? (parseFloat(String(renewNewValue || '0').replace(',', '.')) || computedVal)
      : computedVal;

    if (!renewFirstDescEdited) {
      setRenewFirstDesc(buildFirstRenewalDescription({
        baseDescription: renewStandardDesc,
        oldValue: renewingSub.value,
        newValue: effectiveNewVal,
        ipcaPct: ipcaNum,
        extraPct: extraNum,
        ipcaCompetencia: ipcaInfo?.competencia || ''
      }));
    }
  }, [renewIpcaPct, renewExtraPct, renewStandardDesc, renewNewValue, renewCustomValueEdited, renewFirstDescEdited, renewingSub, ipcaInfo]);

  const handleConfirmRenewal = async (e) => {
    e.preventDefault();
    if (!renewingSub) return;
    const parsedNewVal = parseFloat(String(renewNewValue || '').replace(',', '.'));
    if (isNaN(parsedNewVal) || parsedNewVal <= 0) {
      alert('Informe um novo valor válido maior que zero.');
      return;
    }

    setIsSubmittingRenewal(true);
    try {
      const res = await renewAsaasSubscription({
        customerId: renewingSub.customer,
        newValue: parsedNewVal,
        firstDueDate: renewFirstDueDate,
        totalPayments: parseInt(renewPaymentsCount, 10) || 0,
        cycle: renewCycle,
        billingType: renewBillingType,
        firstInvoiceDescription: renewFirstDesc.trim(),
        standardDescription: renewStandardDesc.trim()
      });

      alert(
        `✓ Renovação cadastrada com sucesso no Asaas para ${renewingSub.customerName}!\n\n` +
        `• 1ª Fatura (com texto de reajuste): ${formatDateBr(renewFirstDueDate)} — ${formatCurrency(parsedNewVal)}\n` +
        (res.subscriptionId
          ? `• Assinatura das demais parcelas criada a partir de ${formatDateBr(res.nextSubscriptionDueDate)} com o texto padrão.`
          : '• Cobrança única de renovação criada.')
      );
      setRenewingSub(null);
      handleSyncAsaas();
    } catch (err) {
      alert('Erro ao cadastrar renovação no Asaas: ' + err.message);
    } finally {
      setIsSubmittingRenewal(false);
    }
  };

  // Handlers de Custos / Despesas
  const handleOpenExpenseModal = (expToEdit = null) => {
    if (expToEdit) {
      setEditingExpense(expToEdit);
      setExpDesc(expToEdit.description || '');
      setExpCategory(expToEdit.category || EXPENSE_CATEGORIES[1]);
      setExpAmount(String(expToEdit.amount || '').replace('.', ','));
      setExpRecurrence(expToEdit.recurrence || 'monthly');
      setExpStartMonth(expToEdit.startMonth || currentMonthKey);
      setExpEndMonth(expToEdit.endMonth || '');
      setExpMonthsCount(String(expToEdit.monthsCount || 3));
    } else {
      setEditingExpense(null);
      setExpDesc('');
      setExpCategory(EXPENSE_CATEGORIES[1]);
      setExpAmount('');
      setExpRecurrence('monthly');
      setExpStartMonth(activePeriodMonths[0] || currentMonthKey);
      setExpEndMonth('');
      setExpMonthsCount('3');
    }
    setIsExpenseModalOpen(true);
  };

  const handleSubmitExpense = (e) => {
    e.preventDefault();
    const rawStr = String(expAmount || '').trim();
    const val = rawStr.includes(',')
      ? parseFloat(rawStr.replace(/\./g, '').replace(',', '.'))
      : parseFloat(rawStr);

    if (!expDesc.trim()) {
      alert('Informe uma descrição para o custo/despesa.');
      return;
    }
    if (isNaN(val) || val <= 0) {
      alert('Informe um valor válido maior que zero.');
      return;
    }

    const payload = {
      description: expDesc.trim(),
      category: expCategory,
      amount: Number(val.toFixed(2)),
      recurrence: expRecurrence,
      startMonth: expStartMonth || currentMonthKey,
      endMonth: expRecurrence === 'monthly' ? (expEndMonth || '') : '',
      monthsCount: expRecurrence === 'period' ? Math.max(1, parseInt(expMonthsCount, 10) || 1) : 1
    };

    if (editingExpense && onUpdateExpense) {
      onUpdateExpense({ ...editingExpense, ...payload });
    } else if (onAddExpense) {
      onAddExpense(payload);
    }
    setIsExpenseModalOpen(false);
    setEditingExpense(null);
  };

  // Coordenadas do Gráfico de Linhas SVG (Bruto, Custos e Lucro Líquido)
  const lineChartGeometry = useMemo(() => {
    const W = 960;
    const H = 260;
    const padL = 62;
    const padR = 28;
    const padT = 26;
    const padB = 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const allVals = chartSeries.flatMap(m => [m.grossTotal, m.expensesTotal, m.netProfit]);
    const minVal = Math.min(0, ...allVals);
    const maxVal = Math.max(1000, ...allVals) * 1.12;
    const range = Math.max(1, maxVal - minVal);

    const getY = (v) => padT + plotH - ((v - minVal) / range) * plotH;
    const count = Math.max(1, chartSeries.length);
    const stepX = count > 1 ? plotW / (count - 1) : 0;

    const points = chartSeries.map((m, idx) => {
      const x = count > 1 ? padL + idx * stepX : padL + plotW / 2;
      return {
        ...m,
        x,
        yGross: getY(m.grossTotal),
        yExpenses: getY(m.expensesTotal),
        yNet: getY(m.netProfit)
      };
    });

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map(t => {
      const v = minVal + range * t;
      return { value: v, y: getY(v) };
    });

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      zeroY: getY(0),
      points,
      yTicks,
      grossLine: points.map(p => `${p.x},${p.yGross}`).join(' '),
      expensesLine: points.map(p => `${p.x},${p.yExpenses}`).join(' '),
      netLine: points.map(p => `${p.x},${p.yNet}`).join(' ')
    };
  }, [chartSeries]);

  const handleSaveAlertsModal = (e) => {
    e.preventDefault();
    const nextCfg = {
      enabled: alertEnabled,
      phone: alertPhone.trim(),
      notifyOverdue: alertOverdue,
      notifyRenewals: alertRenewals
    };
    if (onSaveWhatsappAlertsConfig) {
      onSaveWhatsappAlertsConfig(nextCfg);
    }
    setAlertFeedback({ type: 'success', text: '✓ Configurações de alertas WhatsApp salvas na nuvem!' });
  };

  const handleRunWhatsappAlertsNow = async () => {
    const nextCfg = {
      enabled: alertEnabled,
      phone: alertPhone.trim(),
      notifyOverdue: alertOverdue,
      notifyRenewals: alertRenewals
    };
    if (onSaveWhatsappAlertsConfig) {
      onSaveWhatsappAlertsConfig(nextCfg);
    }
    setIsTestingAlerts(true);
    setAlertFeedback({ type: 'info', text: 'Verificando Asaas e disparando alertas via Evolution API...' });
    try {
      // Pequeno delay para garantir que o upsert da config chegou ao Supabase
      await new Promise(r => setTimeout(r, 400));
      const res = await fetch('/api/fiscal/run-whatsapp-alerts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      setAlertFeedback({ type: 'success', text: `✓ ${data.message}` });
    } catch (err) {
      setAlertFeedback({ type: 'error', text: `Falha ao disparar alerta: ${err.message}` });
    } finally {
      setIsTestingAlerts(false);
    }
  };

  const handleCancelSubscriptionAction = (sub, e) => {
    if (e) e.stopPropagation();
    const confirmCancel = window.confirm(
      `Confirmar que a assinatura de "${sub.customerName}" foi cancelada / não será renovada?\n\n` +
      `Isso vai removê-la dos alertas de renovação, parar notificações de WhatsApp e retirar da projeção futura.`
    );
    if (!confirmCancel) return;

    const alsoInactive = window.confirm(
      `Deseja também marcar "${sub.customerName}" como cliente INATIVO no cadastro de Clientes?`
    );
    if (onMarkSubCancelled) {
      onMarkSubCancelled(sub.id, alsoInactive, sub.customerCnpj, sub.customerName);
    }
  };

  const overdueCountActive = (activePeriodData.items || []).filter(i => i.status === 'OVERDUE').length;
  const receivedPct = activePeriodData.grossTotal > 0
    ? Math.round((activePeriodData.received / activePeriodData.grossTotal) * 100)
    : 0;

  return (
    <div className="flex flex-col gap-6">
      {/* Cabeçalho */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-title text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Wallet size={22} className="text-yellow-600" />
            <span>Financeiro & Fluxo de Caixa</span>
          </h1>
          <p className="text-sm text-gray-500">
            Previsibilidade de faturamento bruto, custos, lucro líquido e renovações sincronizadas com o Asaas.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PrivacyToggle />

          <button
            type="button"
            onClick={() => {
              setAlertFeedback(null);
              setIsAlertsModalOpen(true);
            }}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer border ${
              whatsappAlertsConfig?.enabled
                ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200'
                : 'bg-white hover:bg-gray-50 text-gray-700 border-gray-200'
            }`}
            title="Configurar notificações automáticas de atrasos e renovações pelo WhatsApp"
          >
            <MessageCircle size={14} className={whatsappAlertsConfig?.enabled ? 'text-emerald-600' : 'text-gray-500'} />
            <span>Alertas WhatsApp</span>
            {whatsappAlertsConfig?.enabled && <span className="w-2 h-2 rounded-full bg-emerald-500"></span>}
          </button>

          <button
            type="button"
            onClick={() => setIsExtraRevenueModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer"
            title="Lançar ou gerenciar receitas extras por cliente (dividendos, assessorias, projetos fechados)"
          >
            <Plus size={14} />
            <span>Receita Extra</span>
            {extraRevenues.length > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 bg-emerald-900/40 text-white rounded-full text-[10px] font-black">
                {extraRevenues.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleOpenExpenseModal(null)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer"
          >
            <Plus size={14} />
            <span>Lançar Custo</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAsaas}
            disabled={isSyncing || !hasAsaasToken}
            className="flex items-center gap-1.5 px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={isSyncing ? 'animate-spin' : ''} />
            <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar Asaas'}</span>
          </button>
        </div>
      </div>

      {/* Filtros Gerais do Topo (Mês Atual, Último Mês, Selecionar Mês, Período Personalizado) */}
      <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-2xs flex flex-col xl:flex-row items-start xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-gray-50 text-gray-700 rounded-xl border border-gray-200">
              <Calendar size={17} />
            </div>
            <div>
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Período Analisado</span>
              <span className="text-sm font-bold text-gray-900">{activePeriodLabel}</span>
            </div>
          </div>

          <div className="inline-flex flex-wrap bg-gray-100 p-1 rounded-xl text-xs font-semibold">
            {[
              { id: 'current_month', label: 'Mês Atual' },
              { id: 'prev_month', label: 'Último Mês' },
              { id: 'select_month', label: 'Selecionar Mês' },
              { id: 'custom_range', label: 'Período Personalizado' }
            ].map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriodFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                  periodFilter === opt.id
                    ? 'bg-white text-gray-950 font-bold shadow-2xs'
                    : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {periodFilter === 'select_month' && (
            <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-xl px-3 py-1.5 text-xs">
              <Calendar size={13} className="text-gray-500 shrink-0" />
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(e.target.value)}
                className="bg-transparent font-bold text-gray-800 focus:outline-none cursor-pointer"
              >
                {selectableMonthsList.map(ym => (
                  <option key={ym} value={ym}>{formatMonthLabelPT(ym)}</option>
                ))}
              </select>
            </div>
          )}

          {periodFilter === 'custom_range' && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1">
                <Calendar size={13} className="text-gray-500 shrink-0" />
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="bg-transparent text-xs font-bold text-gray-800 focus:outline-none cursor-pointer"
                  title="Data inicial"
                />
              </div>
              <span className="text-gray-400 font-bold">até</span>
              <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1">
                <Calendar size={13} className="text-gray-500 shrink-0" />
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="bg-transparent text-xs font-bold text-gray-800 focus:outline-none cursor-pointer"
                  title="Data final"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustomStartDate(`${currentYear}-01-01`);
                  setCustomEndDate(`${currentYear}-12-31`);
                }}
                className="px-2.5 py-1 bg-yellow-50 hover:bg-yellow-100 text-yellow-900 border border-yellow-200 rounded-lg text-[11px] font-bold cursor-pointer"
              >
                Ano {currentYear}
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-gray-600">
          {freelancerTasks.length > 0 && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeFreelancerCosts}
                onChange={(e) => setIncludeFreelancerCosts(e.target.checked)}
                className="w-3.5 h-3.5 accent-yellow-500 rounded cursor-pointer"
              />
              <span>Incluir Freelancers</span>
            </label>
          )}
          {extraRevenues.length > 0 && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={includeExtraRevenues}
                onChange={(e) => setIncludeExtraRevenues(e.target.checked)}
                className="w-3.5 h-3.5 accent-yellow-500 rounded cursor-pointer"
              />
              <span>Incluir Receitas Extras</span>
            </label>
          )}
        </div>
      </div>

      {/* Aviso se Token Asaas não configurado */}
      {!hasAsaasToken && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-amber-950">Chave de API do Asaas não configurada</h3>
              <p className="text-xs text-amber-800 mt-0.5">
                Configure seu Token do Asaas em Configurações para sincronizar cobranças e assinaturas.
              </p>
            </div>
          </div>
          {onNavigateToTab && (
            <button
              type="button"
              onClick={() => onNavigateToTab('settings')}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold cursor-pointer shrink-0"
            >
              Ir para Configurações
            </button>
          )}
        </div>
      )}

      {syncError && (
        <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-4 text-xs font-semibold flex items-center gap-2">
          <AlertCircle size={16} className="text-red-600 shrink-0" />
          <span>{syncError}</span>
        </div>
      )}

      {/* Faixa de Alertas de Assinaturas Vencendo — Clicar abre Modal de Renovação com IPCA 12m */}
      {snapshot && (
        <div className={`rounded-2xl border p-4 flex flex-col gap-3 ${
          expiringSoonList.length > 0 ? 'bg-amber-50/90 border-amber-300' : 'bg-white border-gray-200'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className={`p-1.5 rounded-lg ${expiringSoonList.length > 0 ? 'bg-amber-200/70 text-amber-900' : 'bg-emerald-50 text-emerald-700'}`}>
                {expiringSoonList.length > 0 ? <BellRing size={16} /> : <CheckCircle2 size={16} />}
              </div>
              <div>
                <h3 className={`text-xs font-bold ${expiringSoonList.length > 0 ? 'text-amber-950' : 'text-gray-800'}`}>
                  {expiringSoonList.length > 0
                    ? `${expiringSoonList.length} ${expiringSoonList.length === 1 ? 'assinatura vencendo' : 'assinaturas vencendo'} nos próximos ${renewalWindowDays} dias — clique para renovar com IPCA!`
                    : `Nenhuma assinatura com término previsto nos próximos ${renewalWindowDays} dias.`}
                </h3>
                {snapshot.syncedAt && (
                  <p className="text-[10px] text-gray-500">
                    Sincronizado com Asaas ({snapshot.environment === 'production' ? 'Produção' : 'Sandbox'}): {new Date(snapshot.syncedAt).toLocaleString('pt-BR')}
                  </p>
                )}
              </div>
            </div>

            <div className="inline-flex bg-white/80 border border-gray-200 p-0.5 rounded-lg text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setRenewalWindowDays(30)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${renewalWindowDays === 30 ? 'bg-gray-900 text-white' : 'text-gray-600 hover:text-gray-900'}`}
              >
                Próx. 30 dias
              </button>
              <button
                type="button"
                onClick={() => setRenewalWindowDays(60)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${renewalWindowDays === 60 ? 'bg-gray-900 text-white' : 'text-gray-600 hover:text-gray-900'}`}
              >
                Próx. 60 dias
              </button>
            </div>
          </div>

          {expiringSoonList.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {expiringSoonList.map(sub => (
                <div
                  key={sub.id}
                  onClick={() => handleOpenRenewalModal(sub)}
                  className={`flex items-center justify-between gap-2 bg-white hover:bg-yellow-50/70 border rounded-xl p-3 text-left transition-all cursor-pointer shadow-2xs ${
                    sub.daysUntilEnd < 0 ? 'border-red-300 bg-red-50/30' : 'border-amber-200 hover:border-yellow-500'
                  }`}
                  title="Clique para abrir o assistente de renovação e reajuste IPCA"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-950 truncate privacy-client">{sub.customerName}</div>
                    <div className="text-[11px] text-gray-600 truncate">{sub.description}</div>
                    <div className="flex items-center gap-1.5 mt-1 text-[10px] flex-wrap">
                      <span className={`font-bold px-1.5 py-0.5 rounded ${
                        sub.daysUntilEnd < 0
                          ? 'bg-red-600 text-white'
                          : sub.daysUntilEnd <= 7
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-900'
                      }`}>
                        {sub.daysUntilEnd < 0
                          ? `Vencida há ${Math.abs(sub.daysUntilEnd)}d`
                          : sub.daysUntilEnd === 0
                            ? 'Vence hoje'
                            : `Vence em ${sub.daysUntilEnd}d`}
                      </span>
                      <span className="text-gray-500">Fim: {formatDateBr(sub.endDateRef)}</span>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <div className="text-xs font-black text-gray-900 privacy-money">{formatCurrency(sub.value)}</div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-yellow-800 font-extrabold inline-flex items-center gap-0.5 bg-yellow-100 px-1.5 py-0.5 rounded">
                        Renovar <ChevronRight size={11} />
                      </span>
                      <button
                        type="button"
                        onClick={(e) => handleCancelSubscriptionAction(sub, e)}
                        className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
                        title="Marcar como cancelada / não renovou"
                      >
                        <Ban size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4 KPI Cards DRE Clicáveis (ao clicar filtram os resultados abaixo do gráfico) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => {
            setActiveSubTab('month');
            setStatusFilter('all');
            scrollToDetails();
          }}
          className={`text-left bg-white border rounded-2xl p-5 shadow-xs flex flex-col gap-1.5 transition-all cursor-pointer hover:border-yellow-400 hover:shadow-sm ${
            activeSubTab === 'month' && statusFilter === 'all' ? 'border-yellow-400 ring-1 ring-yellow-400/50' : 'border-gray-200'
          }`}
          title="Clique para filtrar todas as receitas do período abaixo"
        >
          <div className="flex justify-between items-center text-gray-400 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wider">Faturamento Bruto</span>
            <div className="p-1.5 bg-yellow-50 text-yellow-700 rounded-lg border border-yellow-100">
              <TrendingUp size={15} />
            </div>
          </div>
          <span className="text-xl font-black font-title text-gray-950 privacy-money">
            {formatCurrency(activePeriodData.grossTotal)}
          </span>
          <span className="text-[10px] text-gray-500 font-semibold privacy-money">
            MRR Ativo: <strong className="text-gray-800">{formatCurrency(mrrTotal)}</strong>/mês • Ver receitas ↓
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('expenses');
            scrollToDetails();
          }}
          className={`text-left bg-white border rounded-2xl p-5 shadow-xs flex flex-col gap-1.5 transition-all cursor-pointer hover:border-red-300 hover:shadow-sm ${
            activeSubTab === 'expenses' ? 'border-red-400 ring-1 ring-red-400/40' : 'border-gray-200'
          }`}
          title="Clique para ver os custos e despesas do período abaixo"
        >
          <div className="flex justify-between items-center text-gray-400 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wider">Custos / Gastos</span>
            <div className="p-1.5 bg-red-50 text-red-600 rounded-lg border border-red-100">
              <TrendingDown size={15} />
            </div>
          </div>
          <span className="text-xl font-black font-title text-red-600 privacy-money">
            {formatCurrency(activePeriodData.expensesTotal)}
          </span>
          <span className="text-[10px] text-gray-500 font-semibold privacy-money">
            Fixos/Pontuais: <strong>{formatCurrency(activePeriodData.expensesManual)}</strong>
            {activePeriodData.expensesFreelancers > 0 && ` • Freelas: ${formatCurrency(activePeriodData.expensesFreelancers)}`}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('dre');
            scrollToDetails();
          }}
          className={`text-left bg-white border rounded-2xl p-5 shadow-xs flex flex-col gap-1.5 transition-all cursor-pointer hover:border-emerald-400 hover:shadow-sm ${
            activeSubTab === 'dre' ? 'border-emerald-500 ring-1 ring-emerald-500/40' : 'border-gray-200'
          }`}
          title="Clique para abrir o resumo detalhado de Faturamento Líquido (DRE) abaixo"
        >
          <div className="flex justify-between items-center text-gray-400 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wider">Faturamento Líquido</span>
            <div className="p-1.5 bg-emerald-50 text-emerald-700 rounded-lg border border-emerald-100">
              <Percent size={15} />
            </div>
          </div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className={`text-xl font-black font-title privacy-money ${activePeriodData.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
              {formatCurrency(activePeriodData.netProfit)}
            </span>
            <span className={`text-[11px] font-black px-2 py-0.5 rounded-full border ${
              activePeriodData.profitMargin >= 50
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : activePeriodData.profitMargin >= 20
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-red-50 text-red-700 border-red-200'
            }`}>
              {activePeriodData.profitMargin.toFixed(1).replace('.', ',')}% lucro
            </span>
          </div>
          <span className="text-[10px] text-gray-500 font-semibold">
            Clique para ver o DRE do período ↓
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveSubTab('month');
            setStatusFilter(activePeriodData.overdue > 0 ? 'overdue' : 'received');
            scrollToDetails();
          }}
          className={`text-left bg-white border rounded-2xl p-5 shadow-xs flex flex-col gap-1.5 transition-all cursor-pointer hover:border-green-400 hover:shadow-sm ${
            activeSubTab === 'month' && (statusFilter === 'overdue' || statusFilter === 'received')
              ? 'border-green-500 ring-1 ring-green-500/40'
              : 'border-gray-200'
          }`}
          title={activePeriodData.overdue > 0 ? 'Clique para filtrar faturas em atraso abaixo' : 'Clique para filtrar faturas recebidas abaixo'}
        >
          <div className="flex justify-between items-center text-gray-400 w-full">
            <span className="text-[11px] font-bold uppercase tracking-wider">Recebido & Atrasos</span>
            <div className="p-1.5 bg-green-50 text-green-700 rounded-lg border border-green-100">
              <CheckCircle2 size={15} />
            </div>
          </div>
          <div className="flex items-baseline justify-between gap-2 w-full">
            <span className="text-xl font-black font-title text-green-700 privacy-money">
              {formatCurrency(activePeriodData.received)}
            </span>
            <span className="text-[11px] font-bold text-green-700">{receivedPct}%</span>
          </div>
          <span className="text-[10px] font-semibold text-gray-500 privacy-money">
            {activePeriodData.overdue > 0 ? (
              <span className="text-red-600 font-bold">
                Em atraso: {formatCurrency(activePeriodData.overdue)} ({overdueCountActive}) • Ver ↓
              </span>
            ) : (
              `A receber/proj.: ${formatCurrency(activePeriodData.pending + activePeriodData.projected + activePeriodData.extra)}`
            )}
          </span>
        </button>
      </div>

      {/* Gráfico de Linhas Mês a Mês (3 meses atrás + 6 ou 12 meses à frente) */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-900">
              Projeção de Faturamento & Lucro Mês a Mês (3m atrás • +{futureHorizon}m à frente)
            </h3>
            <p className="text-xs text-gray-500">
              Clique em qualquer ponto do gráfico para abrir o resumo completo daquele mês (sem oscilação).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-gray-600">
              <span className="flex items-center gap-1.5"><span className="w-3 h-1 rounded-full bg-yellow-500"></span> Bruto</span>
              <span className="flex items-center gap-1.5"><span className="w-3 h-1 rounded-full bg-emerald-600"></span> Líquido</span>
              <span className="flex items-center gap-1.5"><span className="w-3 h-1 rounded-full bg-red-500"></span> Custos</span>
            </div>

            <div className="inline-flex bg-gray-100 p-0.5 rounded-lg text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setFutureHorizon(6)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${futureHorizon === 6 ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500'}`}
              >
                -3m / +6m
              </button>
              <button
                type="button"
                onClick={() => setFutureHorizon(12)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${futureHorizon === 12 ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500'}`}
              >
                -3m / +12m
              </button>
            </div>
          </div>
        </div>

        {/* SVG Line Chart (sem barra dinâmica no hover para evitar qualquer oscilação de layout) */}
        <div className="w-full overflow-x-auto">
          <svg
            viewBox={`0 0 ${lineChartGeometry.W} ${lineChartGeometry.H}`}
            className="w-full h-auto min-w-[640px] select-none"
          >
            {/* Linhas de grade horizontais */}
            {lineChartGeometry.yTicks.map((tick, idx) => (
              <g key={idx}>
                <line
                  x1={lineChartGeometry.padL}
                  y1={tick.y}
                  x2={lineChartGeometry.W - lineChartGeometry.padR}
                  y2={tick.y}
                  stroke="#f1f5f9"
                  strokeWidth="1"
                />
                <text
                  x={lineChartGeometry.padL - 8}
                  y={tick.y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="#94a3b8"
                  className="privacy-money"
                >
                  {Math.abs(tick.value) >= 1000
                    ? `R$ ${(tick.value / 1000).toFixed(1).replace('.', ',')}k`
                    : `R$ ${Math.round(tick.value)}`}
                </text>
              </g>
            ))}

            {/* Destaque vertical do mês atual */}
            {lineChartGeometry.points.map(p => (
              p.monthKey === currentMonthKey && (
                <line
                  key="cur-line"
                  x1={p.x}
                  y1={lineChartGeometry.padT}
                  x2={p.x}
                  y2={lineChartGeometry.H - lineChartGeometry.padB}
                  stroke="#fde68a"
                  strokeWidth="2"
                  strokeDasharray="4 4"
                />
              )
            ))}

            {/* Linha de Custos (Vermelho) */}
            {lineChartGeometry.points.length > 1 && (
              <polyline
                points={lineChartGeometry.expensesLine}
                fill="none"
                stroke="#ef4444"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray="5 3"
              />
            )}

            {/* Linha de Lucro Líquido (Verde Esmeralda) */}
            {lineChartGeometry.points.length > 1 && (
              <polyline
                points={lineChartGeometry.netLine}
                fill="none"
                stroke="#059669"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Linha de Faturamento Bruto (Amarelo Ouro) */}
            {lineChartGeometry.points.length > 1 && (
              <polyline
                points={lineChartGeometry.grossLine}
                fill="none"
                stroke="#eab308"
                strokeWidth="3.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* Pontos interativos + Rótulos do Eixo X (clique abre popup sem oscilação) */}
            {lineChartGeometry.points.map(p => {
              const isSelected = activePeriodMonths.includes(p.monthKey);
              const isCurrent = p.monthKey === currentMonthKey;

              return (
                <g
                  key={p.monthKey}
                  className="cursor-pointer"
                  onClick={() => setChartMonthModalData(p)}
                >
                  {/* Área invisível clicável ampla */}
                  <rect
                    x={p.x - 28}
                    y={lineChartGeometry.padT - 10}
                    width="56"
                    height={lineChartGeometry.H - lineChartGeometry.padT}
                    fill="transparent"
                  />

                  {/* Ponto Custos */}
                  <circle
                    cx={p.x}
                    cy={p.yExpenses}
                    r={3.5}
                    fill="#ffffff"
                    stroke="#ef4444"
                    strokeWidth="2"
                  />

                  {/* Ponto Líquido */}
                  <circle
                    cx={p.x}
                    cy={p.yNet}
                    r={4}
                    fill="#ffffff"
                    stroke="#059669"
                    strokeWidth="2.2"
                  />

                  {/* Ponto Bruto */}
                  <circle
                    cx={p.x}
                    cy={p.yGross}
                    r={isSelected ? 6 : 4.5}
                    fill={isSelected ? '#eab308' : '#ffffff'}
                    stroke="#ca8a04"
                    strokeWidth="2.5"
                  />

                  {/* Valor Bruto no topo */}
                  <text
                    x={p.x}
                    y={Math.max(12, p.yGross - 10)}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="bold"
                    fill={isSelected ? '#854d0e' : '#475569'}
                    className="privacy-money"
                  >
                    {p.grossTotal >= 1000
                      ? `${(p.grossTotal / 1000).toFixed(1).replace('.', ',')}k`
                      : Math.round(p.grossTotal)}
                  </text>

                  {/* Rótulo do Mês */}
                  <text
                    x={p.x}
                    y={lineChartGeometry.H - 18}
                    textAnchor="middle"
                    fontSize="10.5"
                    fontWeight={isSelected || isCurrent ? 'bold' : '600'}
                    fill={isSelected ? '#0f172a' : '#64748b'}
                  >
                    {p.shortLabel}
                  </text>
                  {isCurrent && (
                    <text
                      x={p.x}
                      y={lineChartGeometry.H - 5}
                      textAnchor="middle"
                      fontSize="8.5"
                      fontWeight="bold"
                      fill="#ca8a04"
                    >
                      ATUAL
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Painel de Detalhamento (Abas: Receitas | Assinaturas | Custos & Despesas | DRE Líquido) */}
      <div ref={detailsSectionRef} className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-gray-100 pb-4">
          <div className="inline-flex flex-wrap bg-gray-100 p-1 rounded-xl text-xs font-bold">
            <button
              type="button"
              onClick={() => setActiveSubTab('month')}
              className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                activeSubTab === 'month' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Calendar size={13} />
              <span>Receitas ({activePeriodData.items.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('subscriptions')}
              className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                activeSubTab === 'subscriptions' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Repeat size={13} />
              <span>Assinaturas ({subscriptionsWithAlerts.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('expenses')}
              className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                activeSubTab === 'expenses' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Receipt size={13} />
              <span>Custos & Despesas ({expenses.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab('dre')}
              className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                activeSubTab === 'dre' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              <Percent size={13} />
              <span>Resumo Líquido (DRE)</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeSubTab === 'month' && (
              <>
                <div className="inline-flex bg-gray-100 p-0.5 rounded-lg text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setMonthViewMode('clients')}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${monthViewMode === 'clients' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500'}`}
                  >
                    Por Cliente
                  </button>
                  <button
                    type="button"
                    onClick={() => setMonthViewMode('charges')}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${monthViewMode === 'charges' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500'}`}
                  >
                    Por Cobrança
                  </button>
                </div>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="bg-white border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-gray-700 focus:outline-none focus:border-gray-900 cursor-pointer"
                >
                  <option value="all">Todos os status</option>
                  <option value="received">Recebidos</option>
                  <option value="pending">A Receber (Emitidos)</option>
                  <option value="overdue">Em Atraso</option>
                  <option value="projection">Projeções Futuras</option>
                </select>

                {asaasConfigured && (
                  <button
                    type="button"
                    onClick={() => setReconcileModalMode('revenues')}
                    className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    title="Importar PIX/transferências recebidas no Asaas fora de cobranças/assinaturas e vincular ao cliente"
                  >
                    <ArrowDownUp size={13} />
                    <span>Conciliar Entradas</span>
                  </button>
                )}
              </>
            )}

            {activeSubTab === 'expenses' && (
              <div className="flex items-center gap-2">
                {asaasConfigured && (
                  pendingAsaasExpensesInfo?.checked && pendingAsaasExpensesInfo.count === 0 ? (
                    <button
                      type="button"
                      disabled
                      className="px-3 py-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-default opacity-90"
                      title="Todas as despesas do extrato Asaas neste período já foram conciliadas ou ignoradas"
                    >
                      <CheckCircle2 size={13} />
                      <span>Asaas Conciliado</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setReconcileModalMode('expenses')}
                      className="px-3 py-1.5 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      title="Buscar saídas e pagamentos do extrato Asaas para conciliar e lançar como custos"
                    >
                      <Download size={13} />
                      <span>Importar do Asaas</span>
                      {pendingAsaasExpensesInfo?.count > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full bg-gray-950 text-yellow-300 text-[10px] font-black">
                          {pendingAsaasExpensesInfo.count}
                        </span>
                      )}
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={() => handleOpenExpenseModal(null)}
                  className="px-3 py-1.5 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <Plus size={13} /> Novo Custo
                </button>
              </div>
            )}

            <div className="relative w-full sm:w-52">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-7 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-gray-900 focus:bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 cursor-pointer"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ABA 1: Receitas do Período */}
        {activeSubTab === 'month' && (
          <div className="flex flex-col gap-3">
            {/* Alerta inteligente de possível duplicidade entre Projeção Manual e Cobrança Real do Asaas */}
            {projectionReconciliationSuggestions.length > 0 && onUpdateExtraRevenue && (
              <div className="bg-indigo-50/90 border border-indigo-200 rounded-xl p-3.5 flex flex-col gap-2 text-xs">
                <div className="flex items-center gap-2 font-bold text-indigo-950">
                  <AlertTriangle size={15} className="text-indigo-600 shrink-0" />
                  <span>
                    {projectionReconciliationSuggestions.length === 1
                      ? 'Possível duplicidade entre Projeção Manual e Cobrança Asaas detectada:'
                      : `${projectionReconciliationSuggestions.length} possíveis duplicidades entre Projeção Manual e Cobrança Asaas detectadas:`}
                  </span>
                </div>
                {projectionReconciliationSuggestions.map(sug => (
                  <div
                    key={sug.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white border border-indigo-100 rounded-lg px-3 py-2"
                  >
                    <div className="text-gray-700 leading-snug">
                      <strong className="text-gray-950 privacy-client">{sug.paymentItem.customerName}</strong>{' '}
                      (<span className="font-bold text-emerald-700 privacy-money">{formatCurrency(sug.paymentItem.value)}</span> no Asaas)
                      tem o mesmo valor da projeção de{' '}
                      <strong className="text-gray-950 privacy-client">{sug.extraItem.customerName}</strong>{' '}
                      (<span className="text-gray-500">{sug.extraItem.description}</span>).
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReconcileExtraWithPayment(sug.extraItem.extraRevenueId, sug.extraItem.monthKey, sug.paymentItem)}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-[11px] font-bold shrink-0 cursor-pointer"
                    >
                      Conciliar e remover duplicidade
                    </button>
                  </div>
                ))}
              </div>
            )}

            {filteredPeriodItems.length === 0 && exitedFromPrevMonth.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400">
              {snapshot
                ? 'Nenhuma cobrança ou projeção encontrada para os filtros selecionados.'
                : 'Sincronizando fluxo de caixa com o Asaas...'}
            </div>
          ) : monthViewMode === 'clients' ? (
            <div className="flex flex-col gap-2.5">
              {groupedPeriodClients.map(group => (
                <div
                  key={group.customerId || group.customerName}
                  onClick={() => setSelectedCustomerId(group.customerId)}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 border border-gray-200 rounded-xl hover:border-yellow-400 hover:bg-yellow-50/20 transition-all cursor-pointer"
                >
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-950 privacy-client">{group.customerName}</span>
                      {group.subscriptionBadges?.map(lbl => (
                        <span
                          key={lbl}
                          className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono"
                          title={`Parcela ${lbl} cadastrada nesta assinatura no Asaas`}
                        >
                          {lbl}
                        </span>
                      ))}
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                        {group.items.length} {group.items.length === 1 ? 'lançamento' : 'lançamentos'}
                      </span>
                      {group.overdue > 0 && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                          Em atraso
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5 privacy-money">
                      {group.received > 0 && <span className="text-emerald-700 font-semibold">Recebido: {formatCurrency(group.received)}</span>}
                      {group.pending > 0 && <span className="text-amber-700 font-semibold">Pendente: {formatCurrency(group.pending)}</span>}
                      {group.projected > 0 && <span className="text-indigo-700 font-semibold">Projetado: {formatCurrency(group.projected)}</span>}
                      {group.overdue > 0 && <span className="text-red-600 font-bold">Atrasado: {formatCurrency(group.overdue)}</span>}
                    </div>
                  </div>
                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <span className="text-base font-black text-gray-950 privacy-money">{formatCurrency(group.total)}</span>
                    <span className="text-xs font-bold text-gray-400 flex items-center gap-0.5">
                      Detalhes <ChevronRight size={14} />
                    </span>
                  </div>
                </div>
              ))}

              {/* Receitas do mês anterior que não estão presentes neste mês (opacidade reduzida, fora dos totais) */}
              {exitedFromPrevMonth.length > 0 && (
                <div className="mt-3 pt-3 border-t border-dashed border-gray-200 flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-gray-500 flex items-center gap-1.5">
                      <EyeOff size={13} className="text-gray-400" />
                      <span>
                        Saíram em relação ao mês anterior ({exitedFromPrevMonth.length}) •{' '}
                        <span className="privacy-money">
                          {formatCurrency(exitedFromPrevMonth.reduce((acc, x) => acc + x.prevTotal, 0))}
                        </span>
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowExitedPrevMonth(v => !v)}
                      className="text-[11px] font-semibold text-gray-500 hover:text-gray-900 cursor-pointer"
                    >
                      {showExitedPrevMonth ? 'Ocultar' : 'Mostrar'}
                    </button>
                  </div>

                  {showExitedPrevMonth && exitedFromPrevMonth.map(exited => (
                    <div
                      key={exited.key || `exited-${exited.customerId || exited.customerName}`}
                      onClick={() => setSelectedCustomerId(exited.customerId)}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 border border-dashed border-gray-300 bg-gray-50/70 rounded-xl opacity-55 hover:opacity-85 transition-all cursor-pointer"
                      title="Receita/assinatura presente no mês anterior que não aparece neste mês (não somada ao total atual)"
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-gray-700 privacy-client">{exited.customerName}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            exited.exitType === 'subscription'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-gray-200 text-gray-600'
                          }`}>
                            {exited.exitType === 'subscription' ? 'Assinatura saiu neste mês' : 'Saiu neste mês'}
                          </span>
                        </div>
                        <span className="text-[11px] text-gray-500">
                          {exited.exitedDescription ? `${exited.exitedDescription} • ` : ''}
                          {exited.reason} • {exited.prevMonthLabel}:{' '}
                          <strong className="privacy-money">{formatCurrency(exited.prevTotal)}</strong>
                        </span>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <span className="text-sm font-bold text-gray-400 line-through privacy-money">
                          {formatCurrency(exited.prevTotal)}
                        </span>
                        <span className="text-xs font-semibold text-gray-400 flex items-center gap-0.5">
                          Histórico <ChevronRight size={14} />
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto border border-gray-150 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-gray-500 font-bold uppercase tracking-wider text-[10px]">
                    <th className="py-3 px-4">Vencimento</th>
                    <th className="py-3 px-4">Cliente</th>
                    <th className="py-3 px-4">Descrição</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Valor</th>
                    <th className="py-3 px-4 text-center">Fatura</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredPeriodItems.map(item => {
                    const badge = getStatusBadge(item);
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedCustomerId(item.customer)}
                        className="hover:bg-gray-50/70 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4 font-mono text-gray-600 whitespace-nowrap">{formatDateBr(item.dueDate)}</td>
                        <td className="py-3 px-4 font-bold text-gray-900 privacy-client">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span>{item.customerName}</span>
                            {item.subInstallmentLabel && (
                              <span
                                className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono"
                                title="Número da parcela / cobrança na assinatura Asaas"
                              >
                                {item.subInstallmentLabel}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-gray-600 max-w-xs truncate" title={item.description}>{item.description}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-black text-gray-950 whitespace-nowrap privacy-money">
                          {formatCurrency(item.value)}
                        </td>
                        <td className="py-3 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                          {item.invoiceUrl ? (
                            <a
                              href={item.invoiceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:underline"
                            >
                              Abrir <ExternalLink size={11} />
                            </a>
                          ) : (
                            <span className="text-[10px] text-gray-400">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          </div>
        )}

        {/* ABA 2: Assinaturas Ativas & Renovações */}
        {activeSubTab === 'subscriptions' && (
          subscriptionsWithAlerts.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400">
              Nenhuma assinatura ativa encontrada no Asaas.
            </div>
          ) : (
            <div className="overflow-x-auto border border-gray-150 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-gray-500 font-bold uppercase tracking-wider text-[10px]">
                    <th className="py-3 px-4">Cliente</th>
                    <th className="py-3 px-4">Descrição / Ciclo</th>
                    <th className="py-3 px-4">Próx. Vencimento</th>
                    <th className="py-3 px-4">Término / Renovação</th>
                    <th className="py-3 px-4 text-right">Valor</th>
                    <th className="py-3 px-4 text-center">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {subscriptionsWithAlerts
                    .filter(s => {
                      if (!searchQuery.trim()) return true;
                      const q = searchQuery.toLowerCase().trim();
                      return (s.customerName || '').toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q);
                    })
                    .map(sub => (
                      <tr
                        key={sub.id}
                        onClick={() => setSelectedCustomerId(sub.customer)}
                        className={`transition-colors cursor-pointer ${
                          sub.isExcluded
                            ? 'bg-gray-100/70 text-gray-400 opacity-70'
                            : sub.isExpiringWindow
                              ? 'bg-amber-50/50 hover:bg-amber-50'
                              : 'hover:bg-gray-50/70'
                        }`}
                      >
                        <td className="py-3 px-4 font-bold text-gray-900 privacy-client">
                          <div className="flex items-center gap-1.5">
                            <span>{sub.customerName}</span>
                            {sub.isExcluded && (
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-gray-200 text-gray-600">
                                Fora da projeção
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-gray-700 max-w-xs truncate">{sub.description}</div>
                          <span className="text-[10px] text-gray-400 font-semibold">
                            {CYCLE_LABELS[sub.cycle] || sub.cycle} • {BILLING_TYPE_LABELS[sub.billingType] || sub.billingType}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono text-gray-700 whitespace-nowrap">{formatDateBr(sub.nextDueDate)}</td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {sub.endDateRef ? (
                            <div className="flex flex-col gap-0.5">
                              <span className="font-mono font-bold text-gray-800">{formatDateBr(sub.endDateRef)}</span>
                              <span className={`text-[10px] font-bold w-fit px-1.5 py-0.5 rounded ${
                                sub.isExpiring30
                                  ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                  : 'bg-gray-100 text-gray-600'
                              }`}>
                                {sub.daysUntilEnd < 0
                                  ? `Encerrou há ${Math.abs(sub.daysUntilEnd)}d`
                                  : sub.daysUntilEnd === 0
                                    ? 'Vence hoje!'
                                    : `Faltam ${sub.daysUntilEnd} dias`}
                                {sub.maxPayments ? ` (${sub.remainingPayments ?? '?'} rest.)` : ''}
                              </span>
                            </div>
                          ) : (
                            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                              Contínua
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-black text-gray-950 whitespace-nowrap privacy-money">
                          {formatCurrency(sub.value)}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenRenewalModal(sub)}
                              className="px-2.5 py-1 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-md text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                              title="Cadastrar nova rodada de assinatura com reajuste IPCA"
                            >
                              <RotateCcw size={11} />
                              <span>Renovar</span>
                            </button>
                            {onToggleExcludeProjectionSub && (
                              <button
                                type="button"
                                onClick={() => onToggleExcludeProjectionSub(sub.id)}
                                className={`p-1.5 rounded-md border text-xs cursor-pointer ${
                                  sub.isExcluded
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                                    : 'bg-white border-gray-200 text-gray-500 hover:text-red-600 hover:bg-red-50'
                                }`}
                                title={sub.isExcluded ? 'Voltar a incluir esta assinatura na projeção futura' : 'Remover esta assinatura da projeção futura (cliente não vai renovar)'}
                              >
                                {sub.isExcluded ? <Eye size={12} /> : <EyeOff size={12} />}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {/* ABA 3: Custos & Despesas (Recorrentes e Pontuais + Freelancers) */}
        {activeSubTab === 'expenses' && (
          <div className="flex flex-col gap-4">
            {/* Resumo dos custos no período */}
            <div className="flex flex-wrap items-center justify-between gap-2 bg-red-50/50 border border-red-100 rounded-xl px-4 py-3 text-xs">
              <span className="font-semibold text-gray-700">
                Total de custos em <strong>{activePeriodLabel}</strong>:
              </span>
              <div className="flex flex-wrap items-center gap-3 privacy-money">
                <span>Manuais: <strong>{formatCurrency(activePeriodData.expensesManual)}</strong></span>
                {includeFreelancerCosts && (
                  <span>Freelancers (Prestadores): <strong>{formatCurrency(activePeriodData.expensesFreelancers)}</strong></span>
                )}
                <span className="text-sm font-black text-red-700">Total: {formatCurrency(activePeriodData.expensesTotal)}</span>
              </div>
            </div>

            {expenses.length === 0 && activePeriodData.expensesFreelancers === 0 ? (
              <div className="py-10 text-center text-xs text-gray-400 flex flex-col items-center gap-3">
                <p>Nenhum custo ou despesa cadastrado ainda (ferramentas, freelancers, contabilidade, etc.).</p>
                <button
                  type="button"
                  onClick={() => handleOpenExpenseModal(null)}
                  className="px-4 py-2 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Plus size={14} /> Cadastrar Primeiro Custo
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto border border-gray-150 rounded-xl">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-gray-50 border-b border-gray-200 text-gray-500 font-bold uppercase tracking-wider text-[10px]">
                      <th className="py-3 px-4">Descrição</th>
                      <th className="py-3 px-4">Categoria</th>
                      <th className="py-3 px-4">Recorrência / Vigência</th>
                      <th className="py-3 px-4 text-right">Valor</th>
                      <th className="py-3 px-4 text-center">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {expenses
                      .filter(exp => {
                        if (!searchQuery.trim()) return true;
                        const q = searchQuery.toLowerCase().trim();
                        return (exp.description || '').toLowerCase().includes(q) || (exp.category || '').toLowerCase().includes(q);
                      })
                      .map(exp => {
                        const activeNow = activePeriodMonths.some(ym => isExpenseActiveInMonth(exp, ym));
                        const recLabel = exp.recurrence === 'monthly'
                          ? `Recorrente mensal (desde ${formatMonthLabelPT(exp.startMonth, true)}${exp.endMonth ? ` até ${formatMonthLabelPT(exp.endMonth, true)}` : ''})`
                          : exp.recurrence === 'period'
                            ? `Parcelado (${exp.monthsCount} meses a partir de ${formatMonthLabelPT(exp.startMonth, true)})`
                            : `Pontual (${formatMonthLabelPT(exp.startMonth, true)})`;

                        return (
                          <tr key={exp.id} className={`hover:bg-gray-50/70 transition-colors ${!activeNow ? 'opacity-55' : ''}`}>
                            <td className="py-3 px-4 font-bold text-gray-900">
                              <div className="flex items-center gap-1.5">
                                <span>{exp.description}</span>
                                {activeNow && (
                                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                                    Ativo no período
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-3 px-4 text-gray-600">{exp.category}</td>
                            <td className="py-3 px-4 text-gray-500 text-[11px]">{recLabel}</td>
                            <td className="py-3 px-4 text-right font-black text-red-600 whitespace-nowrap privacy-money">
                              {formatCurrency(exp.amount)}
                              {exp.recurrence !== 'once' && <span className="text-[10px] font-normal text-gray-400">/mês</span>}
                            </td>
                            <td className="py-3 px-4 text-center">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleOpenExpenseModal(exp)}
                                  className="p-1.5 border border-gray-200 rounded-md text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                                  title="Editar custo"
                                >
                                  <Edit3 size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (window.confirm(`Deseja excluir o custo "${exp.description}"?`)) {
                                      onDeleteExpense && onDeleteExpense(exp.id);
                                    }
                                  }}
                                  className="p-1.5 border border-gray-200 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                                  title="Excluir custo"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ABA 4: Resumo Líquido (DRE do Período Filtrado) */}
        {activeSubTab === 'dre' && (
          <div className="flex flex-col gap-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-gray-50/80 border border-gray-200 rounded-xl p-4 flex flex-col gap-2">
                <h4 className="font-bold text-gray-900 uppercase tracking-wider text-[11px]">Composição do Faturamento Bruto</h4>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">Recebido no Asaas:</span>
                  <strong className="text-emerald-700 privacy-money">{formatCurrency(activePeriodData.received)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">A Receber (Cobranças emitidas):</span>
                  <strong className="text-amber-700 privacy-money">{formatCurrency(activePeriodData.pending)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">Projeção de Assinaturas Futuras:</span>
                  <strong className="text-indigo-700 privacy-money">{formatCurrency(activePeriodData.projected)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">Receitas Extras / Fixas fora do Asaas:</span>
                  <strong className="text-emerald-700 privacy-money">{formatCurrency(activePeriodData.extra)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">Em Atraso (Overdue):</span>
                  <strong className="text-red-600 privacy-money">{formatCurrency(activePeriodData.overdue)}</strong>
                </div>
                <div className="flex justify-between pt-2 text-sm font-black text-gray-950">
                  <span>(=) Faturamento Bruto Total:</span>
                  <span className="privacy-money">{formatCurrency(activePeriodData.grossTotal)}</span>
                </div>
              </div>

              <div className="bg-gray-50/80 border border-gray-200 rounded-xl p-4 flex flex-col gap-2">
                <h4 className="font-bold text-gray-900 uppercase tracking-wider text-[11px]">Custos & Resultado Líquido</h4>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">(-) Custos Fixos & Pontuais:</span>
                  <strong className="text-red-600 privacy-money">- {formatCurrency(activePeriodData.expensesManual)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70">
                  <span className="text-gray-600">(-) Pagamentos de Freelancers:</span>
                  <strong className="text-red-600 privacy-money">- {formatCurrency(activePeriodData.expensesFreelancers)}</strong>
                </div>
                <div className="flex justify-between py-1 border-b border-gray-200/70 font-bold">
                  <span className="text-gray-700">Total de Custos / Gastos:</span>
                  <strong className="text-red-700 privacy-money">- {formatCurrency(activePeriodData.expensesTotal)}</strong>
                </div>
                <div className="flex justify-between pt-3 text-base font-black">
                  <span className="text-gray-900">(=) Lucro Líquido do Período:</span>
                  <span className={`privacy-money ${activePeriodData.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                    {formatCurrency(activePeriodData.netProfit)}
                  </span>
                </div>
                <div className="flex justify-between text-xs font-bold text-gray-600">
                  <span>Margem de Lucro (%):</span>
                  <span className="text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                    {activePeriodData.profitMargin.toFixed(1).replace('.', ',')}%
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* POPUP DE DETALHES DO MÊS (ao clicar em qualquer ponto do gráfico de linhas) */}
      {chartMonthModalData && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setChartMonthModalData(null)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-950">{chartMonthModalData.label}</h3>
                <p className="text-xs text-gray-500">Resumo financeiro detalhado do mês selecionado</p>
              </div>
              <button
                type="button"
                onClick={() => setChartMonthModalData(null)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-col gap-2 text-xs">
              <div className="flex justify-between py-1.5 border-b border-gray-100">
                <span className="text-gray-600 font-semibold">Faturamento Bruto Total:</span>
                <strong className="text-sm font-black text-yellow-700 privacy-money">{formatCurrency(chartMonthModalData.grossTotal)}</strong>
              </div>
              <div className="flex justify-between py-1 text-gray-600">
                <span>• Já Recebido:</span>
                <strong className="text-emerald-700 privacy-money">{formatCurrency(chartMonthModalData.received)}</strong>
              </div>
              <div className="flex justify-between py-1 text-gray-600">
                <span>• A Receber (Emitido):</span>
                <strong className="text-amber-700 privacy-money">{formatCurrency(chartMonthModalData.pending)}</strong>
              </div>
              <div className="flex justify-between py-1 text-gray-600">
                <span>• Projeção de Assinaturas:</span>
                <strong className="text-indigo-700 privacy-money">{formatCurrency(chartMonthModalData.projected)}</strong>
              </div>
              {chartMonthModalData.extra > 0 && (
                <div className="flex justify-between py-1 text-gray-600">
                  <span>• Receitas Extras / Fixas fora Asaas:</span>
                  <strong className="text-emerald-700 privacy-money">{formatCurrency(chartMonthModalData.extra)}</strong>
                </div>
              )}
              {chartMonthModalData.overdue > 0 && (
                <div className="flex justify-between py-1 text-red-600 font-bold">
                  <span>• Em Atraso (Overdue):</span>
                  <strong className="privacy-money">{formatCurrency(chartMonthModalData.overdue)}</strong>
                </div>
              )}
              <div className="flex justify-between py-1.5 border-t border-gray-100 mt-1">
                <span className="text-gray-600 font-semibold">Custos / Despesas:</span>
                <strong className="text-red-600 privacy-money">- {formatCurrency(chartMonthModalData.expensesTotal)}</strong>
              </div>
              <div className="flex justify-between py-2 border-t-2 border-gray-200 text-sm font-black">
                <span className="text-gray-900">Faturamento Líquido:</span>
                <span className={`privacy-money ${chartMonthModalData.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                  {formatCurrency(chartMonthModalData.netProfit)} ({chartMonthModalData.profitMargin.toFixed(1).replace('.', ',')}%)
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
              <button
                type="button"
                onClick={() => setChartMonthModalData(null)}
                className="px-3.5 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={() => {
                  setPeriodFilter('select_month');
                  setSelectedMonth(chartMonthModalData.monthKey);
                  setActiveSubTab('month');
                  setChartMonthModalData(null);
                  scrollToDetails();
                }}
                className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold cursor-pointer"
              >
                Filtrar e Ver Lista do Mês
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE ALERTAS AUTOMÁTICOS WHATSAPP (Atrasos + Régua de Renovação) */}
      {isAlertsModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setIsAlertsModalOpen(false)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-lg w-full shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95 my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-950 flex items-center gap-2">
                  <MessageCircle size={17} className="text-emerald-600" />
                  <span>Alertas Financeiros no WhatsApp</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Disparados automaticamente 1x por dia (09h) usando sua Evolution API já configurada.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsAlertsModalOpen(false)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveAlertsModal} className="flex flex-col gap-3.5 text-xs">
              <div className="flex items-center gap-2 bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
                <input
                  id="wa-alerts-enabled"
                  type="checkbox"
                  checked={alertEnabled}
                  onChange={(e) => setAlertEnabled(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
                />
                <label htmlFor="wa-alerts-enabled" className="font-bold text-emerald-950 cursor-pointer">
                  Ativar notificações diárias automáticas no WhatsApp
                </label>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="wa-alerts-phone" className="font-semibold text-gray-700">
                  Seu WhatsApp de Destino (com DDD)
                </label>
                <input
                  id="wa-alerts-phone"
                  type="text"
                  value={alertPhone}
                  onChange={(e) => setAlertPhone(e.target.value)}
                  placeholder="Ex: (19) 99630-7776"
                  className="border border-gray-200 rounded-lg p-2.5 bg-white font-mono focus:outline-none focus:border-emerald-500"
                  required
                />
              </div>

              <div className="flex flex-col gap-2 bg-gray-50 border border-gray-200 rounded-xl p-3.5">
                <span className="font-bold text-gray-800">Regras de Notificação:</span>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alertOverdue}
                    onChange={(e) => setAlertOverdue(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600 rounded mt-0.5 cursor-pointer"
                  />
                  <span className="text-gray-700">
                    <strong>Clientes com faturas vencidas / não pagas (OVERDUE):</strong> envia resumo diário enquanto houver cobranças em atraso no Asaas.
                  </span>
                </label>

                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={alertRenewals}
                    onChange={(e) => setAlertRenewals(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600 rounded mt-0.5 cursor-pointer"
                  />
                  <span className="text-gray-700">
                    <strong>Régua de Renovação de Assinaturas:</strong> avisa faltando <strong>30, 15, 7, 5, 3, 2, 1 dia</strong> e após vencida em <strong>1, 3 e 5 dias</strong>. Para automaticamente quando o cliente tiver nova assinatura cadastrada ou for marcado como cancelado.
                  </span>
                </label>
              </div>

              {alertFeedback && (
                <div className={`p-3 rounded-lg text-xs font-semibold ${
                  alertFeedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                    : alertFeedback.type === 'info'
                      ? 'bg-blue-50 text-blue-900 border border-blue-200'
                      : 'bg-red-50 text-red-800 border border-red-200'
                }`}>
                  {alertFeedback.text}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                <button
                  type="button"
                  disabled={isTestingAlerts}
                  onClick={handleRunWhatsappAlertsNow}
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isTestingAlerts ? 'Disparando...' : 'Testar / Disparar Agora'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAlertsModalOpen(false)}
                    className="px-3.5 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
                  >
                    Fechar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold cursor-pointer"
                  >
                    Salvar Regras
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1: Renovação de Contrato / Assinatura com IPCA 12m */}
      {renewingSub && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => !isSubmittingRenewal && setRenewingSub(null)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-xl w-full max-h-[92vh] overflow-y-auto shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95 my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-950 flex items-center gap-2">
                  <RotateCcw size={16} className="text-yellow-600" />
                  <span>Renovar Contrato — {renewingSub.customerName}</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Valor atual: <strong className="text-gray-800">{formatCurrency(renewingSub.value)}</strong> • Término atual: <strong>{formatDateBr(renewingSub.endDateRef)}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={isSubmittingRenewal}
                onClick={() => setRenewingSub(null)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmRenewal} className="flex flex-col gap-4 text-xs">
              {/* Bloco de Cálculo IPCA + % Extra */}
              <div className="bg-yellow-50/70 border border-yellow-200 rounded-xl p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-gray-900">Reajuste Contratual (IPCA 12m + Adicional)</span>
                  {ipcaLoading ? (
                    <span className="text-[10px] font-semibold text-blue-700 flex items-center gap-1">
                      <RefreshCw size={11} className="animate-spin" /> Consultando BCB...
                    </span>
                  ) : ipcaInfo ? (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                      IPCA BCB ref. {ipcaInfo.competencia}: {String(ipcaInfo.value).replace('.', ',')}%
                    </span>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="flex flex-col gap-1">
                    <label className="font-semibold text-gray-700" htmlFor="renew-ipca">IPCA 12 meses (%)</label>
                    <input
                      id="renew-ipca"
                      type="text"
                      inputMode="decimal"
                      value={renewIpcaPct}
                      onChange={(e) => {
                        setRenewCustomValueEdited(false);
                        setRenewIpcaPct(e.target.value.replace(/[^0-9.,]/g, ''));
                      }}
                      className="border border-yellow-300 rounded-lg p-2 bg-white font-mono font-bold text-gray-900 focus:outline-none focus:border-gray-900"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-semibold text-gray-700" htmlFor="renew-extra">% Extra (ex: +5%)</label>
                    <input
                      id="renew-extra"
                      type="text"
                      inputMode="decimal"
                      value={renewExtraPct}
                      onChange={(e) => {
                        setRenewCustomValueEdited(false);
                        setRenewExtraPct(e.target.value.replace(/[^0-9.,]/g, ''));
                      }}
                      placeholder="0"
                      className="border border-yellow-300 rounded-lg p-2 bg-white font-mono font-bold text-gray-900 focus:outline-none focus:border-gray-900"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className="font-bold text-gray-900" htmlFor="renew-new-val">Novo Valor (R$)</label>
                    <input
                      id="renew-new-val"
                      type="text"
                      inputMode="decimal"
                      value={renewNewValue}
                      onChange={(e) => {
                        setRenewCustomValueEdited(true);
                        setRenewNewValue(e.target.value.replace(/[^0-9.,]/g, ''));
                      }}
                      className="border border-gray-900 rounded-lg p-2 bg-white font-mono font-black text-gray-950 focus:outline-none"
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Datas, Número de Cobranças, Ciclo e Forma */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="renew-first-date">Data da 1ª Fatura da Nova Rodada</label>
                  <input
                    id="renew-first-date"
                    type="date"
                    value={renewFirstDueDate}
                    onChange={(e) => setRenewFirstDueDate(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2 bg-white font-semibold focus:outline-none focus:border-gray-900"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="renew-count">Nº de Cobranças (0 = contínua)</label>
                  <input
                    id="renew-count"
                    type="number"
                    min="0"
                    max="120"
                    value={renewPaymentsCount}
                    onChange={(e) => setRenewPaymentsCount(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2 bg-white font-bold focus:outline-none focus:border-gray-900"
                    required
                  />
                  <span className="text-[10px] text-gray-500">
                    {Number(renewPaymentsCount) > 1
                      ? `Cria 1ª fatura avulsa + assinatura com ${Number(renewPaymentsCount) - 1} parcelas no Asaas.`
                      : Number(renewPaymentsCount) === 1
                        ? 'Cria apenas 1 fatura avulsa (sem assinatura recorrente).'
                        : 'Cria 1ª fatura avulsa + assinatura contínua (sem data de término).'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="renew-cycle">Ciclo de Cobrança</label>
                  <select
                    id="renew-cycle"
                    value={renewCycle}
                    onChange={(e) => setRenewCycle(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2 bg-white font-semibold focus:outline-none focus:border-gray-900"
                  >
                    {Object.entries(CYCLE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="renew-billing">Forma de Pagamento</label>
                  <select
                    id="renew-billing"
                    value={renewBillingType}
                    onChange={(e) => setRenewBillingType(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2 bg-white font-semibold focus:outline-none focus:border-gray-900"
                  >
                    <option value="BOLETO">Boleto Bancário / PIX</option>
                    <option value="PIX">PIX</option>
                    <option value="CREDIT_CARD">Cartão de Crédito</option>
                    <option value="UNDEFINED">Perguntar ao Cliente</option>
                  </select>
                </div>
              </div>

              {/* Descrição da 1ª Fatura (com reajuste) vs Demais Faturas (padrão) */}
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="renew-first-desc">
                  Descrição da 1ª Fatura (Renovação + Reajuste Aplicado)
                </label>
                <textarea
                  id="renew-first-desc"
                  rows={3}
                  value={renewFirstDesc}
                  onChange={(e) => {
                    setRenewFirstDescEdited(true);
                    setRenewFirstDesc(e.target.value);
                  }}
                  className="border border-amber-300 bg-amber-50/30 rounded-lg p-2.5 text-xs focus:outline-none focus:border-gray-900"
                  required
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="renew-std-desc">
                  Descrição Padrão das Demais Faturas (2ª em diante)
                </label>
                <input
                  id="renew-std-desc"
                  type="text"
                  value={renewStandardDesc}
                  onChange={(e) => setRenewStandardDesc(e.target.value)}
                  className="border border-gray-200 rounded-lg p-2.5 bg-white text-xs focus:outline-none focus:border-gray-900"
                  required
                />
              </div>

              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-[11px] text-gray-600 leading-relaxed">
                <strong>Como será criado no Asaas:</strong> a <strong>1ª fatura</strong> ({formatDateBr(renewFirstDueDate)}) é gerada com o texto de renovação e reajuste acima; as demais{' '}
                <strong>{parseInt(renewPaymentsCount, 10) > 1 ? `${parseInt(renewPaymentsCount, 10) - 1} parcelas` : parseInt(renewPaymentsCount, 10) === 0 ? 'parcelas contínuas' : '0 parcelas'}</strong>{' '}
                são cadastradas automaticamente como nova assinatura recorrente a partir de{' '}
                <strong>{formatDateBr(advanceDateByAsaasCycle(renewFirstDueDate, renewCycle, 1))}</strong> com a descrição padrão.
              </div>

              <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
                <button
                  type="button"
                  disabled={isSubmittingRenewal}
                  onClick={() => setRenewingSub(null)}
                  className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingRenewal}
                  className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isSubmittingRenewal ? 'Cadastrando no Asaas...' : 'Confirmar & Criar Nova Rodada no Asaas'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Cadastrar / Editar Custo ou Despesa */}
      {isExpenseModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setIsExpenseModalOpen(false)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-title text-base font-bold text-gray-900">
                {editingExpense ? 'Editar Custo / Despesa' : 'Lançar Novo Custo / Despesa'}
              </h3>
              <button
                type="button"
                onClick={() => setIsExpenseModalOpen(false)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitExpense} className="flex flex-col gap-3.5 text-xs">
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="exp-desc">Descrição</label>
                <input
                  id="exp-desc"
                  type="text"
                  value={expDesc}
                  onChange={(e) => setExpDesc(e.target.value)}
                  placeholder="Ex: Servidor VPS, Adobe CC, Contabilidade, Freelancer..."
                  className="border border-gray-200 rounded-lg p-2.5 bg-white focus:outline-none focus:border-gray-900"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="exp-cat">Categoria</label>
                  <select
                    id="exp-cat"
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2.5 bg-white font-semibold focus:outline-none focus:border-gray-900"
                  >
                    {(!activeExpenseCategories.includes(expCategory) && expCategory) && (
                      <option value={expCategory}>{expCategory}</option>
                    )}
                    {activeExpenseCategories.map(c => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="exp-val">Valor (R$)</label>
                  <input
                    id="exp-val"
                    type="text"
                    inputMode="decimal"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
                    placeholder="Ex: 350,00"
                    className="border border-gray-200 rounded-lg p-2.5 bg-white font-mono font-bold focus:outline-none focus:border-gray-900"
                    required
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="exp-rec">Tipo de Recorrência</label>
                <select
                  id="exp-rec"
                  value={expRecurrence}
                  onChange={(e) => setExpRecurrence(e.target.value)}
                  className="border border-gray-200 rounded-lg p-2.5 bg-white font-semibold focus:outline-none focus:border-gray-900"
                >
                  <option value="monthly">Recorrente Mensal (Contínuo)</option>
                  <option value="once">Pontual (Apenas 1 mês)</option>
                  <option value="period">Parcelado / Período (N meses)</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="font-semibold text-gray-700" htmlFor="exp-start">
                    {expRecurrence === 'once' ? 'Mês do Gasto' : 'Mês de Início'}
                  </label>
                  <input
                    id="exp-start"
                    type="month"
                    value={expStartMonth}
                    onChange={(e) => setExpStartMonth(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2.5 bg-white font-semibold focus:outline-none focus:border-gray-900"
                    required
                  />
                </div>

                {expRecurrence === 'monthly' && (
                  <div className="flex flex-col gap-1">
                    <label className="font-semibold text-gray-700" htmlFor="exp-end">Mês Final (Opcional)</label>
                    <input
                      id="exp-end"
                      type="month"
                      value={expEndMonth}
                      onChange={(e) => setExpEndMonth(e.target.value)}
                      className="border border-gray-200 rounded-lg p-2.5 bg-white font-semibold focus:outline-none focus:border-gray-900"
                    />
                  </div>
                )}

                {expRecurrence === 'period' && (
                  <div className="flex flex-col gap-1">
                    <label className="font-semibold text-gray-700" htmlFor="exp-months">Quantidade de Meses</label>
                    <input
                      id="exp-months"
                      type="number"
                      min="1"
                      max="60"
                      value={expMonthsCount}
                      onChange={(e) => setExpMonthsCount(e.target.value)}
                      className="border border-gray-200 rounded-lg p-2.5 bg-white font-bold focus:outline-none focus:border-gray-900"
                      required
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 border-t border-gray-100 pt-3 mt-1">
                <button
                  type="button"
                  onClick={() => setIsExpenseModalOpen(false)}
                  className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold cursor-pointer"
                >
                  {editingExpense ? 'Salvar Custo' : 'Adicionar Custo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Detalhes Completos do Cliente / Cobranças / Assinaturas */}
      {selectedCustomerDetail && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setSelectedCustomerId(null)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col gap-5 animate-in fade-in-0 zoom-in-95 my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-100 pb-3 gap-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-950 privacy-client">{selectedCustomerDetail.name}</h3>
                <p className="text-xs text-gray-500 mt-0.5 privacy-client">
                  {selectedCustomerDetail.cnpj ? `CNPJ/CPF: ${formatCpfCnpj(selectedCustomerDetail.cnpj)}` : ''}
                  {selectedCustomerDetail.email ? ` • ${selectedCustomerDetail.email}` : ''}
                </p>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <div className="flex items-center bg-gray-100 p-0.5 rounded-lg text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setCustomerModalScope('period')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        customerModalScope === 'period' ? 'bg-white text-gray-950 shadow-xs' : 'text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      Período Filtrado ({activePeriodLabel})
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomerModalScope('all')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        customerModalScope === 'all' ? 'bg-white text-gray-950 shadow-xs' : 'text-gray-500 hover:text-gray-800'
                      }`}
                    >
                      Histórico Completo
                    </button>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomerId(null)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-emerald-700 uppercase block">Recebido</span>
                <strong className="text-sm font-black text-emerald-900 privacy-money">{formatCurrency(selectedCustomerDetail.totals.received)}</strong>
              </div>
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-amber-800 uppercase block">A Receber</span>
                <strong className="text-sm font-black text-amber-950 privacy-money">{formatCurrency(selectedCustomerDetail.totals.pending)}</strong>
              </div>
              <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-indigo-700 uppercase block">Projetado / Extras</span>
                <strong className="text-sm font-black text-indigo-950 privacy-money">{formatCurrency(selectedCustomerDetail.totals.projected)}</strong>
              </div>
              <div className="bg-red-50/70 border border-red-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-red-700 uppercase block">Em Atraso</span>
                <strong className="text-sm font-black text-red-900 privacy-money">{formatCurrency(selectedCustomerDetail.totals.overdue)}</strong>
              </div>
            </div>

            {selectedCustomerDetail.subscriptions.length > 0 && (
              <div className="flex flex-col gap-2">
                <h4 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                  <Repeat size={13} className="text-yellow-600" />
                  <span>Assinaturas Ativas no Asaas</span>
                </h4>
                {selectedCustomerDetail.subscriptions.map(sub => (
                  <div
                    key={sub.id}
                    className={`p-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                      sub.isExpiring30 ? 'bg-amber-50 border-amber-300' : 'bg-gray-50 border-gray-200'
                    }`}
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="font-bold text-gray-900">{sub.description}</span>
                      <span className="text-[11px] text-gray-600">
                        Ciclo: <strong>{CYCLE_LABELS[sub.cycle] || sub.cycle}</strong> • Próx. vencimento: <strong>{formatDateBr(sub.nextDueDate)}</strong>
                      </span>
                      <span className="text-[11px] text-gray-600">
                        {sub.endDateRef ? `Término previsto: ${formatDateBr(sub.endDateRef)}` : 'Sem data de encerramento (contínua)'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-right">
                        <div className="text-sm font-black text-gray-950 privacy-money">{formatCurrency(sub.value)}</div>
                        <span className="text-[10px] text-gray-500">{BILLING_TYPE_LABELS[sub.billingType] || sub.billingType}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedCustomerId(null);
                          handleOpenRenewalModal(sub);
                        }}
                        className="px-2.5 py-1.5 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-[11px] font-bold cursor-pointer"
                      >
                        Renovar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                <CreditCard size={13} className="text-gray-500" />
                <span>Cobranças & Projeções ({selectedCustomerDetail.items.length})</span>
              </h4>
              <div className="max-h-60 overflow-y-auto border border-gray-200 rounded-xl divide-y divide-gray-100">
                {selectedCustomerDetail.items.map(item => {
                  const badge = getStatusBadge(item);
                  const isManualExtra = item.source === 'extra_revenue' && item.subSource !== 'local_fixed' && item.extraRevenueId;
                  const monthPaymentCandidates = isManualExtra
                    ? (monthlyDataMap[item.monthKey]?.items || [])
                        .filter(p => p.source === 'payment' && !p.reconciledFromExtraId)
                        .sort((a, b) => Math.abs(a.value - item.value) - Math.abs(b.value - item.value))
                    : [];

                  return (
                    <div key={item.id} className="p-3 flex flex-col gap-2 text-xs hover:bg-gray-50/70">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-gray-700">{formatDateBr(item.dueDate)}</span>
                            {item.subInstallmentLabel && (
                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold font-mono bg-indigo-50 text-indigo-700 border border-indigo-200">
                                {item.subInstallmentLabel}
                              </span>
                            )}
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}>
                              {badge.label}
                            </span>
                            {item.originalPayerName && item.reconciledFromExtraId && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                Conciliado (via {item.originalPayerName})
                              </span>
                            )}
                          </div>
                          <p className="text-gray-600 truncate mt-0.5">{item.description}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-black text-gray-950 privacy-money">{formatCurrency(item.value)}</span>
                          {isManualExtra && onUpdateExtraRevenue && monthPaymentCandidates.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (reconcilingExtraItemId === item.id) {
                                  setReconcilingExtraItemId(null);
                                } else {
                                  setReconcilingExtraItemId(item.id);
                                  setSelectedPaymentToReconcile(monthPaymentCandidates[0]?.id || '');
                                }
                              }}
                              className="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[10px] font-bold cursor-pointer"
                              title="Vincular esta projeção a uma cobrança real do Asaas para evitar duplicidade"
                            >
                              Conciliar
                            </button>
                          )}
                          {item.reconciledFromExtraId && onUpdateExtraRevenue && (
                            <button
                              type="button"
                              onClick={() => handleUndoReconcileExtra(item.reconciledFromExtraId, item.reconciledMonthKey || item.monthKey)}
                              className="px-2 py-1 bg-gray-100 hover:bg-red-50 text-gray-600 hover:text-red-700 border border-gray-200 rounded-lg text-[10px] font-semibold cursor-pointer"
                              title="Desfazer conciliação e restaurar a projeção"
                            >
                              Desfazer
                            </button>
                          )}
                          {item.invoiceUrl && (
                            <a
                              href={item.invoiceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg"
                              title="Abrir fatura no Asaas"
                            >
                              <ExternalLink size={13} />
                            </a>
                          )}
                        </div>
                      </div>

                      {reconcilingExtraItemId === item.id && (
                        <div className="flex flex-wrap items-center gap-2 bg-indigo-50/70 border border-indigo-200 rounded-lg p-2.5">
                          <select
                            value={selectedPaymentToReconcile}
                            onChange={(e) => setSelectedPaymentToReconcile(e.target.value)}
                            className="flex-1 min-w-[200px] border border-indigo-200 rounded-md px-2 py-1.5 bg-white text-[11px] font-medium text-gray-800"
                          >
                            {monthPaymentCandidates.map(p => (
                              <option key={p.id} value={p.id}>
                                {formatDateBr(p.dueDate)} • {p.customerName} — {formatCurrency(p.value)} ({p.description?.slice(0, 35)})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              const chosen = monthPaymentCandidates.find(p => p.id === selectedPaymentToReconcile);
                              if (chosen) handleReconcileExtraWithPayment(item.extraRevenueId, item.monthKey, chosen);
                            }}
                            className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md text-[11px] font-bold cursor-pointer"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setReconcilingExtraItemId(null)}
                            className="px-2 py-1.5 bg-white border border-gray-200 text-gray-600 rounded-md text-[11px] font-semibold cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-gray-100">
              <button
                type="button"
                onClick={() => setSelectedCustomerId(null)}
                className="px-4 py-2 bg-gray-900 hover:bg-black text-white rounded-lg text-xs font-bold cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal de Receitas Extras (compartilhado com o Dashboard) */}
      <ExtraRevenueModal
        isOpen={isExtraRevenueModalOpen}
        onClose={() => setIsExtraRevenueModalOpen(false)}
        clients={clients}
        extraRevenues={extraRevenues}
        revenueCategories={revenueCategories}
        activeMonthKey={activePeriodMonths[0] || currentMonthKey}
        periodLabel={activePeriodLabel}
        onAddExtraRevenue={onAddExtraRevenue}
        onUpdateExtraRevenue={onUpdateExtraRevenue}
        onDeleteExtraRevenue={onDeleteExtraRevenue}
      />

      {/* Modal de Conciliação do Extrato Asaas (Despesas e Entradas Avulsas) */}
      <AsaasReconciliationModal
        isOpen={Boolean(reconcileModalMode)}
        onClose={() => setReconcileModalMode(null)}
        mode={reconcileModalMode || 'expenses'}
        periodStartDate={reconcilePeriodBounds.startDate}
        periodEndDate={reconcilePeriodBounds.endDate}
        periodLabel={activePeriodLabel}
        existingExpenses={expenses}
        existingExtraRevenues={extraRevenues}
        trackedPaymentIds={trackedPaymentIds}
        clients={clients}
        expenseCategories={activeExpenseCategories}
        revenueCategories={revenueCategories}
        onConfirmExpenses={(items) => {
          if (onAddExpensesBulk) {
            onAddExpensesBulk(items);
          } else if (onAddExpense) {
            items.forEach(item => onAddExpense(item));
          }
          setPendingAsaasExpensesInfo(prev => prev ? { ...prev, count: Math.max(0, prev.count - items.length) } : null);
        }}
        onConfirmRevenues={(items) => {
          if (onAddExtraRevenuesBulk) {
            onAddExtraRevenuesBulk(items);
          } else if (onAddExtraRevenue) {
            items.forEach(item => onAddExtraRevenue(item));
          }
        }}
        onLinkExpense={(existingExp, txRow) => {
          if (!onUpdateExpense || !existingExp) return;
          onUpdateExpense({
            ...existingExp,
            asaasTransactionId: txRow.id,
            asaasLinkedDescription: txRow.originalDescription || txRow.description || '',
            asaasLinkedDate: txRow.date || '',
            notes: `${existingExp.notes ? `${existingExp.notes} | ` : ''}Vinculado ao extrato Asaas (${txRow.date}) em ${new Date().toLocaleDateString('pt-BR')}`
          });
          setPendingAsaasExpensesInfo(prev => prev ? { ...prev, count: Math.max(0, prev.count - 1) } : null);
        }}
        onLinkRevenue={(existingRev, txRow) => {
          if (!onUpdateExtraRevenue || !existingRev) return;
          onUpdateExtraRevenue({
            ...existingRev,
            asaasTransactionId: txRow.id,
            asaasLinkedDescription: txRow.originalDescription || txRow.description || '',
            asaasLinkedDate: txRow.date || '',
            notes: `${existingRev.notes ? `${existingRev.notes} | ` : ''}Vinculado ao extrato Asaas (${txRow.date}) em ${new Date().toLocaleDateString('pt-BR')}`
          });
        }}
        onPendingCountChange={(nextCount) => {
          if (reconcileModalMode === 'expenses') {
            setPendingAsaasExpensesInfo(prev => ({
              ...(prev || {}),
              checked: true,
              count: nextCount
            }));
          }
        }}
      />

      {/* Popup Automático de Lembrete de Conciliação de Despesas Asaas (1º acesso na sessão) */}
      {isAutoReconcilePromptOpen && pendingAsaasExpensesInfo?.count > 0 && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setIsAutoReconcilePromptOpen(false)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-yellow-100 text-yellow-800 border border-yellow-200">
                  <BellRing size={18} />
                </div>
                <div>
                  <h3 className="font-title text-sm font-bold text-gray-950">
                    Despesas do Asaas aguardando conciliação
                  </h3>
                  <p className="text-[11px] text-gray-500">
                    {pendingAsaasExpensesInfo.monthLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAutoReconcilePromptOpen(false)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-gray-700 leading-relaxed">
              Encontramos <strong>{pendingAsaasExpensesInfo.count}</strong>{' '}
              {pendingAsaasExpensesInfo.count === 1 ? 'saída no extrato do Asaas' : 'saídas no extrato do Asaas'} somando{' '}
              <strong className="text-red-600 privacy-money">{formatCurrency(pendingAsaasExpensesInfo.total)}</strong> que ainda não foram conciliadas nos seus Custos & Despesas.
            </p>

            {pendingAsaasExpensesInfo.preview?.length > 0 && (
              <div className="bg-gray-50 border border-gray-200 rounded-xl divide-y divide-gray-200/70 text-[11px] overflow-hidden">
                {pendingAsaasExpensesInfo.preview.map(tx => (
                  <div key={tx.id} className="px-3 py-2 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                      <span className="font-mono text-gray-500 shrink-0">{formatDateBr(tx.date)}</span>
                      <span
                        className="font-semibold text-gray-800 truncate block"
                        title={tx.description || tx.type || 'Saída Asaas'}
                      >
                        {tx.description || tx.type || 'Saída Asaas'}
                      </span>
                    </div>
                    <span className="font-black text-red-600 shrink-0 whitespace-nowrap privacy-money">
                      - {formatCurrency(Math.abs(tx.value))}
                    </span>
                  </div>
                ))}
                {pendingAsaasExpensesInfo.count > pendingAsaasExpensesInfo.preview.length && (
                  <div className="px-3 py-1.5 text-center text-[10px] font-semibold text-gray-500">
                    + {pendingAsaasExpensesInfo.count - pendingAsaasExpensesInfo.preview.length} outro(s) lançamento(s)
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsAutoReconcilePromptOpen(false)}
                className="px-3.5 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Lembrar depois
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsAutoReconcilePromptOpen(false);
                  setActiveSubTab('expenses');
                  setReconcileModalMode('expenses');
                }}
                className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold cursor-pointer"
              >
                Conciliar Despesas Agora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
