import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Clock,
  TrendingUp,
  Calendar,
  ExternalLink,
  Search,
  X,
  CreditCard,
  Repeat,
  ChevronRight,
  AlertCircle,
  BellRing,
  Sparkles,
  FileText
} from 'lucide-react';
import { fetchAsaasFinancialSnapshot, advanceDateByAsaasCycle } from '../utils/asaasIntegration';
import { formatCpfCnpj } from '../utils/cnpjLookup';
import PrivacyToggle from './PrivacyToggle';

const SNAPSHOT_CACHE_KEY = 'raffa_asaas_financial_snapshot_v1';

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

function getMonthRangeKeys(monthsPast = 1, monthsFuture = 6) {
  const now = new Date();
  const keys = [];
  for (let i = -monthsPast; i <= monthsFuture; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

function getRevenueMatchForMonth(rev, targetYm) {
  if (!rev?.startMonth || !targetYm) return false;
  const [sY, sM] = rev.startMonth.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  const diff = (tY - sY) * 12 + (tM - sM);
  const count = Math.max(1, parseInt(rev.monthsCount, 10) || 1);
  return diff >= 0 && diff < count;
}

function getStatusBadge(item) {
  if (item.source === 'projection') {
    return {
      label: 'Projeção Assinatura',
      className: 'bg-indigo-50 text-indigo-700 border-indigo-200'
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

export default function FinancialFlow({
  clients = [],
  extraRevenues = [],
  onNavigateToTab,
  onRenewalAlertCountChange
}) {
  const currentMonthKey = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }, []);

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

  // Controles de visualização
  const [horizonMonths, setHorizonMonths] = useState(6); // 6 | 12
  const [selectedMonth, setSelectedMonth] = useState(currentMonthKey);
  const [activeSubTab, setActiveSubTab] = useState('month'); // 'month' | 'subscriptions'
  const [monthViewMode, setMonthViewMode] = useState('clients'); // 'clients' | 'charges'
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'received' | 'pending' | 'overdue' | 'projection'
  const [searchQuery, setSearchQuery] = useState('');
  const [renewalWindowDays, setRenewalWindowDays] = useState(30); // 30 | 60
  const [includeExtraRevenues, setIncludeExtraRevenues] = useState(true);
  const [hoveredMonthKey, setHoveredMonthKey] = useState(null);

  // Modal de detalhes de cliente / cobranças
  const [selectedCustomerId, setSelectedCustomerId] = useState(null);

  const hasAsaasToken = !!(localStorage.getItem('raffa_asaas_token') || '').trim();

  const handleSyncAsaas = async () => {
    setIsSyncing(true);
    setSyncError('');
    try {
      const data = await fetchAsaasFinancialSnapshot({ monthsPast: 2, monthsFuture: 12 });
      setSnapshot(data);
      try {
        localStorage.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(data));
      } catch (_) {}
    } catch (err) {
      setSyncError(err.message || 'Erro ao sincronizar dados financeiros do Asaas.');
    } finally {
      setIsSyncing(false);
    }
  };

  // Sincronização automática inicial caso haja token e ainda não exista snapshot em cache
  useEffect(() => {
    if (hasAsaasToken && !snapshot && !isSyncing) {
      handleSyncAsaas();
    }
  }, [hasAsaasToken]);

  const monthKeys = useMemo(() => getMonthRangeKeys(1, horizonMonths), [horizonMonths]);

  // Garante que o mês selecionado existe no horizonte atual
  useEffect(() => {
    if (!monthKeys.includes(selectedMonth)) {
      setSelectedMonth(currentMonthKey);
    }
  }, [monthKeys, selectedMonth, currentMonthKey]);

  // Calcula alertas de assinaturas vencendo (próximos 30 ou 60 dias)
  const { subscriptionsWithAlerts, expiringSoonCount30, expiringSoonList, mrrTotal } = useMemo(() => {
    const subs = snapshot?.subscriptions || [];
    let mrr = 0;

    const enriched = subs.map(sub => {
      // Calcula equivalência mensal para MRR
      const cycleMultiplier = {
        WEEKLY: 4.33,
        BIWEEKLY: 2.16,
        MONTHLY: 1,
        BIMONTHLY: 0.5,
        QUARTERLY: 1 / 3,
        SEMIANNUALLY: 1 / 6,
        YEARLY: 1 / 12
      }[String(sub.cycle || 'MONTHLY').toUpperCase()] || 1;
      mrr += (parseFloat(sub.value) || 0) * cycleMultiplier;

      const endDateRef = sub.endDate || sub.computedEndDate || null;
      const daysUntilEnd = endDateRef ? getDaysUntil(endDateRef) : null;
      const isExpiring30 = daysUntilEnd !== null && daysUntilEnd <= 30;
      const isExpiringWindow = daysUntilEnd !== null && daysUntilEnd <= renewalWindowDays;

      return {
        ...sub,
        endDateRef,
        daysUntilEnd,
        isExpiring30,
        isExpiringWindow
      };
    });

    // Ordena: alertas de vencimento mais urgente primeiro, depois maior valor
    enriched.sort((a, b) => {
      if (a.daysUntilEnd !== null && b.daysUntilEnd === null) return -1;
      if (a.daysUntilEnd === null && b.daysUntilEnd !== null) return 1;
      if (a.daysUntilEnd !== null && b.daysUntilEnd !== null && a.daysUntilEnd !== b.daysUntilEnd) {
        return a.daysUntilEnd - b.daysUntilEnd;
      }
      return (b.value || 0) - (a.value || 0);
    });

    const count30 = enriched.filter(s => s.isExpiring30).length;
    const listWindow = enriched.filter(s => s.isExpiringWindow);

    return {
      subscriptionsWithAlerts: enriched,
      expiringSoonCount30: count30,
      expiringSoonList: listWindow,
      mrrTotal: mrr
    };
  }, [snapshot, renewalWindowDays]);

  useEffect(() => {
    if (onRenewalAlertCountChange) {
      onRenewalAlertCountChange(expiringSoonCount30);
    }
  }, [expiringSoonCount30, onRenewalAlertCountChange]);

  // Motor de Fluxo de Caixa Mês a Mês (sem duplicidade entre cobranças emitidas e projeções de assinatura)
  const { monthlyDataMap, monthlySeries, allFlowItems } = useMemo(() => {
    const payments = snapshot?.payments || [];
    const subscriptions = snapshot?.subscriptions || [];
    const horizonSet = new Set(monthKeys);
    const maxHorizonYm = monthKeys[monthKeys.length - 1];

    const map = {};
    monthKeys.forEach(ym => {
      map[ym] = {
        monthKey: ym,
        label: formatMonthLabelPT(ym),
        shortLabel: formatMonthLabelPT(ym, true),
        received: 0,
        pending: 0,
        overdue: 0,
        projected: 0,
        extra: 0,
        total: 0,
        items: []
      };
    });

    // Conjunto para evitar projetar assinatura em um mês onde o Asaas já emitiu a cobrança real
    const emittedSubMonths = new Set();

    // 1. Cobranças reais emitidas no Asaas
    payments.forEach(p => {
      if (!p.dueDate) return;
      const ym = p.dueDate.slice(0, 7);
      if (p.subscription) {
        emittedSubMonths.add(`${p.subscription}___${ym}`);
      }
      if (!horizonSet.has(ym)) return;

      const bucket = map[ym];
      const val = parseFloat(p.value) || 0;
      const item = {
        ...p,
        monthKey: ym,
        source: 'payment'
      };
      bucket.items.push(item);

      if (RECEIVED_STATUSES.includes(p.status)) {
        bucket.received += val;
      } else if (p.status === 'OVERDUE') {
        bucket.overdue += val;
      } else {
        bucket.pending += val;
      }
    });

    // 2. Projeção futura das assinaturas ativas (até endDate / maxPayments / limite do horizonte)
    subscriptions.forEach(sub => {
      if (!sub.nextDueDate || (parseFloat(sub.value) || 0) <= 0) return;

      const endLimitDate = sub.endDate || sub.computedEndDate || null;
      const maxSteps = sub.remainingPayments !== null
        ? Math.min(sub.remainingPayments + 2, 24)
        : 24;

      let cursorDate = sub.nextDueDate;
      let projectedCount = 0;

      for (let step = 0; step < 36; step++) {
        if (!cursorDate) break;
        const ym = cursorDate.slice(0, 7);
        if (ym > maxHorizonYm) break;
        if (endLimitDate && cursorDate > endLimitDate) break;
        if (sub.remainingPayments !== null && projectedCount >= maxSteps) break;

        if (horizonSet.has(ym) && ym >= currentMonthKey) {
          const dedupKey = `${sub.id}___${ym}`;
          if (!emittedSubMonths.has(dedupKey)) {
            const val = parseFloat(sub.value) || 0;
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
              source: 'projection'
            });
            emittedSubMonths.add(dedupKey);
            projectedCount++;
          }
        }

        cursorDate = advanceDateByAsaasCycle(cursorDate, sub.cycle, 1);
      }
    });

    // 3. Receitas Extras locais (opcional)
    if (includeExtraRevenues && Array.isArray(extraRevenues) && extraRevenues.length > 0) {
      monthKeys.forEach(ym => {
        extraRevenues.forEach(rev => {
          if (!getRevenueMatchForMonth(rev, ym)) return;
          const val = parseFloat(rev.amount) || 0;
          if (val <= 0) return;
          const localClient = clients.find(c => c.id === rev.clientId);
          map[ym].extra += val;
          map[ym].items.push({
            id: `extra-${rev.id}-${ym}`,
            customer: `local-${rev.clientId}`,
            customerName: localClient?.name || 'Cliente Local',
            customerCnpj: localClient?.cnpj || '',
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

    const series = monthKeys.map(ym => {
      const b = map[ym];
      b.total = b.received + b.pending + b.overdue + b.projected + b.extra;
      b.items.sort((a, bItem) => (a.dueDate || '').localeCompare(bItem.dueDate || ''));
      return b;
    });

    const flatItems = series.flatMap(s => s.items);
    return { monthlyDataMap: map, monthlySeries: series, allFlowItems: flatItems };
  }, [snapshot, monthKeys, currentMonthKey, includeExtraRevenues, extraRevenues, clients]);

  const activeMonthData = monthlyDataMap[selectedMonth] || {
    monthKey: selectedMonth,
    label: formatMonthLabelPT(selectedMonth),
    received: 0,
    pending: 0,
    overdue: 0,
    projected: 0,
    extra: 0,
    total: 0,
    items: []
  };

  // Filtragem dos itens do mês selecionado
  const filteredMonthItems = useMemo(() => {
    return (activeMonthData.items || []).filter(item => {
      if (statusFilter === 'received' && !RECEIVED_STATUSES.includes(item.status)) return false;
      if (statusFilter === 'pending' && !(item.source === 'payment' && !RECEIVED_STATUSES.includes(item.status) && item.status !== 'OVERDUE')) return false;
      if (statusFilter === 'overdue' && item.status !== 'OVERDUE') return false;
      if (statusFilter === 'projection' && item.source !== 'projection' && item.source !== 'extra_revenue') return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const nameMatch = (item.customerName || '').toLowerCase().includes(q);
        const descMatch = (item.description || '').toLowerCase().includes(q);
        return nameMatch || descMatch;
      }
      return true;
    });
  }, [activeMonthData.items, statusFilter, searchQuery]);

  // Agrupamento por cliente para o mês selecionado
  const groupedMonthClients = useMemo(() => {
    const map = new Map();
    filteredMonthItems.forEach(item => {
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
          items: []
        });
      }
      const g = map.get(key);
      g.total += item.value;
      if (item.source === 'projection' || item.source === 'extra_revenue') g.projected += item.value;
      else if (RECEIVED_STATUSES.includes(item.status)) g.received += item.value;
      else if (item.status === 'OVERDUE') g.overdue += item.value;
      else g.pending += item.value;
      g.items.push(item);
    });
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [filteredMonthItems]);

  // Detalhes completos do cliente selecionado no modal
  const selectedCustomerDetail = useMemo(() => {
    if (!selectedCustomerId) return null;
    const customerObj = snapshot?.customersMap?.[selectedCustomerId] || null;
    const customerSubs = subscriptionsWithAlerts.filter(s => s.customer === selectedCustomerId);
    const customerItems = allFlowItems
      .filter(i => i.customer === selectedCustomerId)
      .sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));

    const name = customerObj?.name || customerSubs[0]?.customerName || customerItems[0]?.customerName || 'Cliente';
    const cnpj = customerObj?.cpfCnpj || customerSubs[0]?.customerCnpj || customerItems[0]?.customerCnpj || '';
    const email = customerObj?.email || '';

    const totals = customerItems.reduce((acc, item) => {
      acc.total += item.value;
      if (item.source === 'projection' || item.source === 'extra_revenue') acc.projected += item.value;
      else if (RECEIVED_STATUSES.includes(item.status)) acc.received += item.value;
      else if (item.status === 'OVERDUE') acc.overdue += item.value;
      else acc.pending += item.value;
      return acc;
    }, { total: 0, received: 0, pending: 0, overdue: 0, projected: 0 });

    return {
      customerId: selectedCustomerId,
      name,
      cnpj,
      email,
      subscriptions: customerSubs,
      items: customerItems,
      totals
    };
  }, [selectedCustomerId, snapshot, subscriptionsWithAlerts, allFlowItems]);

  const maxChartTotal = useMemo(() => {
    const maxVal = Math.max(...monthlySeries.map(m => m.total), 1000);
    return maxVal * 1.12;
  }, [monthlySeries]);

  const overdueCountActiveMonth = (activeMonthData.items || []).filter(i => i.status === 'OVERDUE').length;
  const receivedPct = activeMonthData.total > 0 ? Math.round((activeMonthData.received / activeMonthData.total) * 100) : 0;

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
            Previsibilidade mês a mês sincronizada com o Asaas (cobranças emitidas, assinaturas ativas e alertas de renovação).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PrivacyToggle />

          <div className="inline-flex bg-gray-100 p-1 rounded-lg text-xs font-semibold">
            <button
              type="button"
              onClick={() => setHorizonMonths(6)}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                horizonMonths === 6 ? 'bg-white text-gray-950 font-bold shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              6 meses
            </button>
            <button
              type="button"
              onClick={() => setHorizonMonths(12)}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-all ${
                horizonMonths === 12 ? 'bg-white text-gray-950 font-bold shadow-2xs' : 'text-gray-500 hover:text-gray-900'
              }`}
            >
              12 meses
            </button>
          </div>

          <button
            type="button"
            onClick={handleSyncAsaas}
            disabled={isSyncing || !hasAsaasToken}
            className="flex items-center gap-1.5 px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={isSyncing ? 'animate-spin' : ''} />
            <span>{isSyncing ? 'Sincronizando Asaas...' : 'Sincronizar Asaas'}</span>
          </button>
        </div>
      </div>

      {/* Aviso se Token do Asaas não estiver configurado */}
      {!hasAsaasToken && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle size={20} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-amber-950">Chave de API do Asaas não configurada</h3>
              <p className="text-xs text-amber-800 mt-0.5">
                Configure seu Token do Asaas na aba Configurações para sincronizar cobranças, assinaturas ativas e a previsão de fluxo de caixa.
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

      {/* Faixa de Alertas de Renovação de Assinaturas (Vencendo em <= 30 / 60 dias) */}
      {snapshot && (
        <div className={`rounded-2xl border p-4 flex flex-col gap-3 ${
          expiringSoonList.length > 0
            ? 'bg-amber-50/90 border-amber-300'
            : 'bg-white border-gray-200'
        }`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className={`p-1.5 rounded-lg ${expiringSoonList.length > 0 ? 'bg-amber-200/70 text-amber-900' : 'bg-emerald-50 text-emerald-700'}`}>
                {expiringSoonList.length > 0 ? <BellRing size={16} /> : <CheckCircle2 size={16} />}
              </div>
              <div>
                <h3 className={`text-xs font-bold ${expiringSoonList.length > 0 ? 'text-amber-950' : 'text-gray-800'}`}>
                  {expiringSoonList.length > 0
                    ? `${expiringSoonList.length} ${expiringSoonList.length === 1 ? 'assinatura vencendo' : 'assinaturas vencendo'} nos próximos ${renewalWindowDays} dias — revise reajuste e renovação!`
                    : `Nenhuma assinatura com término previsto nos próximos ${renewalWindowDays} dias.`}
                </h3>
                {snapshot.syncedAt && (
                  <p className="text-[10px] text-gray-500">
                    Última sincronização com o Asaas ({snapshot.environment === 'production' ? 'Produção' : 'Sandbox'}): {new Date(snapshot.syncedAt).toLocaleString('pt-BR')}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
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
          </div>

          {expiringSoonList.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {expiringSoonList.map(sub => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setSelectedCustomerId(sub.customer)}
                  className="flex items-center justify-between gap-2 bg-white hover:bg-amber-50/40 border border-amber-200 rounded-xl p-3 text-left transition-all cursor-pointer shadow-2xs"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-950 truncate privacy-client">{sub.customerName}</div>
                    <div className="text-[11px] text-gray-600 truncate">{sub.description}</div>
                    <div className="flex items-center gap-1.5 mt-1 text-[10px]">
                      <span className={`font-bold px-1.5 py-0.5 rounded ${
                        sub.daysUntilEnd <= 7 ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'
                      }`}>
                        {sub.daysUntilEnd < 0
                          ? `Encerrou há ${Math.abs(sub.daysUntilEnd)}d`
                          : sub.daysUntilEnd === 0
                            ? 'Vence hoje'
                            : `Vence em ${sub.daysUntilEnd} dias`}
                      </span>
                      <span className="text-gray-500">Fim: {formatDateBr(sub.endDateRef)}</span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-black text-gray-900 privacy-money">{formatCurrency(sub.value)}</div>
                    <span className="text-[10px] text-amber-700 font-bold inline-flex items-center gap-0.5 mt-0.5">
                      Detalhes <ChevronRight size={11} />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 4 KPI Cards do Mês Selecionado */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-1.5">
          <div className="flex justify-between items-center text-gray-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Previsto ({activeMonthData.shortLabel || formatMonthLabelPT(selectedMonth, true)})</span>
            <div className="p-1.5 bg-yellow-50 text-yellow-700 rounded-lg border border-yellow-100">
              <TrendingUp size={15} />
            </div>
          </div>
          <span className="text-xl font-black font-title text-gray-950 privacy-money">
            {formatCurrency(activeMonthData.total)}
          </span>
          <span className="text-[10px] text-gray-500 font-semibold">
            MRR Assinaturas Ativas: <strong className="text-gray-800 privacy-money">{formatCurrency(mrrTotal)}</strong>/mês
          </span>
        </div>

        <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-1.5">
          <div className="flex justify-between items-center text-gray-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Já Recebido</span>
            <div className="p-1.5 bg-green-50 text-green-700 rounded-lg border border-green-100">
              <CheckCircle2 size={15} />
            </div>
          </div>
          <span className="text-xl font-black font-title text-green-700 privacy-money">
            {formatCurrency(activeMonthData.received)}
          </span>
          <div className="flex items-center gap-2 mt-0.5">
            <div className="flex-grow h-1.5 bg-gray-100 rounded-full overflow-hidden">
              <div className="h-full bg-green-500 rounded-full transition-all duration-500" style={{ width: `${Math.min(100, receivedPct)}%` }} />
            </div>
            <span className="text-[10px] font-bold text-green-700">{receivedPct}%</span>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-1.5">
          <div className="flex justify-between items-center text-gray-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">A Receber + Projetado</span>
            <div className="p-1.5 bg-indigo-50 text-indigo-700 rounded-lg border border-indigo-100">
              <Clock size={15} />
            </div>
          </div>
          <span className="text-xl font-black font-title text-gray-900 privacy-money">
            {formatCurrency(activeMonthData.pending + activeMonthData.projected + activeMonthData.extra)}
          </span>
          <span className="text-[10px] text-gray-500 font-semibold privacy-money">
            Emitido: <strong>{formatCurrency(activeMonthData.pending)}</strong> • Projeção: <strong className="text-indigo-700">{formatCurrency(activeMonthData.projected)}</strong>
          </span>
        </div>

        <div className="bg-white border border-gray-200 rounded-2xl p-5 shadow-xs flex flex-col gap-1.5">
          <div className="flex justify-between items-center text-gray-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Em Atraso (Overdue)</span>
            <div className={`p-1.5 rounded-lg border ${activeMonthData.overdue > 0 ? 'bg-red-50 text-red-600 border-red-100' : 'bg-gray-50 text-gray-400 border-gray-100'}`}>
              <AlertTriangle size={15} />
            </div>
          </div>
          <span className={`text-xl font-black font-title privacy-money ${activeMonthData.overdue > 0 ? 'text-red-600' : 'text-gray-400'}`}>
            {formatCurrency(activeMonthData.overdue)}
          </span>
          <span className="text-[10px] text-gray-500 font-semibold">
            {overdueCountActiveMonth > 0
              ? `${overdueCountActiveMonth} ${overdueCountActiveMonth === 1 ? 'cobrança vencida' : 'cobranças vencidas'} neste mês`
              : 'Nenhuma inadimplência neste mês'}
          </span>
        </div>
      </div>

      {/* Gráfico Interativo de Previsibilidade Mês a Mês */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-900">Previsibilidade de Faturamento Mês a Mês</h3>
            <p className="text-xs text-gray-500">
              Clique em qualquer mês para inspecionar os clientes, cobranças e projeções detalhadas abaixo.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-gray-600">
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-emerald-500"></span> Recebido</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-yellow-400"></span> Pendente</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-indigo-400"></span> Projeção Assinaturas</span>
            <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-xs bg-red-500"></span> Em Atraso</span>

            {extraRevenues.length > 0 && (
              <label className="flex items-center gap-1.5 pl-2 border-l border-gray-200 cursor-pointer text-gray-700">
                <input
                  type="checkbox"
                  checked={includeExtraRevenues}
                  onChange={(e) => setIncludeExtraRevenues(e.target.checked)}
                  className="w-3.5 h-3.5 accent-yellow-500 rounded cursor-pointer"
                />
                <span>+ Receitas Extras</span>
              </label>
            )}
          </div>
        </div>

        {/* Barra de Colunas Empilhadas Responsiva */}
        <div className="grid gap-2 items-end pt-6 pb-2 px-1" style={{ gridTemplateColumns: `repeat(${monthlySeries.length}, minmax(0, 1fr))` }}>
          {monthlySeries.map(m => {
            const isSelected = m.monthKey === selectedMonth;
            const isCurrent = m.monthKey === currentMonthKey;
            const isHovered = hoveredMonthKey === m.monthKey;

            const totalPct = Math.max(2, (m.total / maxChartTotal) * 100);
            const hReceived = m.total > 0 ? (m.received / m.total) * totalPct : 0;
            const hPending = m.total > 0 ? (m.pending / m.total) * totalPct : 0;
            const hProjected = m.total > 0 ? ((m.projected + m.extra) / m.total) * totalPct : 0;
            const hOverdue = m.total > 0 ? (m.overdue / m.total) * totalPct : 0;

            return (
              <button
                key={m.monthKey}
                type="button"
                onClick={() => setSelectedMonth(m.monthKey)}
                onMouseEnter={() => setHoveredMonthKey(m.monthKey)}
                onMouseLeave={() => setHoveredMonthKey(null)}
                className={`flex flex-col items-center gap-1.5 p-1.5 rounded-xl transition-all cursor-pointer group ${
                  isSelected
                    ? 'bg-yellow-50/90 ring-2 ring-yellow-400'
                    : isHovered
                      ? 'bg-gray-50'
                      : ''
                }`}
                title={`${m.label}: ${formatCurrency(m.total)}`}
              >
                <span className={`text-[10px] font-bold truncate max-w-full privacy-money ${
                  isSelected ? 'text-gray-950' : 'text-gray-500'
                }`}>
                  {m.total >= 1000 ? `R$ ${(m.total / 1000).toFixed(1).replace('.', ',')}k` : formatCurrency(m.total)}
                </span>

                <div className="w-full max-w-[44px] h-40 bg-gray-100/70 rounded-lg flex flex-col justify-end overflow-hidden border border-gray-200/60">
                  {hOverdue > 0 && (
                    <div className="w-full bg-red-500 transition-all duration-300" style={{ height: `${hOverdue}%` }} />
                  )}
                  {hProjected > 0 && (
                    <div className="w-full bg-indigo-400 transition-all duration-300" style={{ height: `${hProjected}%` }} />
                  )}
                  {hPending > 0 && (
                    <div className="w-full bg-yellow-400 transition-all duration-300" style={{ height: `${hPending}%` }} />
                  )}
                  {hReceived > 0 && (
                    <div className="w-full bg-emerald-500 transition-all duration-300" style={{ height: `${hReceived}%` }} />
                  )}
                </div>

                <div className="flex flex-col items-center">
                  <span className={`text-[11px] font-bold ${isSelected ? 'text-gray-950' : 'text-gray-600'}`}>
                    {m.shortLabel}
                  </span>
                  {isCurrent && (
                    <span className="text-[8px] font-black uppercase tracking-wider text-yellow-700 bg-yellow-200/70 px-1.5 rounded-full">
                      Atual
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Painel de Detalhamento (Abas: Mês Selecionado vs Assinaturas Ativas) */}
      <div className="bg-white border border-gray-200 rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-gray-100 pb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex bg-gray-100 p-1 rounded-xl text-xs font-bold">
              <button
                type="button"
                onClick={() => setActiveSubTab('month')}
                className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                  activeSubTab === 'month' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <Calendar size={13} />
                <span>Detalhamento de {activeMonthData.label}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveSubTab('subscriptions')}
                className={`px-3.5 py-1.5 rounded-lg cursor-pointer transition-all flex items-center gap-1.5 ${
                  activeSubTab === 'subscriptions' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                <Repeat size={13} />
                <span>Assinaturas Ativas ({subscriptionsWithAlerts.length})</span>
              </button>
            </div>
          </div>

          {/* Filtros rápidos */}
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
              </>
            )}

            <div className="relative w-full sm:w-56">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar cliente ou descrição..."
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

        {/* Conteúdo da Aba 1: Detalhamento do Mês */}
        {activeSubTab === 'month' ? (
          filteredMonthItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400">
              {snapshot
                ? 'Nenhuma cobrança ou projeção encontrada para os filtros selecionados neste mês.'
                : 'Clique em "Sincronizar Asaas" para carregar seu fluxo de caixa.'}
            </div>
          ) : monthViewMode === 'clients' ? (
            <div className="flex flex-col gap-2.5">
              {groupedMonthClients.map(group => (
                <div
                  key={group.customerId || group.customerName}
                  onClick={() => setSelectedCustomerId(group.customerId)}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 border border-gray-200 rounded-xl hover:border-yellow-400 hover:bg-yellow-50/20 transition-all cursor-pointer"
                >
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-gray-950 privacy-client">{group.customerName}</span>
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
                  {filteredMonthItems.map(item => {
                    const badge = getStatusBadge(item);
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedCustomerId(item.customer)}
                        className="hover:bg-gray-50/70 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4 font-mono text-gray-600 whitespace-nowrap">{formatDateBr(item.dueDate)}</td>
                        <td className="py-3 px-4 font-bold text-gray-900 privacy-client">{item.customerName}</td>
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
          )
        ) : (
          /* Conteúdo da Aba 2: Assinaturas Ativas & Renovações */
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
                          sub.isExpiringWindow ? 'bg-amber-50/50 hover:bg-amber-50' : 'hover:bg-gray-50/70'
                        }`}
                      >
                        <td className="py-3 px-4 font-bold text-gray-900 privacy-client">{sub.customerName}</td>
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
                              Recorrência Contínua (sem fim)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-black text-gray-950 whitespace-nowrap privacy-money">
                          {formatCurrency(sub.value)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>

      {/* Modal de Detalhes Completos do Cliente / Cobranças / Assinaturas */}
      {selectedCustomerDetail && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setSelectedCustomerId(null)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col gap-5 animate-in fade-in-0 zoom-in-95 my-8"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-950 privacy-client">{selectedCustomerDetail.name}</h3>
                <p className="text-xs text-gray-500 mt-0.5 privacy-client">
                  {selectedCustomerDetail.cnpj ? `CNPJ/CPF: ${formatCpfCnpj(selectedCustomerDetail.cnpj)}` : ''}
                  {selectedCustomerDetail.email ? ` • ${selectedCustomerDetail.email}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCustomerId(null)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Resumo no horizonte */}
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
                <span className="text-[10px] font-bold text-indigo-700 uppercase block">Projetado</span>
                <strong className="text-sm font-black text-indigo-950 privacy-money">{formatCurrency(selectedCustomerDetail.totals.projected)}</strong>
              </div>
              <div className="bg-red-50/70 border border-red-200 rounded-xl p-3">
                <span className="text-[10px] font-bold text-red-700 uppercase block">Em Atraso</span>
                <strong className="text-sm font-black text-red-900 privacy-money">{formatCurrency(selectedCustomerDetail.totals.overdue)}</strong>
              </div>
            </div>

            {/* Assinaturas Ativas do Cliente */}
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
                        {sub.endDateRef ? (
                          <>
                            Término previsto: <strong className={sub.isExpiring30 ? 'text-amber-900' : 'text-gray-900'}>{formatDateBr(sub.endDateRef)}</strong>
                            {sub.maxPayments ? ` (${sub.generatedPaymentsCount ?? '?'}/${sub.maxPayments} parcelas emitidas)` : ''}
                            {sub.isExpiring30 && <span className="ml-1.5 font-bold text-amber-800">⚠️ Revisar reajuste e renovação!</span>}
                          </>
                        ) : (
                          'Sem data de encerramento (renovação contínua)'
                        )}
                      </span>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-black text-gray-950 privacy-money">{formatCurrency(sub.value)}</div>
                      <span className="text-[10px] text-gray-500">{BILLING_TYPE_LABELS[sub.billingType] || sub.billingType}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Linha do Tempo de Cobranças & Projeções */}
            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                <CreditCard size={13} className="text-gray-500" />
                <span>Cobranças & Projeções no Período ({selectedCustomerDetail.items.length})</span>
              </h4>
              <div className="max-h-64 overflow-y-auto border border-gray-200 rounded-xl divide-y divide-gray-100">
                {selectedCustomerDetail.items.map(item => {
                  const badge = getStatusBadge(item);
                  return (
                    <div key={item.id} className="p-3 flex items-center justify-between gap-3 text-xs hover:bg-gray-50/70">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-bold text-gray-700">{formatDateBr(item.dueDate)}</span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${badge.className}`}>
                            {badge.label}
                          </span>
                        </div>
                        <p className="text-gray-600 truncate mt-0.5">{item.description}</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-black text-gray-950 privacy-money">{formatCurrency(item.value)}</span>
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
    </div>
  );
}
