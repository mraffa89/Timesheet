import assert from 'node:assert/strict';
import { createStagingServer } from '../server/staging/qaServer.mjs';

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

// Lightweight JSON Schema subset validator for MCP outputSchema verification
function validateOutputSchema(schema, data, path = '$') {
  assert.ok(schema && typeof schema === 'object', `Schema ausente em ${path}`);
  if (schema.type === 'object') {
    assert.ok(data && typeof data === 'object' && !Array.isArray(data), `Esperado object em ${path}, obtido ${typeof data}`);
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        assert.ok(Object.prototype.hasOwnProperty.call(data, key), `Campo obrigatório "${key}" ausente em ${path}`);
      }
    }
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [k, propSchema] of Object.entries(schema.properties)) {
        if (data[k] === undefined || data[k] === null) continue;
        if (propSchema.type === 'string') assert.equal(typeof data[k], 'string', `Esperado string em ${path}.${k}`);
        else if (propSchema.type === 'number' || propSchema.type === 'integer') assert.equal(typeof data[k], 'number', `Esperado number em ${path}.${k}`);
        else if (propSchema.type === 'boolean') assert.equal(typeof data[k], 'boolean', `Esperado boolean em ${path}.${k}`);
        else if (propSchema.type === 'array') assert.ok(Array.isArray(data[k]), `Esperado array em ${path}.${k}`);
        else if (propSchema.type === 'object') assert.ok(typeof data[k] === 'object' && !Array.isArray(data[k]), `Esperado object em ${path}.${k}`);
      }
    }
  }
}

