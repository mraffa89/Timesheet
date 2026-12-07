import http from 'http';
import crypto from 'crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'url';
import { createMcpAndAiHandlers } from '../../mcpServer.js';
import { ALL_MCP_SCOPES, McpDomainError } from '../domain/mcpContract.js';

const faultContext = new AsyncLocalStorage();

export function createQaDataset() {
  return {
    'qa-empresa-a': {
      core: {
        clients: [
          {
            id: 'cli_qa_fat',
            name: 'QA Faturamento',
            email: 'qa-faturamento@sandbox.invalid',
            additionalEmail: 'financeiro-qa@sandbox.invalid',
            cnpj: '33.333.333/0001-33',
            phone: '5511999990001',
            address: 'Rua QA 100, São Paulo - SP',
            contractType: 'hybrid',
            fixedFee: 3500,
            hoursIncluded: 20,
            hourlyRate: 150,
            isActive: true,
            retainIss: true,
            issRate: 2.5,
            asaasId: 'cus_qa_fat',
            version: 1,
            contractHistory: [
              { effectiveFrom: '2026-01-01', contractType: 'hybrid', fixedFee: 3500, hoursIncluded: 20, hourlyRate: 150 }
            ]
          },
          {
            id: 'cli_solar_norte',
            name: 'Grupo Solar Norte',
            email: 'norte@gruposolar.sandbox.invalid',
            additionalEmail: '',
            cnpj: '11.111.111/0001-11',
            phone: '5511999990002',
            address: 'Av Norte 200',
            contractType: 'fixed',
            fixedFee: 2000,
            hoursIncluded: 15,
            hourlyRate: 150,
            isActive: true,
            retainIss: false,
            issRate: 2.0,
            asaasId: 'cus_solar_norte',
            version: 1
          },
          {
            id: 'cli_solar_sul',
            name: 'Grupo Solar Sul',
            email: 'sul@gruposolar.sandbox.invalid',
            additionalEmail: '',
            cnpj: '22.222.222/0001-22',
            phone: '5511999990003',
            address: 'Av Sul 300',
            contractType: 'fixed',
            fixedFee: 1500,
            hoursIncluded: 10,
            hourlyRate: 150,
            isActive: true,
            retainIss: false,
            issRate: 2.0,
            asaasId: 'cus_solar_sul',
            version: 1
          },
          {
            id: 'cli_ren_ativa',
            name: 'QA Renovação Ativa',
            email: 'renovacao@sandbox.invalid',
            additionalEmail: '',
            cnpj: '44.444.444/0001-44',
            contractType: 'fixed',
            fixedFee: 1500,
            hoursIncluded: 10,
            hourlyRate: 150,
            isActive: true,
            asaasId: 'cus_ren_ativa',
            version: 1
          },
          {
            id: 'cli_expirada',
            name: 'QA Assinatura Expirada',
            email: 'expirada@sandbox.invalid',
            additionalEmail: '',
            cnpj: '55.555.555/0001-55',
            contractType: 'fixed',
            fixedFee: 2641.5,
            hoursIncluded: 15,
            hourlyRate: 150,
            isActive: true,
            asaasId: 'cus_expirada',
            version: 1
          },
          {
            id: 'cli_ja_renovada',
            name: 'QA Já Renovada',
            email: 'jarenovada@sandbox.invalid',
            additionalEmail: '',
            cnpj: '66.666.666/0001-66',
            contractType: 'fixed',
            fixedFee: 1350,
            hoursIncluded: 10,
            hourlyRate: 150,
            isActive: true,
            asaasId: 'cus_ja_renovada',
            version: 1
          },
          {
            id: 'cli_cancelada',
            name: 'QA Cancelada',
            email: 'cancelada@sandbox.invalid',
            additionalEmail: '',
            cnpj: '77.777.777/0001-77',
            contractType: 'fixed',
            fixedFee: 800,
            hoursIncluded: 5,
            hourlyRate: 150,
            isActive: true,
            asaasId: 'cus_cancelada',
            version: 1
          },
          {
            id: 'cli_inativo',
            name: 'QA Cliente Inativo',
            email: 'inativo@sandbox.invalid',
            additionalEmail: '',
            cnpj: '88.888.888/0001-88',
            contractType: 'hourly',
            fixedFee: 0,
            hoursIncluded: 0,
            hourlyRate: 150,
            isActive: false,
            asaasId: '',
            version: 1
          }
        ],
        entries: [
          {
            id: 'ent_qa_1',
            clientId: 'cli_qa_fat',
            date: '2026-12-04',
            requestDate: '2026-12-03',
            deliveryDate: '2026-12-04',
            description: 'Campanha Performance Dezembro',
            demand: 'Campanha Performance Dezembro',
            type: 'Digital',
            requester: 'Ana QA',
            hours: 14,
            billable: true,
            status: 'Finalizado',
            version: 1
          },
          {
            id: 'ent_qa_2',
            clientId: 'cli_qa_fat',
            date: '2026-12-12',
            requestDate: '2026-12-11',
            deliveryDate: '2026-12-12',
            description: 'Landing Page Conversão',
            demand: 'Landing Page Conversão',
            type: 'Digital',
            requester: 'Ana QA',
            hours: 8,
            billable: true,
            status: 'Finalizado',
            version: 1
          },
          {
            id: 'ent_qa_3',
            clientId: 'cli_qa_fat',
            date: '2026-12-14',
            requestDate: '2026-12-14',
            deliveryDate: '2026-12-14',
            description: 'Alinhamento Interno QA',
            demand: 'Alinhamento Interno QA',
            type: 'Digital',
            requester: 'Equipe Interna',
            hours: 3,
            billable: false,
            status: 'Finalizado',
            version: 1
          },
          {
            id: 'ent_qa_4',
            clientId: 'cli_qa_fat',
            date: '2026-12-16',
            requestDate: '2026-12-15',
            deliveryDate: '2026-12-16',
            description: 'Conteúdo Redes Sociais',
            demand: 'Conteúdo Redes Sociais',
            type: 'Social Media',
            requester: 'Ana QA',
            hours: 2,
            billable: true,
            status: 'Finalizado',
            version: 1
          },
          {
            id: 'ent_qa_dup_ref',
            clientId: 'cli_solar_norte',
            date: '2026-12-10',
            requestDate: '2026-12-10',
            deliveryDate: '2026-12-10',
            description: 'Tarefa Ja Importada',
            demand: 'Tarefa Ja Importada',
            type: 'Digital',
            requester: 'Planyway',
            hours: 4,
            billable: true,
            status: 'Finalizado',
            version: 1
          }
        ],
        freelancers: [
          {
            id: 'freela_qa_1',
            name: 'QA Prestador',
            specialty: 'Design & Motion',
            hourlyRate: 100,
            isActive: true
          }
        ],
        freelancerTasks: [
          {
            id: 'tsk_qa_1',
            freelancerId: 'freela_qa_1',
            clientId: 'cli_qa_fat',
            title: 'Key Visual Campanha QA',
            category: 'Digital',
            hours: 5,
            status: 'delivered',
            requestDate: '2026-12-02',
            expectedDueDate: '2026-12-06',
            actualDeliveryDate: '2026-12-05',
            refDate: '2026-12-05',
            paymentDate: null,
            paymentId: null,
            paymentReceiptUrl: null,
            paymentValue: null,
            version: 1
          },
          {
            id: 'tsk_qa_2',
            freelancerId: 'freela_qa_1',
            clientId: 'cli_solar_norte',
            title: 'Motion Reels Dezembro',
            category: 'Social Media',
            hours: 3.5,
            status: 'delivered',
            requestDate: '2026-12-08',
            expectedDueDate: '2026-12-12',
            actualDeliveryDate: '2026-12-11',
            refDate: '2026-12-11',
            paymentDate: null,
            paymentId: null,
            paymentReceiptUrl: null,
            paymentValue: null,
            version: 1
          },
          {
            id: 'tsk_qa_3',
            freelancerId: 'freela_qa_1',
            clientId: 'cli_solar_sul',
            title: 'Tarefa Em Andamento (Nao Elegivel)',
            category: 'Digital',
            hours: 4,
            status: 'in_progress',
            requestDate: '2026-12-15',
            expectedDueDate: '2026-12-22',
            actualDeliveryDate: '',
            refDate: '2026-12-15',
            paymentDate: null,
            paymentId: null,
            paymentReceiptUrl: null,
            paymentValue: null,
            version: 1
          },
          {
            id: 'tsk_qa_4',
            freelancerId: 'freela_qa_1',
            clientId: 'cli_qa_fat',
            title: 'Tarefa Ja Paga (Nao Elegivel)',
            category: 'Digital',
            hours: 2,
            status: 'paid',
            requestDate: '2026-11-20',
            expectedDueDate: '2026-11-25',
            actualDeliveryDate: '2026-11-24',
            refDate: '2026-11-28',
            paymentDate: '2026-11-28',
            paymentId: 'pay_freela_old',
            paymentReceiptUrl: 'rcp_old_1',
            paymentValue: 200,
            version: 1
          }
        ],
        extraRevenues: [
          { id: 'rev_qa_1', description: 'Consultoria Pontual QA', category: 'Consultoria', amount: 500, date: '2026-12-02', startMonth: '2026-12', recurrence: 'once', status: 'RECEIVED' }
        ],
        expenses: [
          // Despesas pontuais nos limites exatos (Item 1)
          { id: 'exp_qa_01', description: 'Despesa Limite 01/12', category: 'Operacional', amount: 150, date: '2026-12-01', startMonth: '2026-12', recurrence: 'once' },
          { id: 'exp_qa_05', description: 'Despesa Limite 05/12', category: 'Operacional', amount: 200, date: '2026-12-05', startMonth: '2026-12', recurrence: 'once' },
          { id: 'exp_qa_26', description: 'Despesa Limite 26/12', category: 'Operacional', amount: 180, date: '2026-12-26', startMonth: '2026-12', recurrence: 'once' },
          { id: 'exp_qa_31', description: 'Despesa Limite 31/12', category: 'Operacional', amount: 220, date: '2026-12-31', startMonth: '2026-12', recurrence: 'once' },
          // Despesa recorrente que exige arredondamento (R$ 100,00 / 31 dias = R$ 3,225806.../dia)
          { id: 'exp_qa_rec_round', description: 'Software Recorrente Arredondamento', category: 'Software', amount: 100, startMonth: '2026-01', recurrence: 'monthly' },
          // Despesa recorrente com vigência explícita (nov/2026 até jan/2027)
          { id: 'exp_qa_rec_vigencia', description: 'Licença Vigência Nov-Jan', category: 'Software', amount: 300, startMonth: '2026-11', endMonth: '2027-01', recurrence: 'monthly' },
          // Despesa por período (2 parcelas: dez/2026 e jan/2027)
          { id: 'exp_qa_period_2m', description: 'Parcelamento 2x Dez-Jan', category: 'Operacional', amount: 250, startMonth: '2026-12', monthsCount: 2, recurrence: 'period' },
          // Despesa pausada/inativa (NUNCA deve entrar)
          { id: 'exp_qa_paused', description: 'Despesa Pausada QA', category: 'Operacional', amount: 999, startMonth: '2026-01', recurrence: 'monthly', isActive: false },
          // Despesa recorrente mensal padrão
          { id: 'exp_qa_rec_infra', description: 'Infraestrutura Mensal QA', category: 'Infraestrutura', amount: 620, startMonth: '2026-01', recurrence: 'monthly' }
        ],
        excludedSubs: [],
        cancelledSubs: ['sub_qa_cancelled'],
        boardMap: {
          'Board Solar Norte': 'cli_solar_norte',
          'Board QA Faturamento': 'cli_qa_fat'
        },
        settingsMap: {
          raffa_default_hourly_rate: 150,
          raffa_provider_iss_rate: 2.0,
          raffa_asaas_iss_rate: 2.0,
          raffa_service_categories_v1: ['Digital', 'Social Media', 'Branding', 'Offline'],
          raffa_revenue_categories_v1: ['Consultoria', 'Projeto Pontual'],
          raffa_expense_categories_v1: ['Operacional', 'Software', 'Infraestrutura'],
          raffa_company_info_v1: { name: 'MHB RAFFA QA Homologação', cnpj: '00.000.000/0001-00' }
        }
      },
      asaas: {
        customers: [
          { id: 'cus_qa_fat', name: 'QA Faturamento', cpfCnpj: '33333333000133', email: 'qa-faturamento@sandbox.invalid', deleted: false },
          { id: 'cus_solar_norte', name: 'Grupo Solar Norte', cpfCnpj: '11111111000111', email: 'norte@gruposolar.sandbox.invalid', deleted: false },
          { id: 'cus_solar_sul', name: 'Grupo Solar Sul', cpfCnpj: '22222222000122', email: 'sul@gruposolar.sandbox.invalid', deleted: false },
          { id: 'cus_ren_ativa', name: 'QA Renovação Ativa', cpfCnpj: '44444444000144', email: 'renovacao@sandbox.invalid', deleted: false },
          { id: 'cus_expirada', name: 'QA Assinatura Expirada', cpfCnpj: '55555555000155', email: 'expirada@sandbox.invalid', deleted: false },
          { id: 'cus_ja_renovada', name: 'QA Já Renovada', cpfCnpj: '66666666000166', email: 'jarenovada@sandbox.invalid', deleted: false },
          { id: 'cus_cancelada', name: 'QA Cancelada', cpfCnpj: '77777777000177', email: 'cancelada@sandbox.invalid', deleted: false },
          { id: 'cus_unlinked_999', name: 'Pagador Sem Vínculo', cpfCnpj: '99999999000199', email: 'semvinculo@sandbox.invalid', deleted: false }
        ],
        payments: [
          {
            id: 'pay_qa_dec_01',
            customer: 'cus_qa_fat',
            value: 3500,
            netValue: 3490,
            status: 'RECEIVED',
            billingType: 'BOLETO',
            dueDate: '2026-12-03',
            originalDueDate: '2026-12-03',
            paymentDate: '2026-12-03',
            dateCreated: '2026-12-01',
            description: 'Mensalidade Dezembro QA Faturamento',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_dec_01'
          },
          {
            id: 'pay_qa_dec_02',
            customer: 'cus_solar_norte',
            value: 2000,
            netValue: 1990,
            status: 'RECEIVED',
            billingType: 'PIX',
            dueDate: '2026-12-15',
            originalDueDate: '2026-12-15',
            paymentDate: '2026-12-15',
            dateCreated: '2026-12-05',
            description: 'Mensalidade Grupo Solar Norte',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_dec_02'
          },
          {
            id: 'pay_qa_dec_03',
            customer: 'cus_solar_sul',
            value: 1500,
            netValue: 1495,
            status: 'PENDING',
            billingType: 'BOLETO',
            dueDate: '2026-12-28',
            originalDueDate: '2026-12-28',
            paymentDate: null,
            dateCreated: '2026-12-10',
            description: 'Mensalidade Grupo Solar Sul',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_dec_03'
          },
          {
            id: 'pay_qa_overdue_01',
            customer: 'cus_solar_norte',
            value: 1250,
            netValue: 1245,
            status: 'OVERDUE',
            billingType: 'BOLETO',
            dueDate: '2026-11-20',
            originalDueDate: '2026-11-20',
            paymentDate: null,
            dateCreated: '2026-11-01',
            description: 'Cobrança Vencida Novembro Solar Norte',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_overdue_01'
          },
          // Item 10: Fronteira de mês — competência nov/2026, vencimento dez/2026, pagamento jan/2027
          {
            id: 'pay_qa_boundary_nov_dec_jan',
            customer: 'cus_qa_fat',
            value: 1800,
            netValue: 1790,
            status: 'RECEIVED',
            billingType: 'PIX',
            dueDate: '2026-12-10',
            originalDueDate: '2026-12-10',
            paymentDate: '2027-01-05',
            dateCreated: '2026-11-28',
            description: 'Competência 11/2026 - Fronteira de Mês',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_boundary_nov_dec_jan'
          },
          // Fronteira ampla: competência out/2026, vencimento jan/2027 (90 dias depois!)
          {
            id: 'pay_qa_wide_gap_oct_jan',
            customer: 'cus_qa_fat',
            value: 2400,
            netValue: 2390,
            status: 'PENDING',
            billingType: 'BOLETO',
            dueDate: '2027-01-15',
            originalDueDate: '2027-01-15',
            paymentDate: null,
            dateCreated: '2026-10-25',
            description: 'Competência 10/2026 - Vencimento Longo 90d',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_wide_gap_oct_jan'
          },
          // Item 10: Pagador sem vínculo no cadastro local
          {
            id: 'pay_qa_unlinked_01',
            customer: 'cus_unlinked_999',
            value: 900,
            netValue: 895,
            status: 'PENDING',
            billingType: 'BOLETO',
            dueDate: '2026-12-18',
            originalDueDate: '2026-12-18',
            paymentDate: null,
            dateCreated: '2026-12-01',
            description: 'Cobrança Pagador Sem Vínculo',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_unlinked_01'
          },
          // Item 4: Cobrança antiga fora da janela padrão (para testar cacheOnly vs consulta direta)
          {
            id: 'pay_qa_old_2025',
            customer: 'cus_qa_fat',
            value: 500,
            netValue: 495,
            status: 'RECEIVED',
            billingType: 'PIX',
            dueDate: '2025-06-15',
            originalDueDate: '2025-06-15',
            paymentDate: '2025-06-15',
            dateCreated: '2025-06-01',
            description: 'Cobrança Histórica 2025',
            invoiceUrl: 'https://sandbox.asaas.invalid/i/pay_qa_old_2025'
          }
        ],
        subscriptions: [
          {
            id: 'sub_qa_active_soon',
            customer: 'cus_ren_ativa',
            value: 1500,
            cycle: 'MONTHLY',
            status: 'ACTIVE',
            nextDueDate: '2026-12-15',
            endDate: '2026-12-20',
            description: 'Contrato Ativo Vencendo em 30d'
          },
          {
            id: 'sub_qa_expired_in_win',
            customer: 'cus_expirada',
            value: 2641.5,
            cycle: 'MONTHLY',
            status: 'EXPIRED',
            nextDueDate: '2026-12-10',
            endDate: '2026-12-15',
            description: 'Assinatura Expirada na Janela (Não deve entrar no MRR Ativo em Risco)'
          },
          {
            id: 'sub_qa_already_renewed_old',
            customer: 'cus_ja_renovada',
            value: 1200,
            cycle: 'MONTHLY',
            status: 'EXPIRED',
            nextDueDate: '2026-12-05',
            endDate: '2026-12-10',
            description: 'Contrato Anterior Já Renovado'
          },
          {
            id: 'sub_qa_already_renewed_new',
            customer: 'cus_ja_renovada',
            value: 1350,
            cycle: 'MONTHLY',
            status: 'ACTIVE',
            nextDueDate: '2027-01-05',
            endDate: '2027-12-10',
            description: 'Contrato Novo Renovado'
          },
          {
            id: 'sub_qa_cancelled',
            customer: 'cus_cancelada',
            value: 800,
            cycle: 'MONTHLY',
            status: 'ACTIVE',
            nextDueDate: '2026-12-15',
            endDate: '2026-12-22',
            description: 'Contrato Marcado Como Cancelado'
          }
        ]
      }
    },
    'qa-empresa-b': {
      core: {
        clients: [
          {
            id: 'cli_b_1',
            name: 'Empresa B Secreto Ltda',
            email: 'contato@empresab.sandbox.invalid',
            cnpj: '12.345.678/0001-99',
            contractType: 'fixed',
            fixedFee: 9900,
            hoursIncluded: 40,
            hourlyRate: 200,
            isActive: true,
            asaasId: 'cus_b_1',
            version: 1
          }
        ],
        entries: [
          {
            id: 'ent_b_1',
            clientId: 'cli_b_1',
            date: '2026-12-05',
            requestDate: '2026-12-05',
            deliveryDate: '2026-12-05',
            description: 'Horas Confidenciais Empresa B',
            demand: 'Horas Confidenciais Empresa B',
            type: 'Digital',
            hours: 10,
            billable: true,
            status: 'Finalizado',
            version: 1
          }
        ],
        freelancers: [],
        freelancerTasks: [],
        extraRevenues: [],
        expenses: [],
        excludedSubs: [],
        cancelledSubs: [],
        boardMap: {},
        planywayImports: [
          {
            importId: 'imp_b_persisted_1',
            fileName: 'planyway-b.csv',
            insertedCount: 2,
            insertedEntryIds: ['ent_b_1'],
            totalHoursInserted: 10,
            importedAt: '2026-12-05T10:00:00-03:00'
          }
        ],
        settingsMap: { raffa_default_hourly_rate: 200 }
      },
      asaas: {
        customers: [{ id: 'cus_b_1', name: 'Empresa B Secreto Ltda', cpfCnpj: '12345678000199', deleted: false }],
        payments: [
          {
            id: 'pay_b_1',
            customer: 'cus_b_1',
            value: 9900,
            netValue: 9890,
            status: 'RECEIVED',
            billingType: 'PIX',
            dueDate: '2026-12-10',
            paymentDate: '2026-12-10',
            dateCreated: '2026-12-01',
            description: 'Cobrança Confidencial Empresa B'
          }
        ],
        subscriptions: []
      }
    }
  };
}

