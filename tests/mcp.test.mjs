import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createMcpAndAiHandlers } from '../mcpServer.js';

// ═══════════════════════════════════════════════════════════════
// Frozen Anonymized Acceptance Dataset (Paridade 07/12/2026)
// - 17 cobranças Asaas de 14 clientes = R$ 25.149,51
// - 3 receitas fora do Asaas = R$ 6.229,28
// - Total combinado = R$ 31.378,79
// - Cliente Alfa: R$ 4.863,85 + R$ 2.970,00 = R$ 7.833,85 Asaas + R$ 1.140,00 fora Asaas
// - Cliente Beta: R$ 174,40 + R$ 823,95 = R$ 998,35 (Asaas-only)
// ═══════════════════════════════════════════════════════════════

const READ_ONLY_KEY = 'ts_mcp_readonly_test_key_0001';
const OPERATOR_KEY = 'ts_mcp_operator_test_key_0002';

function buildFrozenDataset() {
  const clients = [
    { id: 'cli-alfa', name: 'Colégio Alfa Ltda', cnpj: '11111111000101', email: 'fin@alfa.test', contractType: 'hybrid', fixedFee: 4860.37, hourlyRate: 200, isActive: true, retainIss: true, issRate: 2.0 },
    { id: 'cli-beta', name: 'Beta Comércio ME', cnpj: '22222222000102', email: 'fin@beta.test', contractType: 'hybrid', fixedFee: 823.95, hourlyRate: 150, isActive: true, retainIss: false, issRate: null },
    { id: 'cli-blue', name: 'Blue Holding Ltda', cnpj: '33333333000103', email: 'fin@blue.test', contractType: 'fixed', fixedFee: 3500.00, hourlyRate: 150, isActive: true, retainIss: false, issRate: null },
    { id: 'cli-hom1', name: 'Grupo Solar Norte', cnpj: '44444444000104', email: 'norte@solar.test', contractType: 'fixed', fixedFee: 1500.00, hourlyRate: 150, isActive: true, retainIss: false, issRate: null },
    { id: 'cli-hom2', name: 'Grupo Solar Sul', cnpj: '55555555000105', email: 'sul@solar.test', contractType: 'fixed', fixedFee: 1200.00, hourlyRate: 150, isActive: true, retainIss: false, issRate: null },
    { id: 'cli-inativo', name: 'Cliente Encerrado SA', cnpj: '99999999000199', email: 'old@enc.test', contractType: 'fixed', fixedFee: 2000.00, hourlyRate: 150, isActive: false, retainIss: false, issRate: null }
  ];

  // Mais 11 clientes ativos locais para completar 17 ativos (com fees somando R$ 24.996,25 - extras = R$ 27.725,53 competência!)
  // Soma atual de ativos (cli-alfa..cli-hom2): 4860.37 + 823.95 + 3500 + 1500 + 1200 = 11884.32
  // Faltam 24996.25 - 11884.32 = 13111.93 distribuídos em 11 clientes ativos locais:
  const extraActiveFees = [2000, 1800, 1753.50, 1753.50, 1500, 1200, 1000, 800, 691, 416.93, 197];
  extraActiveFees.forEach((fee, i) => {
    clients.push({
      id: `cli-act-${i + 1}`,
      name: `Cliente Ativo ${String(i + 1).padStart(2, '0')}`,
      cnpj: `666666660001${String(i + 10).padStart(2, '0')}`,
      email: `c${i + 1}@test.local`,
      contractType: 'fixed',
      fixedFee: fee,
      hourlyRate: 150,
      isActive: true,
      retainIss: false,
      issRate: null
    });
  });

  // 17 cobranças Asaas em Dez/2026 de 14 clientes somando EXATAMENTE R$ 25.149,51!
  // - Alfa: 4863.85 + 2970.00 = 7833.85 (2 cobranças)
  // - Beta: 174.40 + 823.95 = 998.35 (2 cobranças)
  // - Solar Norte: 1500.00 (1)
  // - Solar Sul: 1200.00 (1)
  // - Unlinked Asaas-only client (sem CNPJ no cadastro local): 1100.00 (1)
  // - Outros 9 clientes (10 cobranças) somando 25149.51 - (7833.85 + 998.35 + 1500 + 1200 + 1100) = 12517.31:
  const customersMap = {
    cus_alfa: { id: 'cus_alfa', name: 'Colégio Alfa Ltda', cpfCnpj: '11111111000101', email: 'fin@alfa.test' },
    cus_beta: { id: 'cus_beta', name: 'Beta Comércio ME', cpfCnpj: '22222222000102', email: 'fin@beta.test' },
    cus_hom1: { id: 'cus_hom1', name: 'Grupo Solar Norte', cpfCnpj: '44444444000104', email: 'norte@solar.test' },
    cus_hom2: { id: 'cus_hom2', name: 'Grupo Solar Sul', cpfCnpj: '55555555000105', email: 'sul@solar.test' },
    cus_unlinked: { id: 'cus_unlinked', name: 'Somente Asaas Sem Vinculo Ltda', cpfCnpj: '77777777000177', email: 'sa@test.local' }
  };
  for (let i = 1; i <= 11; i++) {
    customersMap[`cus_act_${i}`] = {
      id: `cus_act_${i}`,
      name: `Cliente Ativo ${String(i).padStart(2, '0')}`,
      cpfCnpj: `666666660001${String(i + 9).padStart(2, '0')}`,
      email: `c${i}@test.local`
    };
  }

  const payments = [
    { id: 'pay_alfa_1', customer: 'cus_alfa', customerName: 'Colégio Alfa Ltda', subscription: 'sub_alfa', value: 4863.85, netValue: 4861.86, status: 'PENDING', dueDate: '2026-12-10', dateCreated: '2026-12-01', description: 'PRESTAÇÃO DE SERVIÇOS DE MARKETING', invoiceUrl: 'https://asaas.test/i/alfa1' },
    { id: 'pay_alfa_2', customer: 'cus_alfa', customerName: 'Colégio Alfa Ltda', subscription: null, value: 2970.00, netValue: 2968.01, status: 'PENDING', dueDate: '2026-12-15', dateCreated: '2026-12-02', description: 'JOBS AVULSOS - 11/2026', invoiceUrl: 'https://asaas.test/i/alfa2' },
    { id: 'pay_beta_1', customer: 'cus_beta', customerName: 'Beta Comércio ME', subscription: null, value: 174.40, netValue: 172.41, status: 'PENDING', dueDate: '2026-12-10', dateCreated: '2026-12-01', description: 'JOBS AVULSOS - 11/2026' },
    { id: 'pay_beta_2', customer: 'cus_beta', customerName: 'Beta Comércio ME', subscription: 'sub_beta', value: 823.95, netValue: 821.96, status: 'OVERDUE', dueDate: '2026-12-02', dateCreated: '2026-11-25', description: 'PRESTAÇÃO DE SERVIÇOS DE MARKETING' },
    { id: 'pay_hom1', customer: 'cus_hom1', customerName: 'Grupo Solar Norte', subscription: 'sub_hom1', value: 1500.00, netValue: 1498.01, status: 'RECEIVED', dueDate: '2026-12-05', paymentDate: '2026-12-05', dateCreated: '2026-11-28', description: 'Assinatura Mensal' },
    { id: 'pay_hom2', customer: 'cus_hom2', customerName: 'Grupo Solar Sul', subscription: 'sub_hom2', value: 1200.00, netValue: 1198.01, status: 'PENDING', dueDate: '2026-12-12', dateCreated: '2026-12-01', description: 'Assinatura Mensal' },
    { id: 'pay_unlinked', customer: 'cus_unlinked', customerName: 'Somente Asaas Sem Vinculo Ltda', subscription: null, value: 1100.00, netValue: 1098.01, status: 'PENDING', dueDate: '2026-12-18', dateCreated: '2026-12-01', description: 'Projeto Avulso Asaas' },
    // 10 cobranças de 9 clientes = 12.517,31
    { id: 'pay_o1', customer: 'cus_act_1', customerName: 'Cliente Ativo 01', subscription: 'sub_o1', value: 2000.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o2', customer: 'cus_act_2', customerName: 'Cliente Ativo 02', subscription: 'sub_o2', value: 1800.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o3', customer: 'cus_act_3', customerName: 'Cliente Ativo 03', subscription: 'sub_o3', value: 1753.50, status: 'PENDING', dueDate: '2026-12-15', description: 'Assinatura' },
    { id: 'pay_o4', customer: 'cus_act_4', customerName: 'Cliente Ativo 04', subscription: 'sub_o4', value: 1753.50, status: 'PENDING', dueDate: '2026-12-20', description: 'Assinatura' },
    { id: 'pay_o5', customer: 'cus_act_5', customerName: 'Cliente Ativo 05', subscription: 'sub_o5', value: 1500.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o6', customer: 'cus_act_6', customerName: 'Cliente Ativo 06', subscription: 'sub_o6', value: 1200.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o7', customer: 'cus_act_7', customerName: 'Cliente Ativo 07', subscription: 'sub_o7', value: 1000.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o8', customer: 'cus_act_8', customerName: 'Cliente Ativo 08', subscription: 'sub_o8', value: 800.00, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o9a', customer: 'cus_act_9', customerName: 'Cliente Ativo 09', subscription: 'sub_o9', value: 513.31, status: 'PENDING', dueDate: '2026-12-10', description: 'Assinatura' },
    { id: 'pay_o9b', customer: 'cus_act_9', customerName: 'Cliente Ativo 09', subscription: null, value: 197.00, status: 'PENDING', dueDate: '2026-12-15', description: 'Adicional' }
  ];

  // Assinaturas (incluindo sub_alfa já faturada em Dez/2026 para testar deduplicação + 2 vencendo em 30d!)
  const subscriptions = [
    { id: 'sub_alfa', customer: 'cus_alfa', customerName: 'Colégio Alfa Ltda', value: 4863.85, cycle: 'MONTHLY', nextDueDate: '2026-12-10', endDate: '2027-06-10', status: 'ACTIVE', description: 'PRESTAÇÃO DE SERVIÇOS DE MARKETING' },
    { id: 'sub_o3', customer: 'cus_act_3', customerName: 'Cliente Ativo 03', value: 1753.50, cycle: 'MONTHLY', nextDueDate: '2026-12-15', endDate: '2026-12-15', status: 'ACTIVE', description: 'PRESTAÇÃO DE SERVIÇOS DE MARKETING' },
    { id: 'sub_o4', customer: 'cus_act_4', customerName: 'Cliente Ativo 04', value: 1753.50, cycle: 'MONTHLY', nextDueDate: '2026-12-20', endDate: '2026-12-20', status: 'ACTIVE', description: 'PRESTAÇÃO DE SERVIÇOS DE MARKETING' }
  ];

  // 3 receitas fora do Asaas somando R$ 6.229,28:
  // - Blue Holding fixedFee automático: R$ 3.500,00
  // - Blue Holding dividendos extra: R$ 1.589,28
  // - Colégio Alfa assessoria comercial: R$ 1.140,00
  const extraRevenues = [
    { id: 'rev_div', clientId: 'cli-blue', description: 'Distribuição de lucros trimestral', category: 'Dividendos / Participação', amount: 1589.28, recurrence: 'once', startMonth: '2026-12', monthsCount: 1 },
    { id: 'rev_cpr', clientId: 'cli-alfa', description: 'Assessoria Comercial', category: 'Assessoria / Consultoria', amount: 1140.00, recurrence: 'period', startMonth: '2026-12', monthsCount: 3 }
  ];

  const entries = [
    { id: 'ent-1', clientId: 'cli-alfa', date: '2026-11-18', description: 'Landing Page Matrículas', type: 'Landing Page / Site', requester: 'Matheus', hours: 6.5, billable: true, status: 'Finalizado' },
    { id: 'ent-2', clientId: 'cli-alfa', date: '2026-11-22', description: 'Reunião Comercial', type: 'Digital', requester: 'Matheus', hours: 2.25, billable: false, status: 'Finalizado' }
  ];

  const freelancers = [
    { id: 'fr-1', name: 'Carlos Designer', specialty: 'Design', hourlyRate: 90, isActive: true }
  ];

  const freelancerTasks = [
    { id: 'ft-1', freelancerId: 'fr-1', clientId: 'cli-alfa', title: 'Arte Campanha Dezembro', category: 'Digital', hours: 4.5, status: 'delivered', requestDate: '2026-12-01', expectedDueDate: '2026-12-05', actualDeliveryDate: '2026-12-04', refDate: '2026-12-04', paymentDate: null, paymentValue: null }
  ];

  return {
    core: {
      clients,
      entries,
      freelancers,
      freelancerTasks,
      extraRevenues,
      expenses: [{ id: 'exp-1', description: 'Servidor VPS', category: 'Ferramentas / Software (SaaS)', amount: 250, recurrence: 'monthly', startMonth: '2026-01' }],
      excludedSubs: [],
      cancelledSubs: [],
      boardMap: { 'Colégio Alfa': 'cli-alfa' },
      settingsMap: {
        raffa_provider_iss_rate: '2.643981',
        raffa_asaas_auto_nfe: 'true',
        raffa_asaas_national_portal: 'true',
        raffa_service_categories_v1: ['Digital', 'Landing Page / Site'],
        raffa_revenue_categories_v1: ['Assessoria / Consultoria', 'Dividendos / Participação'],
        raffa_expense_categories_v1: ['Ferramentas / Software (SaaS)']
      }
    },
    asaas: {
      configured: true,
      env: 'sandbox',
      sourceState: 'synced',
      syncedAt: '2026-12-07T12:00:00.000Z',
      latencyMs: 12,
      customersMap,
      subscriptions,
      payments
    }
  };
}

