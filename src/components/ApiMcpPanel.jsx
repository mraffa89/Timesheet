import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  Key,
  Copy,
  Check,
  RefreshCw,
  Trash2,
  Terminal,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Power
} from 'lucide-react';

export default function ApiMcpPanel() {
  const [config, setConfig] = useState({
    enabled: false,
    configured: false,
    source: 'none',
    maskedKey: '',
    stats: { totalCalls: 0, lastUsedAt: null, lastTool: null },
    tools: []
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [plainKeyOnce, setPlainKeyOnce] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [activeClientTab, setActiveClientTab] = useState('claude'); // 'claude' | 'codex' | 'gemini' | 'rest'
  const [testResult, setTestResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://timesheet.matheusraffa.com.br';
  const mcpUrl = `${origin}/api/mcp`;
  const restBaseUrl = `${origin}/api/ai`;
  const displayKeyForSnippet = plainKeyOnce || '<SUA_CHAVE_API_MCP>';

  const loadConfig = async () => {
    setIsLoading(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/mcp/config', { method: 'GET', credentials: 'same-origin' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Erro HTTP ${res.status}`);
      }
      setConfig(data);
    } catch (err) {
      setErrorMsg(err.message || 'Não foi possível carregar as configurações de API & MCP.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const handleCopy = (id, text) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 2200);
  };

  const handleGenerateKey = async () => {
    if (config.configured) {
      const ok = window.confirm(
        'Gerar uma nova chave vai INVALIDAR imediatamente a chave anterior em todos os agentes (Claude, Codex, Gemini).\n\nDeseja rotacionar a chave agora?'
      );
      if (!ok) return;
    }
    setIsBusy(true);
    setErrorMsg('');
    setTestResult(null);
    try {
      const res = await fetch('/api/mcp/config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Erro HTTP ${res.status}`);
      setPlainKeyOnce(data.plainKeyOnce || '');
      setConfig(prev => ({
        ...prev,
        enabled: data.enabled,
        configured: data.configured,
        source: data.source,
        maskedKey: data.maskedKey,
        stats: data.stats || prev.stats
      }));
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggleEnabled = async () => {
    setIsBusy(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/mcp/config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'toggle', enabled: !config.enabled })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Erro HTTP ${res.status}`);
      setConfig(prev => ({ ...prev, enabled: data.enabled, configured: data.configured }));
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRevokeKey = async () => {
    if (!window.confirm('Deseja revogar a chave atual e desativar o acesso da API & MCP imediatamente?')) return;
    setIsBusy(true);
    setErrorMsg('');
    setPlainKeyOnce('');
    try {
      const res = await fetch('/api/mcp/config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Erro HTTP ${res.status}`);
      setConfig(prev => ({ ...prev, enabled: false, configured: false, source: 'none', maskedKey: '' }));
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleSelfTest = async () => {
    setIsBusy(true);
    setErrorMsg('');
    setTestResult(null);
    try {
      const res = await fetch('/api/mcp/config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'self_test' })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || `Erro HTTP ${res.status}`);
      setTestResult(data);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setIsBusy(false);
    }
  };

  const claudeSnippet = JSON.stringify({
    mcpServers: {
      timesheet: {
        type: 'http',
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${displayKeyForSnippet}`
        }
      }
    }
  }, null, 2);

  const codexSnippet = `[mcp_servers.timesheet]\nurl = "${mcpUrl}"\nhttp_headers = { Authorization = "Bearer ${displayKeyForSnippet}" }`;

  const geminiSnippet = JSON.stringify({
    mcpServers: {
      timesheet: {
        httpUrl: mcpUrl,
        headers: {
          Authorization: `Bearer ${displayKeyForSnippet}`
        }
      }
    }
  }, null, 2);

  const restSnippet = `# Visão Executiva do Mês\ncurl -H "Authorization: Bearer ${displayKeyForSnippet}" \\\n  "${restBaseUrl}/overview"\n\n# Rentabilidade por Cliente (ordenado por R$/h)\ncurl -H "Authorization: Bearer ${displayKeyForSnippet}" \\\n  "${restBaseUrl}/profitability?sortBy=effectiveRate"\n\n# Fluxo de Caixa (-3m a +6m) e Alertas\ncurl -H "Authorization: Bearer ${displayKeyForSnippet}" \\\n  "${restBaseUrl}/financial?monthsPast=3&monthsFuture=6"`;

  const activeSnippet =
    activeClientTab === 'claude'
      ? claudeSnippet
      : activeClientTab === 'codex'
        ? codexSnippet
        : activeClientTab === 'gemini'
          ? geminiSnippet
          : restSnippet;

  return (
    <div className="flex flex-col gap-5">
      {/* Card Principal: Status, Segurança e Gestão da Chave */}
      <div className="bg-white border border-gray-150 rounded-xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-900 flex items-center gap-2">
              <Sparkles size={18} className="text-yellow-600" />
              <span>API REST & Servidor MCP para Agentes de IA</span>
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Conecte Claude, Codex, Gemini ou n8n ao seu Timesheet & Financeiro com segurança de nível bancário (<strong>100% somente leitura</strong>).
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full border ${
              config.enabled
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-gray-100 text-gray-600 border-gray-200'
            }`}>
              {config.enabled ? '● MCP & API Ativos' : '○ Desativado'}
            </span>
            {config.configured && (
              <button
                type="button"
                disabled={isBusy}
                onClick={handleToggleEnabled}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                  config.enabled
                    ? 'bg-white hover:bg-red-50 text-red-700 border-red-200'
                    : 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                }`}
              >
                <Power size={13} />
                <span>{config.enabled ? 'Desativar' : 'Ativar'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Garantias de Segurança */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-3 flex flex-col gap-0.5">
            <span className="font-bold text-emerald-950 flex items-center gap-1.5">
              <ShieldCheck size={13} className="text-emerald-700" /> 100% Somente Leitura
            </span>
            <span className="text-emerald-800">Nenhum agente consegue criar cobranças, fazer PIX, apagar dados ou alterar configurações.</span>
          </div>
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg p-3 flex flex-col gap-0.5">
            <span className="font-bold text-blue-950 flex items-center gap-1.5">
              <Key size={13} className="text-blue-700" /> Chave Cofre AES-256
            </span>
            <span className="text-blue-800">Chave dedicada (256-bit), validada em tempo constante via header Bearer e bloqueada na URL.</span>
          </div>
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 flex flex-col gap-0.5">
            <span className="font-bold text-gray-900 flex items-center gap-1.5">
              <Terminal size={13} className="text-gray-700" /> Rate-Limit & Auditoria
            </span>
            <span className="text-gray-600">
              Máx. 60 req/min por IP.
              {config.stats?.totalCalls > 0
                ? ` Chamadas: ${config.stats.totalCalls} (última: ${config.stats.lastTool || '-'}).`
                : ' Nenhuma chamada registrada ainda.'}
            </span>
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs font-semibold text-red-800 flex items-center gap-2">
            <AlertTriangle size={14} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Chave recém-gerada (exibida 1 única vez!) */}
        {plainKeyOnce && (
          <div className="p-4 bg-amber-50 border-2 border-amber-300 rounded-xl flex flex-col gap-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-amber-950 flex items-center gap-1.5">
                <AlertTriangle size={14} className="text-amber-700" />
                Copie sua nova chave agora — por segurança ela NÃO será exibida novamente!
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={plainKeyOnce}
                className="flex-1 font-mono text-xs font-bold bg-white border border-amber-300 rounded-lg px-3 py-2 text-gray-950"
              />
              <button
                type="button"
                onClick={() => handleCopy('new-key', plainKeyOnce)}
                className="px-3.5 py-2 bg-gray-900 hover:bg-black text-white font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1.5 shrink-0"
              >
                {copiedId === 'new-key' ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                <span>{copiedId === 'new-key' ? 'Copiada!' : 'Copiar Chave'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Controles da Chave & Endpoint */}
        {isLoading ? (
          <div className="py-4 text-xs text-gray-500 flex items-center gap-2">
            <RefreshCw size={14} className="animate-spin text-yellow-600" /> Carregando configuração MCP...
          </div>
        ) : (
          <div className="flex flex-col gap-3 bg-gray-50/80 border border-gray-200 rounded-xl p-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <span className="font-semibold text-gray-600">Endpoint MCP (Streamable HTTP)</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    value={mcpUrl}
                    className="flex-1 bg-white border border-gray-200 rounded-lg px-2.5 py-2 font-mono text-[11px] text-gray-800"
                  />
                  <button
                    type="button"
                    onClick={() => handleCopy('mcp-url', mcpUrl)}
                    className="px-2.5 py-2 bg-white hover:bg-gray-100 border border-gray-200 rounded-lg text-[11px] font-bold text-gray-700 cursor-pointer flex items-center gap-1"
                  >
                    {copiedId === 'mcp-url' ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                    <span>{copiedId === 'mcp-url' ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span className="font-semibold text-gray-600">Chave de API Dedicada</span>
                <div className="flex items-center gap-2">
                  <div className="flex-1 bg-white border border-gray-200 rounded-lg px-2.5 py-2 font-mono text-[11px] text-gray-700">
                    {config.configured
                      ? `${config.maskedKey} (${config.source === 'env' ? 'Env Var' : 'Cofre AES-256'})`
                      : 'Nenhuma chave gerada ainda'}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isBusy || config.source === 'env'}
                onClick={handleGenerateKey}
                className="px-4 py-2 bg-yellow-400 hover:bg-yellow-500 text-gray-950 font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                <Key size={13} />
                <span>{config.configured ? 'Rotacionar (Gerar Nova Chave)' : 'Gerar Chave de API & Ativar MCP'}</span>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={handleSelfTest}
                className="px-3.5 py-2 bg-gray-900 hover:bg-black text-white font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                <CheckCircle2 size={13} />
                <span>Testar Motor MCP Agora</span>
              </button>

              {config.configured && config.source !== 'env' && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleRevokeKey}
                  className="px-3 py-2 bg-white hover:bg-red-50 text-red-700 border border-red-200 font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1.5 ml-auto"
                >
                  <Trash2 size={13} />
                  <span>Revogar Chave</span>
                </button>
              )}
            </div>

            {testResult && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-950 flex flex-col gap-1">
                <span className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-700" />
                  Servidor MCP operacional! {testResult.toolsCount} ferramentas prontas para agentes de IA.
                </span>
                <span className="text-[11px] text-emerald-800">
                  Teste ao vivo ({testResult.sampleOverview?.month}): {testResult.sampleOverview?.activeClientsCount} clientes ativos •{' '}
                  Faturamento bruto: R$ {(testResult.sampleOverview?.financial?.grossRevenue || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })} •{' '}
                  Horas no mês: {testResult.sampleOverview?.timesheet?.totalHours || 0}h.
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Card de Snippets Prontos (Claude, Codex, Gemini, REST) */}
      <div className="bg-white border border-gray-150 rounded-xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-3">
          <div>
            <h3 className="font-title text-base font-bold text-gray-900">Como Conectar no Claude, Codex, Gemini ou REST</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Copie a configuração abaixo pronta para a ferramenta de IA que você usa.
            </p>
          </div>
          <div className="inline-flex bg-gray-100 p-1 rounded-lg text-xs font-bold">
            {[
              { id: 'claude', label: 'Claude' },
              { id: 'codex', label: 'Codex' },
              { id: 'gemini', label: 'Gemini' },
              { id: 'rest', label: 'REST / curl' }
            ].map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveClientTab(t.id)}
                className={`px-3 py-1.5 rounded-md cursor-pointer transition-all ${
                  activeClientTab === t.id ? 'bg-white text-gray-950 shadow-2xs' : 'text-gray-500 hover:text-gray-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <pre className="bg-gray-950 text-gray-100 rounded-xl p-4 text-[11px] font-mono overflow-x-auto leading-relaxed">
            {activeSnippet}
          </pre>
          <button
            type="button"
            onClick={() => handleCopy('snippet', activeSnippet)}
            className="absolute top-3 right-3 px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 text-white rounded-md text-[11px] font-bold flex items-center gap-1 cursor-pointer"
          >
            {copiedId === 'snippet' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
            <span>{copiedId === 'snippet' ? 'Copiado!' : 'Copiar'}</span>
          </button>
        </div>

        {/* Lista de Ferramentas Disponíveis */}
        {Array.isArray(config.tools) && config.tools.length > 0 && (
          <div className="flex flex-col gap-2 pt-2 border-t border-gray-100">
            <span className="text-xs font-bold text-gray-800">Ferramentas MCP Disponíveis ({config.tools.length} — Somente Leitura):</span>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {config.tools.map(t => (
                <div key={t.name} className="p-2.5 bg-gray-50 border border-gray-200 rounded-lg text-[11px]">
                  <code className="font-mono font-bold text-yellow-700">{t.name}</code>
                  <p className="text-gray-600 mt-0.5 leading-snug">{t.description}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
