import React, { useState, useEffect, useMemo } from 'react';
import { Sparkles, X, Edit3, Trash2 } from 'lucide-react';

export const DEFAULT_REVENUE_CATEGORIES = [
  'Fixo Recorrente (Fora do Asaas)',
  'Assessoria / Consultoria',
  'Dividendos / Participação',
  'Projeto Fechado',
  'Comissão / Bônus',
  'Outro'
];

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Freelancers / Prestadores',
  'Ferramentas / Software (SaaS)',
  'Impostos / Contabilidade',
  'Marketing / Tráfego',
  'Estrutura / Escritório',
  'Pró-labore / Equipe',
  'Outros Custos'
];

function getMonthDiff(startYm, targetYm) {
  if (!startYm || !targetYm || !startYm.includes('-') || !targetYm.includes('-')) return -1;
  const [sY, sM] = startYm.split('-').map(Number);
  const [tY, tM] = targetYm.split('-').map(Number);
  if ([sY, sM, tY, tM].some(isNaN)) return -1;
  return (tY - sY) * 12 + (tM - sM);
}

function getRevenueMatchForMonth(rev, targetYm) {
  if (!rev?.startMonth || !targetYm) return null;
  const diff = getMonthDiff(rev.startMonth, targetYm);
  if (diff < 0) return null;

  if (rev.recurrence === 'monthly') {
    if (rev.endMonth && targetYm > rev.endMonth) return null;
    return {
      installmentIndex: diff + 1,
      monthsCount: null,
      label: 'Recorrente Mensal'
    };
  }

  const monthsCount = Math.max(1, parseInt(rev.monthsCount, 10) || 1);
  if (diff >= monthsCount) return null;
  return {
    installmentIndex: diff + 1,
    monthsCount,
    label: monthsCount > 1 ? `Mês ${diff + 1}/${monthsCount}` : 'Pontual'
  };
}

function addMonthsToYm(startYm, addCount) {
  if (!startYm || !startYm.includes('-')) return '';
  const [y, m] = startYm.split('-').map(Number);
  if (isNaN(y) || isNaN(m)) return '';
  const d = new Date(y, m - 1 + addCount, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatYmShortPT(ym) {
  if (!ym || !ym.includes('-')) return '';
  const [y, m] = ym.split('-').map(Number);
  if (isNaN(y) || isNaN(m)) return ym;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
}

function formatYmFullPT(ym) {
  if (!ym || !ym.includes('-')) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  if (isNaN(y) || isNaN(m)) return ym;
  const d = new Date(y, m - 1, 1);
  const full = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  return full.charAt(0).toUpperCase() + full.slice(1);
}

function formatCurrency(val) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val || 0);
}

