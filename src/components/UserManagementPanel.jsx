import React, { useState, useEffect } from 'react';
import {
  Users,
  Plus,
  Edit2,
  Trash2,
  ShieldCheck,
  CheckCircle2,
  X,
  RefreshCw,
  UserCheck,
  UserX
} from 'lucide-react';

export const SYSTEM_PERMISSION_TABS = [
  { id: 'dashboard', label: 'Dashboard', desc: 'Visão geral, horas e rentabilidade' },
  { id: 'clients', label: 'Clientes', desc: 'Cadastro e gestão de clientes' },
  { id: 'timesheet', label: 'Timesheet', desc: 'Lançamentos de horas e importação' },
  { id: 'reports', label: 'Relatórios / Faturas', desc: 'Demonstrativos PDF e cobranças' },
  { id: 'financial', label: 'Financeiro', desc: 'Fluxo de caixa, Asaas, custos e alertas' },
  { id: 'freelancers', label: 'Prestadores', desc: 'Gestão de freelancers e pagamentos' },
  { id: 'settings', label: 'Configurações', desc: 'Integrações, categorias e usuários' }
];

const ALL_TAB_IDS = SYSTEM_PERMISSION_TABS.map(t => t.id);

export default function UserManagementPanel() {
  const [users, setUsers] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [feedback, setFeedback] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  // Formulário de criação / edição
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('Usuario'); // 'Usuario' | 'Administrador'
  const [allowedTabs, setAllowedTabs] = useState(['dashboard', 'timesheet']);
  const [isActive, setIsActive] = useState(true);

  const loadUsers = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/users', { method: 'GET', credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Não foi possível carregar os usuários.' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const resetForm = () => {
    setEditingUser(null);
    setName('');
    setEmail('');
    setPassword('');
    setRole('Usuario');
    setAllowedTabs(['dashboard', 'timesheet']);
    setIsActive(true);
  };

  const handleOpenNew = () => {
    resetForm();
    setFeedback(null);
    setIsFormOpen(true);
  };

  const handleOpenEdit = (u) => {
    setEditingUser(u);
    setName(u.name || '');
    setEmail(u.email || '');
    setPassword('');
    setRole(u.role === 'Administrador' ? 'Administrador' : 'Usuario');
    setAllowedTabs(Array.isArray(u.allowedTabs) && u.allowedTabs.length > 0 ? u.allowedTabs : ['dashboard']);
    setIsActive(u.isActive !== false);
    setFeedback(null);
    setIsFormOpen(true);
  };

  const toggleTabPermission = (tabId) => {
    setAllowedTabs(prev => {
      if (prev.includes(tabId)) {
        if (prev.length === 1) return prev; // mantém ao menos 1 tela
        return prev.filter(t => t !== tabId);
      }
      return [...prev, tabId];
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback(null);
    if (!name.trim() || !email.trim()) {
      setFeedback({ type: 'error', text: 'Preencha nome e e-mail do usuário.' });
      return;
    }
    if (!editingUser && (!password.trim() || password.trim().length < 6)) {
      setFeedback({ type: 'error', text: 'Defina uma senha com pelo menos 6 caracteres.' });
      return;
    }
    if (editingUser && password.trim() && password.trim().length < 6) {
      setFeedback({ type: 'error', text: 'A nova senha deve ter pelo menos 6 caracteres.' });
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        name: name.trim(),
        email: email.trim().toLowerCase(),
        role,
        allowedTabs: role === 'Administrador' ? ALL_TAB_IDS : allowedTabs,
        isActive
      };
      if (password.trim()) {
        payload.password = password.trim();
      }

      const url = editingUser ? `/api/users/${encodeURIComponent(editingUser.id)}` : '/api/users';
      const method = editingUser ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      if (Array.isArray(data.users)) {
        setUsers(data.users);
      } else {
        await loadUsers();
      }
      setIsFormOpen(false);
      resetForm();
      setFeedback({
        type: 'success',
        text: editingUser ? '✓ Usuário e permissões atualizados com sucesso!' : '✓ Novo usuário criado com sucesso!'
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Erro ao salvar usuário.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteUser = async (u) => {
    if (!window.confirm(`Deseja realmente excluir o usuário "${u.name}" (${u.email})?`)) return;
    setFeedback(null);
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(u.id)}`, {
        method: 'DELETE',
        credentials: 'same-origin'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      setUsers(Array.isArray(data.users) ? data.users : users.filter(x => x.id !== u.id));
      setFeedback({ type: 'success', text: `✓ Usuário "${u.name}" excluído.` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message || 'Erro ao excluir usuário.' });
    }
  };

  const handleToggleActive = async (u) => {
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(u.id)}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: u.isActive === false })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && Array.isArray(data.users)) {
        setUsers(data.users);
      }
    } catch (_) {}
  };

  return (
    <div className="bg-white border border-gray-150 rounded-xl p-6 shadow-xs flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
        <div>
          <h3 className="font-title text-base font-bold text-gray-900 flex items-center gap-2">
            <Users size={18} className="text-yellow-600" />
            <span>Gestão de Usuários & Permissões por Tela</span>
          </h3>
          <p className="text-xs text-gray-500 mt-0.5">
            Crie contas para sua equipe e defina exatamente quais telas cada usuário pode visualizar e operar.
          </p>
        </div>

        <button
          type="button"
          onClick={handleOpenNew}
          className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 font-bold rounded-lg text-xs transition-colors cursor-pointer flex items-center gap-1.5 shrink-0 shadow-xs"
        >
          <Plus size={14} /> Novo Usuário
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg text-xs font-semibold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
              : 'bg-red-50 text-red-800 border border-red-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="opacity-60 hover:opacity-100 cursor-pointer">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Formulário de Cadastro / Edição */}
      {isFormOpen && (
        <form onSubmit={handleSubmit} className="bg-gray-50/90 border border-gray-200 rounded-xl p-4 flex flex-col gap-4 text-xs">
          <div className="flex items-center justify-between border-b border-gray-200 pb-2">
            <span className="font-bold text-gray-900 text-sm">
              {editingUser ? `Editando: ${editingUser.name}` : 'Cadastrar Novo Usuário'}
            </span>
            <button
              type="button"
              onClick={() => { setIsFormOpen(false); resetForm(); }}
              className="text-gray-400 hover:text-gray-800 p-1 rounded cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="usr-name">Nome Completo</label>
              <input
                id="usr-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex: Ana Paula Silva"
                className="border border-gray-200 rounded-lg p-2.5 bg-white focus:outline-none focus:border-yellow-500"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="usr-email">E-mail de Acesso</label>
              <input
                id="usr-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ana@matheusraffa.com.br"
                className="border border-gray-200 rounded-lg p-2.5 bg-white focus:outline-none focus:border-yellow-500"
                required
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="usr-pass">
                {editingUser ? 'Nova Senha (opcional)' : 'Senha de Acesso (mín. 6 caracteres)'}
              </label>
              <input
                id="usr-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={editingUser ? 'Deixe vazio para manter a atual' : 'Digite uma senha segura'}
                className="border border-gray-200 rounded-lg p-2.5 bg-white focus:outline-none focus:border-yellow-500"
                required={!editingUser}
                minLength={password ? 6 : undefined}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label className="font-semibold text-gray-700" htmlFor="usr-role">Perfil de Acesso</label>
              <select
                id="usr-role"
                value={role}
                onChange={(e) => {
                  const nextRole = e.target.value;
                  setRole(nextRole);
                  if (nextRole === 'Administrador') {
                    setAllowedTabs([...ALL_TAB_IDS]);
                  }
                }}
                className="border border-gray-200 rounded-lg p-2.5 bg-white font-semibold focus:outline-none focus:border-yellow-500"
              >
                <option value="Usuario">Usuário Personalizado (escolher telas abaixo)</option>
                <option value="Administrador">Administrador (acesso total a todas as telas)</option>
              </select>
            </div>

            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 cursor-pointer font-semibold text-gray-700">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="w-4 h-4 accent-yellow-500 rounded cursor-pointer"
                />
                <span>Usuário ativo (pode fazer login no sistema)</span>
              </label>
            </div>
          </div>

          {/* Seleção Granular de Telas */}
          <div className="flex flex-col gap-2 bg-white border border-gray-200 rounded-xl p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-gray-900 flex items-center gap-1.5">
                <ShieldCheck size={14} className="text-yellow-600" />
                <span>Telas / Menus Liberados para este Usuário</span>
              </span>
              {role !== 'Administrador' && (
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setAllowedTabs([...ALL_TAB_IDS])}
                    className="text-yellow-700 hover:underline font-bold cursor-pointer"
                  >
                    Selecionar todas
                  </button>
                  <span className="text-gray-300">|</span>
                  <button
                    type="button"
                    onClick={() => setAllowedTabs(['dashboard', 'clients', 'timesheet'])}
                    className="text-gray-500 hover:underline font-semibold cursor-pointer"
                  >
                    Somente Operacional
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
              {SYSTEM_PERMISSION_TABS.map(tab => {
                const checked = role === 'Administrador' || allowedTabs.includes(tab.id);
                return (
                  <label
                    key={tab.id}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors cursor-pointer ${
                      checked
                        ? 'bg-yellow-50/70 border-yellow-300 text-gray-950'
                        : 'bg-gray-50/60 border-gray-200 text-gray-500 hover:bg-gray-50'
                    } ${role === 'Administrador' ? 'opacity-80 cursor-not-allowed' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={role === 'Administrador'}
                      onChange={() => toggleTabPermission(tab.id)}
                      className="w-4 h-4 accent-yellow-500 rounded mt-0.5 cursor-pointer"
                    />
                    <div className="flex flex-col leading-tight">
                      <span className="font-bold text-xs">{tab.label}</span>
                      <span className="text-[10px] text-gray-500 mt-0.5">{tab.desc}</span>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => { setIsFormOpen(false); resetForm(); }}
              className="px-4 py-2 border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 font-semibold rounded-lg cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 bg-gray-900 hover:bg-black text-white font-bold rounded-lg cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
            >
              <CheckCircle2 size={14} />
              <span>{isSaving ? 'Salvando...' : (editingUser ? 'Salvar Alterações' : 'Criar Usuário')}</span>
            </button>
          </div>
        </form>
      )}

      {/* Lista de Usuários */}
      {isLoading ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-gray-500">
          <RefreshCw size={14} className="animate-spin text-yellow-600" />
          <span>Carregando usuários cadastrados...</span>
        </div>
      ) : users.length === 0 ? (
        <div className="py-8 text-center border border-dashed border-gray-200 rounded-xl text-xs text-gray-500">
          Nenhum usuário adicional cadastrado ainda. Apenas o <strong>Administrador Mestre</strong> possui acesso no momento.
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {users.map(u => {
            const tabLabels = (u.allowedTabs || [])
              .map(id => SYSTEM_PERMISSION_TABS.find(t => t.id === id)?.label || id);
            return (
              <div
                key={u.id}
                className={`p-3.5 rounded-xl border flex flex-col md:flex-row md:items-center justify-between gap-3 transition-colors ${
                  u.isActive !== false
                    ? 'bg-white border-gray-200 hover:border-yellow-300'
                    : 'bg-gray-50/70 border-gray-200 opacity-70'
                }`}
              >
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm text-gray-950">{u.name}</span>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                      u.role === 'Administrador'
                        ? 'bg-yellow-50 text-yellow-800 border-yellow-300'
                        : 'bg-blue-50 text-blue-800 border-blue-200'
                    }`}>
                      {u.role === 'Administrador' ? 'Administrador (Total)' : 'Personalizado'}
                    </span>
                    {u.isActive === false && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                        Inativo
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-gray-500">{u.email}</span>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {tabLabels.map(lbl => (
                      <span key={lbl} className="text-[10px] font-semibold px-2 py-0.5 rounded bg-gray-100 text-gray-700 border border-gray-200/70">
                        {lbl}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(u)}
                    className={`p-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                      u.isActive !== false
                        ? 'border-gray-200 text-emerald-700 hover:bg-emerald-50'
                        : 'border-gray-200 text-gray-500 hover:bg-gray-100'
                    }`}
                    title={u.isActive !== false ? 'Desativar usuário' : 'Reativar usuário'}
                  >
                    {u.isActive !== false ? <UserCheck size={14} /> : <UserX size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(u)}
                    className="p-2 border border-gray-200 rounded-lg text-gray-600 hover:text-gray-950 hover:bg-yellow-50 hover:border-yellow-300 cursor-pointer"
                    title="Editar usuário e permissões"
                  >
                    <Edit2 size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteUser(u)}
                    className="p-2 border border-gray-200 rounded-lg text-gray-500 hover:text-red-700 hover:bg-red-50 hover:border-red-200 cursor-pointer"
                    title="Excluir usuário"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
