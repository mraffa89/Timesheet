import { createClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_URL = 'https://lvxluxcinohxnzddzhhh.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx2eGx1eGNpbm9oeG56ZGR6aGhoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1NjYyMzIsImV4cCI6MjA5MTE0MjIzMn0.RnVdwMEaOmpZcPSGUqZCOC9yTt1QyKAq70QkIeUYaVQ';

export function getSupabaseCredentials() {
  const url = (localStorage.getItem('raffa_supabase_url') || import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL || '').trim();
  const key = (localStorage.getItem('raffa_supabase_anon_key') || import.meta.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY || '').trim();
  return { url, key, isConfigured: !!(url && key) };
}

export function getSupabaseInstance() {
  const { url, key, isConfigured } = getSupabaseCredentials();
  if (!isConfigured) return null;
  return createClient(url, key);
}

export function checkSupabaseConfigured() {
  return getSupabaseCredentials().isConfigured;
}

export const isSupabaseConfigured = getSupabaseCredentials().isConfigured;
export const supabase = getSupabaseInstance();

// Database helper functions with automatic LocalStorage fallback checked in App.jsx

// Local cache helper for client fiscal settings (retainIss & issRate) to ensure
// full 6-decimal persistence even before SQL migration is run on Supabase
function readClientFiscalCache() {
  try {
    const raw = localStorage.getItem('raffa_client_fiscal_v1');
    return raw ? JSON.parse(raw) : {};
  } catch (_) {
    return {};
  }
}

function writeClientFiscalCache(client, idOverride = null) {
  if (!client) return;
  const cache = readClientFiscalCache();
  const idKey = idOverride || client.id;
  const cnpjKey = (client.cnpj || client.cpfCnpj || '').replace(/\D/g, '');

  const hasRetain = client.retainIss !== undefined && client.retainIss !== null;
  const parsedRate = client.issRate !== undefined && client.issRate !== null && client.issRate !== ''
    ? Number(String(client.issRate).replace(',', '.'))
    : null;
  const validRate = parsedRate !== null && Number.isFinite(parsedRate) ? parsedRate : null;

  if (!hasRetain && validRate === null) return;

  const entry = {
    retainIss: hasRetain ? Boolean(client.retainIss) : undefined,
    issRate: validRate
  };

  if (idKey) cache[`id:${idKey}`] = { ...(cache[`id:${idKey}`] || {}), ...entry };
  if (cnpjKey) cache[`cnpj:${cnpjKey}`] = { ...(cache[`cnpj:${cnpjKey}`] || {}), ...entry };

  try {
    localStorage.setItem('raffa_client_fiscal_v1', JSON.stringify(cache));
  } catch (_) {}
}

function getClientFiscalFromCache(dbClient) {
  const cache = readClientFiscalCache();
  const idKey = dbClient?.id ? `id:${dbClient.id}` : null;
  const cnpjClean = (dbClient?.cnpj || '').replace(/\D/g, '');
  const cnpjKey = cnpjClean ? `cnpj:${cnpjClean}` : null;

  return (idKey && cache[idKey]) || (cnpjKey && cache[cnpjKey]) || null;
}

export async function getClientsDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { data, error } = await db
    .from('clients')
    .select('*')
    .order('name');
  if (error) throw error;
  return data.map(mapClientFromDb);
}

export async function addClientDb(client) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbClient = mapClientToDb(client);
  try {
    const { data, error } = await db
      .from('clients')
      .insert([dbClient])
      .select();
    if (error) throw error;
    writeClientFiscalCache(client, data[0]?.id);
    return mapClientFromDb(data[0]);
  } catch (err) {
    if (err.message && (err.message.includes('retain_iss') || err.message.includes('iss_rate') || err.message.includes('column') || err.message.includes('schema cache'))) {
      const fallbackClient = { ...dbClient };
      delete fallbackClient.retain_iss;
      delete fallbackClient.iss_rate;
      const { data, error } = await db
        .from('clients')
        .insert([fallbackClient])
        .select();
      if (error) throw error;
      writeClientFiscalCache(client, data[0]?.id);
      return mapClientFromDb(data[0]);
    }
    throw err;
  }
}