let simulateSourceFailure = false;
const frozen = buildFrozenDataset();

const handlers = createMcpAndAiHandlers({
  getServerSupabase: () => { throw new Error('Should not touch real DB in unit test'); },
  getServerSettingsMap: async () => ({}),
  encryptSecret: (s) => `enc:${s}`,
  decryptSecretWithMeta: (s) => ({ value: s.replace(/^enc:/, ''), usedLegacyKey: false }),
  maskSecretToken: (s) => `${s.slice(0, 6)}***`,
  resolveAsaasConfigOnServer: async () => ({ token: 'mock', env: 'sandbox', source: 'env' }),
  requireAdminSession: () => { throw Object.assign(new Error('Unauthorized'), { statusCode: 401 }); },
  readRawBodyBuffer: (req) => new Promise((resolve) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  }),
  testDataProvider: async ({ type }) => {
    if (simulateSourceFailure) return { error: 'Simulated upstream outage' };
    return type === 'core' ? frozen.core : frozen.asaas;
  },
  testIdentitiesProvider: async () => ([
    { id: 'agent-ro', label: 'Agente Somente Leitura', tenantId: 'mhb-raffa', apiKey: READ_ONLY_KEY, enabled: true, source: 'test', scopes: ['read'], stats: {} },
    { id: 'agent-op', label: 'Agente Operacional & Cobrança', tenantId: 'mhb-raffa', apiKey: OPERATOR_KEY, enabled: true, source: 'test', scopes: ['read', 'write_operational', 'billing_issue'], stats: {} }
  ])
});