export default function ExtraRevenueModal({
  isOpen,
  onClose,
  clients = [],
  extraRevenues = [],
  revenueCategories = DEFAULT_REVENUE_CATEGORIES,
  activeMonthKey = '',
  periodLabel = '',
  prefillClientId = '',
  onAddExtraRevenue,
  onUpdateExtraRevenue,
  onDeleteExtraRevenue
}) {
  const categories = (Array.isArray(revenueCategories) && revenueCategories.length > 0)
    ? revenueCategories
    : DEFAULT_REVENUE_CATEGORIES;

  const sortedClientsForSelect = useMemo(() => (
    [...(clients || [])].sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' })
    )
  ), [clients]);

  const monthOptions = useMemo(() => {
    const now = new Date();
    const list = [];
    for (let i = -14; i <= 24; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      list.push({ value: ym, label: formatYmFullPT(ym) });
    }
    return list;
  }, []);

  const defaultMonth = activeMonthKey || new Date().toISOString().slice(0, 7);

  const [editingRevenue, setEditingRevenue] = useState(null);
  const [revListTab, setRevListTab] = useState('period');
  const [revClientId, setRevClientId] = useState('');
  const [revDescription, setRevDescription] = useState('');
  const [revCategory, setRevCategory] = useState(categories[0]);
  const [revAmount, setRevAmount] = useState('');
  const [revStartMonth, setRevStartMonth] = useState(defaultMonth);
  const [revRecurrence, setRevRecurrence] = useState('once'); // 'monthly' | 'once' | 'period'
  const [revEndMonth, setRevEndMonth] = useState('');
  const [revMonthsCount, setRevMonthsCount] = useState('3');

  useEffect(() => {
    if (!isOpen) return;
    setEditingRevenue(null);
    setRevClientId(prefillClientId || sortedClientsForSelect[0]?.id || '');
    setRevDescription('');
    setRevCategory(categories[0]);
    setRevAmount('');
    setRevStartMonth(defaultMonth);
    setRevRecurrence('once');
    setRevEndMonth('');
    setRevMonthsCount('3');
  }, [isOpen, prefillClientId, defaultMonth]);

  const handleStartEdit = (rev) => {
    setEditingRevenue(rev);
    setRevClientId(rev.clientId || '');
    setRevDescription(rev.description || '');
    setRevCategory(rev.category || categories[0]);
    setRevAmount(rev.amount ? String(rev.amount).replace('.', ',') : '');
    setRevStartMonth(rev.startMonth || defaultMonth);
    const inferredRec = rev.recurrence || ((parseInt(rev.monthsCount, 10) || 1) > 1 ? 'period' : 'once');
    setRevRecurrence(inferredRec);
    setRevEndMonth(rev.endMonth || '');
    setRevMonthsCount(String(rev.monthsCount || 1));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const rawStr = String(revAmount || '').trim();
    const finalAmount = rawStr.includes(',')
      ? parseFloat(rawStr.replace(/\./g, '').replace(',', '.'))
      : parseFloat(rawStr);

    if (!revClientId) {
      alert('Selecione um cliente.');
      return;
    }
    if (!revDescription.trim()) {
      alert('Informe uma descrição para a receita extra.');
      return;
    }
    if (isNaN(finalAmount) || finalAmount <= 0) {
      alert('Informe um valor válido maior que zero.');
      return;
    }
    if (!revStartMonth) {
      alert('Informe o mês de início.');
      return;
    }

    const monthsNum = revRecurrence === 'period'
      ? Math.max(1, Math.min(60, parseInt(revMonthsCount, 10) || 1))
      : 1;

    const payload = {
      clientId: revClientId,
      description: revDescription.trim(),
      category: revCategory,
      amount: Number(finalAmount.toFixed(2)),
      recurrence: revRecurrence,
      startMonth: revStartMonth,
      endMonth: revRecurrence === 'monthly' ? (revEndMonth || '') : '',
      monthsCount: monthsNum
    };

    if (editingRevenue && onUpdateExtraRevenue) {
      onUpdateExtraRevenue({ ...editingRevenue, ...payload });
    } else if (onAddExtraRevenue) {
      onAddExtraRevenue(payload);
    }

    setEditingRevenue(null);
    setRevDescription('');
    setRevAmount('');
    setRevEndMonth('');
    setRevMonthsCount('3');
  };

  const visibleModalRevenues = useMemo(() => {
    const list = (extraRevenues || []).map(rev => {
      const match = getRevenueMatchForMonth(rev, defaultMonth);
      const clientName = (clients || []).find(c => c.id === rev.clientId)?.name || 'Cliente removido';
      return { ...rev, clientName, activeMatch: match };
    });
    if (revListTab === 'period') {
      return list.filter(r => !!r.activeMatch);
    }
    return list;
  }, [extraRevenues, defaultMonth, clients, revListTab]);

  const activeMonthTotal = useMemo(() => (
    (extraRevenues || []).reduce((sum, rev) => {
      const match = getRevenueMatchForMonth(rev, defaultMonth);
      return match ? sum + (parseFloat(rev.amount) || 0) : sum;
    }, 0)
  ), [extraRevenues, defaultMonth]);

  if (!isOpen) return null;

  const displayPeriodLabel = periodLabel || formatYmFullPT(defaultMonth);

  // Garante que a categoria atual de uma receita em edição apareça no select mesmo que tenha sido renomeada/removida
  const categoryOptions = categories.includes(revCategory)
    ? categories
    : [revCategory, ...categories].filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="bg-white border border-gray-200 rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl flex flex-col gap-5 animate-in fade-in-0 zoom-in-95 my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-900 flex items-center gap-2">
              <Sparkles size={17} className="text-yellow-600" />
              <span>Receitas Extras por Cliente</span>
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Lance dividendos, assessorias comerciais, projetos fechados ou bônus — refletem automaticamente no Dashboard e no Financeiro.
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

        {/* Formulário de Cadastro / Edição */}
        <form onSubmit={handleSubmit} className="bg-gray-50/80 border border-gray-200 rounded-xl p-4 flex flex-col gap-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-gray-800">
              {editingRevenue ? 'Editando Receita Extra' : 'Nova Receita Extra'}
            </span>
            {editingRevenue && (
              <button
                type="button"
                onClick={() => {
                  setEditingRevenue(null);
                  setRevDescription('');
                  setRevAmount('');
                  setRevMonthsCount('3');
                }}
                className="text-[11px] text-gray-500 hover:text-gray-800 underline cursor-pointer"
              >
                Cancelar edição
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="rev-modal-client">Cliente</label>
              <select
                id="rev-modal-client"
                value={revClientId}
                onChange={(e) => setRevClientId(e.target.value)}
                className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-semibold focus:outline-none focus:border-gray-900"
                required
              >
                <option value="">Selecione um cliente...</option>
                {sortedClientsForSelect.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="rev-modal-category">Categoria</label>
              <select
                id="rev-modal-category"
                value={revCategory}
                onChange={(e) => setRevCategory(e.target.value)}
                className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-semibold focus:outline-none focus:border-gray-900"
              >
                {categoryOptions.map(cat => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label className="font-semibold text-gray-700" htmlFor="rev-modal-desc">Descrição</label>
            <input
              id="rev-modal-desc"
              type="text"
              value={revDescription}
              onChange={(e) => setRevDescription(e.target.value)}
              placeholder="Ex: Assessoria Comercial CPR ou Participação em Dividendos"
              className="border border-gray-200 rounded-lg p-2 bg-white text-xs focus:outline-none focus:border-gray-900"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="rev-modal-amount">Valor Mensal / Único (R$)</label>
              <input
                id="rev-modal-amount"
                type="text"
                inputMode="decimal"
                value={revAmount}
                onChange={(e) => setRevAmount(e.target.value.replace(/[^0-9.,]/g, ''))}
                placeholder="Ex: 1500,00"
                className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-mono font-bold focus:outline-none focus:border-gray-900"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="rev-modal-recurrence">Recorrência</label>
              <select
                id="rev-modal-recurrence"
                value={revRecurrence}
                onChange={(e) => setRevRecurrence(e.target.value)}
                className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-semibold focus:outline-none focus:border-gray-900"
              >
                <option value="once">Pontual (Apenas 1 mês)</option>
                <option value="period">Período Fixo (N meses)</option>
                <option value="monthly">Recorrente Mensal (Contínuo / Sem fim)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="rev-modal-start">
                {revRecurrence === 'once' ? 'Mês de Competência' : 'Mês de Início'}
              </label>
              <select
                id="rev-modal-start"
                value={revStartMonth}
                onChange={(e) => setRevStartMonth(e.target.value)}
                className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-semibold focus:outline-none focus:border-gray-900"
                required
              >
                {!monthOptions.some(m => m.value === revStartMonth) && revStartMonth && (
                  <option value={revStartMonth}>{formatYmFullPT(revStartMonth)}</option>
                )}
                {monthOptions.map(m => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
            </div>

            {revRecurrence === 'monthly' && (
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="rev-modal-end">Mês Final (Opcional)</label>
                <select
                  id="rev-modal-end"
                  value={revEndMonth}
                  onChange={(e) => setRevEndMonth(e.target.value)}
                  className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-semibold focus:outline-none focus:border-gray-900"
                >
                  <option value="">Contínuo (sem data de fim)</option>
                  {monthOptions.map(m => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            )}

            {revRecurrence === 'period' && (
              <div className="flex flex-col gap-1">
                <label className="font-semibold text-gray-700" htmlFor="rev-modal-months">Duração (Meses)</label>
                <input
                  id="rev-modal-months"
                  type="number"
                  min="1"
                  max="60"
                  value={revMonthsCount}
                  onChange={(e) => setRevMonthsCount(e.target.value)}
                  className="border border-gray-200 rounded-lg p-2 bg-white text-xs font-bold text-center focus:outline-none focus:border-gray-900"
                  required
                />
              </div>
            )}
          </div>

          {revStartMonth && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-gray-500">
                {revRecurrence === 'monthly' ? (
                  <>
                    Receita fixa mensal a partir de <strong>{formatYmShortPT(revStartMonth)}</strong>
                    {revEndMonth ? <> até <strong>{formatYmShortPT(revEndMonth)}</strong></> : ' (contínuo, sem data de fim)'}.
                  </>
                ) : revRecurrence === 'period' && (parseInt(revMonthsCount, 10) || 1) > 1 ? (
                  <>
                    Vigência automática: <strong>{formatYmShortPT(revStartMonth)}</strong> até{' '}
                    <strong>{formatYmShortPT(addMonthsToYm(revStartMonth, (parseInt(revMonthsCount, 10) || 1) - 1))}</strong>{' '}
                    ({parseInt(revMonthsCount, 10)} meses)
                  </>
                ) : (
                  <>Lançamento pontual válido apenas em <strong>{formatYmShortPT(revStartMonth)}</strong>.</>
                )}
              </span>
              <button
                type="submit"
                className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 font-bold rounded-lg text-xs cursor-pointer shadow-2xs"
              >
                {editingRevenue ? 'Salvar Alteração' : '+ Adicionar Receita'}
              </button>
            </div>
          )}
        </form>

        {/* Lista de Receitas Extras */}
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex bg-gray-100 p-1 rounded-lg text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setRevListTab('period')}
                className={`px-3 py-1 rounded-md cursor-pointer transition-all ${
                  revListTab === 'period' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                Ativas em {displayPeriodLabel}
              </button>
              <button
                type="button"
                onClick={() => setRevListTab('all')}
                className={`px-3 py-1 rounded-md cursor-pointer transition-all ${
                  revListTab === 'all' ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                Todas cadastradas ({extraRevenues.length})
              </button>
            </div>

            {activeMonthTotal > 0 && revListTab === 'period' && (
              <span className="text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg privacy-money">
                Total no mês: {formatCurrency(activeMonthTotal)}
              </span>
            )}
          </div>

          {visibleModalRevenues.length === 0 ? (
            <div className="py-6 text-center text-xs text-gray-400 border border-dashed border-gray-200 rounded-xl">
              {revListTab === 'period'
                ? `Nenhuma receita extra vigente em ${displayPeriodLabel}.`
                : 'Nenhuma receita extra cadastrada ainda.'}
            </div>
          ) : (
            <div className="flex flex-col gap-2 max-h-60 overflow-y-auto pr-1">
              {visibleModalRevenues.map(rev => {
                const mCount = Math.max(1, parseInt(rev.monthsCount, 10) || 1);
                const endYm = addMonthsToYm(rev.startMonth, mCount - 1);
                return (
                  <div
                    key={rev.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 bg-white border border-gray-200 rounded-xl text-xs hover:border-gray-300 transition-colors"
                  >
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-gray-900 privacy-client">{rev.clientName}</span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">
                          {rev.category}
                        </span>
                        {rev.activeMatch && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                            {rev.activeMatch.label}
                          </span>
                        )}
                      </div>
                      <span className="text-gray-700 font-medium">{rev.description}</span>
                      <span className="text-[10px] text-gray-400">
                        {rev.recurrence === 'monthly'
                          ? `Recorrente mensal desde ${formatYmShortPT(rev.startMonth)}${rev.endMonth ? ` até ${formatYmShortPT(rev.endMonth)}` : ' (contínuo)'}`
                          : mCount > 1
                            ? `Vigência: ${formatYmShortPT(rev.startMonth)} até ${formatYmShortPT(endYm)} (${mCount} meses)`
                            : `Competência: ${formatYmShortPT(rev.startMonth)}`}
                      </span>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                      <span className="font-black text-emerald-700 text-sm privacy-money">
                        {formatCurrency(rev.amount)}
                        {(rev.recurrence === 'monthly' || mCount > 1) && <span className="text-[10px] font-medium text-gray-400">/mês</span>}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(rev)}
                          className="p-1.5 border border-gray-200 rounded-md text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                          title="Editar receita extra"
                        >
                          <Edit3 size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Deseja excluir a receita extra "${rev.description}"?`)) {
                              if (onDeleteExtraRevenue) onDeleteExtraRevenue(rev.id);
                            }
                          }}
                          className="p-1.5 border border-gray-200 rounded-md text-gray-500 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                          title="Excluir receita extra"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