export async function updateClientDb(id, client) {
  const db = getSupabaseInstance();
  if (!db) return null;
  writeClientFiscalCache(client, id);
  const dbClient = mapClientToDb(client);
  try {
    const { data, error } = await db
      .from('clients')
      .update(dbClient)
      .eq('id', id)
      .select();
    if (error) throw error;
    return mapClientFromDb(data[0]);
  } catch (err) {
    if (err.message && (err.message.includes('retain_iss') || err.message.includes('iss_rate') || err.message.includes('column') || err.message.includes('schema cache'))) {
      const fallbackClient = { ...dbClient };
      delete fallbackClient.retain_iss;
      delete fallbackClient.iss_rate;
      const { data, error } = await db
        .from('clients')
        .update(fallbackClient)
        .eq('id', id)
        .select();
      if (error) throw error;
      return mapClientFromDb(data[0]);
    }
    throw err;
  }
}

export async function deleteClientDb(id) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('clients')
    .delete()
    .eq('id', id);
  if (error) throw error;
  return true;
}

export async function getEntriesDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { data, error } = await db
    .from('entries')
    .select('*')
    .order('request_date', { ascending: false });
  if (error) throw error;
  
  return data.map(mapEntryFromDb);
}

export async function addEntryDb(entry) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbEntry = mapEntryToDb(entry);
  const { data, error } = await db
    .from('entries')
    .insert([dbEntry])
    .select();
  if (error) throw error;
  return mapEntryFromDb(data[0]);
}

export async function updateEntryDb(id, entry) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbEntry = mapEntryToDb(entry);
  const { data, error } = await db
    .from('entries')
    .update(dbEntry)
    .eq('id', id)
    .select();
  if (error) throw error;
  return mapEntryFromDb(data[0]);
}

export async function deleteEntryDb(id) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('entries')
    .delete()
    .eq('id', id);
  if (error) throw error;
  return true;
}

export async function clearAllEntriesDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('entries')
    .delete()
    .neq('id', '00000000-0000-0000-0000-000000000000');
  if (error) throw error;
  return true;
}

export async function clearAllClientsDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('clients')
    .delete()
    .neq('id', '00000000-0000-0000-0000-000000000000');
  if (error) throw error;
  return true;
}

export async function addEntriesBulkDb(entriesList) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbEntries = entriesList.map(mapEntryToDb);
  const { data, error } = await db
    .from('entries')
    .insert(dbEntries)
    .select();
  if (error) throw error;
  return data.map(mapEntryFromDb);
}

// Helpers to map object keys between camelCase (JS) and snake_case (Postgres)
function mapEntryToDb(entry) {
  return {
    client_id: entry.clientId,
    request_date: entry.requestDate,
    delivery_date: entry.deliveryDate || null,
    description: entry.description,
    type: entry.type || 'Digital',
    requester: entry.requester || '',
    hours: entry.hours || 0,
    job_link: entry.jobLink || null,
    billable: entry.billable !== undefined ? entry.billable : true,
    status: entry.status || 'Finalizado'
  };
}

function mapEntryFromDb(dbEntry) {
  return {
    id: dbEntry.id,
    clientId: dbEntry.client_id,
    requestDate: dbEntry.request_date,
    deliveryDate: dbEntry.delivery_date,
    description: dbEntry.description,
    type: dbEntry.type,
    requester: dbEntry.requester,
    hours: parseFloat(dbEntry.hours),
    jobLink: dbEntry.job_link,
    billable: dbEntry.billable,
    status: dbEntry.status
  };
}

