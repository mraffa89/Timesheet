import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  EyeOff,
  Eye,
  ArrowDownCircle,
  ArrowUpCircle,
  Sparkles,
  CheckSquare,
  Square,
  Link2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown
} from 'lucide-react';
import { fetchAsaasFinancialTransactions } from '../utils/asaasIntegration';
import { saveSystemSettingsDb } from '../lib/supabase';

export const IGNORED_TX_STORAGE_KEY = 'raffa_asaas_ignored_tx_v1';
export const MEMORY_STORAGE_KEY = 'raffa_asaas_reconcile_memory_v1';

const TX_TYPE_LABELS = {
  BILL_PAYMENT: 'Pagamento de Boleto',
  TRANSFER: 'Transferência / PIX',
  TRANSFER_FEE: 'Taxa de Transferência',
  PIX_TRANSACTION_DEBIT: 'PIX Enviado',
  PIX_TRANSACTION_DEBIT_FEE: 'Taxa PIX',
  PIX_TRANSACTION_CREDIT: 'PIX Recebido',
  PIX_TRANSACTION_CREDIT_FEE: 'Taxa PIX Recebido',
  PAYMENT_FEE: 'Taxa de Cobrança',
  PAYMENT_RECEIVED: 'Cobrança Recebida',
  PAYMENT_MESSAGING_NOTIFICATION_FEE: 'Taxa Notificação',
  INSTANT_TEXT_MESSAGE_FEE: 'Taxa WhatsApp / Notificação',
  INVOICE_FEE: 'Taxa Nota Fiscal',
  ASAAS_CARD_RECHARGE: 'Cartão Asaas',
  ASAAS_CARD_TRANSACTION: 'Compra Cartão Asaas',
  PHONE_RECHARGE: 'Recarga Telefone',
  INTERNAL_TRANSFER_DEBIT: 'Transf. Interna (Saída)',
  INTERNAL_TRANSFER_CREDIT: 'Transf. Interna (Entrada)',
  CREDIT: 'Crédito em Conta',
  DEBIT: 'Débito em Conta'
};

function formatCurrency(val) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(val) || 0);
}

function formatDateBr(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '—';
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  return d && m && y ? `${d}/${m}/${y}` : isoDate;
}

function normalizeMemoryKey(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\d{2}\/\d{2}(\/\d{2,4})?/g, '')
    .replace(/r\$\s*[\d.,]+/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function saveJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
  // Persiste também na nuvem (Supabase system_settings) para manter memória entre dispositivos/navegadores
  saveSystemSettingsDb({ [key]: value }).catch(() => {});
}

function toCentsKey(val) {
  const num = Math.round(Math.abs(Number(val) || 0) * 100);
  return num > 0 ? String(num) : '';
}

function isItemActiveInMonth(item, ym) {
  if (!item || !ym) return false;
  if (item.date && String(item.date).slice(0, 7) === ym) return true;
  if (item.recurrence === 'once') {
    return item.startMonth === ym;
  }
  if (!item.startMonth || ym < item.startMonth) return false;
  if (item.endMonth && ym > item.endMonth) return false;
  return true;
}

