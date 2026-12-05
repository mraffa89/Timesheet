import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Plus, Edit3, Trash2, Search, X, Sparkles, ArrowUpDown, ArrowUp, ArrowDown, ChevronDown, Check, Clock, CheckSquare, SlidersHorizontal } from 'lucide-react';
import PrivacyToggle from './PrivacyToggle';

function SearchableClientSelect({ clients = [], value, onChange, placeholder = "Pesquisar ou selecionar cliente..." }) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef(null);

  const sorted = [...clients].sort((a, b) => 
    (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' })
  );

  const filtered = sorted.filter(c => 
    (c.name || '').toLowerCase().includes(query.toLowerCase().trim()) ||
    (c.cnpj || '').includes(query.trim())
  );

  const selectedClient = clients.find(c => c.id === value);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="relative w-full" ref={containerRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center justify-between border rounded-lg p-2.5 text-xs text-left bg-gray-50/70 hover:bg-white focus:bg-white focus:outline-none transition-all cursor-pointer ${
          isOpen ? 'border-gray-900 ring-2 ring-gray-900/10 bg-white' : 'border-gray-200 hover:border-gray-300'
        }`}
      >
        <span className={selectedClient ? "text-gray-950 font-bold privacy-client" : "text-gray-400"}>
          {selectedClient ? selectedClient.name : placeholder}
        </span>
        <ChevronDown size={14} className={`text-gray-400 transition-transform duration-200 ${isOpen ? 'rotate-180 text-gray-900' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl p-2 flex flex-col gap-1.5 max-h-56 animate-in fade-in-0 zoom-in-95">
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              autoFocus
              placeholder="Digite o nome do cliente..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-8 pr-2 py-1.5 text-xs bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:border-gray-900 focus:bg-white text-gray-900 font-medium placeholder-gray-400"
            />
          </div>

          <div className="overflow-y-auto max-h-40 divide-y divide-gray-50 scrollbar-thin">
            {filtered.length === 0 ? (
              <div className="p-2 text-center text-xs text-gray-400">Nenhum cliente encontrado.</div>
            ) : (
              filtered.map(c => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onChange(c.id);
                    setIsOpen(false);
                    setQuery('');
                  }}
                  className={`w-full text-left p-2 rounded-lg text-xs font-medium hover:bg-gray-50 transition-colors flex items-center justify-between cursor-pointer ${
                    c.id === value ? 'bg-gray-100 text-gray-950 font-bold border border-gray-200' : 'text-gray-700'
                  }`}
                >
                  <span className="privacy-client">{c.name}</span>
                  {c.id === value && <Check size={13} className="text-gray-950 font-bold" />}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function TimesheetTable({
  entries,
  clients,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
  onBatchUpdateEntries,
  onBatchDeleteEntries
}) {
  const [filteredEntries, setFilteredEntries] = useState([]);
  
  // Filter States
  const [filterClient, setFilterClient] = useState('all');
  const [filterMonth, setFilterMonth] = useState('all');
  const [filterBillable, setFilterBillable] = useState('all'); // 'all' | 'billable' | 'non-billable'
  const [searchQuery, setSearchQuery] = useState('');

  // Bulk Selection & Bulk Action Modal States
  const [selectedRowKeys, setSelectedRowKeys] = useState(new Set());
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [bulkActionMode, setBulkActionMode] = useState('rename'); // 'rename' | 'hours' | 'billable' | 'client' | 'date'
  const [bulkRenameMode, setBulkRenameMode] = useState('replace_all'); // 'replace_all' | 'find_replace' | 'prefix'
  const [bulkRenameValue, setBulkRenameValue] = useState('');
  const [bulkFindText, setBulkFindText] = useState('');
  const [bulkReplaceText, setBulkReplaceText] = useState('');
  const [bulkHoursValue, setBulkHoursValue] = useState('');
  const [bulkBillableValue, setBulkBillableValue] = useState('billable');
  const [bulkClientId, setBulkClientId] = useState('');
  const [bulkDateValue, setBulkDateValue] = useState('');

  // Table Column Sorting State
  const [sortField, setSortField] = useState('date'); // 'client' | 'date' | 'description' | 'hours' | 'billable'
  const [sortOrder, setSortOrder] = useState('desc'); // 'asc' | 'desc'
  
  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState(null);

  // Form State
  const [clientId, setClientId] = useState('');
  const [deliveryDate, setDeliveryDate] = useState('');
  const [description, setDescription] = useState('');
  const [hours, setHours] = useState('1.00');
  const [billable, setBillable] = useState(true);
  const [status, setStatus] = useState('Finalizado');

  const dialogRef = useRef(null);
  const selectAllCheckboxRef = useRef(null);

  // Helper para extrair YYYY-MM de uma data
  const getEntryMonthKey = (entry) => {
    const dateStr = entry.deliveryDate || entry.requestDate;
    if (!dateStr) return '';
    const cleanDate = String(dateStr).split(' ')[0];
    if (cleanDate.includes('-')) {
      const parts = cleanDate.split('-');
      if (parts.length >= 2 && parts[0].length === 4) {
        return `${parts[0]}-${parts[1].padStart(2, '0')}`;
      }
    }
    const dateObj = new Date(cleanDate + 'T00:00:00');
    if (isNaN(dateObj.getTime())) return '';
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
  };

  // Alphabetically sorted clients list (for Add/Edit & Bulk Move modals)
  const sortedClients = useMemo(() => (
    [...clients].sort((a, b) => 
      (a.name || '').localeCompare(b.name || '', 'pt-BR', { sensitivity: 'base' })
    )
  ), [clients]);

  // Apenas clientes que tiveram consumo de horas (> 0) no mês filtrado (ou em qualquer mês se "Todos os Meses")
  const availableFilterClients = useMemo(() => {
    const clientIdsWithHours = new Set();
    entries.forEach(e => {
      const h = parseFloat(e.hours) || 0;
      if (h <= 0) return;
      if (filterMonth !== 'all') {
        const mk = getEntryMonthKey(e);
        if (mk !== filterMonth) return;
      }
      if (e.clientId) clientIdsWithHours.add(e.clientId);
    });
    return sortedClients.filter(c => clientIdsWithHours.has(c.id));
  }, [entries, sortedClients, filterMonth]);

  // Se o cliente filtrado não teve horas no mês escolhido, volta para "Todos Clientes"
  useEffect(() => {
    if (filterClient !== 'all' && !availableFilterClients.some(c => c.id === filterClient)) {
      setFilterClient('all');
    }
  }, [availableFilterClients, filterClient]);

  // Auto-populate first client if available on modal open
  useEffect(() => {
    if (sortedClients.length > 0 && !clientId) {
      setClientId(sortedClients[0].id);
    }
  }, [sortedClients, clientId]);

  useEffect(() => {
    if (!dialogRef.current) return;
    if (isModalOpen) {
      dialogRef.current.showModal();
    } else {
      dialogRef.current.close();
    }
  }, [isModalOpen]);

  // Fallback close behavior when clicking backdrop
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleBackdropClick = (e) => {
      if (e.target === dialog) {
        handleCloseModal();
      }
    };

    dialog.addEventListener('click', handleBackdropClick);
    return () => {
      dialog.removeEventListener('click', handleBackdropClick);
    };
  }, []);

  // Consolidate identical entries by Client + Description + Billable status
  const groupTimesheetEntries = (entriesList) => {
    const map = new Map();

    entriesList.forEach(entry => {
      const rawDesc = (entry.description || '').trim();
      const entryDate = entry.deliveryDate || entry.requestDate || '';
      const key = `${entry.clientId}___${rawDesc.toLowerCase()}___${!!entry.billable}`;

      if (!map.has(key)) {
        map.set(key, {
          ...entry,
          rowKey: key,
          description: rawDesc,
          hours: parseFloat(entry.hours) || 0,
          deliveryDate: entryDate,
          requestDate: entryDate,
          rawIds: [entry.id]
        });
      } else {
        const existing = map.get(key);
        existing.hours += (parseFloat(entry.hours) || 0);
        existing.rawIds.push(entry.id);
        if (entryDate && new Date(entryDate) > new Date(existing.deliveryDate)) {
          existing.deliveryDate = entryDate;
          existing.requestDate = entryDate;
        }
      }
    });

    return Array.from(map.values());
  };

  // Filter & Sort Logic
  useEffect(() => {
    // Filtra por mês ANTES de consolidar para que o subtotal mensal reflita estritamente as horas daquele mês
    let baseEntries = entries;
    if (filterMonth !== 'all') {
      baseEntries = baseEntries.filter(e => getEntryMonthKey(e) === filterMonth);
    }

    let result = groupTimesheetEntries(baseEntries);

    if (filterClient !== 'all') {
      result = result.filter(e => e.clientId === filterClient);
    }

    if (filterBillable !== 'all') {
      const isTargetBillable = filterBillable === 'billable';
      result = result.filter(e => e.billable === isTargetBillable);
    }

    if (searchQuery.trim() !== '') {
      const query = searchQuery.toLowerCase().trim();
      result = result.filter(e => {
        const clientName = (clients.find(c => c.id === e.clientId)?.name || '').toLowerCase();
        const desc = (e.description || '').toLowerCase();
        return desc.includes(query) || clientName.includes(query);
      });
    }

    // Dynamic Column Sorting
    result.sort((a, b) => {
      let valA, valB;
      if (sortField === 'date') {
        valA = new Date(a.deliveryDate || a.requestDate).getTime() || 0;
        valB = new Date(b.deliveryDate || b.requestDate).getTime() || 0;
      } else if (sortField === 'client') {
        valA = (clients.find(c => c.id === a.clientId)?.name || '').toLowerCase();
        valB = (clients.find(c => c.id === b.clientId)?.name || '').toLowerCase();
        return sortOrder === 'asc' ? valA.localeCompare(valB, 'pt-BR') : valB.localeCompare(valA, 'pt-BR');
      } else if (sortField === 'description') {
        valA = (a.description || '').toLowerCase();
        valB = (b.description || '').toLowerCase();
        return sortOrder === 'asc' ? valA.localeCompare(valB, 'pt-BR') : valB.localeCompare(valA, 'pt-BR');
      } else if (sortField === 'hours') {
        valA = a.hours || 0;
        valB = b.hours || 0;
      } else if (sortField === 'billable') {
        valA = a.billable ? 1 : 0;
        valB = b.billable ? 1 : 0;
      }

      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

    setFilteredEntries(result);
    // Remove da seleção quaisquer itens que não estão mais visíveis após mudar filtros
    setSelectedRowKeys(prev => {
      if (prev.size === 0) return prev;
      const visibleKeys = new Set(result.map(r => r.rowKey));
      const next = new Set();
      prev.forEach(k => {
        if (visibleKeys.has(k)) next.add(k);
      });
      return next.size === prev.size ? prev : next;
    });
  }, [entries, filterClient, filterMonth, filterBillable, searchQuery, clients, sortField, sortOrder]);

  // Subtotais dinâmicos conforme o filtro atual e seleção atual
  const subtotals = useMemo(() => {
    let totalHours = 0;
    let billableHours = 0;
    let nonBillableHours = 0;
    let selectedHours = 0;

    filteredEntries.forEach(e => {
      const h = parseFloat(e.hours) || 0;
      totalHours += h;
      if (e.billable) billableHours += h;
      else nonBillableHours += h;
      if (selectedRowKeys.has(e.rowKey)) {
        selectedHours += h;
      }
    });

    return {
      count: filteredEntries.length,
      totalHours,
      billableHours,
      nonBillableHours,
      selectedCount: selectedRowKeys.size,
      selectedHours
    };
  }, [filteredEntries, selectedRowKeys]);

  // Atualiza estado indeterminate do checkbox "Selecionar todos"
  const allVisibleSelected = filteredEntries.length > 0 && selectedRowKeys.size === filteredEntries.length;
  const someVisibleSelected = selectedRowKeys.size > 0 && selectedRowKeys.size < filteredEntries.length;

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedRowKeys(new Set());
    } else {
      setSelectedRowKeys(new Set(filteredEntries.map(e => e.rowKey)));
    }
  };

  const toggleSelectRow = (rowKey) => {
    setSelectedRowKeys(prev => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const getSelectedEntries = () => filteredEntries.filter(e => selectedRowKeys.has(e.rowKey));

  const handleBulkDeleteSelected = async () => {
    const selected = getSelectedEntries();
    if (selected.length === 0) return;

    const allRawIds = selected.flatMap(e => (e.rawIds && e.rawIds.length > 0 ? e.rawIds : [e.id]));
    const confirmMsg = `Deseja realmente excluir ${selected.length} ${selected.length === 1 ? 'demanda selecionada' : 'demandas selecionadas'} (${subtotals.selectedHours.toFixed(2).replace('.', ',')}h)?\n\nEsta ação não pode ser desfeita.`;
    if (!window.confirm(confirmMsg)) return;

    setIsBulkProcessing(true);
    try {
      if (onBatchDeleteEntries) {
        await onBatchDeleteEntries(allRawIds);
      } else {
        allRawIds.forEach(id => onDeleteEntry(id));
      }
      setSelectedRowKeys(new Set());
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleBulkQuickBillable = async (targetBillable) => {
    const selected = getSelectedEntries();
    if (selected.length === 0) return;

    setIsBulkProcessing(true);
    try {
      const updatesById = {};
      selected.forEach(row => {
        const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
        ids.forEach(id => {
          updatesById[id] = { billable: targetBillable };
        });
      });

      if (onBatchUpdateEntries) {
        await onBatchUpdateEntries(updatesById);
      } else {
        for (const row of selected) {
          await onUpdateEntry({ ...row, billable: targetBillable });
        }
      }
      setSelectedRowKeys(new Set());
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleOpenBulkModal = (mode = 'rename') => {
    const selected = getSelectedEntries();
    if (selected.length === 0) return;

    setBulkActionMode(mode);
    setBulkRenameMode('replace_all');
    setBulkRenameValue(selected.length === 1 ? selected[0].description : '');
    setBulkFindText('');
    setBulkReplaceText('');
    setBulkHoursValue(selected.length === 1 ? Number(selected[0].hours || 0).toFixed(2) : '');
    setBulkBillableValue('billable');
    setBulkClientId(selected[0]?.clientId || sortedClients[0]?.id || '');
    setBulkDateValue(selected[0]?.deliveryDate || new Date().toISOString().split('T')[0]);
    setIsBulkModalOpen(true);
  };

  const handleApplyBulkModal = async (e) => {
    e.preventDefault();
    const selected = getSelectedEntries();
    if (selected.length === 0) return;

    const updatesById = {};
    const idsToDelete = [];

    if (bulkActionMode === 'rename') {
      if (bulkRenameMode === 'replace_all') {
        if (!bulkRenameValue.trim()) {
          alert('Informe o novo nome para as demandas selecionadas.');
          return;
        }
        const newDesc = bulkRenameValue.trim();
        selected.forEach(row => {
          const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
          ids.forEach(id => { updatesById[id] = { description: newDesc }; });
        });
      } else if (bulkRenameMode === 'find_replace') {
        if (!bulkFindText) {
          alert('Informe o texto que deseja localizar.');
          return;
        }
        const regex = new RegExp(bulkFindText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        selected.forEach(row => {
          const updatedDesc = (row.description || '').replace(regex, bulkReplaceText).trim();
          const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
          ids.forEach(id => { updatesById[id] = { description: updatedDesc || row.description }; });
        });
      } else if (bulkRenameMode === 'prefix') {
        if (!bulkRenameValue.trim()) {
          alert('Informe o prefixo que deseja adicionar.');
          return;
        }
        const prefix = bulkRenameValue.trim();
        selected.forEach(row => {
          const updatedDesc = `${prefix} ${row.description || ''}`.trim();
          const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
          ids.forEach(id => { updatesById[id] = { description: updatedDesc }; });
        });
      }
    } else if (bulkActionMode === 'hours') {
      const parsed = parseFloat(String(bulkHoursValue || '').replace(',', '.'));
      if (isNaN(parsed) || parsed <= 0) {
        alert('Informe uma quantidade de horas válida (maior que zero).');
        return;
      }
      const roundedHours = parseFloat(parsed.toFixed(2));
      selected.forEach(row => {
        const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
        // Define o novo valor de horas no primeiro registro e remove duplicatas agrupadas da mesma linha para que o total bata exatamente
        updatesById[ids[0]] = { hours: roundedHours };
        if (ids.length > 1) {
          ids.slice(1).forEach(extraId => idsToDelete.push(extraId));
        }
      });
    } else if (bulkActionMode === 'billable') {
      const targetBillable = bulkBillableValue === 'billable';
      selected.forEach(row => {
        const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
        ids.forEach(id => { updatesById[id] = { billable: targetBillable }; });
      });
    } else if (bulkActionMode === 'client') {
      if (!bulkClientId) {
        alert('Selecione o cliente de destino.');
        return;
      }
      selected.forEach(row => {
        const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
        ids.forEach(id => { updatesById[id] = { clientId: bulkClientId }; });
      });
    } else if (bulkActionMode === 'date') {
      if (!bulkDateValue) {
        alert('Informe a nova data.');
        return;
      }
      selected.forEach(row => {
        const ids = row.rawIds && row.rawIds.length > 0 ? row.rawIds : [row.id];
        ids.forEach(id => { updatesById[id] = { requestDate: bulkDateValue, deliveryDate: bulkDateValue }; });
      });
    }

    setIsBulkProcessing(true);
    try {
      if (onBatchUpdateEntries) {
        await onBatchUpdateEntries(updatesById, idsToDelete);
      } else {
        for (const [id, data] of Object.entries(updatesById)) {
          const existing = entries.find(item => item.id === id);
          if (existing) await onUpdateEntry({ ...existing, ...data });
        }
      }
      setIsBulkModalOpen(false);
      setSelectedRowKeys(new Set());
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleHeaderSort = (field) => {
    if (sortField === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const renderSortIndicator = (field) => {
    if (sortField !== field) return <ArrowUpDown size={11} className="text-gray-300 ml-1 inline-block" />;
    return sortOrder === 'asc' 
      ? <ArrowUp size={11} className="text-yellow-600 ml-1 inline-block" /> 
      : <ArrowDown size={11} className="text-yellow-600 ml-1 inline-block" />;
  };

  // Get unique months list for filter
  const getUniqueMonths = () => {
    const months = new Set();
    entries.forEach(e => {
      const dateStr = e.deliveryDate || e.requestDate;
      if (dateStr) {
        const dateObj = new Date(dateStr + 'T00:00:00');
        const monthKey = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
        months.add(monthKey);
      }
    });
    return Array.from(months).sort().reverse();
  };

  const getMonthNamePT = (monthKey) => {
    const [year, month] = monthKey.split('-');
    const date = new Date(year, parseInt(month) - 1, 1);
    return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  };

  const handleOpenAddModal = () => {
    setEditingEntry(null);
    setClientId(sortedClients.length > 0 ? sortedClients[0].id : '');
    
    const todayStr = new Date().toISOString().split('T')[0];
    setDeliveryDate(todayStr);
    setDescription('');
    setHours('1.00');
    setBillable(true);
    setStatus('Finalizado');
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (entry) => {
    setEditingEntry(entry);
    setClientId(entry.clientId);
    setDeliveryDate(entry.deliveryDate || entry.requestDate);
    setDescription(entry.description);
    // Format to maximum 2 decimal places
    setHours(entry.hours ? Number(parseFloat(entry.hours).toFixed(2)).toString() : '0.00');
    setBillable(entry.billable !== undefined ? entry.billable : true);
    setStatus(entry.status || 'Finalizado');
    setIsModalOpen(true);
  };

  const handleCloseModal = () => {
    setIsModalOpen(false);
    setEditingEntry(null);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const dateVal = deliveryDate || new Date().toISOString().split('T')[0];
    if (!clientId || !description.trim() || !dateVal) return;

    // Max 2 decimal places rounding
    const parsedHours = parseFloat(parseFloat(hours || 0).toFixed(2));

    const entryData = {
      clientId,
      requestDate: dateVal,
      deliveryDate: dateVal,
      description: description.trim(),
      type: 'Digital',
      requester: '',
      hours: parsedHours,
      jobLink: '',
      billable,
      status
    };

    if (editingEntry) {
      onUpdateEntry({ ...editingEntry, ...entryData });
    } else {
      onAddEntry(entryData);
    }
    handleCloseModal();
  };

  const handleDeleteGroupedEntry = (entry) => {
    if (entry.rawIds && entry.rawIds.length > 0) {
      entry.rawIds.forEach(id => onDeleteEntry(id));
    } else {
      onDeleteEntry(entry.id);
    }
  };

  const getClientName = (id) => {
    const client = clients.find(c => c.id === id);
    return client ? client.name : 'Desconhecido';
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return '-';
    const parts = dateStr.split('-');
    if (parts.length !== 3) return dateStr;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  };

  return (
    <div className="flex flex-col gap-6">
      
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-title text-2xl font-bold text-gray-900">Timesheet</h1>
          <p className="text-sm text-gray-500">Histórico de lançamentos e demandas consolidadas por cliente.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <PrivacyToggle />

          <button 
            className="flex items-center gap-1.5 px-4 py-2 bg-yellow-400 text-gray-950 rounded-lg text-xs font-bold hover:bg-yellow-500 shadow-xs transition-colors self-start sm:self-center cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed"
            onClick={handleOpenAddModal}
            disabled={clients.length === 0}
          >
            <Plus size={16} /> Lançar Demanda
          </button>
        </div>
      </div>

      <div className="bg-white border border-gray-150 rounded-xl p-5 shadow-xs flex flex-col gap-4">
        
        {/* Filters Bar with Search */}
        <div className="flex flex-wrap gap-3 items-center border-b border-gray-100 pb-4">
          
          {/* Live Search Input */}
          <div className="relative flex-grow sm:max-w-xs min-w-[200px]">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input 
              type="text"
              placeholder="Buscar demanda ou cliente..."
              className="w-full pl-9 pr-8 py-2 bg-gray-50/70 hover:bg-white focus:bg-white border border-gray-200 focus:border-gray-900 rounded-lg text-xs font-medium text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-1 focus:ring-gray-900/10 transition-all"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button 
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5 rounded-full hover:bg-gray-100 cursor-pointer"
                title="Limpar busca"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <select 
            className="bg-white border border-gray-200 rounded-lg py-2 px-3 text-xs font-semibold text-gray-700 hover:border-gray-300 focus:outline-none focus:border-gray-900 cursor-pointer transition-colors privacy-client" 
            value={filterClient} 
            onChange={(e) => setFilterClient(e.target.value)}
            title={filterMonth === 'all' ? 'Mostrando apenas clientes com horas lançadas' : `Mostrando apenas clientes com horas em ${getMonthNamePT(filterMonth)}`}
          >
            <option value="all">
              {filterMonth === 'all'
                ? `Todos Clientes com Horas (${availableFilterClients.length})`
                : `Clientes do Mês (${availableFilterClients.length})`}
            </option>
            {availableFilterClients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>

          <select 
            className="bg-white border border-gray-200 rounded-lg py-2 px-3 text-xs font-semibold text-gray-700 hover:border-gray-300 focus:outline-none focus:border-gray-900 cursor-pointer transition-colors" 
            value={filterMonth} 
            onChange={(e) => setFilterMonth(e.target.value)}
          >
            <option value="all">Todos os Meses</option>
            {getUniqueMonths().map(m => (
              <option key={m} value={m}>{getMonthNamePT(m)}</option>
            ))}
          </select>

          <select 
            className="bg-white border border-gray-200 rounded-lg py-2 px-3 text-xs font-semibold text-gray-700 hover:border-gray-300 focus:outline-none focus:border-gray-900 cursor-pointer transition-colors" 
            value={filterBillable} 
            onChange={(e) => setFilterBillable(e.target.value)}
          >
            <option value="all">Faturáveis & Internos</option>
            <option value="billable">Faturáveis (Billable)</option>
            <option value="non-billable">Internos / Não Cobrados</option>
          </select>

          {(filterClient !== 'all' || filterMonth !== 'all' || filterBillable !== 'all' || searchQuery !== '') && (
            <button 
              className="text-xs font-semibold text-red-500 hover:text-red-600 transition-colors px-2 cursor-pointer"
              onClick={() => {
                setFilterClient('all');
                setFilterMonth('all');
                setFilterBillable('all');
                setSearchQuery('');
              }}
            >
              Limpar Filtros
            </button>
          )}
        </div>

        {/* Barra de Subtotal Dinâmico */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-50/90 border border-gray-200/80 rounded-xl px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <div className="flex items-center gap-1.5 text-gray-600">
              <Clock size={14} className="text-yellow-600 shrink-0" />
              <span>Subtotal do filtro:</span>
              <strong className="text-sm font-black text-gray-950">
                {subtotals.totalHours.toFixed(2).replace('.', ',')}h
              </strong>
              <span className="text-gray-400">
                ({subtotals.count} {subtotals.count === 1 ? 'demanda' : 'demandas'})
              </span>
            </div>

            <div className="flex items-center gap-2 text-[11px] border-l border-gray-200 pl-3">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-yellow-50 text-yellow-800 border border-yellow-200 font-bold">
                <Sparkles size={10} />
                Faturáveis: {subtotals.billableHours.toFixed(2).replace('.', ',')}h
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white text-gray-600 border border-gray-200 font-semibold">
                Internos: {subtotals.nonBillableHours.toFixed(2).replace('.', ',')}h
              </span>
            </div>
          </div>

          {subtotals.selectedCount > 0 && (
            <div className="text-[11px] font-bold text-gray-900 bg-yellow-100/80 border border-yellow-300 px-2.5 py-1 rounded-lg">
              Selecionados: {subtotals.selectedCount} ({subtotals.selectedHours.toFixed(2).replace('.', ',')}h)
            </div>
          )}
        </div>

        {/* Barra de Ações em Massa (aparece quando há registros marcados) */}
        {selectedRowKeys.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-gray-950 text-white rounded-xl px-4 py-3 text-xs shadow-md animate-in fade-in-0">
            <div className="flex items-center gap-2.5">
              <CheckSquare size={15} className="text-yellow-400 shrink-0" />
              <span className="font-bold">
                {selectedRowKeys.size} {selectedRowKeys.size === 1 ? 'item selecionado' : 'itens selecionados'}
              </span>
              <span className="text-gray-400 text-[11px]">
                ({subtotals.selectedHours.toFixed(2).replace('.', ',')}h)
              </span>
              <button
                type="button"
                onClick={() => setSelectedRowKeys(new Set())}
                className="text-[11px] text-gray-300 hover:text-white underline ml-1 cursor-pointer"
              >
                Limpar seleção
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={() => handleOpenBulkModal('rename')}
                className="px-3 py-1.5 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <SlidersHorizontal size={12} />
                <span>Renomear / Editar em Massa</span>
              </button>

              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={() => handleOpenBulkModal('hours')}
                className="px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Clock size={12} />
                <span>Alterar Horas</span>
              </button>

              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={() => handleBulkQuickBillable(true)}
                className="px-2.5 py-1.5 bg-white/10 hover:bg-yellow-500/20 text-yellow-300 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                title="Marcar todos os selecionados como Faturáveis (Billable)"
              >
                <Sparkles size={11} />
                <span>Billable</span>
              </button>

              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={() => handleBulkQuickBillable(false)}
                className="px-2.5 py-1.5 bg-white/10 hover:bg-white/20 text-gray-200 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
                title="Marcar todos os selecionados como Internos (Não cobrados)"
              >
                Interno
              </button>

              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={handleBulkDeleteSelected}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Trash2 size={12} />
                <span>Excluir ({selectedRowKeys.size})</span>
              </button>
            </div>
          </div>
        )}

        {/* List Table with Clickable Header Sort & Bulk Selection */}
        {filteredEntries.length === 0 ? (
          <div className="py-12 text-center flex flex-col items-center justify-center gap-1.5">
            <p className="text-gray-400 text-sm">Nenhum lançamento encontrado para os filtros selecionados.</p>
            {clients.length === 0 && (
              <p className="text-xs text-yellow-600 font-semibold">* Cadastre um cliente na aba Clientes primeiro.</p>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto w-full border border-gray-150 rounded-lg">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-150 text-gray-500 font-bold uppercase tracking-wider font-title select-none">
                  <th className="py-3 px-3 text-center w-10">
                    <input
                      ref={selectAllCheckboxRef}
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      aria-label="Selecionar todos os lançamentos visíveis"
                      title={allVisibleSelected ? 'Desmarcar todos' : 'Selecionar todos visíveis'}
                      className="w-4 h-4 accent-yellow-500 rounded border-gray-300 cursor-pointer align-middle"
                    />
                  </th>
                  <th 
                    className="py-3 px-4 cursor-pointer hover:bg-gray-100 transition-colors"
                    onClick={() => handleHeaderSort('client')}
                  >
                    <span>Cliente</span>
                    {renderSortIndicator('client')}
                  </th>
                  <th 
                    className="py-3 px-4 cursor-pointer hover:bg-gray-100 transition-colors"
                    onClick={() => handleHeaderSort('date')}
                  >
                    <span>Data</span>
                    {renderSortIndicator('date')}
                  </th>
                  <th 
                    className="py-3 px-4 cursor-pointer hover:bg-gray-100 transition-colors"
                    onClick={() => handleHeaderSort('description')}
                  >
                    <span>Demanda</span>
                    {renderSortIndicator('description')}
                  </th>
                  <th 
                    className="py-3 px-4 cursor-pointer hover:bg-gray-100 transition-colors"
                    onClick={() => handleHeaderSort('hours')}
                  >
                    <span>Horas</span>
                    {renderSortIndicator('hours')}
                  </th>
                  <th 
                    className="py-3 px-4 cursor-pointer hover:bg-gray-100 transition-colors"
                    onClick={() => handleHeaderSort('billable')}
                  >
                    <span>Tipo Lançamento</span>
                    {renderSortIndicator('billable')}
                  </th>
                  <th className="py-3 px-4 text-center">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {filteredEntries.map((entry) => {
                  const isSelected = selectedRowKeys.has(entry.rowKey);
                  return (
                    <tr
                      key={entry.rowKey || entry.id}
                      className={`transition-colors ${
                        isSelected ? 'bg-yellow-50/60 hover:bg-yellow-50' : 'hover:bg-gray-50/50'
                      }`}
                    >
                      <td className="py-3 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectRow(entry.rowKey)}
                          aria-label={`Selecionar ${entry.description}`}
                          className="w-4 h-4 accent-yellow-500 rounded border-gray-300 cursor-pointer align-middle"
                        />
                      </td>
                      <td className="py-3 px-4 font-semibold text-gray-900 privacy-client">{getClientName(entry.clientId)}</td>
                      <td className="py-3 px-4 text-gray-500 whitespace-nowrap">{formatDate(entry.deliveryDate || entry.requestDate)}</td>
                      <td className="py-3 px-4 max-w-[320px] text-gray-700 font-medium break-words leading-relaxed">{entry.description}</td>
                      <td className="py-3 px-4 font-bold text-gray-900 whitespace-nowrap">{entry.hours.toFixed(2).replace('.', ',')}h</td>
                      <td className="py-3 px-4">
                        {entry.billable ? (
                          <span className="inline-flex items-center gap-0.5 px-2 py-0.5 bg-yellow-50 text-yellow-700 border border-yellow-100 rounded-full font-semibold">
                            <Sparkles size={8} /> Billable
                          </span>
                        ) : (
                          <span className="inline-flex px-2 py-0.5 bg-gray-50 text-gray-400 border border-gray-100 rounded-full font-semibold">
                            Interno (Não cobrado)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button 
                            className="p-1 border border-gray-100 rounded text-gray-400 hover:text-gray-900 hover:bg-gray-50 cursor-pointer" 
                            onClick={() => handleOpenEditModal(entry)}
                            title="Editar lançamento"
                          >
                            <Edit3 size={12} />
                          </button>
                          <button 
                            className="p-1 border border-gray-100 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 cursor-pointer" 
                            onClick={() => handleDeleteGroupedEntry(entry)}
                            title="Excluir lançamento"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-gray-50 border-t-2 border-gray-200 font-bold text-gray-900">
                  <td colSpan="4" className="py-3 px-4 text-right text-gray-600">
                    Subtotal ({subtotals.count} {subtotals.count === 1 ? 'demanda' : 'demandas'}):
                  </td>
                  <td className="py-3 px-4 font-black text-gray-950 whitespace-nowrap text-sm">
                    {subtotals.totalHours.toFixed(2).replace('.', ',')}h
                  </td>
                  <td colSpan="2" className="py-3 px-4 text-[11px] text-gray-500 font-semibold">
                    Faturáveis: <span className="text-yellow-700 font-bold">{subtotals.billableHours.toFixed(2).replace('.', ',')}h</span> • Internos: {subtotals.nonBillableHours.toFixed(2).replace('.', ',')}h
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Add/Edit Modal (With Searchable Client Selection) */}
      <dialog 
        ref={dialogRef} 
        onClose={handleCloseModal} 
        onClick={(e) => {
          const rect = dialogRef.current?.getBoundingClientRect();
          if (rect && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) {
            handleCloseModal();
          }
        }}
        className="bg-white p-6 rounded-xl border border-gray-200 max-w-[460px] w-full"
      >
        <div className="flex justify-between items-center border-b border-gray-100 pb-3 mb-4">
          <h3 className="font-title text-base font-bold text-gray-900">
            {editingEntry ? 'Editar Lançamento' : 'Lançar Nova Demanda'}
          </h3>
          <button className="text-gray-400 hover:text-gray-900 cursor-pointer" onClick={handleCloseModal}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-gray-600">Cliente</label>
            <SearchableClientSelect 
              clients={clients}
              value={clientId}
              onChange={(id) => setClientId(id)}
              placeholder="Pesquisar ou selecionar cliente..."
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-gray-600" htmlFor="entry-del-date">Data da Demanda</label>
            <input 
              id="entry-del-date" 
              type="date" 
              className="border border-gray-200 rounded-lg p-2.5 text-sm focus:outline-none focus:border-gray-900 focus:ring-1 focus:ring-gray-900/10 bg-white" 
              value={deliveryDate} 
              onChange={(e) => setDeliveryDate(e.target.value)} 
              required
            />
          </div>

          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold text-gray-600" htmlFor="entry-desc">Demanda / Descrição</label>
            <textarea 
              id="entry-desc" 
              className="border border-gray-200 rounded-lg p-2.5 text-sm focus:outline-none focus:border-gray-900 focus:ring-1 focus:ring-gray-900/10 bg-white" 
              value={description} 
              onChange={(e) => setDescription(e.target.value)} 
              placeholder="Ex: Automação e publicação de novas artes de mídias sociais"
              rows={2}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-semibold text-gray-600" htmlFor="entry-hours">Consumo em Horas (máx 2 casas)</label>
              <input 
                id="entry-hours" 
                type="number" 
                step="0.01" 
                min="0.01"
                className="border border-gray-200 rounded-lg p-2.5 text-sm focus:outline-none focus:border-gray-900 focus:ring-1 focus:ring-gray-900/10 bg-white" 
                value={hours} 
                onChange={(e) => setHours(e.target.value)} 
                required
              />
            </div>
            
            <div className="flex flex-col gap-1">
              <label className="text-xs font-semibold text-gray-600" htmlFor="entry-status">Status</label>
              <select 
                id="entry-status" 
                className="border border-gray-200 rounded-lg p-2.5 text-sm focus:outline-none focus:border-gray-900 bg-white cursor-pointer" 
                value={status} 
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="Finalizado">Finalizado</option>
                <option value="Em Andamento">Em Andamento</option>
              </select>
            </div>
          </div>

          {/* Billable Checkbox */}
          <div className="flex items-center gap-2 py-2 px-3 border border-gray-150 rounded-lg bg-gray-50 mt-1">
            <input 
              id="entry-billable" 
              type="checkbox" 
              className="w-4 h-4 text-gray-900 border-gray-300 rounded focus:ring-gray-900 cursor-pointer" 
              checked={billable} 
              onChange={(e) => setBillable(e.target.checked)} 
            />
            <label className="text-xs font-bold text-gray-800 cursor-pointer select-none" htmlFor="entry-billable">
              Faturável / Cobrado do Cliente (Billable)
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-gray-100 pt-4 mt-2">
            <button 
              type="button" 
              className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer" 
              onClick={handleCloseModal}
            >
              Cancelar
            </button>
            <button 
              type="submit" 
              className="px-4 py-2 bg-yellow-400 text-gray-950 hover:bg-yellow-500 rounded-lg text-xs font-bold cursor-pointer"
            >
              Salvar Lançamento
            </button>
          </div>
        </form>
      </dialog>

      {/* Modal de Ações em Massa */}
      {isBulkModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !isBulkProcessing && setIsBulkModalOpen(false)}
        >
          <div
            className="bg-white border border-gray-200 rounded-2xl p-6 max-w-md w-full shadow-2xl flex flex-col gap-4 animate-in fade-in-0 zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h3 className="font-title text-base font-bold text-gray-900">Edição em Massa</h3>
                <p className="text-xs text-gray-500">
                  Aplicando em <strong>{selectedRowKeys.size}</strong> {selectedRowKeys.size === 1 ? 'demanda selecionada' : 'demandas selecionadas'} ({subtotals.selectedHours.toFixed(2).replace('.', ',')}h)
                </p>
              </div>
              <button
                type="button"
                disabled={isBulkProcessing}
                onClick={() => setIsBulkModalOpen(false)}
                className="text-gray-400 hover:text-gray-900 p-1 rounded-lg hover:bg-gray-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Abas de ação */}
            <div className="flex flex-wrap gap-1.5 bg-gray-100 p-1 rounded-xl text-[11px] font-bold">
              {[
                { id: 'rename', label: 'Renomear' },
                { id: 'hours', label: 'Alterar Horas' },
                { id: 'billable', label: 'Tipo' },
                { id: 'client', label: 'Cliente' },
                { id: 'date', label: 'Data' }
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setBulkActionMode(tab.id)}
                  className={`flex-1 py-1.5 px-2 rounded-lg transition-all cursor-pointer ${
                    bulkActionMode === tab.id
                      ? 'bg-white text-gray-950 shadow-2xs'
                      : 'text-gray-500 hover:text-gray-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleApplyBulkModal} className="flex flex-col gap-4">
              {bulkActionMode === 'rename' && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-rename-mode">Modo de renomeação</label>
                    <select
                      id="bulk-rename-mode"
                      value={bulkRenameMode}
                      onChange={(e) => setBulkRenameMode(e.target.value)}
                      className="border border-gray-200 rounded-lg p-2.5 text-xs font-semibold bg-white focus:outline-none focus:border-gray-900"
                    >
                      <option value="replace_all">Definir o mesmo nome para todas selecionadas</option>
                      <option value="find_replace">Localizar e substituir texto</option>
                      <option value="prefix">Adicionar prefixo no início do nome</option>
                    </select>
                  </div>

                  {bulkRenameMode === 'find_replace' ? (
                    <>
                      <div className="flex flex-col gap-1">
                        <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-find">Localizar texto</label>
                        <input
                          id="bulk-find"
                          type="text"
                          value={bulkFindText}
                          onChange={(e) => setBulkFindText(e.target.value)}
                          placeholder="Ex: Reunião"
                          className="border border-gray-200 rounded-lg p-2.5 text-xs bg-white focus:outline-none focus:border-gray-900"
                          required
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-replace">Substituir por</label>
                        <input
                          id="bulk-replace"
                          type="text"
                          value={bulkReplaceText}
                          onChange={(e) => setBulkReplaceText(e.target.value)}
                          placeholder="Ex: Call Estratégica"
                          className="border border-gray-200 rounded-lg p-2.5 text-xs bg-white focus:outline-none focus:border-gray-900"
                        />
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-rename-val">
                        {bulkRenameMode === 'prefix' ? 'Prefixo a adicionar' : 'Novo nome da demanda'}
                      </label>
                      <input
                        id="bulk-rename-val"
                        type="text"
                        value={bulkRenameValue}
                        onChange={(e) => setBulkRenameValue(e.target.value)}
                        placeholder={bulkRenameMode === 'prefix' ? 'Ex: [Assessoria Comercial]' : 'Ex: Assessoria Comercial CPR'}
                        className="border border-gray-200 rounded-lg p-2.5 text-xs bg-white focus:outline-none focus:border-gray-900"
                        required
                      />
                    </div>
                  )}
                </div>
              )}

              {bulkActionMode === 'hours' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-hours-val">
                    Nova quantidade de horas (por demanda selecionada)
                  </label>
                  <input
                    id="bulk-hours-val"
                    type="text"
                    inputMode="decimal"
                    value={bulkHoursValue}
                    onChange={(e) => setBulkHoursValue(e.target.value.replace(/[^0-9.,]/g, ''))}
                    placeholder="Ex: 1,50"
                    className="border border-gray-200 rounded-lg p-2.5 text-sm font-mono font-bold bg-white focus:outline-none focus:border-gray-900"
                    required
                  />
                  <span className="text-[11px] text-gray-500">
                    Define este valor exato em horas para cada uma das {selectedRowKeys.size} demandas selecionadas.
                  </span>
                </div>
              )}

              {bulkActionMode === 'billable' && (
                <div className="flex flex-col gap-2">
                  <label className="text-xs font-semibold text-gray-700">Novo tipo de lançamento</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setBulkBillableValue('billable')}
                      className={`p-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                        bulkBillableValue === 'billable'
                          ? 'bg-yellow-50 border-yellow-400 text-yellow-900 ring-1 ring-yellow-400'
                          : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                      }`}
                    >
                      <Sparkles size={13} /> Faturável (Billable)
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkBillableValue('internal')}
                      className={`p-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                        bulkBillableValue === 'internal'
                          ? 'bg-gray-100 border-gray-900 text-gray-950 ring-1 ring-gray-900'
                          : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                      }`}
                    >
                      Interno (Não cobrado)
                    </button>
                  </div>
                </div>
              )}

              {bulkActionMode === 'client' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-gray-700">Mover demandas selecionadas para o cliente</label>
                  <SearchableClientSelect
                    clients={clients}
                    value={bulkClientId}
                    onChange={(id) => setBulkClientId(id)}
                    placeholder="Selecione o cliente de destino..."
                  />
                </div>
              )}

              {bulkActionMode === 'date' && (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-semibold text-gray-700" htmlFor="bulk-date-val">Nova data para as demandas selecionadas</label>
                  <input
                    id="bulk-date-val"
                    type="date"
                    value={bulkDateValue}
                    onChange={(e) => setBulkDateValue(e.target.value)}
                    className="border border-gray-200 rounded-lg p-2.5 text-sm bg-white focus:outline-none focus:border-gray-900"
                    required
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-gray-100 pt-3">
                <button
                  type="button"
                  disabled={isBulkProcessing}
                  onClick={() => setIsBulkModalOpen(false)}
                  className="px-4 py-2 border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-lg text-xs font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isBulkProcessing}
                  className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 rounded-lg text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isBulkProcessing ? 'Aplicando...' : `Aplicar em ${selectedRowKeys.size} ${selectedRowKeys.size === 1 ? 'item' : 'itens'}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