function mapClientToDb(client) {
  const parsedIssRate = client.issRate !== undefined && client.issRate !== null && client.issRate !== ''
    ? Number(String(client.issRate).replace(',', '.'))
    : null;

  const payload = {
    name: client.name,
    email: client.email || null,
    additional_email: client.additionalEmail || null,
    cnpj: client.cnpj || client.cpfCnpj || null,
    phone: client.phone || null,
    address: client.address || null,
    contract_type: client.contractType || 'hybrid',
    fixed_fee: client.fixedFee !== undefined ? parseFloat(client.fixedFee) : 0,
    hours_included: client.hoursIncluded !== undefined ? parseFloat(client.hoursIncluded) : 0,
    hourly_rate: client.hourlyRate !== undefined ? parseFloat(client.hourlyRate) : 0,
    is_active: client.isActive !== undefined ? client.isActive : true
  };

  if (client.retainIss !== undefined) {
    payload.retain_iss = Boolean(client.retainIss);
  }
  if (parsedIssRate !== null && Number.isFinite(parsedIssRate)) {
    payload.iss_rate = parsedIssRate;
  } else if (client.issRate === null) {
    payload.iss_rate = null;
  }

  return payload;
}

function mapClientFromDb(dbClient) {
  const cachedFiscal = getClientFiscalFromCache(dbClient);
  const clientNameLower = (dbClient.name || '').toLowerCase();
  const isPedroRafael = clientNameLower.includes('pedro') && (clientNameLower.includes('rafael') || clientNameLower.includes('&'));

  let retainIss;
  if (dbClient.retain_iss !== undefined && dbClient.retain_iss !== null) {
    retainIss = Boolean(dbClient.retain_iss);
  } else if (dbClient.retainIss !== undefined && dbClient.retainIss !== null) {
    retainIss = Boolean(dbClient.retainIss);
  } else if (cachedFiscal?.retainIss !== undefined) {
    retainIss = Boolean(cachedFiscal.retainIss);
  } else {
    retainIss = isPedroRafael;
  }

  let issRate = null;
  const rawDbIss = dbClient.iss_rate !== undefined && dbClient.iss_rate !== null
    ? dbClient.iss_rate
    : dbClient.issRate;
  if (rawDbIss !== undefined && rawDbIss !== null && rawDbIss !== '') {
    const num = Number(String(rawDbIss).replace(',', '.'));
    if (Number.isFinite(num)) issRate = num;
  } else if (cachedFiscal?.issRate !== undefined && cachedFiscal?.issRate !== null) {
    issRate = cachedFiscal.issRate;
  }

  return {
    id: dbClient.id,
    name: dbClient.name,
    email: dbClient.email || '',
    additionalEmail: dbClient.additional_email || dbClient.additionalEmail || '',
    cnpj: dbClient.cnpj || '',
    phone: dbClient.phone || '',
    address: dbClient.address || '',
    contractType: dbClient.contract_type || dbClient.contractType || 'hybrid',
    fixedFee: parseFloat(dbClient.fixed_fee !== undefined ? dbClient.fixed_fee : dbClient.fixedFee || 0),
    hoursIncluded: parseFloat(dbClient.hours_included !== undefined ? dbClient.hours_included : dbClient.hoursIncluded || 0),
    hourlyRate: parseFloat(dbClient.hourly_rate !== undefined ? dbClient.hourly_rate : dbClient.hourlyRate || 0),
    isActive: dbClient.is_active !== undefined ? dbClient.is_active : true,
    retainIss,
    issRate
  };
}

// ═══════════════════════════════════════════════════════════════
// Freelancers / Prestadores de Serviço
// ═══════════════════════════════════════════════════════════════

export async function getFreelancersDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { data, error } = await db
    .from('freelancers')
    .select('*')
    .order('name');
  if (error) throw error;
  return data.map(mapFreelancerFromDb);
}

export async function addFreelancerDb(freelancer) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbFreelancer = mapFreelancerToDb(freelancer);
  const { data, error } = await db
    .from('freelancers')
    .insert([dbFreelancer])
    .select();
  if (error) throw error;
  return mapFreelancerFromDb(data[0]);
}

export async function updateFreelancerDb(id, freelancer) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbFreelancer = mapFreelancerToDb(freelancer);
  const { data, error } = await db
    .from('freelancers')
    .update(dbFreelancer)
    .eq('id', id)
    .select();
  if (error) throw error;
  return mapFreelancerFromDb(data[0]);
}

