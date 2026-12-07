import assert from 'node:assert/strict';
import http from 'node:http';
import { createMcpAndAiHandlers } from '../mcpServer.js';
import { resolveAsaasConfigOnServer, encryptSecret } from '../server.js';

/**
 * Testa o adaptador REAL de banco (sem testDataProvider!) usando um simulador fiel do cliente Supabase:
 * 1) 1.005 linhas em entries e freelancer_tasks (página 1 = 1000, página 2 = 5) -> valida paginação estável e lookup direto por ID fora da 1ª página
 * 2) Erro em freelancers/freelancer_tasks -> propaga DATABASE_SOURCE_ERROR (nunca vira [] / falso NOT_FOUND / falso connected)
 * 3) raffa_planyway_imports_v1 incluída em getServerSettingsMap
 * 4) resolveMcpIdentities com usedLegacyKey=true -> ZERO chamadas de upsert/insert/update/delete!
 */
async function run() {
  // Simula PostgREST com max_rows MENOR que 1000 (ex: 300 linhas por resposta!) para provar avanço por chunk.length!
  let serverPageCap = 300;
  const writeAttempts = [];
  const requestedSettingKeys = new Set();
  let failTable = null;

  const tables = {
    clients: [{ id: 'cli_real_1', name: 'Cliente Paginado', hourly_rate: 200, contract_type: 'hourly', fixed_fee: 0, is_active: true }],
    entries: Array.from({ length: 1005 }, (_, i) => ({
      id: `ent_row_${String(i + 1).padStart(4, '0')}`,
      client_id: 'cli_real_1',
      request_date: '2026-12-01',
      delivery_date: '2026-12-01',
      description: `Apontamento #${i + 1}`,
      type: 'Digital',
      hours: 1,
      billable: true,
      status: 'Finalizado'
    })),
    freelancers: [{ id: 'fr_real_1', name: 'Prestador Paginado', specialty: 'Dev', hourly_rate: 120, is_active: true }],
    freelancer_tasks: Array.from({ length: 1005 }, (_, i) => ({
      id: `tsk_row_${String(i + 1).padStart(4, '0')}`,
      freelancer_id: 'fr_real_1',
      client_id: 'cli_real_1',
      title: `Demanda #${i + 1}`,
      category: 'Digital',
      hours: 2,
      status: 'delivered',
      created_at: '2026-12-01T10:00:00Z'
    }))
  };

  function makeQuery(table) {
    const state = { filters: [], orders: [], range: null };
    const exec = async () => {
      if (failTable === table) return { data: null, error: { message: `Simulated DB error on ${table}` } };
      let rows = [...(tables[table] || [])];
      for (const [col, val] of state.filters) {
        rows = rows.filter(r => r[col] === val);
      }
      if (state.orders.length > 0) {
        rows.sort((a, b) => {
          for (const [col, asc] of state.orders) {
            const va = String(a[col] ?? '');
            const vb = String(b[col] ?? '');
            if (va !== vb) return asc ? va.localeCompare(vb) : vb.localeCompare(va);
          }
          return 0;
        });
      }
      if (state.range) {
        const sliced = rows.slice(state.range[0], state.range[1] + 1);
        rows = sliced.slice(0, serverPageCap);
      } else {
        rows = rows.slice(0, serverPageCap);
      }
      return { data: rows, error: null };
    };

    const q = {
      select: () => q,
      eq: (col, val) => { state.filters.push([col, val]); return q; },
      order: (col, opts = {}) => { state.orders.push([col, opts.ascending !== false]); return q; },
      range: (from, to) => { state.range = [from, to]; return exec(); },
      maybeSingle: async () => {
        const r = await exec();
        if (r.error) return r;
        return { data: r.data[0] || null, error: null };
      },
      then: (resolve, reject) => exec().then(resolve, reject),
      upsert: async (...args) => { writeAttempts.push({ table, op: 'upsert', args }); return { data: null, error: null }; },
      insert: async (...args) => { writeAttempts.push({ table, op: 'insert', args }); return { data: null, error: null }; },
      update: async (...args) => { writeAttempts.push({ table, op: 'update', args }); return { data: null, error: null }; },
      delete: async (...args) => { writeAttempts.push({ table, op: 'delete', args }); return { data: null, error: null }; }
    };
    return q;
  }

  const fakeSupabase = { from: table => makeQuery(table) };
  const apiKeyPlain = 'ts_mcp_legacy_key_test_123456';

  const handlers = createMcpAndAiHandlers({
    getServerSupabase: () => fakeSupabase,
    getServerSettingsMap: async (keys = []) => {
      keys.forEach(k => requestedSettingKeys.add(k));
      return {
        raffa_mcp_api_key_enc_v1: 'enc:v1:legacy',
        raffa_mcp_enabled: true,
        raffa_mcp_scopes_v1: ['admin', 'read', 'write_operational'],
        raffa_planyway_imports_v1: [
          { importId: 'imp_settings_1', insertedCount: 3, insertedEntryIds: ['ent_row_0001'], totalHoursInserted: 3 }
        ]
      };
    },
    encryptSecret: v => `enc:v1:new:${v}`,
    // Simula chave legada (usedLegacyKey: true) -> NÃO pode disparar upsert durante leitura MCP!
    decryptSecretWithMeta: () => ({ value: apiKeyPlain, usedLegacyKey: true }),
    maskSecretToken: () => 'ts_mcp••••',
    resolveAsaasConfigOnServer: async () => ({ token: '', env: 'sandbox', source: 'none' }),
    requireAdminSession: () => {},
    readRawBodyBuffer: req => new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    })
  });

  const server = http.createServer((req, res) => handlers.handleMcpProtocolRequest(req, res));
  const port = await new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  const url = `http://127.0.0.1:${port}/api/mcp`;

  async function call(name, args = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyPlain}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    });
    const json = await res.json();
    return { isError: Boolean(json.result?.isError), payload: json.result?.structuredContent };
  }

  try {
    // 1. Lookup direto por ID na linha #1005 (fora da 1ª página de 1000!)
    const entry1005 = await call('get_timesheet_entry', { entryId: 'ent_row_1005' });
    assert.equal(entry1005.isError, false);
    assert.equal(entry1005.payload.entry.entryId, 'ent_row_1005');
    assert.equal(entry1005.payload.entry.clientName, 'Cliente Paginado');

    const task1005 = await call('get_freelancer_task', { taskId: 'tsk_row_1005' });
    assert.equal(task1005.isError, false);
    assert.equal(task1005.payload.task.taskId, 'tsk_row_1005');
    assert.equal(task1005.payload.task.freelancerName, 'Prestador Paginado');

    // 2. Paginação completa em loadCoreDbData (todos os 1.005 registros carregados!)
    const tsReport = await call('get_timesheet_report', { month: '2026-12', limit: 5 });
    assert.equal(tsReport.isError, false);
    assert.equal(tsReport.payload.totalEntries, 1005, 'Paginação completa deve ler todas as 1.005 linhas de entries');

    // 3. raffa_planyway_imports_v1 presente em getServerSettingsMap e lida por get_planyway_import_result
    const imp = await call('get_planyway_import_result', { importId: 'imp_settings_1' });
    assert.equal(imp.isError, false);
    assert.equal(imp.payload.sourceKind, 'persisted_record');
    assert.equal(imp.payload.insertedCount, 3);
    assert.ok(requestedSettingKeys.has('raffa_planyway_imports_v1'), 'raffa_planyway_imports_v1 deve constar em getServerSettingsMap');

    // 4. Erro em freelancers / freelancer_tasks propaga DATABASE_SOURCE_ERROR (nunca [] ou falso NOT_FOUND ou falso connected!)
    failTable = 'freelancer_tasks';
    const taskErr = await call('get_freelancer_task', { taskId: 'tsk_row_0001' });
    assert.equal(taskErr.isError, true);
    assert.equal(taskErr.payload.error.code, 'DATABASE_SOURCE_ERROR');

    const statusErr = await call('get_financial_sources_status', {});
    assert.equal(statusErr.isError, false);
    assert.equal(statusErr.payload.database.status, 'error', 'Falha em freelancer_tasks deve reportar database.status=error (nunca connected!)');

    failTable = 'freelancers';
    const freelaListErr = await call('list_freelancers_and_tasks', {});
    assert.equal(freelaListErr.isError, true);
    assert.equal(freelaListErr.payload.error.code, 'DATABASE_SOURCE_ERROR');
    failTable = null;

    // 5. ZERO escritas/upserts no banco durante resolução de identidade com chave legada!
    assert.equal(writeAttempts.length, 0, `Leitura MCP não pode disparar escrita/upsert no banco (observado: ${writeAttempts.length})`);

    // 6. Exceder maxPages dispara PAGINATION_COVERAGE_LIMIT_EXCEEDED (nunca trunca silenciosamente!)
    const prevMaxPages = process.env.MCP_DB_MAX_PAGES;
    process.env.MCP_DB_MAX_PAGES = '2'; // 2 páginas x 300 = 600 < 1005 -> deve falhar explicitamente!
    try {
      const truncErr = await call('get_timesheet_report', { month: '2026-12' });
      assert.equal(truncErr.isError, true);
      assert.equal(truncErr.payload.error.code, 'PAGINATION_COVERAGE_LIMIT_EXCEEDED');
    } finally {
      if (prevMaxPages === undefined) delete process.env.MCP_DB_MAX_PAGES;
      else process.env.MCP_DB_MAX_PAGES = prevMaxPages;
    }

    // 7. resolveAsaasConfigOnServer({ readOnly: true }) em cenários env / cofre / legado: ZERO DELETE/UPSERT!
    const asaasWrites = [];
    const mockDb = () => ({
      from: t => ({
        upsert: async () => { asaasWrites.push({ t, op: 'upsert' }); return { error: null }; },
        delete: () => ({ eq: async () => { asaasWrites.push({ t, op: 'delete' }); return { error: null }; } })
      })
    });

    // 7a. env + resquício legado -> readOnly=true retorna source='env' com 0 escritas
    const rEnv = await resolveAsaasConfigOnServer({
      readOnly: true,
      envObj: { ASAAS_API_KEY: 'dummy_env_key', ASAAS_ENV: 'sandbox' },
      settingsLoader: async () => ({ raffa_asaas_token: 'dummy_legacy_plain', raffa_asaas_env: 'sandbox' }),
      dbFactory: mockDb
    });
    assert.equal(rEnv.source, 'env');
    assert.equal(asaasWrites.length, 0);

    // 7b. cofre criptografado + resquício legado -> readOnly=true retorna source='vault' com 0 escritas
    const rVault = await resolveAsaasConfigOnServer({
      readOnly: true,
      envObj: {},
      settingsLoader: async () => ({ raffa_asaas_token_enc_v1: encryptSecret('dummy_vault_key'), raffa_asaas_token: 'dummy_legacy_plain' }),
      dbFactory: mockDb
    });
    assert.equal(rVault.source, 'vault');
    assert.equal(asaasWrites.length, 0);

    // 7c. somente legado texto puro -> readOnly=true retorna source='legacy_plaintext' com 0 escritas
    const rLegacy = await resolveAsaasConfigOnServer({
      readOnly: true,
      envObj: {},
      settingsLoader: async () => ({ raffa_asaas_token: 'dummy_legacy_only' }),
      dbFactory: mockDb
    });
    assert.equal(rLegacy.source, 'legacy_plaintext');
    assert.equal(asaasWrites.length, 0);

    // 7d. contexto administrativo UI (readOnly=false) -> preserva migração automática (upsert + delete)
    const rAdminMig = await resolveAsaasConfigOnServer({
      readOnly: false,
      envObj: {},
      settingsLoader: async () => ({ raffa_asaas_token: 'dummy_legacy_only' }),
      dbFactory: mockDb
    });
    assert.equal(rAdminMig.source, 'vault');
    assert.equal(asaasWrites.length, 2, 'Contexto admin da UI deve preservar migração upsert + delete');

    console.log('\n✅ ADAPTADOR REAL SUPABASE (max_rows=300, 1005 LINHAS, PAGINATION LIMIT & ASAAS PASSIVO): TUDO PASSOU!\n');
  } finally {
    await new Promise(r => server.close(r));
  }
}

run().catch(err => {
  console.error('\n❌ FALHA NO TESTE DO ADAPTADOR SUPABASE:\n', err);
  process.exit(1);
});