export function createStagingServer({ port = 0, tokens = null } = {}) {
  let state = createQaDataset();
  const externalLedger = {
    asaasChargesByKey: new Map(), // idempotencyKey -> { providerChargeId, ... }
    emails: [],
    notifications: []
  };

  const resolvedTokens = {
    aRead: tokens?.aRead || process.env.QA_TOKEN_A_READ || 'qa_local_a_read_only_token',
    aOperator: tokens?.aOperator || process.env.QA_TOKEN_A_OPERATOR || 'qa_local_a_operator_token',
    bOperator: tokens?.bOperator || process.env.QA_TOKEN_B_OPERATOR || 'qa_local_b_operator_token'
  };

  const identities = [
    {
      id: 'qa-a-reader',
      label: 'QA Empresa A (Somente Leitura)',
      tenantId: 'qa-empresa-a',
      apiKey: resolvedTokens.aRead,
      enabled: true,
      source: 'staging',
      scopes: ['read'],
      stats: { totalCalls: 0, lastUsedAt: null, lastTool: null }
    },
    {
      id: 'qa-a-operator',
      label: 'QA Empresa A (Operador Homologação)',
      tenantId: 'qa-empresa-a',
      apiKey: resolvedTokens.aOperator,
      enabled: true,
      source: 'staging',
      scopes: [...ALL_MCP_SCOPES],
      stats: { totalCalls: 0, lastUsedAt: null, lastTool: null }
    },
    {
      id: 'qa-b-operator',
      label: 'QA Empresa B (Operador Isolado)',
      tenantId: 'qa-empresa-b',
      apiKey: resolvedTokens.bOperator,
      enabled: true,
      source: 'staging',
      scopes: [...ALL_MCP_SCOPES],
      stats: { totalCalls: 0, lastUsedAt: null, lastTool: null }
    }
  ];

  function readRawBodyBuffer(req, maxBytes = 1048576) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', chunk => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy();
          return reject(new McpDomainError('PAYLOAD_TOO_LARGE', 'Corpo da requisição excede o limite permitido.', { statusCode: 413 }));
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const handlers = createMcpAndAiHandlers({
    readRawBodyBuffer,
    environmentLabel: 'staging',
    testIdentitiesProvider: async () => identities,
    testDataProvider: async ({ type, tenantId, startDate, endDate, statusOnly, paymentId }) => {
      const fault = faultContext.getStore()?.fault || '';
      const tenant = state[tenantId];
      if (!tenant) return { error: 'Tenant não encontrado.', code: 'TENANT_NOT_FOUND', statusCode: 404 };

      if (type === 'core') {
        return tenant.core;
      }

      if (type === 'asaas' || type === 'single_payment') {
        if (fault === 'asaas_offline') {
          return { error: 'Simulação QA: Provedor Asaas indisponível (HTTP 503).', code: 'ASAAS_SOURCE_UNAVAILABLE', statusCode: 503 };
        }
        if (fault === 'asaas_slow') {
          await new Promise(r => setTimeout(r, 120));
          return { error: 'Simulação QA: Timeout ao consultar Asaas (HTTP 504).', code: 'ASAAS_UPSTREAM_TIMEOUT', statusCode: 504 };
        }
      }

      const customersMap = Object.fromEntries(tenant.asaas.customers.map(c => [c.id, c]));

      if (type === 'single_payment') {
        const payment = tenant.asaas.payments.find(p => p.id === paymentId) || null;
        if (!payment) return null;
        return {
          configured: true,
          env: 'staging',
          sourceState: 'synced',
          syncedAt: new Date().toISOString(),
          customersMap,
          subscriptions: [],
          payments: [{ ...payment, customerName: customersMap[payment.customer]?.name || 'Cliente Asaas' }]
        };
      }

      if (type === 'asaas') {
        let payments = tenant.asaas.payments;
        if (statusOnly) {
          payments = payments.filter(p => String(p.status).toUpperCase() === String(statusOnly).toUpperCase());
        } else if (startDate && endDate) {
          payments = payments.filter(p => {
            const dDue = String(p.dueDate || p.originalDueDate || '').slice(0, 10);
            const dPay = String(p.paymentDate || '').slice(0, 10);
            return (dDue >= startDate && dDue <= endDate) || (dPay >= startDate && dPay <= endDate);
          });
        }
        return {
          configured: true,
          env: 'staging',
          sourceState: 'synced',
          cacheState: 'miss',
          syncedAt: new Date().toISOString(),
          customersMap,
          payments: payments.map(p => ({ ...p, customerName: customersMap[p.customer]?.name || 'Cliente Asaas' })),
          subscriptions: tenant.asaas.subscriptions.map(s => ({ ...s, customerName: customersMap[s.customer]?.name || 'Cliente Asaas' })),
          window: { startDate, endDate, statusOnly }
        };
      }

      return null;
    },
    testExternalProvider: async (action) => {
      const fault = faultContext.getStore()?.fault || '';
      if (action.type === 'asaas_create_charge') {
        const key = `${action.tenantId}:${action.idempotencyKey}`;
        if (externalLedger.asaasChargesByKey.has(key)) {
          const existing = externalLedger.asaasChargesByKey.get(key);
          return {
            providerChargeId: existing.providerChargeId,
            providerStatus: 'PENDING',
            nfseStatus: 'SCHEDULED',
            reconciledAfterLostResponse: true
          };
        }
        // Pequeno atraso para permitir teste de concorrência simultânea
        await new Promise(r => setTimeout(r, 25));
        const created = {
          providerChargeId: `pay_qa_gen_${crypto.randomBytes(4).toString('hex')}`,
          tenantId: action.tenantId,
          idempotencyKey: action.idempotencyKey,
          amountCents: action.amountCents,
          dueDate: action.dueDate,
          createdAt: new Date().toISOString()
        };
        externalLedger.asaasChargesByKey.set(key, created);
        // Também adiciona ao Asaas sintético do tenant para consultas subsequentes
        state[action.tenantId]?.asaas.payments.push({
          id: created.providerChargeId,
          customer: action.client?.asaasId || 'cus_qa_fat',
          value: action.amountCents / 100,
          netValue: (action.amountCents - 500) / 100,
          status: 'PENDING',
          billingType: 'BOLETO',
          dueDate: action.dueDate,
          originalDueDate: action.dueDate,
          dateCreated: '2026-12-07',
          description: action.description
        });
        if (fault === 'lost_response_after_accept') {
          throw new McpDomainError(
            'LOST_RESPONSE_AFTER_ACCEPT',
            'Conexão perdida após o provedor aceitar a cobrança. Reenvie com a mesma idempotencyKey para reconciliar sem duplicar.',
            { statusCode: 504, retryable: true }
          );
        }
        return {
          providerChargeId: created.providerChargeId,
          providerStatus: 'PENDING',
          nfseStatus: 'SCHEDULED',
          reconciledAfterLostResponse: false
        };
      }

      if (action.type === 'send_email') {
        const msg = {
          messageId: `msg_qa_${crypto.randomBytes(5).toString('hex')}`,
          deliveryStatus: 'SENT_TO_TEST_COLLECTOR',
          to: action.to,
          subject: action.subject,
          tenantId: action.tenantId
        };
        externalLedger.emails.push(msg);
        return msg;
      }

      if (action.type.startsWith('notify_')) {
        const ntf = {
          messageId: `ntf_qa_${crypto.randomBytes(5).toString('hex')}`,
          deliveryStatus: 'SENT_TO_TEST_DESTINATION',
          channel: action.type.replace('notify_', ''),
          destination: action.destination,
          tenantId: action.tenantId
        };
        externalLedger.notifications.push(ntf);
        return ntf;
      }

      return { messageId: 'ok', deliveryStatus: 'OK' };
    }
  });

  const server = http.createServer(async (req, res) => {
    const fullUrl = req.url || '/';
    const cleanUrl = fullUrl.split('?')[0];
    const fault = String(req.headers['x-qa-inject-fault'] || '').trim();

    return faultContext.run({ fault }, async () => {
      try {
        if (req.method === 'GET' && cleanUrl === '/api/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', environment: 'staging', service: 'timesheet-mcp-qa-staging' }));
          return;
        }
        if (req.method === 'POST' && cleanUrl === '/api/qa/reset') {
          state = createQaDataset();
          externalLedger.asaasChargesByKey.clear();
          externalLedger.emails.length = 0;
          externalLedger.notifications.length = 0;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, message: 'Massa sintética de homologação reiniciada.' }));
          return;
        }
        if (cleanUrl === '/api/mcp') {
          await handlers.handleMcpProtocolRequest(req, res);
          return;
        }
        if (req.method === 'GET' && cleanUrl.startsWith('/api/mcp/artifacts/')) {
          await handlers.handleArtifactDownload(req, res, cleanUrl);
          return;
        }
        if (cleanUrl.startsWith('/api/ai/')) {
          await handlers.handleAiRestRequest(req, res, fullUrl);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Rota não encontrada no servidor QA staging.' }));
      } catch (err) {
        res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: { code: err.code || 'STAGING_ERROR', message: err.message } }));
      }
    });
  });

  return {
    server,
    tokens: resolvedTokens,
    externalLedger,
    resetState: () => {
      state = createQaDataset();
      externalLedger.asaasChargesByKey.clear();
      externalLedger.emails.length = 0;
      externalLedger.notifications.length = 0;
    },
    start: () => new Promise(resolve => {
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        resolve({ port: addr.port, url: `http://127.0.0.1:${addr.port}` });
      });
    }),
    stop: () => new Promise(resolve => server.close(resolve))
  };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const stagingPort = Number(process.env.MCP_STAGING_PORT || 3099);
  const staging = createStagingServer({ port: stagingPort });
  staging.start().then(({ url }) => {
    console.log(`[MCP Staging QA] Servidor ativo em ${url}/api/mcp`);
    console.log(`[MCP Staging QA] Reset de massa: POST ${url}/api/qa/reset`);
    console.log(`[MCP Staging QA] Identidades ativas: qa-a-reader (read), qa-a-operator (all), qa-b-operator (isolated)`);
  });
}