export async function deleteFreelancerDb(id) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('freelancers')
    .delete()
    .eq('id', id);
  if (error) throw error;
  return true;
}

function mapFreelancerToDb(freelancer) {
  return {
    name: freelancer.name,
    username: (freelancer.username || freelancer.email || '').trim().toLowerCase(),
    password: freelancer.password || '',
    hourly_rate: freelancer.hourlyRate !== undefined ? parseFloat(freelancer.hourlyRate) : 0,
    specialty: freelancer.specialty || '',
    pix_key: freelancer.pixKey || '',
    phone: freelancer.phone || '',
    allowed_tabs: freelancer.allowedTabs || ['freelancer-tasks'],
    is_active: freelancer.isActive !== undefined ? freelancer.isActive : true
  };
}

export function mapFreelancerFromDb(db) {
  return {
    id: db.id,
    name: db.name,
    username: db.username || '',
    email: db.username || '',
    password: db.password || '',
    hourlyRate: parseFloat(db.hourly_rate !== undefined ? db.hourly_rate : 0),
    specialty: db.specialty || '',
    pixKey: db.pix_key || '',
    phone: db.phone || '',
    allowedTabs: db.allowed_tabs || ['freelancer-tasks'],
    isActive: db.is_active !== undefined ? db.is_active : true,
    createdAt: db.created_at
  };
}

export async function authenticateFreelancerDb(loginIdentifier, rawPassword) {
  const db = getSupabaseInstance();
  if (!db) {
    return { success: false, reason: 'supabase_not_configured' };
  }

  const cleanLogin = String(loginIdentifier || '').trim().toLowerCase();
  const cleanPass = String(rawPassword || '').trim();

  try {
    const { data, error } = await db
      .from('freelancers')
      .select('*');

    if (error) {
      return { success: false, reason: 'database_error', error: error.message };
    }

    if (!data || data.length === 0) {
      return { success: false, reason: 'empty_table_or_rls' };
    }

    const freelas = data.map(mapFreelancerFromDb);

    const normalize = (s) => String(s || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const target = normalize(cleanLogin);
    const targetPrefix = target.includes('@') ? target.split('@')[0] : target;

    const matched = freelas.find(f => {
      const u = normalize(f.username);
      const e = normalize(f.email);
      const n = normalize(f.name);
      const uPrefix = u.includes('@') ? u.split('@')[0] : u;

      const userMatches = u === target || e === target || n === target || u === targetPrefix || uPrefix === target;
      const passMatches = String(f.password || '').trim() === cleanPass;

      return userMatches && passMatches;
    });

    if (matched) {
      if (matched.isActive === false) {
        return { success: false, reason: 'inactive_user', user: matched };
      }
      return { success: true, user: matched, all: freelas };
    }

    // Verifica se o usuário foi encontrado, mas a senha está incorreta
    const userExists = freelas.some(f => {
      const u = normalize(f.username);
      const e = normalize(f.email);
      const n = normalize(f.name);
      const uPrefix = u.includes('@') ? u.split('@')[0] : u;
      return u === target || e === target || n === target || u === targetPrefix || uPrefix === target;
    });

    if (userExists) {
      return { success: false, reason: 'wrong_password', all: freelas };
    }

    return { success: false, reason: 'user_not_found', all: freelas };
  } catch (err) {
    return { success: false, reason: 'database_error', error: err.message };
  }
}

// ═══════════════════════════════════════════════════════════════
// Demandas / Tarefas de Freelancers
// ═══════════════════════════════════════════════════════════════

export async function getFreelancerTasksDb() {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { data, error } = await db
    .from('freelancer_tasks')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data.map(mapFreelancerTaskFromDb);
}

export async function addFreelancerTaskDb(task) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbTask = mapFreelancerTaskToDb(task);
  const { data, error } = await db
    .from('freelancer_tasks')
    .insert([dbTask])
    .select();
  if (error) throw error;
  return mapFreelancerTaskFromDb(data[0]);
}