function pickCategoryMatching(categories, patterns) {
  if (!Array.isArray(categories) || categories.length === 0) return '';
  for (const pat of patterns) {
    const found = categories.find(c =>
      String(c || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .includes(pat)
    );
    if (found) return found;
  }
  return '';
}

function suggestExpenseCategory(tx, expenseCategories, memory, existingExpenses = []) {
  const memKey = normalizeMemoryKey(tx.description || tx.type);
  const centsKey = toCentsKey(tx.value);

  // 1. Memória persistente por nome exato ou parcial
  const byNameMap = memory?.expenses || {};
  if (memKey && byNameMap[memKey] && expenseCategories.includes(byNameMap[memKey])) {
    return { category: byNameMap[memKey], reason: 'Aprendido (nome)' };
  }
  if (memKey && memKey.length >= 6) {
    const partialEntry = Object.entries(byNameMap).find(([k, cat]) =>
      k.length >= 6 && (memKey.includes(k) || k.includes(memKey)) && expenseCategories.includes(cat)
    );
    if (partialEntry) {
      return { category: partialEntry[1], reason: 'Aprendido (nome)' };
    }
  }

  // 2. Memória persistente por valor exato (ex: aluguel, contabilidade, ferramentas fixas)
  const byAmountMap = memory?.expensesByAmount || {};
  if (centsKey && byAmountMap[centsKey] && expenseCategories.includes(byAmountMap[centsKey])) {
    return { category: byAmountMap[centsKey], reason: 'Aprendido (mesmo valor)' };
  }

  // 3. Inferência pelo histórico de despesas já cadastradas no sistema (nome ou valor exato)
  if (Array.isArray(existingExpenses) && existingExpenses.length > 0) {
    if (memKey && memKey.length >= 5) {
      const sameNameExp = existingExpenses.find(e => {
        const ek = normalizeMemoryKey(e.description);
        return ek.length >= 5 && (ek === memKey || memKey.includes(ek) || ek.includes(memKey)) && expenseCategories.includes(e.category);
      });
      if (sameNameExp) {
        return { category: sameNameExp.category, reason: 'Histórico (nome)' };
      }
    }
    if (centsKey) {
      const sameValExp = existingExpenses.find(e =>
        toCentsKey(e.amount) === centsKey && expenseCategories.includes(e.category)
      );
      if (sameValExp) {
        return { category: sameValExp.category, reason: 'Histórico (mesmo valor)' };
      }
    }
  }

  const text = `${tx.type || ''} ${tx.description || ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (text.includes('fee') || text.includes('taxa') || text.includes('tarifa') || text.includes('notifica') || text.includes('cobranca')) {
    const cat = pickCategoryMatching(expenseCategories, ['taxa', 'banco', 'tarifa', 'financeir', 'operacion', 'impost', 'outro']);
    if (cat) return { category: cat, reason: 'Taxa Asaas' };
  }
  if (text.includes('das ') || text.includes('darf') || text.includes('simples') || text.includes('imposto') || text.includes('prefeitura') || text.includes('iss') || text.includes('receita federal') || text.includes('contabil')) {
    const cat = pickCategoryMatching(expenseCategories, ['impost', 'contabil', 'fiscal', 'taxa', 'tributo']);
    if (cat) return { category: cat, reason: 'Fiscal/Imposto' };
  }
  if (text.includes('google') || text.includes('adobe') || text.includes('figma') || text.includes('openai') || text.includes('chatgpt') || text.includes('anthropic') || text.includes('claude') || text.includes('aws') || text.includes('vercel') || text.includes('supabase') || text.includes('easypanel') || text.includes('host') || text.includes('canva') || text.includes('notion') || text.includes('meta ') || text.includes('microsoft') || text.includes('software') || text.includes('assinatura')) {
    const cat = pickCategoryMatching(expenseCategories, ['software', 'ferramenta', 'assinatura', 'sistema', 'infra', 'tech', 'ti']);
    if (cat) return { category: cat, reason: 'Software/Ferramenta' };
  }
  if (text.includes('freela') || text.includes('prestador') || text.includes('design') || text.includes('dev') || text.includes('copy') || text.includes('video') || text.includes('editor')) {
    const cat = pickCategoryMatching(expenseCategories, ['freela', 'prestador', 'terceir', 'equipe', 'pessoal']);
    if (cat) return { category: cat, reason: 'Prestador' };
  }
  if (text.includes('aluguel') || text.includes('energia') || text.includes('internet') || text.includes('telefone') || text.includes('vivo') || text.includes('claro') || text.includes('tim ')) {
    const cat = pickCategoryMatching(expenseCategories, ['escritorio', 'estrutura', 'fixo', 'utilidade', 'operacion']);
    if (cat) return { category: cat, reason: 'Estrutura' };
  }

  return { category: expenseCategories[0] || 'Outros', reason: 'Padrão' };
}

function suggestRevenueMatch(tx, clients, revenueCategories, memory) {
  const memKey = normalizeMemoryKey(tx.description || tx.type);
  const centsKey = toCentsKey(tx.value);
  const remembered = (memKey ? memory?.revenues?.[memKey] : null) || (centsKey ? memory?.revenuesByAmount?.[centsKey] : null);
  const rememberedByAmountOnly = !(memKey && memory?.revenues?.[memKey]) && Boolean(centsKey && memory?.revenuesByAmount?.[centsKey]);
  if (remembered) {
    const validClient = remembered.clientId && clients.some(c => c.id === remembered.clientId) ? remembered.clientId : '';
    const validCat = remembered.category && revenueCategories.includes(remembered.category)
      ? remembered.category
      : (revenueCategories[0] || 'Serviço Extra / Avulso');
    return { clientId: validClient, category: validCat, reason: rememberedByAmountOnly ? 'Aprendido (mesmo valor)' : 'Aprendido (nome)' };
  }

  // Tenta encontrar menção direta a algum cliente cadastrado na descrição do PIX/transferência
  const descNorm = normalizeMemoryKey(tx.description);
  let matchedClientId = '';
  if (descNorm.length >= 4) {
    const hit = (clients || []).find(c => {
      const cNorm = normalizeMemoryKey(c.name);
      if (cNorm.length < 4) return false;
      const firstToken = cNorm.split(' ').filter(w => w.length >= 4)[0] || '';
      return descNorm.includes(cNorm) || (firstToken && descNorm.includes(firstToken));
    });
    if (hit) matchedClientId = hit.id;
  }

  return {
    clientId: matchedClientId,
    category: revenueCategories[0] || 'Serviço Extra / Avulso',
    reason: matchedClientId ? 'Nome encontrado' : 'Avulso'
  };
}

export default function AsaasReconciliationModal({
  isOpen,
  onClose,
  mode = 'expenses', // 'expenses' | 'revenues'
  periodStartDate,
  periodEndDate,
  periodLabel,
  existingExpenses = [],
  existingExtraRevenues = [],
  trackedPaymentIds = new Set(),
  clients = [],
  expenseCategories = [],
  revenueCategories = [],
  onConfirmExpenses,
  onConfirmRevenues,
  onLinkExpense,
  onLinkRevenue,
  onPendingCountChange
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [rawTransactions, setRawTransactions] = useState([]);
  const [truncated, setTruncated] = useState(false);
  const [rows, setRows] = useState([]);
  const [hideSmallFees, setHideSmallFees] = useState(false);
  const [showIgnored, setShowIgnored] = useState(false);
  const [ignoredIds, setIgnoredIds] = useState(() => loadJsonStorage(IGNORED_TX_STORAGE_KEY, []));
  const [sortBy, setSortBy] = useState('date'); // 'date' | 'description' | 'category' | 'value' | 'client'
  const [sortDir, setSortDir] = useState('desc'); // 'asc' | 'desc'
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkClientId, setBulkClientId] = useState('');

  const isExpenses = mode === 'expenses';

  const existingExpenseTxIds = useMemo(
    () => new Set((existingExpenses || []).map(e => e.asaasTransactionId).filter(Boolean)),
    [existingExpenses]
  );

  const existingRevenueTxIds = useMemo(
    () => new Set((existingExtraRevenues || []).map(r => r.asaasTransactionId).filter(Boolean)),
    [existingExtraRevenues]
  );

  const fetchExtract = useCallback(async () => {
    if (!periodStartDate || !periodEndDate) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetchAsaasFinancialTransactions({
        startDate: periodStartDate,
        finishDate: periodEndDate
      });
      setRawTransactions(res.transactions || []);
      setTruncated(Boolean(res.truncated));
    } catch (err) {
      setError(err.message || 'Erro ao consultar o extrato financeiro do Asaas.');
      setRawTransactions([]);
    } finally {
      setLoading(false);
    }
  }, [periodStartDate, periodEndDate]);

  useEffect(() => {
    if (isOpen) {
      fetchExtract();
    }
  }, [isOpen, fetchExtract]);

  // Constrói linhas conciliáveis sempre que chegam novas transações ou muda modo/existentes
  useEffect(() => {
    if (!isOpen) return;
    const memory = loadJsonStorage(MEMORY_STORAGE_KEY, { expenses: {}, revenues: {} });
    const built = [];

    for (const tx of rawTransactions) {
      if (isExpenses) {
        if (!(tx.value < 0)) continue;
        if (existingExpenseTxIds.has(tx.id)) continue;

        const absVal = Math.abs(tx.value);
        const txYm = (tx.date || '').slice(0, 7);
        const isAsaasFee = String(tx.type || '').toUpperCase().includes('FEE');
        // Só sinaliza possível duplicidade contra despesas MANUAIS ainda sem vínculo Asaas (nunca contra outra taxa/transação Asaas já importada!)
        const dup = isAsaasFee
          ? null
          : ((existingExpenses || []).find(e =>
              !e.asaasTransactionId &&
              isItemActiveInMonth(e, txYm) &&
              Math.abs((parseFloat(e.amount) || 0) - absVal) <= 0.05
            ) || null);

        const sug = suggestExpenseCategory(tx, expenseCategories, memory, existingExpenses);
        const defaultDesc = tx.description || TX_TYPE_LABELS[tx.type] || 'Despesa Asaas';

        built.push({
          id: tx.id,
          date: tx.date,
          type: tx.type,
          typeLabel: TX_TYPE_LABELS[tx.type] || tx.type || 'Saída',
          value: tx.value,
          absValue: absVal,
          originalDescription: tx.description,
          description: defaultDesc,
          category: sug.category,
          suggestionReason: sug.reason,
          possibleDuplicate: dup ? { id: dup.id, description: dup.description, amount: dup.amount, category: dup.category, raw: dup } : null,
          selected: !dup && !ignoredIds.includes(tx.id)
        });
      } else {
        if (!(tx.value > 0)) continue;
        // Ignora entradas já vinculadas a cobranças rastreadas no fluxo do Asaas
        if (tx.paymentId && trackedPaymentIds.has(tx.paymentId)) continue;
        if (existingRevenueTxIds.has(tx.id)) continue;

        const txYm = (tx.date || '').slice(0, 7);
        const dup = (existingExtraRevenues || []).find(r =>
          !r.asaasTransactionId &&
          isItemActiveInMonth(r, txYm) &&
          Math.abs((parseFloat(r.amount) || 0) - tx.value) <= 0.05
        ) || null;

        const sug = suggestRevenueMatch(tx, clients, revenueCategories, memory);
        const defaultDesc = tx.description || TX_TYPE_LABELS[tx.type] || 'Entrada Avulsa Asaas';

        built.push({
          id: tx.id,
          date: tx.date,
          type: tx.type,
          typeLabel: TX_TYPE_LABELS[tx.type] || tx.type || 'Entrada',
          value: tx.value,
          absValue: tx.value,
          originalDescription: tx.description,
          description: defaultDesc,
          clientId: sug.clientId,
          category: sug.category,
          suggestionReason: sug.reason,
          possibleDuplicate: dup ? { id: dup.id, description: dup.description, amount: dup.amount, category: dup.category, raw: dup } : null,
          selected: !dup && !ignoredIds.includes(tx.id)
        });
      }
    }

    built.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    setRows(built);
  }, [
    isOpen,
    isExpenses,
    rawTransactions,
    existingExpenseTxIds,
    existingRevenueTxIds,
    existingExpenses,
    existingExtraRevenues,
    trackedPaymentIds,
    clients,
    expenseCategories,
    revenueCategories,
    ignoredIds
  ]);

  const stats = useMemo(() => {
    const alreadyImportedCount = rawTransactions.filter(tx =>
      isExpenses
        ? (tx.value < 0 && existingExpenseTxIds.has(tx.id))
        : (tx.value > 0 && existingRevenueTxIds.has(tx.id))
    ).length;

    const ignoredCount = rows.filter(r => ignoredIds.includes(r.id)).length;
    const filtered = rows.filter(r => {
      if (!showIgnored && ignoredIds.includes(r.id)) return false;
      if (isExpenses && hideSmallFees && r.absValue < 10 && String(r.type || '').toUpperCase().includes('FEE')) return false;
      return true;
    });

    const clientNameMap = new Map((clients || []).map(c => [c.id, c.name || '']));
    const visible = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'date') {
        cmp = (a.date || '').localeCompare(b.date || '');
      } else if (sortBy === 'value') {
        cmp = (a.absValue || 0) - (b.absValue || 0);
      } else if (sortBy === 'description') {
        cmp = (a.description || '').localeCompare(b.description || '', 'pt-BR');
      } else if (sortBy === 'category') {
        cmp = (a.category || '').localeCompare(b.category || '', 'pt-BR');
      } else if (sortBy === 'client') {
        const na = clientNameMap.get(a.clientId) || '';
        const nb = clientNameMap.get(b.clientId) || '';
        cmp = na.localeCompare(nb, 'pt-BR');
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    const selectedRows = visible.filter(r => r.selected && !ignoredIds.includes(r.id));
    const selectedTotal = selectedRows.reduce((acc, r) => acc + r.absValue, 0);
    const activePendingCount = rows.filter(r => !ignoredIds.includes(r.id)).length;

    return {
      alreadyImportedCount,
      ignoredCount,
      activePendingCount,
      visible,
      selectedRows,
      selectedTotal
    };
  }, [rawTransactions, rows, ignoredIds, showIgnored, hideSmallFees, isExpenses, existingExpenseTxIds, existingRevenueTxIds, sortBy, sortDir, clients]);

  useEffect(() => {
    if (isOpen && !loading && onPendingCountChange) {
      onPendingCountChange(stats.activePendingCount);
    }
  }, [isOpen, loading, stats.activePendingCount, onPendingCountChange]);

  const handleSortColumn = (col) => {
    if (sortBy === col) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'value' || col === 'date' ? 'desc' : 'asc');
    }
  };

  const renderSortIcon = (col) => {
    if (sortBy !== col) return <ArrowUpDown size={11} className="text-gray-400 inline ml-1" />;
    return sortDir === 'asc'
      ? <ArrowUp size={11} className="text-gray-900 inline ml-1" />
      : <ArrowDown size={11} className="text-gray-900 inline ml-1" />;
  };

  const handleApplyBulkUpdate = () => {
    const selectedSet = new Set(stats.selectedRows.map(r => r.id));
    if (selectedSet.size === 0) return;
    setRows(prev => prev.map(r => {
      if (!selectedSet.has(r.id)) return r;
      const patch = {};
      if (bulkCategory) patch.category = bulkCategory;
      if (!isExpenses && bulkClientId) patch.clientId = bulkClientId === '__NONE__' ? '' : bulkClientId;
      return Object.keys(patch).length > 0 ? { ...r, ...patch } : r;
    }));
  };

  const handleLinkDuplicate = (row) => {
    if (!row?.possibleDuplicate?.raw) return;
    const memory = loadJsonStorage(MEMORY_STORAGE_KEY, { expenses: {}, revenues: {} });
    const memKey = normalizeMemoryKey(row.originalDescription || row.description || row.type);
    const centsKey = toCentsKey(row.absValue);

    if (isExpenses && onLinkExpense) {
      const cat = row.possibleDuplicate.category || row.category;
      if (memKey && cat) memory.expenses = { ...(memory.expenses || {}), [memKey]: cat };
      if (centsKey && cat) memory.expensesByAmount = { ...(memory.expensesByAmount || {}), [centsKey]: cat };
      saveJsonStorage(MEMORY_STORAGE_KEY, memory);
      onLinkExpense(row.possibleDuplicate.raw, row);
    } else if (!isExpenses && onLinkRevenue) {
      const cat = row.possibleDuplicate.category || row.category;
      const cId = row.possibleDuplicate.raw.clientId || row.clientId || '';
      if (memKey) memory.revenues = { ...(memory.revenues || {}), [memKey]: { clientId: cId, category: cat } };
      if (centsKey) memory.revenuesByAmount = { ...(memory.revenuesByAmount || {}), [centsKey]: { clientId: cId, category: cat } };
      saveJsonStorage(MEMORY_STORAGE_KEY, memory);
      onLinkRevenue(row.possibleDuplicate.raw, row);
    }
  };

  const handleToggleRow = (id) => {
    setRows(prev => prev.map(r => r.id === id ? { ...r, selected: !r.selected } : r));
  };

  const handleUpdateRow = (id, patch) => {
    setRows(prev => prev.map(r => r.id === id ? { ...r, ...patch } : r));
  };

  const handleToggleIgnore = (id) => {
    setIgnoredIds(prev => {
      const exists = prev.includes(id);
      const next = exists ? prev.filter(x => x !== id) : [...prev, id];
      saveJsonStorage(IGNORED_TX_STORAGE_KEY, next);
      return next;
    });
    setRows(prev => prev.map(r => r.id === id ? { ...r, selected: false } : r));
  };

  const handleSelectAllVisible = (selectAll) => {
    const visibleSet = new Set(stats.visible.filter(r => !ignoredIds.includes(r.id)).map(r => r.id));
    setRows(prev => prev.map(r => {
      if (!visibleSet.has(r.id)) return r;
      if (selectAll && r.possibleDuplicate) return r; // Mantém possíveis duplicatas desmarcadas no "selecionar novos"
      return { ...r, selected: selectAll };
    }));
  };

  const handleConfirm = () => {
    const chosen = stats.selectedRows;
    if (chosen.length === 0) return;

    const memory = loadJsonStorage(MEMORY_STORAGE_KEY, { expenses: {}, revenues: {} });
    const todayStr = new Date().toLocaleDateString('pt-BR');

    if (isExpenses) {
      const toCreate = chosen.map(r => {
        const memKey = normalizeMemoryKey(r.originalDescription || r.description || r.type);
        const centsKey = toCentsKey(r.absValue);
        if (memKey && r.category) {
          memory.expenses = { ...(memory.expenses || {}), [memKey]: r.category };
        }
        if (centsKey && r.category) {
          memory.expensesByAmount = { ...(memory.expensesByAmount || {}), [centsKey]: r.category };
        }
        return {
          description: (r.description || r.typeLabel || 'Despesa Asaas').trim(),
          category: r.category || expenseCategories[0] || 'Outros',
          amount: Number(r.absValue.toFixed(2)),
          recurrence: 'once',
          startMonth: (r.date || periodStartDate).slice(0, 7),
          date: r.date || periodStartDate,
          endMonth: '',
          notes: `Importado do extrato Asaas (${r.typeLabel}) em ${todayStr}`,
          asaasTransactionId: r.id,
          source: 'asaas_extract'
        };
      });
      saveJsonStorage(MEMORY_STORAGE_KEY, memory);
      if (onConfirmExpenses) onConfirmExpenses(toCreate);
    } else {
      const toCreate = chosen.map(r => {
        const memKey = normalizeMemoryKey(r.originalDescription || r.description || r.type);
        const centsKey = toCentsKey(r.absValue);
        if (memKey) {
          memory.revenues = {
            ...(memory.revenues || {}),
            [memKey]: { clientId: r.clientId || '', category: r.category || '' }
          };
        }
        if (centsKey) {
          memory.revenuesByAmount = {
            ...(memory.revenuesByAmount || {}),
            [centsKey]: { clientId: r.clientId || '', category: r.category || '' }
          };
        }
        return {
          clientId: r.clientId || '',
          category: r.category || revenueCategories[0] || 'Serviço Extra / Avulso',
          description: (r.description || r.typeLabel || 'Entrada Avulsa Asaas').trim(),
          amount: Number(r.absValue.toFixed(2)),
          recurrence: 'once',
          startMonth: (r.date || periodStartDate).slice(0, 7),
          date: r.date || periodStartDate,
          endMonth: '',
          notes: `Conciliado do extrato Asaas (${r.typeLabel}) em ${todayStr}`,
          asaasTransactionId: r.id,
          source: 'asaas_extract'
        };
      });
      saveJsonStorage(MEMORY_STORAGE_KEY, memory);
      if (onConfirmRevenues) onConfirmRevenues(toCreate);
    }

    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-white border border-gray-200 rounded-2xl p-6 max-w-5xl w-full max-h-[92vh] flex flex-col gap-4 shadow-2xl animate-in fade-in-0 zoom-in-95 my-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="flex items-start justify-between gap-3 border-b border-gray-100 pb-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-950 flex items-center gap-2">
              {isExpenses ? (
                <ArrowDownCircle size={18} className="text-red-600" />
              ) : (
                <ArrowUpCircle size={18} className="text-emerald-600" />
              )}
              <span>
                {isExpenses
                  ? 'Conciliar Despesas do Extrato Asaas'
                  : 'Conciliar Entradas Avulsas do Asaas (Sem Cobrança/Cliente)'}
              </span>
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Período consultado: <strong>{periodLabel}</strong> ({formatDateBr(periodStartDate)} a {formatDateBr(periodEndDate)}).
              {isExpenses
                ? ' Revise a categoria sugerida, verifique alertas de duplicidade e confirme quais saídas devem entrar como custos.'
                : ' Identifica PIX/transferências recebidas fora das cobranças emitidas para vincular ao cliente e categoria corretos.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Barra de controles e status */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={fetchExtract}
              disabled={loading}
              className="px-2.5 py-1.5 bg-white border border-gray-200 hover:border-gray-400 rounded-lg font-semibold text-gray-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>{loading ? 'Buscando...' : 'Atualizar Extrato'}</span>
            </button>

            <span className="text-gray-600">
              Pendentes: <strong>{stats.visible.length}</strong>
            </span>
            {stats.alreadyImportedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[11px]">
                {stats.alreadyImportedCount} já conciliadas
              </span>
            )}
            {stats.ignoredCount > 0 && (
              <button
                type="button"
                onClick={() => setShowIgnored(v => !v)}
                className="px-2 py-0.5 rounded-full bg-gray-200/80 hover:bg-gray-200 text-gray-700 font-semibold text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {showIgnored ? <Eye size={11} /> : <EyeOff size={11} />}
                <span>{showIgnored ? 'Ocultar ignoradas' : `Ver ignoradas (${stats.ignoredCount})`}</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isExpenses && (
              <label className="flex items-center gap-1.5 cursor-pointer text-gray-600 font-medium">
                <input
                  type="checkbox"
                  checked={hideSmallFees}
                  onChange={(e) => setHideSmallFees(e.target.checked)}
                  className="w-3.5 h-3.5 accent-gray-900 rounded cursor-pointer"
                />
                <span>Ocultar taxas Asaas &lt; R$ 10</span>
              </label>
            )}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleSelectAllVisible(true)}
                className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer inline-flex items-center gap-1"
              >
                <CheckSquare size={12} /> Selecionar novos
              </button>
              <span className="text-gray-300">|</span>
              <button
                type="button"
                onClick={() => handleSelectAllVisible(false)}
                className="text-[11px] font-bold text-gray-500 hover:underline cursor-pointer inline-flex items-center gap-1"
              >
                <Square size={12} /> Desmarcar
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {truncated && (
          <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-800">
            Atenção: o período possui mais de 1.000 lançamentos no extrato Asaas. Foram exibidos os 1.000 primeiros.
          </div>
        )}

        {/* Barra de edição em lote quando houver itens selecionados */}
        {stats.selectedRows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-indigo-50/80 border border-indigo-200 rounded-xl px-3.5 py-2 text-xs">
            <span className="font-bold text-indigo-950">
              Edição em lote ({stats.selectedRows.length} selecionado{stats.selectedRows.length === 1 ? '' : 's'}):
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {!isExpenses && (
                <select
                  value={bulkClientId}
                  onChange={(e) => setBulkClientId(e.target.value)}
                  className="border border-indigo-200 rounded-lg px-2 py-1 text-xs bg-white font-medium text-gray-800 focus:outline-none focus:border-indigo-500"
                >
                  <option value="">Manter cliente...</option>
                  <option value="__NONE__">Sem cliente / Avulso</option>
                  {(clients || [])
                    .slice()
                    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
                    .map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                </select>
              )}
              <select
                value={bulkCategory}
                onChange={(e) => setBulkCategory(e.target.value)}
                className="border border-indigo-200 rounded-lg px-2 py-1 text-xs bg-white font-medium text-gray-800 focus:outline-none focus:border-indigo-500"
              >
                <option value="">Escolher categoria em lote...</option>
                {(isExpenses ? expenseCategories : revenueCategories).map(cat => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!bulkCategory && (isExpenses || !bulkClientId)}
                onClick={handleApplyBulkUpdate}
                className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold cursor-pointer disabled:opacity-40"
              >
                Aplicar aos selecionados
              </button>
            </div>
          </div>
        )}

        {/* Tabela de conciliação */}
        <div className="flex-1 overflow-y-auto border border-gray-200 rounded-xl min-h-[220px]">
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-gray-500">
              <RefreshCw size={22} className="animate-spin text-yellow-500" />
              <span>Consultando extrato financeiro no Asaas...</span>
            </div>
          ) : stats.visible.length === 0 ? (
            <div className="py-14 px-6 text-center text-xs text-gray-500 flex flex-col items-center gap-2">
              <CheckCircle2 size={28} className="text-emerald-500" />
              <p className="font-bold text-gray-800">
                {isExpenses
                  ? 'Nenhuma despesa pendente de conciliação no extrato Asaas para este período!'
                  : 'Nenhuma entrada avulsa sem vínculo pendente de conciliação neste período!'}
              </p>
              <p className="text-gray-400 max-w-md">
                {stats.alreadyImportedCount > 0
                  ? `${stats.alreadyImportedCount} lançamento(s) desse período já foram importados anteriormente.`
                  : 'Todas as movimentações elegíveis já estão conciliadas ou não houve lançamentos nesse intervalo.'}
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-gray-50 border-b border-gray-200 text-gray-500 font-bold uppercase tracking-wider text-[10px] select-none">
                <tr>
                  <th className="py-2.5 px-3 w-8 text-center">Sel.</th>
                  <th
                    onClick={() => handleSortColumn('date')}
                    className="py-2.5 px-3 whitespace-nowrap cursor-pointer hover:text-gray-900"
                    title="Ordenar por data"
                  >
                    Data{renderSortIcon('date')}
                  </th>
                  <th
                    onClick={() => handleSortColumn('description')}
                    className="py-2.5 px-3 cursor-pointer hover:text-gray-900"
                    title="Ordenar por descrição"
                  >
                    Descrição / Origem{renderSortIcon('description')}
                  </th>
                  {!isExpenses && (
                    <th
                      onClick={() => handleSortColumn('client')}
                      className="py-2.5 px-3 min-w-[180px] cursor-pointer hover:text-gray-900"
                      title="Ordenar por cliente"
                    >
                      Cliente Vinculado{renderSortIcon('client')}
                    </th>
                  )}
                  <th
                    onClick={() => handleSortColumn('category')}
                    className="py-2.5 px-3 min-w-[165px] cursor-pointer hover:text-gray-900"
                    title="Ordenar por categoria"
                  >
                    Categoria{renderSortIcon('category')}
                  </th>
                  <th
                    onClick={() => handleSortColumn('value')}
                    className="py-2.5 px-3 text-right whitespace-nowrap cursor-pointer hover:text-gray-900"
                    title="Ordenar por valor (maior/menor)"
                  >
                    Valor{renderSortIcon('value')}
                  </th>
                  <th className="py-2.5 px-2 text-center w-14">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {stats.visible.map(row => {
                  const isIgnored = ignoredIds.includes(row.id);
                  return (
                    <tr
                      key={row.id}
                      className={`transition-colors ${
                        isIgnored
                          ? 'bg-gray-100/70 opacity-60'
                          : row.possibleDuplicate
                            ? 'bg-amber-50/40'
                            : row.selected
                              ? 'bg-white'
                              : 'bg-gray-50/40'
                      }`}
                    >
                      <td className="py-2.5 px-3 text-center align-top pt-3">
                        <input
                          type="checkbox"
                          disabled={isIgnored}
                          checked={row.selected && !isIgnored}
                          onChange={() => handleToggleRow(row.id)}
                          className="w-4 h-4 accent-gray-900 rounded cursor-pointer disabled:opacity-40"
                        />
                      </td>
                      <td className="py-2.5 px-3 font-mono text-gray-600 whitespace-nowrap align-top pt-3">
                        {formatDateBr(row.date)}
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <input
                          type="text"
                          disabled={isIgnored}
                          value={row.description}
                          onChange={(e) => handleUpdateRow(row.id, { description: e.target.value })}
                          className="w-full border border-gray-200 rounded-lg px-2 py-1 text-xs font-medium text-gray-900 bg-white focus:outline-none focus:border-gray-900 disabled:bg-gray-100"
                        />
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">
                            {row.typeLabel}
                          </span>
                          {row.suggestionReason && row.suggestionReason !== 'Padrão' && row.suggestionReason !== 'Avulso' && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 inline-flex items-center gap-0.5">
                              <Sparkles size={9} /> {row.suggestionReason}
                            </span>
                          )}
                          {row.possibleDuplicate && (
                            <div className="flex flex-wrap items-center gap-1.5 w-full mt-0.5">
                              <span
                                className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1"
                                title={`Já existe lançamento manual de mesmo valor no mês: ${row.possibleDuplicate.description}`}
                              >
                                <AlertTriangle size={10} />
                                Possível duplicidade: {row.possibleDuplicate.description}
                              </span>
                              {((isExpenses && onLinkExpense) || (!isExpenses && onLinkRevenue)) && !isIgnored && (
                                <button
                                  type="button"
                                  onClick={() => handleLinkDuplicate(row)}
                                  className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white inline-flex items-center gap-1 cursor-pointer"
                                  title="Vincular este pagamento do Asaas ao lançamento já existente (sem criar duplicidade)"
                                >
                                  <Link2 size={10} />
                                  <span>{isExpenses ? 'Vincular a este custo' : 'Vincular a esta receita'}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {!isExpenses && (
                        <td className="py-2.5 px-3 align-top">
                          <select
                            disabled={isIgnored}
                            value={row.clientId}
                            onChange={(e) => handleUpdateRow(row.id, { clientId: e.target.value })}
                            className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-medium text-gray-800 bg-white focus:outline-none focus:border-gray-900 disabled:bg-gray-100"
                          >
                            <option value="">Sem cliente / Avulso</option>
                            {(clients || [])
                              .slice()
                              .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
                              .map(c => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                          </select>
                        </td>
                      )}

                      <td className="py-2.5 px-3 align-top">
                        <select
                          disabled={isIgnored}
                          value={row.category}
                          onChange={(e) => handleUpdateRow(row.id, { category: e.target.value })}
                          className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs font-medium text-gray-800 bg-white focus:outline-none focus:border-gray-900 disabled:bg-gray-100"
                        >
                          {(isExpenses ? expenseCategories : revenueCategories).map(cat => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                        </select>
                      </td>

                      <td className={`py-2.5 px-3 text-right font-black whitespace-nowrap align-top pt-3 privacy-money ${
                        isExpenses ? 'text-red-600' : 'text-emerald-700'
                      }`}>
                        {isExpenses ? `- ${formatCurrency(row.absValue)}` : `+ ${formatCurrency(row.absValue)}`}
                      </td>

                      <td className="py-2.5 px-2 text-center align-top pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleToggleIgnore(row.id)}
                          title={isIgnored ? 'Restaurar lançamento' : 'Ignorar este lançamento permanentemente'}
                          className={`p-1.5 rounded-lg border cursor-pointer ${
                            isIgnored
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                              : 'bg-white border-gray-200 text-gray-400 hover:text-gray-800 hover:bg-gray-100'
                          }`}
                        >
                          {isIgnored ? <Eye size={13} /> : <EyeOff size={13} />}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Rodapé */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-3">
          <div className="text-xs text-gray-600 privacy-money">
            Selecionados: <strong className="text-gray-950">{stats.selectedRows.length}</strong> lançamento(s) • Total:{' '}
            <strong className={isExpenses ? 'text-red-600' : 'text-emerald-700'}>
              {formatCurrency(stats.selectedTotal)}
            </strong>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={stats.selectedRows.length === 0}
              onClick={handleConfirm}
              className={`px-4 py-2 rounded-lg text-xs font-bold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                isExpenses
                  ? 'bg-gray-900 hover:bg-black'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isExpenses
                ? `Confirmar e Lançar Custos (${stats.selectedRows.length})`
                : `Confirmar e Conciliar Receitas (${stats.selectedRows.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