async function runTests() {
  const srv = http.createServer(async (req, res) => {
    const cleanUrl = (req.url || '').split('?')[0];
    try {
      if (cleanUrl === '/api/mcp') return await handlers.handleMcpProtocolRequest(req, res);
      if (cleanUrl.startsWith('/api/ai/')) return await handlers.handleAiRestRequest(req, res, req.url);
      res.writeHead(404);
      res.end();
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: { code: err.code || 'ERROR', message: err.message } }));
    }
  });

  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;

  const mcpCall = async (apiKey, method, params = {}, id = 1) => {
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    // 1. Initialize & tools/list com 2 identidades de escopos diferentes
    const initRes = await mcpCall(READ_ONLY_KEY, 'initialize', { protocolVersion: '2025-03-26' });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.body.result.serverInfo.version, '2.0.0');

    const roTools = await mcpCall(READ_ONLY_KEY, 'tools/list');
    const opTools = await mcpCall(OPERATOR_KEY, 'tools/list');
    assert.ok(opTools.body.result.tools.length > roTools.body.result.tools.length, 'Operator must see more tools than read-only');
    assert.ok(!roTools.body.result.tools.some(t => t.name === 'commit_invoice_billing'), 'Read-only must NOT see commit_invoice_billing');

    // 2. Agente somente-leitura tentando invocar commit_invoice_billing DIRETAMENTE -> FORBIDDEN_SCOPE!
    const forbiddenRes = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'commit_invoice_billing',
      arguments: { previewId: 'prv_fake', idempotencyKey: 'k1', confirmAmountCents: 1000 }
    });
    assert.equal(forbiddenRes.body.result.isError, true);
    assert.equal(forbiddenRes.body.result.structuredContent.error.code, 'FORBIDDEN_SCOPE');

    // 3. list_clients (bug antigo retornava 0 -> agora retorna 16 ativos / 17 total)
    const clientsRes = await mcpCall(READ_ONLY_KEY, 'tools/call', { name: 'list_clients', arguments: { activeOnly: true } });
    assert.equal(clientsRes.body.result.isError, false);
    assert.equal(clientsRes.body.result.structuredContent.totalClients, 16);
    const allClientsRes = await mcpCall(READ_ONLY_KEY, 'tools/call', { name: 'list_clients', arguments: { activeOnly: false } });
    assert.equal(allClientsRes.body.result.structuredContent.totalClients, 17);

    // 4. Bug do zero em get_financial_summary (monthsPast=0, monthsFuture=0 -> EXATAMENTE 1 mês!)
    const oneMonth = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'get_financial_summary',
      arguments: { month: '2026-12', monthsPast: 0, monthsFuture: 0 }
    });
    assert.equal(oneMonth.body.result.structuredContent.months.length, 1);
    assert.equal(oneMonth.body.result.structuredContent.months[0].month, '2026-12');
    const defaultMonths = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'get_financial_summary',
      arguments: { month: '2026-12' }
    });
    assert.equal(defaultMonths.body.result.structuredContent.months.length, 10); // -3 a +6

    // 5. CASO DE ACEITAÇÃO HISTÓRICO 07/12/2026:
    //    17 cobranças Asaas de 14 clientes = R$ 25.149,51 + 3 fora Asaas = R$ 6.229,28 -> R$ 31.378,79
    const billingAll = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'get_billing_by_client',
      arguments: { month: '2026-12', includeOffAsaas: true, limit: 5 }
    });
    const bData = billingAll.body.result.structuredContent;
    assert.equal(bData.summary.bySource.asaasIssued.count, 17);
    assert.equal(bData.summary.bySource.asaasIssued.amount, 25149.51);
    assert.equal(bData.summary.bySource.offAsaas.count, 3);
    assert.equal(bData.summary.bySource.offAsaas.amount, 6229.28);
    assert.equal(bData.summary.totalAmount, 31378.79);
    // Deduplicação de assinatura já faturada (sub_alfa já tem pay_alfa_1 -> 0 projeções duplicadas!)
    assert.equal(bData.summary.bySource.subscriptionProjection.count, 0);
    // Paginação sobre o agrupamento completo (total 15 clientes, página 1 retorna 5 + nextCursor)
    assert.equal(bData.returnedCount, 5);
    assert.ok(bData.nextCursor, 'Must return nextCursor when paginated');
    // Unlinked Asaas-only preservado em bucket próprio
    assert.equal(bData.summary.unlinkedBuckets.asaasOnlyUnlinked.amount, 1100);

    // Cliente Alfa: R$ 7.833,85 Asaas + R$ 1.140,00 fora Asaas
    const alfa = bData.clients.find(c => c.localClientId === 'cli-alfa');
    assert.equal(alfa.asaasSubtotal, 7833.85);
    assert.equal(alfa.offAsaasSubtotal, 1140);
    assert.equal(alfa.totalAmount, 8973.85);

    // Cliente Beta (consulta exclusiva do Asaas -> R$ 998,35!)
    const betaAsaasOnly = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'get_billing_by_client',
      arguments: { month: '2026-12', clientId: 'cli-beta', includeOffAsaas: false }
    });
    assert.equal(betaAsaasOnly.body.result.structuredContent.summary.totalAmount, 998.35);
    assert.equal(betaAsaasOnly.body.result.structuredContent.clients[0].chargesCount, 2);

    // 6. Homônimos retornam ambiguousCandidates (sem vincular automaticamente por nome)
    const homonymRes = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'list_charges',
      arguments: { month: '2026-12', search: 'Grupo Solar' }
    });
    assert.equal(homonymRes.body.result.structuredContent.ambiguousCandidates.length, 2);

    // 7. Reconciliação Dashboard Competência (R$ 27.725,53) vs Financeiro (R$ 31.378,79)
    const dashRes = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'get_dashboard_metrics',
      arguments: { month: '2026-12' }
    });
    const dData = dashRes.body.result.structuredContent;
    assert.equal(dData.reconciliation.dashboardCompetenceTotal, 27725.53);
    assert.equal(dData.reconciliation.financialCashflowTotal, 31378.79);

    // 8. Planyway CSV 3 etapas: análise sem gravar (detecta duplicidade exata!) + commit idempotente
    const csvSample = [
      'Quadro,Cartão,Duração,Data,Membro',
      'Colégio Alfa,Landing Page Matrículas,6.5,2026-11-18,Matheus',
      'Colégio Alfa,Nova Demanda Dezembro,2.5,2026-12-06,Matheus'
    ].join('\n');
    const planyPrev = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'analyze_planyway_csv',
      arguments: { csvContent: csvSample, fileName: 'teste.csv' }
    });
    const pData = planyPrev.body.result.structuredContent;
    assert.equal(pData.summary.duplicateRowsCount, 1);
    assert.equal(pData.summary.validRowsCount, 1);
    assert.equal(pData.readyToConfirm, true);

    const commit1 = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'commit_planyway_import',
      arguments: { previewId: pData.previewId, idempotencyKey: 'plany-idemp-1' }
    });
    assert.equal(commit1.body.result.structuredContent.insertedCount, 1);
    const commitReplay = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'commit_planyway_import',
      arguments: { previewId: pData.previewId, idempotencyKey: 'plany-idemp-1' }
    });
    assert.equal(commitReplay.body.result.structuredContent.idempotentReplay, true);

    // 9. Prévia de Demonstrativo (zero efeitos externos) + Confirmação com escopo billing_issue + proteção de valor
    const invPrev = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'preview_invoice_statement',
      arguments: { clientId: 'cli-alfa', month: '2026-11', dueDate: '2026-12-10' }
    });
    const iData = invPrev.body.result.structuredContent;
    assert.equal(iData.externalEffectsExecuted, false);
    assert.equal(iData.financialComposition.asaasChargeAmount, 1300); // 6.5h * 200
    assert.equal(iData.predictedExternalEffects.nfseScheduling.retainIssByTomador, true);

    const badAmount = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'commit_invoice_billing',
      arguments: { previewId: iData.previewId, idempotencyKey: 'bill-1', confirmAmountCents: 99999 }
    });
    assert.equal(badAmount.body.result.isError, true);
    assert.equal(badAmount.body.result.structuredContent.error.code, 'AMOUNT_MISMATCH');

    const goodBill = await mcpCall(OPERATOR_KEY, 'tools/call', {
      name: 'commit_invoice_billing',
      arguments: { previewId: iData.previewId, idempotencyKey: 'bill-1', confirmAmountCents: 130000 }
    });
    assert.equal(goodBill.body.result.isError, false);
    assert.equal(goodBill.body.result.structuredContent.amount, 1300);

    // 10. Fechamento de Prestador (prévia sem efeito externo)
    const freelaPrev = await mcpCall(READ_ONLY_KEY, 'tools/call', {
      name: 'preview_freelancer_closing',
      arguments: { freelancerName: 'Carlos' }
    });
    assert.equal(freelaPrev.body.result.structuredContent.summary.totalAmount, 405); // 4.5h * 90

    // 11. Falha de fonte NUNCA vira lista vazia bem-sucedida!
    simulateSourceFailure = true;
    const outageRes = await mcpCall(READ_ONLY_KEY, 'tools/call', { name: 'list_clients', arguments: {} });
    assert.equal(outageRes.body.result.isError, true);
    assert.equal(outageRes.body.result.structuredContent.error.code, 'SOURCE_UNAVAILABLE');
    assert.equal(outageRes.body.result.structuredContent.error.retryable, true);
    simulateSourceFailure = false;

    console.log('✅ ALL 11 END-TO-END MCP PARITY, BILLING, SCOPE, IDEMPOTENCY & OUTAGE TESTS PASSED!');
  } finally {
    srv.close();
  }
}

runTests().catch(err => {
  console.error('❌ MCP TEST SUITE FAILED:', err);
  process.exit(1);
});