export async function updateFreelancerTaskDb(id, task) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const dbTask = mapFreelancerTaskToDb(task, true);
  try {
    const { data, error } = await db
      .from('freelancer_tasks')
      .update(dbTask)
      .eq('id', id)
      .select();
    if (error) throw error;
    return data && data[0] ? mapFreelancerTaskFromDb(data[0]) : null;
  } catch (err) {
    // Caso a tabela no Supabase ainda não possua as colunas payment_id/date/receipt_url
    if (err.message && (err.message.includes('payment_') || err.message.includes('column') || err.message.includes('schema cache'))) {
      console.warn("Supabase ainda não possui colunas de pagamento, atualizando apenas campos padrão:", err.message);
      const fallbackTask = { ...dbTask };
      delete fallbackTask.payment_id;
      delete fallbackTask.payment_date;
      delete fallbackTask.payment_value;
      delete fallbackTask.payment_receipt_url;
      const { data: fallbackData, error: fallbackError } = await db
        .from('freelancer_tasks')
        .update(fallbackTask)
        .eq('id', id)
        .select();
      if (!fallbackError && fallbackData && fallbackData[0]) {
        return mapFreelancerTaskFromDb(fallbackData[0]);
      }
    }
    throw err;
  }
}

export async function deleteFreelancerTaskDb(id) {
  const db = getSupabaseInstance();
  if (!db) return null;
  const { error } = await db
    .from('freelancer_tasks')
    .delete()
    .eq('id', id);
  if (error) throw error;
  return true;
}

function mapFreelancerTaskToDb(task, isPartialUpdate = false) {
  if (isPartialUpdate) {
    const payload = {};
    if (task.title !== undefined) payload.title = task.title;
    if (task.freelancerId !== undefined) payload.freelancer_id = task.freelancerId || null;
    if (task.clientId !== undefined) payload.client_id = task.clientId || null;
    if (task.category !== undefined) payload.category = task.category || 'Digital';
    if (task.requestDate !== undefined) payload.request_date = task.requestDate || null;
    if (task.expectedDueDate !== undefined) payload.expected_due_date = task.expectedDueDate || null;
    if (task.actualDeliveryDate !== undefined) payload.actual_delivery_date = task.actualDeliveryDate || null;
    if (task.hours !== undefined) payload.hours = parseFloat(task.hours) || 0;
    if (task.briefingUrl !== undefined) payload.briefing_url = task.briefingUrl || null;
    if (task.notes !== undefined) payload.notes = task.notes || null;
    if (task.status !== undefined) payload.status = task.status;
    if (task.paymentId !== undefined) payload.payment_id = task.paymentId || null;
    if (task.paymentDate !== undefined) payload.payment_date = task.paymentDate || null;
    if (task.paymentValue !== undefined) payload.payment_value = task.paymentValue ? parseFloat(task.paymentValue) : null;
    if (task.paymentReceiptUrl !== undefined) payload.payment_receipt_url = task.paymentReceiptUrl || null;
    return payload;
  }

  const payload = {
    title: task.title,
    freelancer_id: task.freelancerId || null,
    client_id: task.clientId || null,
    category: task.category || 'Digital',
    request_date: task.requestDate || null,
    expected_due_date: task.expectedDueDate || null,
    actual_delivery_date: task.actualDeliveryDate || null,
    hours: task.hours !== undefined ? parseFloat(task.hours) : 0,
    briefing_url: task.briefingUrl || null,
    notes: task.notes || null,
    status: task.status || 'pending'
  };
  if (task.paymentId !== undefined) payload.payment_id = task.paymentId || null;
  if (task.paymentDate !== undefined) payload.payment_date = task.paymentDate || null;
  if (task.paymentValue !== undefined) payload.payment_value = task.paymentValue ? parseFloat(task.paymentValue) : null;
  if (task.paymentReceiptUrl !== undefined) payload.payment_receipt_url = task.paymentReceiptUrl || null;
  return payload;
}