async function run() {
  const staging = createStagingServer({ port: 0 });
  const { url } = await staging.start();
  const { aRead, aOperator, bOperator } = staging.tokens;

  let rpcSeq = 1;
  async function mcpRequest(method, params = {}, { token = aOperator, headers = {} } = {}) {
    const t0 = Date.now();
    const res = await fetch(`${url}/api/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...headers
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq++, method, params })
    });
    const elapsedMs = Date.now() - t0;
    const json = await res.json();
    return { status: res.status, elapsedMs, json };
  }

  async function callTool(name, args = {}, opts = {}) {
    const { status, elapsedMs, json } = await mcpRequest('tools/call', { name, arguments: args }, opts);
    assert.equal(status, 200, `HTTP inesperado em ${name}: ${status}`);
    const payload = json.result?.structuredContent;
    const isError = Boolean(json.result?.isError);
    return { isError, payload, elapsedMs, raw: json };
  }

  const evidence = {};

  try {
    // ── Preparação & Capacidades ─────────────────────────────────────────
    const initRes = await mcpRequest('initialize', {}, { token: aOperator });
    assert.equal(initRes.json.result.serverInfo.version, '2.1.0');

    const toolsListOp = await mcpRequest('tools/list', {}, { token: aOperator });
    const toolsOp = toolsListOp.json.result.tools;
    assert.ok(toolsOp.length >= 26, `Esperado >= 26 tools para operador, obtido ${toolsOp.length}`);
    const schemaByTool = new Map();
    for (const tool of toolsOp) {
      assert.ok(tool.outputSchema && tool.outputSchema.type === 'object', `Tool "${tool.name}" sem outputSchema`);
      schemaByTool.set(tool.name, tool.outputSchema);
    }

    const toolsListRead = await mcpRequest('tools/list', {}, { token: aRead });
    const readToolNames = toolsListRead.json.result.tools.map(t => t.name);
    assert.ok(!readToolNames.includes('upsert_client'), 'Leitor não deve ver upsert_client no tools/list');
    assert.ok(!readToolNames.includes('commit_invoice_billing'), 'Leitor não deve ver commit_invoice_billing no tools/list');

    const cap = await callTool('get_capabilities', {}, { token: aOperator });
    assert.equal(cap.isError, false);
    validateOutputSchema(schemaByTool.get('get_capabilities'), cap.payload);
    assert.equal(cap.payload.server.version, '2.1.0');
    assert.equal(cap.payload.tenantId, 'qa-empresa-a');
    assert.equal(cap.payload.environment, 'staging');
    assert.ok(cap.payload.dataTopology.canonicalDatabase);
    evidence.capabilities = { version: cap.payload.server.version, tenantId: cap.payload.tenantId, toolsCount: cap.payload.availableToolsCount, requestId: cap.payload.requestId };

    // ── Regressão v2.0.0: 7 ferramentas originais + monthsPast=0/monthsFuture=0 ─
    const finZero = await callTool('get_financial_summary', { month: '2026-12', monthsPast: 0, monthsFuture: 0 }, { token: aRead });
    assert.equal(finZero.isError, false);
    validateOutputSchema(schemaByTool.get('get_financial_summary'), finZero.payload);
    assert.equal(finZero.payload.months.length, 1, 'monthsPast=0 & monthsFuture=0 deve retornar exatamente 1 mês');
    assert.equal(finZero.payload.months[0].month, '2026-12');

    // ── ITEM 1: DRE para períodos menores que o mês ──────────────────────
    const dreFull = await callTool('get_dre_breakdown', { startDate: '2026-12-01', endDate: '2026-12-31', includeRecords: true }, { token: aRead });
    const dreP1 = await callTool('get_dre_breakdown', { startDate: '2026-12-01', endDate: '2026-12-05', includeRecords: true }, { token: aRead });
    const dreP2 = await callTool('get_dre_breakdown', { startDate: '2026-12-06', endDate: '2026-12-25', includeRecords: true }, { token: aRead });
    const dreP3 = await callTool('get_dre_breakdown', { startDate: '2026-12-26', endDate: '2026-12-31', includeRecords: true }, { token: aRead });

    for (const r of [dreFull, dreP1, dreP2, dreP3]) {
      assert.equal(r.isError, false);
      validateOutputSchema(schemaByTool.get('get_dre_breakdown'), r.payload);
    }

    const sumRevCents = dreP1.payload.dre.grossRevenueCents + dreP2.payload.dre.grossRevenueCents + dreP3.payload.dre.grossRevenueCents;
    const sumExpCents = dreP1.payload.dre.totalExpensesCents + dreP2.payload.dre.totalExpensesCents + dreP3.payload.dre.totalExpensesCents;
    const sumNetCents = dreP1.payload.dre.netProfitCents + dreP2.payload.dre.netProfitCents + dreP3.payload.dre.netProfitCents;

    assert.equal(sumRevCents, dreFull.payload.dre.grossRevenueCents, 'Receita dos subperíodos deve recompor o mês em centavos');
    assert.equal(sumExpCents, dreFull.payload.dre.totalExpensesCents, 'Despesas dos subperíodos devem recompor o mês em centavos exatos');
    assert.equal(sumNetCents, dreFull.payload.dre.netProfitCents, 'Resultado líquido dos subperíodos deve recompor o mês em centavos');
    // Verifica que a referência mensal integral é marcada como NÃO aditiva
    assert.equal(dreP1.payload.nonAdditiveMonthlyReference.isAdditive, false);
    // Verifica que despesas pontuais respeitam os limites (01/12 e 05/12 só em P1; 26/12 e 31/12 só em P3; nenhuma em P2)
    const p1Ids = dreP1.payload.drillDown.manualExpenseRecords.map(e => e.id);
    const p2Ids = dreP2.payload.drillDown.manualExpenseRecords.map(e => e.id);
    const p3Ids = dreP3.payload.drillDown.manualExpenseRecords.map(e => e.id);
    assert.ok(p1Ids.includes('exp_qa_01') && p1Ids.includes('exp_qa_05') && !p1Ids.includes('exp_qa_26'));
    assert.ok(!p2Ids.includes('exp_qa_01') && !p2Ids.includes('exp_qa_05') && !p2Ids.includes('exp_qa_26') && !p2Ids.includes('exp_qa_31'));
    assert.ok(p3Ids.includes('exp_qa_26') && p3Ids.includes('exp_qa_31') && !p3Ids.includes('exp_qa_01'));
    // Verifica arredondamento exato da recorrente de R$ 100,00 (10000 centavos)
    const roundRecSum = [dreP1, dreP2, dreP3]
      .map(d => d.payload.drillDown.manualExpenseRecords.find(e => e.id === 'exp_qa_rec_round')?.amountCents || 0)
      .reduce((a, b) => a + b, 0);
    assert.equal(roundRecSum, 10000, 'Recorrente de R$ 100,00 deve somar exatamente 10000 centavos nos 3 subperíodos');
    evidence.item1 = {
      fullExpensesCents: dreFull.payload.dre.totalExpensesCents,
      subperiodsExpensesCents: [dreP1.payload.dre.totalExpensesCents, dreP2.payload.dre.totalExpensesCents, dreP3.payload.dre.totalExpensesCents],
      roundRecSumCents: roundRecSum,
      requestId: dreFull.payload.requestId
    };

    // ── ITEM 2: Renovações, expiração e MRR ──────────────────────────────
    const subs = await callTool('list_subscriptions', { asOfDate: '2026-12-07', windowDays: 30 }, { token: aRead });
    assert.equal(subs.isError, false);
    validateOutputSchema(schemaByTool.get('list_subscriptions'), subs.payload);
    // Apenas sub_qa_active_soon (R$ 1500) deve entrar em activeMrrAtRisk!
    assert.equal(subs.payload.summary.activeMrrAtRiskCents, 150000, 'activeMrrAtRisk deve conter apenas ACTIVE não cancelada e não renovada');
    // sub_qa_expired_in_win (R$ 2641,50) deve ir para expiredUnrenewedMonthlyValueCents!
    assert.equal(subs.payload.summary.expiredUnrenewedMonthlyValueCents, 264150, 'EXPIRED não renovada deve ficar separada em expiredUnrenewedMonthlyValue');
    const alreadyRen = subs.payload.subscriptions.find(s => s.subscriptionId === 'sub_qa_already_renewed_old');
    assert.equal(alreadyRen.derivedClassification, 'already_renewed');
    assert.equal(alreadyRen.renewedBySubscriptionId, 'sub_qa_already_renewed_new');
    const cancelledSub = subs.payload.subscriptions.find(s => s.subscriptionId === 'sub_qa_cancelled');
    assert.equal(cancelledSub.derivedClassification, 'cancelled');

    const alerts = await callTool('get_financial_alerts', { asOfDate: '2026-12-07', windowDays: 30 }, { token: aRead });
    assert.equal(alerts.isError, false);
    validateOutputSchema(schemaByTool.get('get_financial_alerts'), alerts.payload);
    assert.equal(alerts.payload.activeMrrAtRiskCents, 150000);
    assert.equal(alerts.payload.expiredUnrenewedCount, 1);

    const execOverview = await callTool('get_executive_overview', { month: '2026-12', asOfDate: '2026-12-07', windowDays: 30 }, { token: aRead });
    assert.equal(execOverview.isError, false);
    validateOutputSchema(schemaByTool.get('get_executive_overview'), execOverview.payload);
    assert.equal(execOverview.payload.alertsSummary.activeMrrAtRisk30d, 1500);
    evidence.item2 = {
      activeMrrAtRisk: subs.payload.summary.activeMrrAtRisk,
      expiredUnrenewedMonthlyValue: subs.payload.summary.expiredUnrenewedMonthlyValue,
      alreadyRenewedBy: alreadyRen.renewedBySubscriptionId,
      requestId: subs.payload.requestId
    };

    // ── ITEM 3: Planyway em 3 etapas com política explícita de importação parcial ─
    const csvContent = [
      'Board,Card,Start Date,Duration,Member',
      'Board Solar Norte,Nova Tarefa Valida QA,2026-12-18,2.5,Ana QA',
      'Board Solar Norte,Tarefa Ja Importada,2026-12-10,4,Planyway',
      'Board Desconhecido,Tarefa Sem Mapeamento,2026-12-19,1.5,Ana QA'
    ].join('\n');

    const plAnalyzeStrict = await callTool('analyze_planyway_csv', { csvContent, allowPartial: false }, { token: aOperator });
    assert.equal(plAnalyzeStrict.isError, false);
    validateOutputSchema(schemaByTool.get('analyze_planyway_csv'), plAnalyzeStrict.payload);
    assert.equal(plAnalyzeStrict.payload.readyToConfirm, false, 'allowPartial=false deve bloquear confirmação quando há linha inválida/não mapeada');
    assert.equal(plAnalyzeStrict.payload.summary.willImportCount, 1);
    assert.equal(plAnalyzeStrict.payload.summary.willIgnoreDuplicateCount, 1);
    assert.equal(plAnalyzeStrict.payload.summary.blockedInvalidCount, 1);

    // Tentar commit com prévia bloqueada deve falhar
    const plCommitBlocked = await callTool('commit_planyway_import', {
      previewId: plAnalyzeStrict.payload.previewId,
      idempotencyKey: 'planyway-qa-blocked-1'
    }, { token: aOperator });
    assert.equal(plCommitBlocked.isError, true);
    assert.equal(plCommitBlocked.payload.error.code, 'PREVIEW_NOT_READY');

    // Reanalisar com allowPartial: true
    const plAnalyzePartial = await callTool('analyze_planyway_csv', { csvContent, allowPartial: true }, { token: aOperator });
    assert.equal(plAnalyzePartial.isError, false);
    assert.equal(plAnalyzePartial.payload.readyToConfirm, true);

    // Simular mappingsHash obsoleto -> PREVIEW_MISMATCH
    const plStaleHash = await callTool('commit_planyway_import', {
      previewId: plAnalyzePartial.payload.previewId,
      idempotencyKey: 'planyway-qa-stale-1',
      allowPartial: true,
      mappingsHash: 'hash_obsoleto_invalido',
      approvedValidLineNumbers: plAnalyzePartial.payload.validLineNumbers
    }, { token: aOperator });
    assert.equal(plStaleHash.isError, true);
    assert.equal(plStaleHash.payload.error.code, 'PREVIEW_MISMATCH');

    // Confirmar parcial explicitamente com linhas aprovadas + mappingsHash válido
    const plCommitOk = await callTool('commit_planyway_import', {
      previewId: plAnalyzePartial.payload.previewId,
      idempotencyKey: 'planyway-qa-ok-1',
      allowPartial: true,
      mappingsHash: plAnalyzePartial.payload.mappingsHash,
      approvedValidLineNumbers: plAnalyzePartial.payload.validLineNumbers
    }, { token: aOperator });
    assert.equal(plCommitOk.isError, false);
    validateOutputSchema(schemaByTool.get('commit_planyway_import'), plCommitOk.payload);
    assert.equal(plCommitOk.payload.insertedCount, 1);
    assert.equal(plCommitOk.payload.totalHoursInserted, 2.5);

    // Replay idempotente
    const plCommitReplay = await callTool('commit_planyway_import', {
      previewId: plAnalyzePartial.payload.previewId,
      idempotencyKey: 'planyway-qa-ok-1',
      allowPartial: true,
      mappingsHash: plAnalyzePartial.payload.mappingsHash,
      approvedValidLineNumbers: plAnalyzePartial.payload.validLineNumbers
    }, { token: aOperator });
    assert.equal(plCommitReplay.isError, false);
    assert.equal(plCommitReplay.payload.idempotentReplay, true);
    assert.deepEqual(plCommitReplay.payload.insertedEntryIds, plCommitOk.payload.insertedEntryIds);

    // Consulta posterior por importId
    const plResult = await callTool('get_planyway_import_result', { importId: plCommitOk.payload.importId }, { token: aRead });
    assert.equal(plResult.isError, false);
    validateOutputSchema(schemaByTool.get('get_planyway_import_result'), plResult.payload);
    assert.equal(plResult.payload.insertedCount, 1);

    // Reanálise do mesmo CSV deve detectar a linha recém-importada como duplicata
    const plReanalyze = await callTool('analyze_planyway_csv', { csvContent, allowPartial: true }, { token: aOperator });
    assert.equal(plReanalyze.payload.summary.willImportCount, 0);
    assert.equal(plReanalyze.payload.summary.willIgnoreDuplicateCount, 2);
    evidence.item3 = {
      importId: plCommitOk.payload.importId,
      insertedCount: plCommitOk.payload.insertedCount,
      reanalyzeDuplicates: plReanalyze.payload.summary.willIgnoreDuplicateCount,
      requestId: plCommitOk.payload.requestId
    };

    // ── ITEM 4: Latência, falha de fonte e recuperação ───────────────────
    // Aquecer janela dezembro via list_charges
    const chargesDec = await callTool('list_charges', { month: '2026-12' }, { token: aRead });
    assert.equal(chargesDec.isError, false);
    validateOutputSchema(schemaByTool.get('list_charges'), chargesDec.payload);

    const chargeLatencies = [];
    for (let i = 0; i < 5; i++) {
      const cHit = await callTool('get_charge', { chargeId: 'pay_qa_dec_01' }, { token: aRead });
      assert.equal(cHit.isError, false);
      validateOutputSchema(schemaByTool.get('get_charge'), cHit.payload);
      chargeLatencies.push(cHit.elapsedMs);
    }

    // Cobrança fora da janela carregada com cacheOnly=true -> OUT_OF_LOADED_WINDOW
    const cOutWin = await callTool('get_charge', { chargeId: 'pay_qa_old_2025', cacheOnly: true }, { token: aRead });
    assert.equal(cOutWin.isError, true);
    assert.equal(cOutWin.payload.error.code, 'OUT_OF_LOADED_WINDOW');

    // Mesma cobrança antiga com lookup direto (cacheOnly=false) -> encontrada!
    const cDirectOld = await callTool('get_charge', { chargeId: 'pay_qa_old_2025', cacheOnly: false }, { token: aRead });
    assert.equal(cDirectOld.isError, false);
    assert.equal(cDirectOld.payload.charge.providerChargeId, 'pay_qa_old_2025');

    // Cobrança inexistente -> NOT_FOUND
    const cMissing = await callTool('get_charge', { chargeId: 'pay_inexistente_999' }, { token: aRead });
    assert.equal(cMissing.isError, true);
    assert.equal(cMissing.payload.error.code, 'NOT_FOUND');

    // Falha injetada (Asaas offline / lento) -> erro estruturado retryable (nunca lista vazia!)
    const cOffline = await callTool('get_financial_alerts', { asOfDate: '2026-12-07' }, { token: aRead, headers: { 'X-QA-Inject-Fault': 'asaas_offline' } });
    assert.equal(cOffline.isError, true);
    assert.equal(cOffline.payload.error.code, 'ASAAS_SOURCE_UNAVAILABLE');
    assert.equal(cOffline.payload.error.retryable, true);

    const cTimeout = await callTool('get_charge', { chargeId: 'pay_qa_old_2025' }, { token: aRead, headers: { 'X-QA-Inject-Fault': 'asaas_slow' } });
    assert.equal(cTimeout.isError, true);
    assert.equal(cTimeout.payload.error.code, 'ASAAS_UPSTREAM_TIMEOUT');
    assert.equal(cTimeout.payload.error.retryable, true);

    const alertLatencies = [];
    for (let i = 0; i < 5; i++) {
      const aRun = await callTool('get_financial_alerts', { asOfDate: '2026-12-07' }, { token: aRead });
      assert.equal(aRun.isError, false);
      alertLatencies.push(aRun.elapsedMs);
    }
    evidence.item4 = {
      getChargeSamples: chargeLatencies.length,
      getChargeP50Ms: percentile(chargeLatencies, 50),
      getChargeP95Ms: percentile(chargeLatencies, 95),
      alertsSamples: alertLatencies.length,
      alertsP50Ms: percentile(alertLatencies, 50),
      alertsP95Ms: percentile(alertLatencies, 95),
      faultCodesVerified: ['OUT_OF_LOADED_WINDOW', 'NOT_FOUND', 'ASAAS_SOURCE_UNAVAILABLE', 'ASAAS_UPSTREAM_TIMEOUT']
    };

    // ── ITEM 5: Filtros de timesheet e schema MCP (outputSchema) ─────────
    const tsAll = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat' }, { token: aRead });
    const tsBill = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', billability: 'billable' }, { token: aRead });
    const tsInt = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', billability: 'internal' }, { token: aRead });
    const tsCat = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', category: 'Digital' }, { token: aRead });
    const tsComb = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', category: 'Digital', billability: 'billable' }, { token: aRead });
    const tsLegacyType = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', type: 'Digital' }, { token: aRead });
    const tsBadType = await callTool('get_timesheet_report', { month: '2026-12', type: 'billable' }, { token: aRead });

    for (const r of [tsAll, tsBill, tsInt, tsCat, tsComb, tsLegacyType]) {
      assert.equal(r.isError, false);
      validateOutputSchema(schemaByTool.get('get_timesheet_report'), r.payload);
    }
    assert.equal(tsAll.payload.totalHours, 27);
    assert.equal(tsBill.payload.totalHours, 24);
    assert.equal(tsInt.payload.totalHours, 3);
    assert.equal(tsCat.payload.totalHours, 25);
    assert.equal(tsComb.payload.totalHours, 22);
    assert.equal(tsLegacyType.payload.totalHours, 25);
    assert.equal(tsBadType.isError, true);
    assert.equal(tsBadType.payload.error.code, 'INVALID_FILTER_VALUE');
    evidence.item5 = {
      toolsWithOutputSchema: toolsOp.length,
      hoursBreakdown: { all: 27, billable: 24, internal: 3, digital: 25, digitalBillable: 22 },
      invalidTypeErrorCode: tsBadType.payload.error.code
    };

    // ── ITEM 6: Escritas de clientes, contratos, horas e tarefas ─────────
    const cliCreated = await callTool('upsert_client', {
      name: 'QA Operações',
      email: 'qa-operacoes@sandbox.invalid',
      contractType: 'hybrid',
      fixedFee: 2500,
      hoursIncluded: 15,
      hourlyRate: 160,
      effectiveFrom: '2026-12-01'
    }, { token: aOperator });
    assert.equal(cliCreated.isError, false);
    validateOutputSchema(schemaByTool.get('upsert_client'), cliCreated.payload);
    const qaOpClientId = cliCreated.payload.client.id;
    assert.equal(cliCreated.payload.client.version, 1);

    // Atualiza contrato com vigência futura e version correta
    const cliUpdated = await callTool('upsert_client', {
      clientId: qaOpClientId,
      fixedFee: 3000,
      hoursIncluded: 20,
      effectiveFrom: '2027-01-01',
      expectedVersion: 1
    }, { token: aOperator });
    assert.equal(cliUpdated.isError, false);
    assert.equal(cliUpdated.payload.client.version, 2);
    assert.equal(cliUpdated.payload.client.contractHistory.length, 2);

    // Conflito de concorrência otimista (expectedVersion obsoleta = 1)
    const cliConflict = await callTool('upsert_client', {
      clientId: qaOpClientId,
      fixedFee: 3200,
      expectedVersion: 1
    }, { token: aOperator });
    assert.equal(cliConflict.isError, true);
    assert.equal(cliConflict.payload.error.code, 'VERSION_CONFLICT');

    // Criar 2 lançamentos de horas
    const ent1 = await callTool('manage_timesheet_entries', {
      action: 'create',
      clientId: qaOpClientId, date: '2026-12-10', description: 'Setup QA 1', category: 'Digital', hours: 3, billable: true
    }, { token: aOperator });
    const ent2 = await callTool('manage_timesheet_entries', {
      action: 'create',
      clientId: qaOpClientId, date: '2026-12-11', description: 'Setup QA 2', category: 'Digital', hours: 2, billable: true
    }, { token: aOperator });
    assert.equal(ent1.isError, false);
    assert.equal(ent2.isError, false);

    // Editar 1 lançamento + preview/commit em lote afetando APENAS esses 2 IDs
    const batchPrev = await callTool('manage_timesheet_entries', {
      action: 'batch_preview',
      entryIds: [ent1.payload.entry.id, ent2.payload.entry.id],
      patch: { billable: false }
    }, { token: aOperator });
    assert.equal(batchPrev.isError, false);
    assert.equal(batchPrev.payload.affectedCount, 2);

    const batchCommit = await callTool('manage_timesheet_entries', {
      action: 'batch_commit',
      previewId: batchPrev.payload.previewId,
      idempotencyKey: 'batch-qa-1'
    }, { token: aOperator });
    assert.equal(batchCommit.isError, false);
    assert.equal(batchCommit.payload.updatedCount, 2);

    // Criar tarefa de prestador e testar transição de estado válida e inválida
    const tskCreate = await callTool('manage_freelancer_task', {
      action: 'create',
      freelancerId: 'freela_qa_1', clientId: qaOpClientId, title: 'Tarefa QA Ciclo', hours: 2, status: 'pending'
    }, { token: aOperator });
    assert.equal(tskCreate.isError, false);
    const tskId = tskCreate.payload.task.id;

    // Transição inválida: pending -> paid direto!
    const tskInvalid = await callTool('manage_freelancer_task', {
      action: 'update',
      taskId: tskId,
      status: 'paid',
      expectedVersion: 1
    }, { token: aOperator });
    assert.equal(tskInvalid.isError, true);
    assert.equal(tskInvalid.payload.error.code, 'INVALID_STATE_TRANSITION');

    // Transição válida: pending -> in_progress -> delivered
    const tskStep1 = await callTool('manage_freelancer_task', { action: 'update', taskId: tskId, status: 'in_progress', expectedVersion: 1 }, { token: aOperator });
    assert.equal(tskStep1.isError, false);
    const tskStep2 = await callTool('manage_freelancer_task', { action: 'update', taskId: tskId, status: 'delivered', expectedVersion: 2 }, { token: aOperator });
    assert.equal(tskStep2.isError, false);
    evidence.item6 = {
      createdClientId: qaOpClientId,
      contractHistoryCount: cliUpdated.payload.client.contractHistory.length,
      batchUpdatedIds: batchCommit.payload.updatedEntryIds,
      rejectedErrors: ['VERSION_CONFLICT', 'INVALID_STATE_TRANSITION']
    };

    // ── ITEM 7: Demonstrativo, PDF, cobrança Asaas e e-mail ──────────────
    const invPrev = await callTool('preview_invoice_statement', {
      clientName: 'QA Faturamento',
      month: '2026-12',
      dueDate: '2026-12-28',
      billingType: 'BOLETO',
      scheduleNfse: true,
      recipientEmail: 'qa-faturamento@sandbox.invalid'
    }, { token: aOperator });
    assert.equal(invPrev.isError, false);
    validateOutputSchema(schemaByTool.get('preview_invoice_statement'), invPrev.payload);
    assert.ok(invPrev.payload.pdfArtifact?.downloadPath, 'Prévia deve gerar artefato PDF recuperável');
    assert.equal(staging.externalLedger.asaasChargesByKey.size, 0, 'Prévia não pode criar cobrança externa');

    // Baixar PDF autorizado vs cross-tenant (Empresa B -> 404)
    const pdfResA = await fetch(`${url}${invPrev.payload.pdfArtifact.downloadPath}`, { headers: { Authorization: `Bearer ${aOperator}` } });
    assert.equal(pdfResA.status, 200);
    const pdfText = await pdfResA.text();
    assert.ok(pdfText.startsWith('%PDF-1.4'), 'Artefato PDF deve ser legível');
    const pdfResB = await fetch(`${url}${invPrev.payload.pdfArtifact.downloadPath}`, { headers: { Authorization: `Bearer ${bOperator}` } });
    assert.equal(pdfResB.status, 404, 'Empresa B não pode baixar artefato da Empresa A');

    // Simular perda de resposta após aceite externo -> retry reconcilia sem duplicar!
    const billLost = await callTool('commit_invoice_billing', {
      previewId: invPrev.payload.previewId,
      idempotencyKey: 'inv-bill-reconcile-1',
      confirmAmountCents: invPrev.payload.financialComposition.asaasChargeAmountCents
    }, { token: aOperator, headers: { 'X-QA-Inject-Fault': 'lost_response_after_accept' } });
    assert.equal(billLost.isError, true);
    assert.equal(billLost.payload.error.code, 'LOST_RESPONSE_AFTER_ACCEPT');

    const billReconciled = await callTool('commit_invoice_billing', {
      previewId: invPrev.payload.previewId,
      idempotencyKey: 'inv-bill-reconcile-1',
      confirmAmountCents: invPrev.payload.financialComposition.asaasChargeAmountCents
    }, { token: aOperator });
    assert.equal(billReconciled.isError, false);
    validateOutputSchema(schemaByTool.get('commit_invoice_billing'), billReconciled.payload);
    assert.equal(billReconciled.payload.reconciledAfterLostResponse, true);
    assert.equal(staging.externalLedger.asaasChargesByKey.size, 1, 'Reconciliação deve manter exatamente 1 cobrança');

    // Disparo de e-mail separado + replay idempotente
    const mailOk = await callTool('commit_invoice_email', {
      previewId: invPrev.payload.previewId,
      chargeId: billReconciled.payload.providerChargeId,
      idempotencyKey: 'inv-mail-1',
      confirmRecipientEmail: 'qa-faturamento@sandbox.invalid'
    }, { token: aOperator });
    assert.equal(mailOk.isError, false);
    validateOutputSchema(schemaByTool.get('commit_invoice_email'), mailOk.payload);
    const mailReplay = await callTool('commit_invoice_email', {
      previewId: invPrev.payload.previewId,
      chargeId: billReconciled.payload.providerChargeId,
      idempotencyKey: 'inv-mail-1',
      confirmRecipientEmail: 'qa-faturamento@sandbox.invalid'
    }, { token: aOperator });
    assert.equal(mailReplay.payload.idempotentReplay, true);
    assert.equal(staging.externalLedger.emails.length, 1);
    evidence.item7 = {
      previewId: invPrev.payload.previewId,
      pdfArtifactId: invPrev.payload.pdfArtifact.artifactId,
      providerChargeId: billReconciled.payload.providerChargeId,
      reconciledAfterLostResponse: true,
      emailMessageId: mailOk.payload.messageId
    };

    // ── ITEM 8: Prestadores, fechamento, PDF/CSV, registro admin e notificação ─
    const freelaPrev = await callTool('preview_freelancer_closing', {
      freelancerName: 'QA Prestador',
      taskIds: ['tsk_qa_1', 'tsk_qa_2']
    }, { token: aOperator });
    assert.equal(freelaPrev.isError, false);
    validateOutputSchema(schemaByTool.get('preview_freelancer_closing'), freelaPrev.payload);
    assert.equal(freelaPrev.payload.summary.tasksCount, 2);
    assert.equal(freelaPrev.payload.summary.totalAmountCents, 85000);

    // Baixar CSV e PDF autorizados e verificar valores
    const csvRes = await fetch(`${url}${freelaPrev.payload.artifacts.csv.downloadPath}`, { headers: { Authorization: `Bearer ${aOperator}` } });
    assert.equal(csvRes.status, 200);
    const csvBody = await csvRes.text();
    assert.ok(csvBody.includes('tsk_qa_1') && csvBody.includes('500.00') && csvBody.includes('350.00'));

    // Registrar pagamento administrativo (bankTransferExecuted === false)
    const payRec = await callTool('commit_freelancer_payment_record', {
      previewId: freelaPrev.payload.previewId,
      idempotencyKey: 'freela-pay-1',
      paymentDate: '2026-12-07',
      receiptRef: 'rcp_qa_sandbox_001'
    }, { token: aOperator });
    assert.equal(payRec.isError, false);
    validateOutputSchema(schemaByTool.get('commit_freelancer_payment_record'), payRec.payload);
    assert.equal(payRec.payload.bankTransferExecuted, false);
    assert.equal(payRec.payload.paidAmountCents, 85000);

    // Replay idempotente
    const payReplay = await callTool('commit_freelancer_payment_record', {
      previewId: freelaPrev.payload.previewId,
      idempotencyKey: 'freela-pay-1',
      paymentDate: '2026-12-07',
      receiptRef: 'rcp_qa_sandbox_001'
    }, { token: aOperator });
    assert.equal(payReplay.payload.idempotentReplay, true);

    // Notificação separada
    const notifyOk = await callTool('commit_freelancer_notification', {
      previewId: freelaPrev.payload.previewId,
      idempotencyKey: 'freela-notify-1',
      channel: 'whatsapp',
      destination: '5511999990099'
    }, { token: aOperator });
    assert.equal(notifyOk.isError, false);
    validateOutputSchema(schemaByTool.get('commit_freelancer_notification'), notifyOk.payload);
    evidence.item8 = {
      paidAmountCents: payRec.payload.paidAmountCents,
      bankTransferExecuted: payRec.payload.bankTransferExecuted,
      pdfArtifactId: freelaPrev.payload.artifacts.pdf.artifactId,
      csvArtifactId: freelaPrev.payload.artifacts.csv.artifactId,
      notificationId: notifyOk.payload.messageId
    };

    // ── ITEM 9: Escopos, isolamento multiempresa, concorrência e auditoria ─
    // Leitor chamando escrita diretamente -> FORBIDDEN_SCOPE
    const readBlocked = await callTool('upsert_client', { name: 'Tentativa Leitor' }, { token: aRead });
    assert.equal(readBlocked.isError, true);
    assert.equal(readBlocked.payload.error.code, 'FORBIDDEN_SCOPE');

    // Empresa B tentando ler cliente e cobrança da Empresa A -> NOT_FOUND sem vazamento
    const crossClient = await callTool('get_client', { clientId: 'cli_qa_fat' }, { token: bOperator });
    assert.equal(crossClient.isError, true);
    assert.equal(crossClient.payload.error.code, 'NOT_FOUND');

    const crossCharge = await callTool('get_charge', { chargeId: 'pay_qa_dec_01' }, { token: bOperator });
    assert.equal(crossCharge.isError, true);
    assert.equal(crossCharge.payload.error.code, 'NOT_FOUND');

    // Concorrência: 2 commits simultâneos com mesma idempotencyKey -> coalescidos em 1 único efeito externo
    const invPrevConc = await callTool('preview_invoice_statement', {
      clientName: 'QA Faturamento',
      month: '2026-12',
      dueDate: '2026-12-29'
    }, { token: aOperator });
    const [conc1, conc2] = await Promise.all([
      callTool('commit_invoice_billing', {
        previewId: invPrevConc.payload.previewId,
        idempotencyKey: 'inv-concurrent-key-1',
        confirmAmountCents: invPrevConc.payload.financialComposition.asaasChargeAmountCents
      }, { token: aOperator }),
      callTool('commit_invoice_billing', {
        previewId: invPrevConc.payload.previewId,
        idempotencyKey: 'inv-concurrent-key-1',
        confirmAmountCents: invPrevConc.payload.financialComposition.asaasChargeAmountCents
      }, { token: aOperator })
    ]);
    assert.equal(conc1.isError, false);
    assert.equal(conc2.isError, false);
    assert.equal(conc1.payload.providerChargeId, conc2.payload.providerChargeId, 'Chamadas concorrentes devem retornar o mesmo providerChargeId');
    assert.ok(conc1.payload.coalescedConcurrentCall || conc2.payload.coalescedConcurrentCall, 'Uma das chamadas simultâneas deve ser coalescida');
    assert.equal(staging.externalLedger.asaasChargesByKey.size, 2, 'Total no ledger deve ser 2 (1 do Item 7 + 1 deste teste concorrente)');

    // Trilha de auditoria sem segredos
    const audit = await callTool('get_audit_log', { limit: 30 }, { token: aOperator });
    assert.equal(audit.isError, false);
    validateOutputSchema(schemaByTool.get('get_audit_log'), audit.payload);
    assert.ok(audit.payload.totalEvents >= 6);
    const auditJson = JSON.stringify(audit.payload);
    assert.ok(!auditJson.includes(aOperator), 'Trilha de auditoria não pode vazar token');
    evidence.item9 = {
      forbiddenScopeBlocked: true,
      crossTenantBlocked: true,
      concurrentCoalescedChargeId: conc1.payload.providerChargeId,
      auditEventsCount: audit.payload.totalEvents
    };

    // ── ITEM 10: Fronteira de mês, homônimos e pagador sem vínculo ───────
    const byDueDec = await callTool('list_charges', { month: '2026-12', dateBasis: 'due_date' }, { token: aRead });
    const byPayJan = await callTool('list_charges', { month: '2027-01', dateBasis: 'payment_date' }, { token: aRead });
    assert.ok(byDueDec.payload.charges.some(c => c.providerChargeId === 'pay_qa_boundary_nov_dec_jan'), 'Cobrança fronteira deve aparecer em dez/2026 por vencimento');
    assert.ok(byPayJan.payload.charges.some(c => c.providerChargeId === 'pay_qa_boundary_nov_dec_jan'), 'Cobrança fronteira deve aparecer em jan/2027 por pagamento');

    const homonyms = await callTool('list_clients', { search: 'Grupo Solar' }, { token: aRead });
    assert.equal(homonyms.payload.totalClients, 2, 'Homônimos Grupo Solar Norte e Sul devem aparecer distintos com IDs e CNPJs');

    const billingDec = await callTool('get_billing_by_client', { month: '2026-12', includeOffAsaas: false }, { token: aRead });
    assert.equal(billingDec.isError, false);
    validateOutputSchema(schemaByTool.get('get_billing_by_client'), billingDec.payload);
    const unlinked = billingDec.payload.clients.find(c => c.clientName === 'Pagador Sem Vínculo');
    assert.ok(unlinked && unlinked.localClientId === null, 'Pagador sem vínculo deve ser identificado com localClientId=null');
    evidence.item10 = {
      boundaryInDueDec: true,
      boundaryInPayJan: true,
      homonymsCount: homonyms.payload.totalClients,
      unlinkedPayerDetected: Boolean(unlinked)
    };

    console.log('\n✅ TODOS OS 10 ITENS DA AUDITORIA MCP v2.1.0 PASSARAM COM SUCESSO!\n');
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await staging.stop();
  }
}

run().catch(err => {
  console.error('\n❌ FALHA NA SUÍTE DE TESTES MCP v2.1.0:\n', err);
  process.exit(1);
});
