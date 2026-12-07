import assert from 'node:assert/strict';
import { createStagingServer } from '../server/staging/qaServer.mjs';

function validateOutputSchema(schema, data, path = '$') {
  assert.ok(schema && typeof schema === 'object', `Schema ausente em ${path}`);
  if (schema.type === 'object') {
    assert.ok(data && typeof data === 'object' && !Array.isArray(data), `Esperado object em ${path}`);
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        assert.ok(Object.prototype.hasOwnProperty.call(data, key), `Campo obrigatório "${key}" ausente em ${path}`);
      }
    }
  }
}

async function run() {
  const staging = createStagingServer({ port: 0 });
  const { url } = await staging.start();
  // aRead = ['read'], aOperator = ['read','write_operational','billing_issue','external_send','admin'], bOperator = empresa B com ['admin', ...]
  const { aRead, aOperator: aAdmin, bOperator: bAdmin } = staging.tokens;

  let seq = 1;
  async function rpc(method, params = {}, { token = aRead, headers = {} } = {}) {
    const res = await fetch(`${url}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: seq++, method, params })
    });
    const json = await res.json();
    return { status: res.status, json };
  }

  async function callTool(name, args = {}, opts = {}) {
    const { status, json } = await rpc('tools/call', { name, arguments: args }, opts);
    assert.equal(status, 200);
    return { isError: Boolean(json.result?.isError), payload: json.result?.structuredContent };
  }

  const blockedWriteAndSyncTools = [
    'sync_financial_sources',
    'commit_planyway_import',
    'upsert_client',
    'manage_timesheet_entries',
    'manage_freelancer_task',
    'commit_invoice_billing',
    'commit_invoice_email',
    'commit_freelancer_payment_record',
    'commit_freelancer_notification'
  ];

  const evidence = {};

  try {
    // ── 1. CATÁLOGO, CAPACIDADES & DESPACHO BLOQUEADO EM TODOS OS PERFIS (read + admin) ──
    const listRead = (await rpc('tools/list', {}, { token: aRead })).json.result.tools;
    const listAdmin = (await rpc('tools/list', {}, { token: aAdmin })).json.result.tools;
    const listB = (await rpc('tools/list', {}, { token: bAdmin })).json.result.tools;

    assert.equal(listRead.length, listAdmin.length, 'Perfil admin deve ver exatamente o mesmo catálogo read-only que o leitor');
    assert.equal(listRead.length, listB.length);
    assert.equal(listRead.length, 25, `Esperado 25 ferramentas estritamente read-only, obtido ${listRead.length}`);

    const schemaByTool = new Map();
    for (const t of listAdmin) {
      assert.equal(t.annotations?.readOnlyHint, true, `Tool "${t.name}" deve ter readOnlyHint=true`);
      assert.equal(t.annotations?.destructiveHint, false);
      assert.ok(!blockedWriteAndSyncTools.includes(t.name), `Tool bloqueada "${t.name}" não pode aparecer no catálogo`);
      assert.ok(t.outputSchema?.type === 'object', `Tool "${t.name}" sem outputSchema`);
      schemaByTool.set(t.name, t.outputSchema);
    }

    // Capacidades em ambos perfis confirmam mode=read_only_enforced e writesEnabled=false
    for (const tok of [aRead, aAdmin]) {
      const cap = await callTool('get_capabilities', {}, { token: tok });
      assert.equal(cap.isError, false);
      validateOutputSchema(schemaByTool.get('get_capabilities'), cap.payload);
      assert.equal(cap.payload.mode, 'read_only_enforced');
      assert.equal(cap.payload.writesEnabled, false);
      assert.deepEqual(cap.payload.identity.effectiveScopes, ['read']);
      assert.equal(cap.payload.availableToolsCount, 25);
    }

    // Despacho direto de TODAS as ferramentas de escrita/envio/sync bloqueado INCLUSIVE PARA ADMIN!
    for (const tok of [aRead, aAdmin]) {
      for (const forbiddenTool of blockedWriteAndSyncTools) {
        const res = await callTool(forbiddenTool, {}, { token: tok });
        assert.equal(res.isError, true, `Despacho direto de "${forbiddenTool}" deve falhar`);
        assert.equal(res.payload.error.code, 'TOOL_NOT_ALLOWED_READ_ONLY');
      }
    }
    evidence.readOnlyEnforcement = { catalogCount: listRead.length, adminBlockedAll9WriteSyncTools: true };

    // ── 2. REGRESSÕES DE LEITURA (7 ferramentas originais, DRE submensal, MRR, filtros, latência/falhas) ──
    const finZero = await callTool('get_financial_summary', { month: '2026-12', monthsPast: 0, monthsFuture: 0 });
    assert.equal(finZero.isError, false);
    assert.equal(finZero.payload.months.length, 1);

    // DRE submensal exato em centavos (incluindo recorrente de R$ 100/31d e pontuais nos limites)
    const dreFull = await callTool('get_dre_breakdown', { startDate: '2026-12-01', endDate: '2026-12-31', includeRecords: true });
    const dreP1 = await callTool('get_dre_breakdown', { startDate: '2026-12-01', endDate: '2026-12-05', includeRecords: true });
    const dreP2 = await callTool('get_dre_breakdown', { startDate: '2026-12-06', endDate: '2026-12-25', includeRecords: true });
    const dreP3 = await callTool('get_dre_breakdown', { startDate: '2026-12-26', endDate: '2026-12-31', includeRecords: true });
    assert.equal(
      dreP1.payload.dre.totalExpensesCents + dreP2.payload.dre.totalExpensesCents + dreP3.payload.dre.totalExpensesCents,
      dreFull.payload.dre.totalExpensesCents,
      'DRE submensal deve recompor exatamente o mês em centavos'
    );
    assert.equal(dreP1.payload.nonAdditiveMonthlyReference.isAdditive, false);

    // MRR ativo em risco vs expiradas
    const subs = await callTool('list_subscriptions', { asOfDate: '2026-12-07', windowDays: 30 });
    assert.equal(subs.payload.summary.activeMrrAtRiskCents, 150000);
    assert.equal(subs.payload.summary.expiredUnrenewedMonthlyValueCents, 264150);

    // Filtros timesheet + erro acionável em type=billable
    const tsDigitalBill = await callTool('get_timesheet_report', { month: '2026-12', clientId: 'cli_qa_fat', category: 'Digital', billability: 'billable' });
    assert.equal(tsDigitalBill.payload.totalHours, 22);
    const tsBad = await callTool('get_timesheet_report', { month: '2026-12', type: 'billable' });
    assert.equal(tsBad.isError, true);
    assert.equal(tsBad.payload.error.code, 'INVALID_FILTER_VALUE');

    // Falha de fonte nunca vira lista vazia
    const alertsOffline = await callTool('get_financial_alerts', { asOfDate: '2026-12-07' }, { headers: { 'X-QA-Inject-Fault': 'asaas_offline' } });
    assert.equal(alertsOffline.isError, true);
    assert.equal(alertsOffline.payload.error.code, 'ASAAS_SOURCE_UNAVAILABLE');
    evidence.readRegressions = { finZeroOk: true, dreCentExact: true, mrrSeparated: true, timesheetFiltersOk: true };

    // ── 3. COMPETÊNCIA REAL VS VENCIMENTO VS PAGAMENTO (CRUZANDO MESES + OPT-IN + INTERVALO AMPLO) ──
    const compNovStrict = await callTool('list_charges', { month: '2026-11', dateBasis: 'competence', includeOffAsaas: false, includeProjectedSubscriptions: false });
    assert.equal(compNovStrict.isError, false);
    assert.equal(compNovStrict.payload.charges.length, 1);
    assert.equal(compNovStrict.payload.charges[0].providerChargeId, 'pay_qa_boundary_nov_dec_jan');
    assert.equal(compNovStrict.payload.charges[0].competenceSource, 'description_parsed');
    assert.equal(compNovStrict.payload.summary.totalAmountCents, 180000);
    assert.equal(compNovStrict.payload.unconfirmedCompetence.includedInTotals, false);
    assert.equal(compNovStrict.payload.unconfirmedCompetence.count, 1);
    assert.equal(compNovStrict.payload.unconfirmedCompetence.totalAmountCents, 125000);

    const compNovOptIn = await callTool('list_charges', { month: '2026-11', dateBasis: 'competence', includeEstimatedCompetence: true, includeOffAsaas: false, includeProjectedSubscriptions: false });
    assert.equal(compNovOptIn.payload.charges.length, 2);
    assert.equal(compNovOptIn.payload.summary.competenceCoverage.confirmedAmountCents, 180000);
    assert.equal(compNovOptIn.payload.summary.competenceCoverage.estimatedFallbackAmountCents, 125000);

    const compDec = await callTool('list_charges', { month: '2026-12', dateBasis: 'competence', includeOffAsaas: false, includeProjectedSubscriptions: false });
    assert.ok(!compDec.payload.charges.some(c => c.providerChargeId === 'pay_qa_boundary_nov_dec_jan'));

    const dueDec = await callTool('list_charges', { month: '2026-12', dateBasis: 'due_date' });
    assert.ok(dueDec.payload.charges.some(c => c.providerChargeId === 'pay_qa_boundary_nov_dec_jan'));

    const payJan = await callTool('list_charges', { month: '2027-01', dateBasis: 'payment_date' });
    assert.ok(payJan.payload.charges.some(c => c.providerChargeId === 'pay_qa_boundary_nov_dec_jan'));

    const compOctWide = await callTool('list_charges', { month: '2026-10', dateBasis: 'competence', includeOffAsaas: false, includeProjectedSubscriptions: false });
    assert.ok(compOctWide.payload.charges.some(c => c.providerChargeId === 'pay_qa_wide_gap_oct_jan'), 'Competência out/2026 com vencimento jan/2027 deve ser encontrada');
    evidence.competence = { strictConfirmedCents: 180000, unconfirmedExcludedCents: 125000, wideGapOctToJanFound: true };

    // ── 4. VIGÊNCIA DAS DESPESAS RECORRENTES (startMonth, endMonth, period, paused) ──
    const expOct = await callTool('get_expenses_and_freelancers', { month: '2026-10' });
    const expNov = await callTool('get_expenses_and_freelancers', { month: '2026-11' });
    const expDec = await callTool('get_expenses_and_freelancers', { month: '2026-12' });
    const expJan = await callTool('get_expenses_and_freelancers', { month: '2027-01' });
    const expFeb = await callTool('get_expenses_and_freelancers', { month: '2027-02' });

    const idsOf = r => r.payload.manualExpenses.map(e => e.id);
    // exp_qa_rec_vigencia: startMonth 2026-11, endMonth 2027-01 -> ausente out e fev; presente nov, dez, jan!
    assert.ok(!idsOf(expOct).includes('exp_qa_rec_vigencia'));
    assert.ok(idsOf(expNov).includes('exp_qa_rec_vigencia'));
    assert.ok(idsOf(expDec).includes('exp_qa_rec_vigencia'));
    assert.ok(idsOf(expJan).includes('exp_qa_rec_vigencia'));
    assert.ok(!idsOf(expFeb).includes('exp_qa_rec_vigencia'));

    // exp_qa_period_2m: startMonth 2026-12, monthsCount 2 -> presente dez e jan; ausente nov e fev!
    assert.ok(!idsOf(expNov).includes('exp_qa_period_2m'));
    assert.ok(idsOf(expDec).includes('exp_qa_period_2m'));
    assert.ok(idsOf(expJan).includes('exp_qa_period_2m'));
    assert.ok(!idsOf(expFeb).includes('exp_qa_period_2m'));

    // exp_qa_paused: isActive=false -> NUNCA entra!
    for (const r of [expOct, expNov, expDec, expJan, expFeb]) {
      assert.ok(!idsOf(r).includes('exp_qa_paused'), 'Despesa pausada nunca deve entrar na vigência');
    }
    evidence.expenseVigencia = { monthlyStartEndVerified: true, period2mVerified: true, pausedExcluded: true };

    // ── 5. SITUAÇÃO DAS FONTES, ANÁLISE PURA PLANYWAY & CONSULTAS POR ID (sourceKind) ──
    const srcStatus = await callTool('get_financial_sources_status');
    assert.equal(srcStatus.isError, false);
    validateOutputSchema(schemaByTool.get('get_financial_sources_status'), srcStatus.payload);
    assert.equal(srcStatus.payload.forcedSyncExecuted, false);
    assert.equal(srcStatus.payload.mode, 'read_only_enforced');

    // Análise pura de CSV Planyway (sem previewId, commitSupported=false)
    const csvSample = [
      'Board,Card,Start Date,Duration,Member',
      'Board Solar Norte,Linha Nova Pura,2026-12-18,2.5,Ana QA',
      'Board Solar Norte,Tarefa Ja Importada,2026-12-10,4,Planyway',
      'Board Desconhecido,Sem Mapeamento,2026-12-19,1,Ana QA'
    ].join('\n');
    const plPure = await callTool('analyze_planyway_csv', { csvContent: csvSample });
    assert.equal(plPure.isError, false);
    validateOutputSchema(schemaByTool.get('analyze_planyway_csv'), plPure.payload);
    assert.equal(plPure.payload.readOnlyCalculation, true);
    assert.equal(plPure.payload.commitSupported, false);
    assert.equal(plPure.payload.sourceKind, 'pure_csv_analysis');
    assert.equal(plPure.payload.previewId, undefined, 'Análise pura não deve gerar previewId');
    assert.equal(plPure.payload.summary.validRowsCount, 1);
    assert.equal(plPure.payload.summary.duplicateRowsCount, 1);
    assert.equal(plPure.payload.summary.invalidRowsCount, 1);

    // Consultas por ID com distinção explícita de sourceKind
    const entryById = await callTool('get_timesheet_entry', { entryId: 'ent_qa_1' });
    assert.equal(entryById.isError, false);
    assert.equal(entryById.payload.sourceKind, 'persisted_record');
    assert.equal(entryById.payload.entry.clientName, 'QA Faturamento');

    const taskById = await callTool('get_freelancer_task', { taskId: 'tsk_qa_4' });
    assert.equal(taskById.isError, false);
    assert.equal(taskById.payload.sourceKind, 'persisted_record');
    assert.equal(taskById.payload.task.status, 'paid');
    assert.equal(taskById.payload.task.paymentReceiptRef, 'rcp_old_1');

    // Demonstrativo e fechamento: cálculo reconstruído (sem previewId nem commit)
    const invCalc = await callTool('preview_invoice_statement', { clientId: 'cli_qa_fat', month: '2026-12' });
    assert.equal(invCalc.isError, false);
    assert.equal(invCalc.payload.readOnlyCalculation, true);
    assert.equal(invCalc.payload.commitSupported, false);
    assert.equal(invCalc.payload.sourceKind, 'reconstructed_calculation');
    assert.equal(invCalc.payload.previewId, undefined);

    const freelaCalc = await callTool('preview_freelancer_closing', { freelancerName: 'QA Prestador', taskIds: ['tsk_qa_1', 'tsk_qa_2'] });
    assert.equal(freelaCalc.isError, false);
    assert.equal(freelaCalc.payload.readOnlyCalculation, true);
    assert.equal(freelaCalc.payload.commitSupported, false);
    assert.equal(freelaCalc.payload.sourceKind, 'reconstructed_calculation');
    assert.equal(freelaCalc.payload.previewId, undefined);
    assert.equal(freelaCalc.payload.summary.totalAmountCents, 85000);

    // Histórico de importação Planyway: Empresa A -> history_unavailable; Empresa B (com registro persistido) -> persisted_record
    const impUnavail = await callTool('get_planyway_import_result', { importId: 'imp_qualquer' }, { token: aRead });
    assert.equal(impUnavail.isError, false);
    assert.equal(impUnavail.payload.sourceKind, 'history_unavailable');
    assert.equal(impUnavail.payload.available, false);

    const impPersisted = await callTool('get_planyway_import_result', { importId: 'imp_b_persisted_1' }, { token: bAdmin });
    assert.equal(impPersisted.isError, false);
    assert.equal(impPersisted.payload.sourceKind, 'persisted_record');
    assert.equal(impPersisted.payload.available, true);
    assert.equal(impPersisted.payload.insertedCount, 2);

    // Isolamento multiempresa em consultas por ID
    const crossEntry = await callTool('get_timesheet_entry', { entryId: 'ent_qa_1' }, { token: bAdmin });
    assert.equal(crossEntry.isError, true);
    assert.equal(crossEntry.payload.error.code, 'NOT_FOUND');

    evidence.idLookupsAndSourceKinds = {
      sourcesStatusForcedSync: false,
      planywayPureAnalysisNoPreviewId: true,
      entryAndTaskPersisted: true,
      invoiceAndClosingReconstructed: true,
      importHistoryDistinguished: { empresaA: 'history_unavailable', empresaB: 'persisted_record' },
      crossTenantIsolated: true
    };

    console.log('\n✅ MCP SOMENTE-LEITURA DEFINITIVO: TODAS AS VALIDAÇÕES E REGRESSÕES PASSARAM!\n');
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await staging.stop();
  }
}

run().catch(err => {
  console.error('\n❌ FALHA NA SUÍTE MCP SOMENTE-LEITURA:\n', err);
  process.exit(1);
});