function mapFreelancerTaskFromDb(db) {
  return {
    id: db.id,
    title: db.title,
    freelancerId: db.freelancer_id,
    clientId: db.client_id,
    category: db.category || 'Digital',
    requestDate: db.request_date || '',
    expectedDueDate: db.expected_due_date || '',
    actualDeliveryDate: db.actual_delivery_date || '',
    hours: parseFloat(db.hours !== undefined ? db.hours : 0),
    briefingUrl: db.briefing_url || '',
    notes: db.notes || '',
    status: db.status || 'pending',
    paymentId: db.payment_id || null,
    paymentDate: db.payment_date || null,
    paymentValue: db.payment_value ? parseFloat(db.payment_value) : null,
    paymentReceiptUrl: db.payment_receipt_url || null,
    createdAt: db.created_at
  };
}

// ═══════════════════════════════════════════════════════════════
// Configurações do Sistema na Nuvem (public.system_settings)
// ═══════════════════════════════════════════════════════════════

export const CLOUD_SETTING_KEYS = [
  'raffa_asaas_env',
  'raffa_asaas_auto_nfe',
  'raffa_asaas_national_portal',
  'raffa_asaas_service_code_manual',
  'raffa_asaas_service_name_manual',
  'raffa_provider_iss_rate',
  'raffa_asaas_iss_rate',
  'raffa_provider_iss_competencia',
  'raffa_provider_iss_updated_at',
  'raffa_default_hourly_rate',
  'raffa_smtp_host',
  'raffa_smtp_port',
  'raffa_smtp_user',
  'raffa_smtp_pass',
  'raffa_smtp_sender',
  'raffa_evolution_api_url',
  'raffa_evolution_instance',
  'raffa_evolution_api_key',
  'raffa_evolution_notification_tpl',
  'raffa_email_subject_tpl',
  'raffa_email_body_tpl',
  'raffa_freelancer_email_subject_tpl',
  'raffa_freelancer_email_body_tpl',
  'raffa_company_info',
  'raffa_service_categories_v1',
  'raffa_auth_email',
  'raffa_fiscal_webhook_key',
  'raffa_planyway_board_map_v1',
  'raffa_extra_revenues_v1',
  'raffa_financial_expenses_v1',
  'raffa_financial_excluded_subs_v1',
  'raffa_revenue_categories_v1',
  'raffa_expense_categories_v1',
  'raffa_financial_cancelled_subs_v1',
  'raffa_financial_whatsapp_alerts_config_v1',
  'raffa_asaas_reconcile_memory_v1',
  'raffa_asaas_ignored_tx_v1'
];

export async function getSystemSettingsDb() {
  const db = getSupabaseInstance();
  if (!db) return { tableExists: false, settings: {} };
  try {
    const { data, error } = await db
      .from('system_settings')
      .select('key, value, updated_at');
    if (error) {
      if (
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        (error.message && (error.message.includes('system_settings') || error.message.includes('schema cache')))
      ) {
        return { tableExists: false, settings: {} };
      }
      throw error;
    }
    const settings = {};
    (data || []).forEach(row => {
      settings[row.key] = row.value;
    });
    return { tableExists: true, settings };
  } catch (err) {
    console.warn('Aviso ao ler system_settings no Supabase:', err.message || err);
    return { tableExists: false, settings: {} };
  }
}

export async function saveSystemSettingsDb(partialSettings = {}) {
  const db = getSupabaseInstance();
  if (!db) return { success: false, reason: 'not_configured' };

  const now = new Date().toISOString();
  const rows = Object.entries(partialSettings)
    .filter(([, val]) => val !== undefined)
    .map(([key, value]) => ({
      key,
      value,
      updated_at: now
    }));

  if (rows.length === 0) return { success: true };

  try {
    const { error } = await db
      .from('system_settings')
      .upsert(rows, { onConflict: 'key' });
    if (error) {
      if (
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        (error.message && (error.message.includes('system_settings') || error.message.includes('schema cache')))
      ) {
        return { success: false, tableMissing: true };
      }
      throw error;
    }
    return { success: true };
  } catch (err) {
    console.warn('Aviso ao salvar system_settings no Supabase:', err.message || err);
    return { success: false, error: err.message || String(err) };
  }
}


