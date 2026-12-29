import http from 'http';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';
import { createMcpAndAiHandlers } from './mcpServer.js';

const PORT = process.env.SMTP_SERVER_PORT || 3001;
const BACKEND_USER_AGENT = 'MatheusRaffa-Timesheet-Backend/1.11.0 (Node.js)';
const ADMIN_COOKIE_NAME = 'raffa_admin_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 dias

const DEFAULT_SUPABASE_URL = 'https://lvxluxcinohxnzddzhhh.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx2eGx1eGNpbm9oeG56ZGR6aGhoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1NjYyMzIsImV4cCI6MjA5MTE0MjIzMn0.RnVdwMEaOmpZcPSGUqZCOC9yTt1QyKAq70QkIeUYaVQ';

function getServerSupabase() {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_ANON_KEY
  ).trim();
  return createClient(url, key);
}

// ═══════════════════════════════════════════════════════════════
// Segurança: Sessão Admin HttpOnly (HMAC-SHA256) + Cofre AES-256-GCM
// ═══════════════════════════════════════════════════════════════

function getLegacyFallbackKey(purpose) {
  const baseSecret = `${process.env.SUPABASE_SERVICE_ROLE_KEY || DEFAULT_SUPABASE_ANON_KEY}|${DEFAULT_SUPABASE_URL}`.trim();
  return crypto.createHash('sha256').update(`${purpose}:${baseSecret}`).digest();
}

function getDerivedKey(purpose) {
  const baseSecret = (
    process.env.SESSION_SECRET ||
    process.env.VAULT_SECRET ||
    `${process.env.SUPABASE_SERVICE_ROLE_KEY || DEFAULT_SUPABASE_ANON_KEY}|${DEFAULT_SUPABASE_URL}`
  ).trim();
  return crypto.createHash('sha256').update(`${purpose}:${baseSecret}`).digest();
}

export function encryptSecret(plaintext) {
  const plain = String(plaintext || '').trim();
  if (!plain) return '';
  const key = getDerivedKey('raffa-vault-aes256gcm-v1');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptWithSpecificKey(raw, key) {
  const parts = raw.split(':');
  if (parts.length !== 5) return '';
  const [, , ivHex, tagHex, dataHex] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8').trim();
}

export function decryptSecretWithMeta(stored) {
  const raw = String(stored || '').trim();
  if (!raw) return { value: '', usedLegacyKey: false };
  if (!raw.startsWith('enc:v1:')) return { value: raw, usedLegacyKey: false };

  const primaryKey = getDerivedKey('raffa-vault-aes256gcm-v1');
  try {
    return { value: decryptWithSpecificKey(raw, primaryKey), usedLegacyKey: false };
  } catch (_) {
    // Se SESSION_SECRET/VAULT_SECRET acabou de ser ativada, tenta descriptografar com a chave legada para re-criptografar automaticamente
    if (process.env.SESSION_SECRET || process.env.VAULT_SECRET) {
      try {
        const legacyKey = getLegacyFallbackKey('raffa-vault-aes256gcm-v1');
        const val = decryptWithSpecificKey(raw, legacyKey);
        if (val) return { value: val, usedLegacyKey: true };
      } catch (legacyErr) {
        console.error('[Vault] Falha ao descriptografar segredo (chave atual e legada):', legacyErr.message);
      }
    }
    return { value: '', usedLegacyKey: false };
  }
}

export function decryptSecret(stored) {
  return decryptSecretWithMeta(stored).value;
}

export function maskSecretToken(token) {
  const t = String(token || '').trim();
  if (!t) return '';
  if (t.length <= 10) return '••••••••';
  return `${t.slice(0, 6)}••••••••••${t.slice(-4)}`;
}

function timingSafeEqualsStr(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const map = {};
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    try {
      map[k] = decodeURIComponent(v);
    } catch (_) {
      map[k] = v;
    }
  });
  return map;
}

const ALL_SYSTEM_TABS = ['dashboard', 'clients', 'timesheet', 'reports', 'financial', 'freelancers', 'settings'];

function sanitizeAllowedTabs(tabs) {
  if (!Array.isArray(tabs)) return ['dashboard'];
  const valid = tabs.filter(t => ALL_SYSTEM_TABS.includes(t));
  return valid.length > 0 ? Array.from(new Set(valid)) : ['dashboard'];
}

function signAdminSession(emailOrUser) {
  const nowSec = Math.floor(Date.now() / 1000);
  const isObj = emailOrUser && typeof emailOrUser === 'object';
  const role = isObj && emailOrUser.role ? emailOrUser.role : 'Administrador';
  const payload = {
    id: isObj ? (emailOrUser.id || 'master-admin') : 'master-admin',
    email: String(isObj ? emailOrUser.email : emailOrUser || '').trim().toLowerCase(),
    name: isObj ? (emailOrUser.name || '') : '',
    role,
    isMaster: isObj ? Boolean(emailOrUser.isMaster) : true,
    allowedTabs: role === 'Administrador'
      ? [...ALL_SYSTEM_TABS]
      : sanitizeAllowedTabs(isObj ? emailOrUser.allowedTabs : ALL_SYSTEM_TABS),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getDerivedKey('raffa-admin-session-v1'))
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyAdminSessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payloadB64, sigB64] = token.split('.');
  if (!payloadB64 || !sigB64) return null;
  const expectedSig = crypto
    .createHmac('sha256', getDerivedKey('raffa-admin-session-v1'))
    .update(payloadB64)
    .digest('base64url');
  const bufA = Buffer.from(sigB64);
  const bufB = Buffer.from(expectedSig);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!parsed || !['Administrador', 'Usuario'].includes(parsed.role)) return null;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (!Array.isArray(parsed.allowedTabs)) {
      parsed.allowedTabs = parsed.role === 'Administrador' ? [...ALL_SYSTEM_TABS] : ['dashboard'];
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

export function getAdminSessionFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies[ADMIN_COOKIE_NAME];
  return verifyAdminSessionToken(token);
}

function requireAdminSession(req, requiredAnyTabs = null) {
  const session = getAdminSessionFromReq(req);
  if (!session) {
    const err = new Error('Sessão não autenticada ou expirada. Faça login novamente.');
    err.statusCode = 401;
    throw err;
  }
  if (requiredAnyTabs && Array.isArray(requiredAnyTabs) && session.role !== 'Administrador') {
    const allowed = Array.isArray(session.allowedTabs) ? session.allowedTabs : [];
    const hasPerm = requiredAnyTabs.some(t => allowed.includes(t));
    if (!hasPerm) {
      const err = new Error('Seu usuário não tem permissão para acessar este recurso.');
      err.statusCode = 403;
      throw err;
    }
  }
  return session;
}

async function getSystemUsersList() {
  const map = await getServerSettingsMap(['raffa_system_users_v1']);
  return Array.isArray(map.raffa_system_users_v1) ? map.raffa_system_users_v1 : [];
}

async function saveSystemUsersList(users) {
  const db = getServerSupabase();
  const { error } = await db.from('system_settings').upsert([
    {
      key: 'raffa_system_users_v1',
      value: users,
      updated_at: new Date().toISOString()
    }
  ], { onConflict: 'key' });
  if (error) throw new Error(`Erro ao salvar usuários no banco: ${error.message}`);
}

function sanitizeUserForClient(u) {
  return {
    id: u.id,
    name: u.name || '',
    email: u.email || '',
    role: u.role || 'Usuario',
    allowedTabs: u.role === 'Administrador' ? [...ALL_SYSTEM_TABS] : sanitizeAllowedTabs(u.allowedTabs),
    isActive: u.isActive !== false,
    createdAt: u.createdAt || null,
    updatedAt: u.updatedAt || null
  };
}

let cachedIntegrationsStatus = null;
let cachedIntegrationsAt = 0;

async function checkIntegrationsStatus({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedIntegrationsStatus && (now - cachedIntegrationsAt) < 45000) {
    return cachedIntegrationsStatus;
  }

  const result = {
    supabase: { status: 'disconnected', detail: 'Sem conexão' },
    asaas: { status: 'disconnected', env: 'production', detail: 'Não configurado' },
    evolution: { status: 'disconnected', detail: 'Não configurado' },
    checkedAt: new Date().toISOString()
  };

  let settingsMap = {};
  try {
    const db = getServerSupabase();
    const { data, error } = await db
      .from('system_settings')
      .select('key, value')
      .in('key', ['raffa_evolution_api_url', 'raffa_evolution_instance', 'raffa_evolution_api_key']);
    if (!error) {
      result.supabase = { status: 'connected', detail: 'Conectado' };
      (data || []).forEach(r => { settingsMap[r.key] = r.value; });
    } else {
      result.supabase = { status: 'disconnected', detail: error.message };
    }
  } catch (err) {
    result.supabase = { status: 'disconnected', detail: err.message || 'Erro de conexão' };
  }

  // Asaas live check (via backend-only token)
  try {
    const asaasCfg = await resolveAsaasConfigOnServer();
    result.asaas.env = asaasCfg.env;
    if (!asaasCfg.token) {
      result.asaas = { status: 'disconnected', env: asaasCfg.env, detail: 'Chave não configurada' };
    } else {
      const base = asaasCfg.env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      try {
        const res = await fetch(`${base}/customers?limit=1`, {
          method: 'GET',
          headers: { access_token: asaasCfg.token, Accept: 'application/json', 'User-Agent': BACKEND_USER_AGENT },
          signal: ctrl.signal
        });
        if (res.ok) {
          result.asaas = { status: 'connected', env: asaasCfg.env, detail: asaasCfg.env === 'production' ? 'Produção OK' : 'Sandbox OK' };
        } else if (res.status === 401 || res.status === 403) {
          result.asaas = { status: 'disconnected', env: asaasCfg.env, detail: `Não autorizado (${res.status})` };
        } else {
          result.asaas = { status: 'connecting', env: asaasCfg.env, detail: `HTTP ${res.status}` };
        }
      } finally {
        clearTimeout(t);
      }
    }
  } catch (err) {
    result.asaas = { status: 'connecting', env: result.asaas.env, detail: 'Instável / Timeout' };
  }

  // Evolution API live check
  try {
    const evoUrl = String(settingsMap.raffa_evolution_api_url || '').trim().replace(/\/+$/, '');
    const evoInstance = String(settingsMap.raffa_evolution_instance || '').trim();
    const evoKey = String(settingsMap.raffa_evolution_api_key || '').trim();
    if (!evoUrl || !evoInstance || !evoKey) {
      result.evolution = { status: 'disconnected', detail: 'Não configurado' };
    } else {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      try {
        const res = await fetch(`${evoUrl}/instance/connectionState/${encodeURIComponent(evoInstance)}`, {
          method: 'GET',
          headers: { apikey: evoKey, 'Content-Type': 'application/json' },
          signal: ctrl.signal
        });
        const data = await res.json().catch(() => ({}));
        const state = String(data?.instance?.state || data?.state || '').toLowerCase();
        if (res.ok && (state === 'open' || state === 'connected')) {
          result.evolution = { status: 'connected', detail: `Instância ${evoInstance} online` };
        } else if (res.ok && state === 'connecting') {
          result.evolution = { status: 'connecting', detail: 'Conectando / Aguardando QR' };
        } else {
          result.evolution = { status: 'disconnected', detail: state ? `Status: ${state}` : `HTTP ${res.status}` };
        }
      } finally {
        clearTimeout(t);
      }
    }
  } catch (err) {
    result.evolution = { status: 'connecting', detail: 'Instável / Timeout' };
  }

  cachedIntegrationsStatus = result;
  cachedIntegrationsAt = now;
  return result;
}

function buildSessionCookie(req, tokenValue, maxAgeSeconds) {
  const isHttps =
    req.headers?.['x-forwarded-proto'] === 'https' ||
    Boolean(req.socket?.encrypted);
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(tokenValue || '')}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

// Rate limiter em memória para proteger /api/auth/login contra força bruta
const loginAttemptsMap = new Map();
function checkLoginRateLimit(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = loginAttemptsMap.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + windowMs;
  }
  if (entry.count >= 12) {
    const err = new Error('Muitas tentativas de login. Aguarde alguns minutos antes de tentar novamente.');
    err.statusCode = 429;
    throw err;
  }
  return entry;
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const entry = loginAttemptsMap.get(ip) || { count: 0, resetAt: now + windowMs };
  if (now > entry.resetAt) {
    entry.count = 1;
    entry.resetAt = now + windowMs;
  } else {
    entry.count += 1;
  }
  loginAttemptsMap.set(ip, entry);
}

function clearFailedLogins(ip) {
  loginAttemptsMap.delete(ip);
}

async function getServerSettingsMap(keys) {
  const db = getServerSupabase();
  const { data, error } = await db
    .from('system_settings')
    .select('key, value')
    .in('key', keys);
  if (error) {
    throw new Error(`Erro ao ler configurações no servidor: ${error.message}`);
  }
  const map = {};
  (data || []).forEach(r => { map[r.key] = r.value; });
  return map;
}

/**
 * Resolve credenciais do Asaas exclusivamente no servidor (Backend-Only):
 * 1. Variável de ambiente ASAAS_API_KEY (máxima segurança recomendada)
 * 2. Cofre criptografado AES-256-GCM (raffa_asaas_token_enc_v1)
 * 3. Migração transparente única de raffa_asaas_token legado -> criptografa e apaga o texto puro
 */
export async function resolveAsaasConfigOnServer({
  readOnly = false,
  envObj = process.env,
  settingsLoader = getServerSettingsMap,
  dbFactory = getServerSupabase
} = {}) {
  const envToken = String(envObj.ASAAS_API_KEY || '').trim();
  const envModeOverride = String(envObj.ASAAS_ENV || '').trim().toLowerCase();

  let cloudSettings = {};
  try {
    cloudSettings = await settingsLoader([
      'raffa_asaas_token_enc_v1',
      'raffa_asaas_token',
      'raffa_asaas_env'
    ]);
  } catch (err) {
    if (!envToken) throw err;
  }

  const resolvedEnv = (
    envModeOverride === 'production' || envModeOverride === 'sandbox'
      ? envModeOverride
      : (String(cloudSettings.raffa_asaas_env || 'production').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production')
  );

  if (envToken) {
    // Em modo administrativo (readOnly=false), apaga eventual chave legada em texto puro; em leitura MCP/IA (readOnly=true), 0 escritas!
    if (!readOnly && cloudSettings.raffa_asaas_token) {
      try {
        const db = dbFactory();
        await db.from('system_settings').delete().eq('key', 'raffa_asaas_token');
      } catch (_) {}
    }
    return {
      token: envToken,
      env: resolvedEnv,
      source: 'env'
    };
  }

  const encToken = String(cloudSettings.raffa_asaas_token_enc_v1 || '').trim();
  if (encToken) {
    const { value: decrypted, usedLegacyKey } = decryptSecretWithMeta(encToken);
    if (decrypted) {
      if (!readOnly && usedLegacyKey) {
        try {
          const db = dbFactory();
          await db.from('system_settings').upsert([
            { key: 'raffa_asaas_token_enc_v1', value: encryptSecret(decrypted), updated_at: new Date().toISOString() }
          ], { onConflict: 'key' });
          console.log('[Asaas Security] Cofre Asaas re-criptografado automaticamente com SESSION_SECRET.');
        } catch (_) {}
      }
      if (!readOnly && cloudSettings.raffa_asaas_token) {
        try {
          const db = dbFactory();
          await db.from('system_settings').delete().eq('key', 'raffa_asaas_token');
        } catch (_) {}
      }
      return {
        token: decrypted,
        env: resolvedEnv,
        source: 'vault'
      };
    }
  }

  // Em contexto administrativo da UI, migra token legado para cofre; em leitura MCP/IA (readOnly=true), resolução estritamente passiva!
  const legacyPlain = String(cloudSettings.raffa_asaas_token || '').trim();
  if (legacyPlain) {
    if (!readOnly) {
      try {
        const db = dbFactory();
        const encrypted = encryptSecret(legacyPlain);
        await db.from('system_settings').upsert([
          { key: 'raffa_asaas_token_enc_v1', value: encrypted, updated_at: new Date().toISOString() }
        ], { onConflict: 'key' });
        await db.from('system_settings').delete().eq('key', 'raffa_asaas_token');
        console.log('[Asaas Security] Token legado migrado automaticamente para o cofre criptografado AES-256-GCM.');
      } catch (migErr) {
        console.warn('[Asaas Security] Aviso na migração automática do token:', migErr.message);
      }
    }
    return {
      token: legacyPlain,
      env: resolvedEnv,
      source: readOnly ? 'legacy_plaintext' : 'vault'
    };
  }

  return {
    token: '',
    env: resolvedEnv,
    source: 'none'
  };
}

// Whitelist estrita de rotas da API Asaas v3 usadas pelo sistema
const ALLOWED_ASAAS_PREFIXES = [
  '/customers',
  '/payments',
  '/subscriptions',
  '/invoices',
  '/fiscalInfo',
  '/transfers',
  '/finance',
  '/financialTransactions',
  '/bill'
];

function isAllowedAsaasSubpath(subpath) {
  if (!subpath || typeof subpath !== 'string') return false;
  if (!subpath.startsWith('/')) return false;
  if (subpath.includes('..') || subpath.includes('//') || subpath.includes('@') || subpath.includes('\\')) return false;
  const pathOnly = subpath.split('?')[0];
  return ALLOWED_ASAAS_PREFIXES.some(prefix => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`));
}

function readRawBodyBuffer(req, maxBytes = 26214400) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Tamanho da requisição excedeu o limite máximo permitido.');
        err.statusCode = 413;
        req.destroy();
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleAsaasBackendProxy(req, res, fullUrl) {
  requireAdminSession(req, ['dashboard', 'clients', 'reports', 'financial', 'freelancers', 'settings']);

  const subpath = fullUrl.slice('/api/asaas/proxy'.length) || '/';
  if (!isAllowedAsaasSubpath(subpath)) {
    res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ errors: [{ description: 'Endpoint Asaas não permitido pela política de segurança do backend.' }] }));
    return;
  }

  const allowedMethods = ['GET', 'POST', 'PUT', 'DELETE'];
  const method = String(req.method || 'GET').toUpperCase();
  if (!allowedMethods.includes(method)) {
    res.writeHead(405, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ errors: [{ description: 'Método HTTP não permitido.' }] }));
    return;
  }

  const { token, env } = await resolveAsaasConfigOnServer();
  if (!token) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ errors: [{ description: 'Chave de API do Asaas não configurada no servidor. Acesse Configurações → Integração com o Asaas.' }] }));
    return;
  }

  const asaasBase = env === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
  const targetUrl = `${asaasBase}${subpath}`;

  // Headers ESTRITAMENTE server-to-server (ZERO Referer, ZERO Origin, ZERO User-Agent de browser!)
  const upstreamHeaders = {
    access_token: token,
    Accept: 'application/json',
    'User-Agent': BACKEND_USER_AGENT
  };

  let bodyBuffer = undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const incomingContentType = String(req.headers['content-type'] || '').trim();
    bodyBuffer = await readRawBodyBuffer(req, 26214400);
    if (incomingContentType.toLowerCase().startsWith('multipart/form-data')) {
      upstreamHeaders['Content-Type'] = incomingContentType;
    } else if (bodyBuffer.length > 0) {
      upstreamHeaders['Content-Type'] = 'application/json';
    }
  }

  const upstreamRes = await fetch(targetUrl, {
    method,
    headers: upstreamHeaders,
    body: bodyBuffer && bodyBuffer.length > 0 ? bodyBuffer : undefined
  });

  const responseText = await upstreamRes.text();
  const resContentType = upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8';
  res.writeHead(upstreamRes.status, {
    'Content-Type': resContentType,
    'Cache-Control': 'no-store'
  });
  res.end(responseText);
}

function setCors(res, { allowWildcard = false } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (allowWildcard) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, apikey, x-api-key');
  }
}

export function sanitizeWhatsAppNumber(rawPhone) {
  if (!rawPhone) return '';
  let digits = String(rawPhone).replace(/\D/g, '');
  if (!digits) return '';

  // Remove leading zeros if present
  digits = digits.replace(/^0+/, '');

  // Brazilian numbers: if 10 or 11 digits (e.g. 11987654321), prepend country code 55
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }

  // Already has country code (e.g. 5511987654321 or foreign)
  return digits;
}

export function formatEmailContent(body, customHtml = null, pdfFilename = 'relatorio.pdf') {
  const rawBody = String(body || '').trim();
  const plainText = rawBody
    .replace(/<br\s*[\/]?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .trim();

  // If explicit HTML is passed, use it directly wrapped in container
  const hasHtml = customHtml || /<[a-z][\s\S]*>/i.test(rawBody);

  let innerContentHtml = '';

  if (hasHtml) {
    innerContentHtml = customHtml || rawBody;
  } else {
    // Convert plain text into clean, structured HTML
    const lines = rawBody.split('\n');
    const processed = [];
    let inList = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();

      if (line.startsWith('• ') || line.startsWith('- ') || line.startsWith('* ')) {
        if (!inList) {
          processed.push('<ul style="margin: 12px 0 16px 0; padding-left: 20px; list-style: disc; color: #334155;">');
          inList = true;
        }
        const bulletText = line.substring(2).trim();
        if (bulletText.includes(':')) {
          const colonIdx = bulletText.indexOf(':');
          const key = bulletText.substring(0, colonIdx);
          const val = bulletText.substring(colonIdx + 1);
          processed.push(`<li style="margin-bottom: 6px; line-height: 1.5; font-size: 14px;"><strong style="color: #0f172a;">${key}:</strong><span style="color: #334155;">${val}</span></li>`);
        } else {
          processed.push(`<li style="margin-bottom: 6px; line-height: 1.5; font-size: 14px; color: #334155;">${bulletText}</li>`);
        }
      } else {
        if (inList) {
          processed.push('</ul>');
          inList = false;
        }

        if (line === '') {
          processed.push('<div style="height: 12px;"></div>');
        } else if (
          line.startsWith('📋') || 
          line.startsWith('DEMANDAS QUITADAS') || 
          (line.toUpperCase() === line && line.length > 5 && !line.includes('@') && !line.includes('HTTP'))
        ) {
          processed.push(`
            <div style="margin: 18px 0 10px 0; padding: 8px 12px; background-color: #f1f5f9; border-left: 4px solid #0284c7; border-radius: 4px;">
              <strong style="color: #0f172a; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em;">${line}</strong>
            </div>
          `);
        } else {
          processed.push(`<p style="margin: 0 0 10px 0; line-height: 1.6; color: #334155; font-size: 15px;">${line}</p>`);
        }
      }
    }

    if (inList) {
      processed.push('</ul>');
    }

    innerContentHtml = processed.join('\n');
  }

  const fullHtml = `
<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Fechamento de Atividades</title>
</head>
<body style="margin: 0; padding: 24px 12px; background-color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 640px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #e2e8f0; box-shadow: 0 2px 8px rgba(0,0,0,0.04); overflow: hidden;">
    <tr>
      <td style="padding: 32px 32px 24px 32px; color: #1e293b; font-size: 15px; line-height: 1.6;">
        ${innerContentHtml}

        <!-- Rodapé do e-mail com espaçamento seguro antes dos anexos -->
        <div style="margin-top: 36px; padding-top: 20px; border-top: 1px solid #e2e8f0; font-size: 13px; color: #64748b; line-height: 1.5;">
          📎 <strong>Documento em anexo:</strong> O relatório detalhado em PDF encontra-se anexado a este e-mail logo abaixo.
        </div>
      </td>
    </tr>
  </table>
  <!-- Espaço extra para evitar que clientes como Apple Mail agrupem ícones colados ao texto -->
  <div style="height: 36px; line-height: 36px;">&nbsp;</div>
</body>
</html>
  `.trim();

  const formattedText = `${plainText}\n\n\n___________________________________\n📎 Anexo: ${pdfFilename || 'relatorio.pdf'}\n\n`;

  return {
    text: formattedText,
    html: fullHtml
  };
}

export async function verifySmtp({ host, port, user, pass }) {
  if (!host || !user || !pass) {
    throw new Error('Servidor (Host), Usuário e Senha são obrigatórios.');
  }

  const portNum = Number(port) || 587;
  const isSecure = portNum === 465;

  const transporter = nodemailer.createTransport({
    host: host.trim(),
    port: portNum,
    secure: isSecure,
    auth: {
      user: user.trim(),
      pass: pass.trim()
    },
    tls: {
      rejectUnauthorized: false
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });

  await transporter.verify();
  return { success: true, message: `Conexão SMTP validada com sucesso com ${host.trim()}:${portNum}!` };
}

export async function sendMail({ host, port, user, pass, sender, to, cc, subject, body, html, pdfBase64, pdfFilename }) {
  if (!host || !user || !pass) {
    throw new Error('Servidor SMTP não configurado. Por favor, acesse a aba Configurações.');
  }
  if (!to) {
    throw new Error('Destinatário (Para) não informado.');
  }

  const portNum = Number(port) || 587;
  const isSecure = portNum === 465;

  const transporter = nodemailer.createTransport({
    host: host.trim(),
    port: portNum,
    secure: isSecure,
    auth: {
      user: user.trim(),
      pass: pass.trim()
    },
    tls: {
      rejectUnauthorized: false
    },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
    socketTimeout: 20000
  });

  const attachments = [];
  const filename = pdfFilename || 'relatorio_fechamento.pdf';
  if (pdfBase64) {
    attachments.push({
      filename,
      content: Buffer.from(pdfBase64, 'base64'),
      contentType: 'application/pdf',
      contentDisposition: 'attachment' // Força exibição como anexo separado e nunca inline no Apple Mail/Gmail
    });
  }

  const formatted = formatEmailContent(body, html, filename);

  const mailOptions = {
    from: (sender || user).trim(),
    to: to.trim(),
    subject: subject || 'Relatório de Fechamento',
    text: formatted.text,
    html: formatted.html,
    attachments
  };

  if (cc && cc.trim()) {
    mailOptions.cc = cc.trim();
  }

  const info = await transporter.sendMail(mailOptions);
  return { success: true, messageId: info.messageId };
}

// ═══════════════════════════════════════════════════════════════
// Evolution API (WhatsApp) Handlers
// ═══════════════════════════════════════════════════════════════

export async function verifyEvolutionConnection({ serverUrl, instance, apiKey }) {
  if (!serverUrl || !instance || !apiKey) {
    throw new Error('URL da Evolution API, Instância e API Key são obrigatórios.');
  }

  const cleanUrl = String(serverUrl).trim().replace(/\/+$/, '');
  const cleanInstance = String(instance).trim();
  const cleanKey = String(apiKey).trim();

  const endpoint = `${cleanUrl}/instance/connectionState/${encodeURIComponent(cleanInstance)}`;

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        'apikey': cleanKey,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const errMsg = data.message || data.error || `Erro HTTP ${response.status}`;
      throw new Error(`Falha na Evolution API: ${errMsg}`);
    }

    const state = data?.instance?.state || data?.state || 'open';
    const isConnected = state === 'open' || state === 'connecting' || state === 'connected';

    return {
      success: true,
      state,
      isConnected,
      message: isConnected 
        ? `Instância "${cleanInstance}" conectada com sucesso ao WhatsApp!`
        : `Instância "${cleanInstance}" encontrada, porém status atual é: ${state}. Escaneie o QR Code no painel da Evolution caso necessário.`
    };
  } catch (err) {
    throw new Error(err.message || 'Erro ao comunicar com a Evolution API.');
  }
}

export async function sendEvolutionWhatsAppMessage({ serverUrl, instance, apiKey, number, text }) {
  if (!serverUrl || !instance || !apiKey) {
    throw new Error('Evolution API não configurada. Verifique Servidor, Instância e Chave na aba Configurações.');
  }
  if (!number) {
    throw new Error('Número de WhatsApp do destinatário não informado.');
  }
  if (!text || !text.trim()) {
    throw new Error('Mensagem vazia.');
  }

  const cleanUrl = String(serverUrl).trim().replace(/\/+$/, '');
  const cleanInstance = String(instance).trim();
  const cleanKey = String(apiKey).trim();
  const formattedNumber = sanitizeWhatsAppNumber(number);

  if (formattedNumber.length < 10) {
    throw new Error(`Número de WhatsApp inválido ("${number}"). Verifique se inclui DDD.`);
  }

  const endpoint = `${cleanUrl}/message/sendText/${encodeURIComponent(cleanInstance)}`;

  const bodyPayload = {
    number: formattedNumber,
    text: text.trim()
  };

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'apikey': cleanKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(bodyPayload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const errMsg = data.response?.message || data.message || data.error || `Erro HTTP ${response.status}`;
      throw new Error(`Falha ao disparar WhatsApp: ${errMsg}`);
    }

    return {
      success: true,
      messageId: data?.key?.id || data?.id || 'ok',
      message: 'Notificação enviada com sucesso via WhatsApp!'
    };
  } catch (err) {
    throw new Error(err.message || 'Erro ao disparar mensagem via Evolution API.');
  }
}

// ═══════════════════════════════════════════════════════════════
// Fiscal / ISS Webhook API (para rotinas automáticas ex: Claude / n8n)
// ═══════════════════════════════════════════════════════════════

function parseIssRateServer(rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === '') return null;
  const str = String(rawVal).trim().replace('%', '').trim().replace(',', '.');
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) && num >= 0 && num <= 100 ? num : null;
}

function extractApiKeyFromRequest(req) {
  const headerKey = req.headers['x-api-key'];
  if (headerKey && String(headerKey).trim()) return String(headerKey).trim();

  const authHeader = req.headers['authorization'];
  if (authHeader && String(authHeader).trim()) {
    const raw = String(authHeader).trim();
    return raw.toLowerCase().startsWith('bearer ') ? raw.slice(7).trim() : raw;
  }

  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const qKey = parsedUrl.searchParams.get('apiKey') || parsedUrl.searchParams.get('api_key');
    if (qKey && qKey.trim()) return qKey.trim();
  } catch (_) {}

  return '';
}

async function authorizeFiscalWebhook(req) {
  const providedKey = extractApiKeyFromRequest(req);
  const envKey = (process.env.FISCAL_WEBHOOK_KEY || '').trim();

  let dbKey = '';
  try {
    const db = getServerSupabase();
    const { data, error } = await db
      .from('system_settings')
      .select('value')
      .eq('key', 'raffa_fiscal_webhook_key')
      .maybeSingle();
    if (!error && data?.value) {
      dbKey = String(data.value).trim();
    }
  } catch (_) {}

  const validKeys = [envKey, dbKey].filter(Boolean);
  if (validKeys.length === 0) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'Chave da API Fiscal não configurada. Acesse Configurações > Integração com o Asaas no Timesheet para gerar e salvar sua Chave de Webhook na nuvem.'
    };
  }

  if (!providedKey || !validKeys.includes(providedKey)) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'Chave de API ausente ou inválida. Envie no header "x-api-key" ou "Authorization: Bearer <chave>".'
    };
  }

  return { authorized: true };
}

export async function getFiscalIssRates(req) {
  const auth = await authorizeFiscalWebhook(req);
  if (!auth.authorized) {
    const err = new Error(auth.error);
    err.statusCode = auth.statusCode;
    throw err;
  }

  const db = getServerSupabase();
  let providerIssRate = null;
  let competencia = null;
  let updatedAt = null;

  const { data: settingsRows, error: settingsErr } = await db
    .from('system_settings')
    .select('key, value, updated_at')
    .in('key', ['raffa_provider_iss_rate', 'raffa_provider_iss_competencia', 'raffa_provider_iss_updated_at']);

  if (settingsErr) {
    throw new Error(`Tabela system_settings indisponível no Supabase: ${settingsErr.message}`);
  }

  (settingsRows || []).forEach(row => {
    if (row.key === 'raffa_provider_iss_rate') {
      providerIssRate = parseIssRateServer(row.value);
      if (!updatedAt) updatedAt = row.updated_at;
    } else if (row.key === 'raffa_provider_iss_competencia') {
      competencia = row.value || null;
    } else if (row.key === 'raffa_provider_iss_updated_at') {
      updatedAt = row.value || row.updated_at || updatedAt;
    }
  });

  let tomadorClients = [];
  const { data: clientsData, error: clientsErr } = await db
    .from('clients')
    .select('id, name, cnpj, retain_iss, iss_rate');

  if (!clientsErr && Array.isArray(clientsData)) {
    tomadorClients = clientsData
      .filter(c => c.retain_iss === true)
      .map(c => ({
        id: c.id,
        name: c.name,
        cnpj: c.cnpj || '',
        issRate: parseIssRateServer(c.iss_rate)
      }));
  }

  return {
    success: true,
    providerIssRate,
    competencia,
    updatedAt,
    tomadorClients
  };
}

export async function updateFiscalIssRates(req, payload = {}) {
  const auth = await authorizeFiscalWebhook(req);
  if (!auth.authorized) {
    const err = new Error(auth.error);
    err.statusCode = auth.statusCode;
    throw err;
  }

  const providerIssRate = parseIssRateServer(
    payload.providerIssRate ?? payload.prestadorIssRate ?? payload.issPrestador
  );
  const tomadorIssRate = parseIssRateServer(
    payload.tomadorIssRate ?? payload.issTomador
  );
  const competencia = payload.competencia
    ? String(payload.competencia).trim()
    : new Date().toISOString().slice(0, 7);
  const clientCnpjFilter = payload.clientCnpj
    ? String(payload.clientCnpj).replace(/\D/g, '')
    : '';

  if (providerIssRate === null && tomadorIssRate === null) {
    const err = new Error('Informe ao menos "providerIssRate" (alíquota do prestador) ou "tomadorIssRate" (alíquota do tomador) com valor numérico entre 0 e 100.');
    err.statusCode = 400;
    throw err;
  }

  const db = getServerSupabase();
  const nowIso = new Date().toISOString();

  // 1. Atualiza alíquota do Prestador em system_settings
  if (providerIssRate !== null) {
    const rows = [
      { key: 'raffa_provider_iss_rate', value: String(providerIssRate), updated_at: nowIso },
      { key: 'raffa_asaas_iss_rate', value: String(providerIssRate), updated_at: nowIso },
      { key: 'raffa_provider_iss_competencia', value: competencia, updated_at: nowIso },
      { key: 'raffa_provider_iss_updated_at', value: nowIso, updated_at: nowIso }
    ];
    const { error: upsertErr } = await db
      .from('system_settings')
      .upsert(rows, { onConflict: 'key' });
    if (upsertErr) {
      throw new Error(`Erro ao atualizar system_settings no Supabase: ${upsertErr.message}`);
    }
  }

  // 2. Atualiza alíquota do Tomador nos clientes com retenção de ISS
  const updatedClients = [];
  if (tomadorIssRate !== null) {
    const { data: allClients, error: fetchErr } = await db
      .from('clients')
      .select('id, name, cnpj, retain_iss, iss_rate');

    if (fetchErr) {
      throw new Error(`Erro ao consultar clientes no Supabase (verifique se rodou a migração SQL de retain_iss/iss_rate): ${fetchErr.message}`);
    }

    const targets = (allClients || []).filter(c => {
      if (clientCnpjFilter) {
        return String(c.cnpj || '').replace(/\D/g, '') === clientCnpjFilter;
      }
      if (c.retain_iss === true) return true;
      const lower = String(c.name || '').toLowerCase();
      return lower.includes('pedro') && (lower.includes('rafael') || lower.includes('&'));
    });

    for (const target of targets) {
      const { error: updErr } = await db
        .from('clients')
        .update({ retain_iss: true, iss_rate: tomadorIssRate })
        .eq('id', target.id);
      if (updErr) {
        throw new Error(`Erro ao atualizar cliente "${target.name}" no Supabase: ${updErr.message}`);
      }
      updatedClients.push({
        id: target.id,
        name: target.name,
        cnpj: target.cnpj || '',
        issRate: tomadorIssRate
      });
    }
  }

  return {
    success: true,
    message: 'Alíquotas de ISS atualizadas com sucesso no Timesheet!',
    competencia,
    updatedAt: nowIso,
    providerIssRate,
    tomadorIssRate,
    updatedClients
  };
}

export async function fetchLatestIpca12mFromBcb() {
  const res = await fetch('https://api.bcb.gov.br/dados/serie/bcdata.sgs.13522/dados/ultimos/6?formato=json', {
    method: 'GET',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(`Falha ao consultar API do Banco Central (HTTP ${res.status})`);
  }
  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('Nenhum dado de IPCA 12m retornado pelo Banco Central.');
  }
  const latest = list[list.length - 1];
  const value = parseFloat(String(latest.valor || '0').replace(',', '.'));
  const dateParts = String(latest.data || '').split('/');
  const competencia = dateParts.length === 3 ? `${dateParts[1]}/${dateParts[2]}` : latest.data;

  return {
    success: true,
    value: Number.isFinite(value) ? value : 0,
    date: latest.data,
    competencia,
    source: 'Banco Central do Brasil (SGS 13522 - IPCA 12 meses)',
    history: list.map(item => ({
      date: item.data,
      value: parseFloat(String(item.valor || '0').replace(',', '.')) || 0
    }))
  };
}

// ═══════════════════════════════════════════════════════════════
// Rotina de Alertas Financeiros via WhatsApp (Evolution API + Asaas)
// 1. Clientes com faturas vencidas (OVERDUE)
// 2. Assinaturas na régua de renovação: 30, 15, 7, 5, 3, 2, 1 dia e vencidas há 1, 3, 5 dias
// ═══════════════════════════════════════════════════════════════

const RENEWAL_MILESTONE_DAYS = [30, 15, 7, 5, 3, 2, 1, -1, -3, -5];

function serverAdvanceDateByCycle(isoDate, cycle = 'MONTHLY', steps = 1) {
  if (!isoDate || !isoDate.includes('-')) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  if ([y, m, d].some(isNaN)) return null;
  const dt = new Date(y, m - 1, d);
  const s = Number(steps) || 1;
  switch (String(cycle || 'MONTHLY').toUpperCase()) {
    case 'WEEKLY': dt.setDate(dt.getDate() + 7 * s); break;
    case 'BIWEEKLY': dt.setDate(dt.getDate() + 14 * s); break;
    case 'BIMONTHLY': dt.setMonth(dt.getMonth() + 2 * s); break;
    case 'QUARTERLY': dt.setMonth(dt.getMonth() + 3 * s); break;
    case 'SEMIANNUALLY': dt.setMonth(dt.getMonth() + 6 * s); break;
    case 'YEARLY': dt.setFullYear(dt.getFullYear() + s); break;
    default: dt.setMonth(dt.getMonth() + s); break;
  }
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function getBrasiliaDateIso() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  const d = parts.find(p => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function getBrasiliaHour() {
  const hr = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    hour12: false
  }).format(new Date());
  return parseInt(hr, 10) || 0;
}

function diffDaysIso(targetIso, todayIso) {
  if (!targetIso || !todayIso) return null;
  const [ty, tm, td] = targetIso.split('-').map(Number);
  const [cy, cm, cd] = todayIso.split('-').map(Number);
  if ([ty, tm, td, cy, cm, cd].some(isNaN)) return null;
  const t = Date.UTC(ty, tm - 1, td);
  const c = Date.UTC(cy, cm - 1, cd);
  return Math.round((t - c) / (1000 * 60 * 60 * 24));
}

function formatMoneyBr(val) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(val) || 0);
}

function formatDateBrServer(iso) {
  if (!iso || !iso.includes('-')) return iso || '-';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export async function runFinancialWhatsAppAlerts({ force = false } = {}) {
  const db = getServerSupabase();
  const { data: rows, error } = await db
    .from('system_settings')
    .select('key, value')
    .in('key', [
      'raffa_asaas_token',
      'raffa_asaas_env',
      'raffa_evolution_api_url',
      'raffa_evolution_instance',
      'raffa_evolution_api_key',
      'raffa_company_info',
      'raffa_financial_cancelled_subs_v1',
      'raffa_financial_whatsapp_alerts_config_v1',
      'raffa_financial_alerts_sent_log_v1'
    ]);

  if (error) {
    throw new Error(`Erro ao ler configurações no Supabase: ${error.message}`);
  }

  const settings = {};
  (rows || []).forEach(r => { settings[r.key] = r.value; });

  const config = (settings.raffa_financial_whatsapp_alerts_config_v1 && typeof settings.raffa_financial_whatsapp_alerts_config_v1 === 'object')
    ? settings.raffa_financial_whatsapp_alerts_config_v1
    : {};

  if (!force && !config.enabled) {
    return { success: true, skipped: true, reason: 'Alertas automáticos de WhatsApp desativados.' };
  }

  const { token: asaasToken, env: asaasEnv } = await resolveAsaasConfigOnServer();
  const evoUrl = String(settings.raffa_evolution_api_url || '').trim();
  const evoInstance = String(settings.raffa_evolution_instance || '').trim();
  const evoKey = String(settings.raffa_evolution_api_key || '').trim();
  const targetPhone = String(config.phone || settings.raffa_company_info?.phone || '').trim();

  if (!asaasToken) throw new Error('Token do Asaas não configurado no servidor (Backend).');
  if (!evoUrl || !evoInstance || !evoKey) throw new Error('Evolution API (WhatsApp) não configurada na nuvem (Configurações).');
  if (!targetPhone) throw new Error('Número de WhatsApp destino não informado nos Alertas Financeiros.');

  const asaasBase = asaasEnv === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
  const asaasHeaders = {
    access_token: asaasToken,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': BACKEND_USER_AGENT
  };

  const [custRes, overdueRes, activeSubsRes, expiredSubsRes] = await Promise.all([
    fetch(`${asaasBase}/customers?limit=100`, { headers: asaasHeaders }),
    fetch(`${asaasBase}/payments?status=OVERDUE&limit=100`, { headers: asaasHeaders }),
    fetch(`${asaasBase}/subscriptions?status=ACTIVE&limit=100`, { headers: asaasHeaders }),
    fetch(`${asaasBase}/subscriptions?status=EXPIRED&limit=100`, { headers: asaasHeaders }).catch(() => null)
  ]);

  const customersMap = {};
  if (custRes.ok) {
    const cd = await custRes.json();
    (cd.data || []).forEach(c => { customersMap[c.id] = c.name || 'Cliente'; });
  }

  const overduePayments = overdueRes.ok ? ((await overdueRes.json()).data || []).filter(p => !p.deleted) : [];
  const activeSubs = activeSubsRes.ok ? ((await activeSubsRes.json()).data || []) : [];
  const expiredSubs = (expiredSubsRes && expiredSubsRes.ok) ? ((await expiredSubsRes.json()).data || []) : [];

  const todayIso = getBrasiliaDateIso();
  const cancelledSet = new Set(Array.isArray(settings.raffa_financial_cancelled_subs_v1) ? settings.raffa_financial_cancelled_subs_v1 : []);
  const sentLog = (settings.raffa_financial_alerts_sent_log_v1 && typeof settings.raffa_financial_alerts_sent_log_v1 === 'object')
    ? { ...settings.raffa_financial_alerts_sent_log_v1 }
    : {};

  const sentMessages = [];

  // 1. Alerta de Faturas Vencidas (OVERDUE)
  const notifyOverdue = config.notifyOverdue !== false;
  const overdueLogKey = `overdue_${todayIso}`;
  if (notifyOverdue && overduePayments.length > 0 && (force || !sentLog[overdueLogKey])) {
    const totalOverdue = overduePayments.reduce((s, p) => s + (parseFloat(p.value) || 0), 0);
    const lines = overduePayments.slice(0, 15).map(p => {
      const cName = customersMap[p.customer] || 'Cliente Asaas';
      const daysLate = Math.abs(diffDaysIso(p.dueDate, todayIso) || 0);
      return `• *${cName}* — ${formatMoneyBr(p.value)} (venc. ${formatDateBrServer(p.dueDate)} • ${daysLate}d atraso)`;
    });
    const text =
      `⚠️ *Alerta Financeiro — Faturas Vencidas (Asaas)*\n\n` +
      `Existem *${overduePayments.length}* fatura(s) em atraso somando *${formatMoneyBr(totalOverdue)}*:\n\n` +
      lines.join('\n') +
      (overduePayments.length > 15 ? `\n... e mais ${overduePayments.length - 15} faturas.` : '') +
      `\n\nAcesse o painel Financeiro para detalhes.`;

    await sendEvolutionWhatsAppMessage({
      serverUrl: evoUrl,
      instance: evoInstance,
      apiKey: evoKey,
      number: targetPhone,
      text
    });
    sentLog[overdueLogKey] = new Date().toISOString();
    sentMessages.push({ type: 'overdue', count: overduePayments.length });
  }

  // 2. Régua de Renovação de Assinaturas: 30, 15, 7, 5, 3, 2, 1 dia e vencidas -1, -3, -5 dias
  const notifyRenewals = config.notifyRenewals !== false;
  if (notifyRenewals) {
    const allSubs = [...activeSubs, ...expiredSubs];
    const renewalAlertsToSend = [];

    for (const sub of allSubs) {
      if (cancelledSet.has(sub.id)) continue;

      let endDateRef = sub.endDate || null;
      if (!endDateRef && sub.maxPayments && Number(sub.maxPayments) > 0 && sub.nextDueDate) {
        try {
          const spRes = await fetch(`${asaasBase}/subscriptions/${sub.id}/payments?limit=1`, { headers: asaasHeaders });
          if (spRes.ok) {
            const spData = await spRes.json();
            if (typeof spData.totalCount === 'number') {
              const remaining = Math.max(0, Number(sub.maxPayments) - spData.totalCount);
              endDateRef = remaining === 0
                ? sub.nextDueDate
                : serverAdvanceDateByCycle(sub.nextDueDate, sub.cycle, Math.max(0, remaining - 1));
            }
          }
        } catch (_) {}
      }

      if (!endDateRef) continue;
      const daysUntilEnd = diffDaysIso(endDateRef, todayIso);
      if (daysUntilEnd === null) continue;

      // Verifica se o cliente JÁ foi renovado (existe outra assinatura ACTIVE mais nova/posterior para o mesmo cliente)
      const hasNewerActiveSub = activeSubs.some(other =>
        other.id !== sub.id &&
        other.customer === sub.customer &&
        ((other.nextDueDate && other.nextDueDate > endDateRef) || (other.dateCreated && sub.dateCreated && other.dateCreated > sub.dateCreated))
      );
      if (hasNewerActiveSub) continue;

      // Na execução automática, dispara exatamente nos marcos da régua [30, 15, 7, 5, 3, 2, 1, -1, -3, -5].
      // No disparo manual de teste (force: true), inclui qualquer assinatura entre -15 e +30 dias!
      const matchesRule = force
        ? (daysUntilEnd <= 30 && daysUntilEnd >= -15)
        : RENEWAL_MILESTONE_DAYS.includes(daysUntilEnd);

      const logKey = `renewal_${sub.id}_${daysUntilEnd}_${todayIso}`;
      if (matchesRule && (force || !sentLog[logKey])) {
        renewalAlertsToSend.push({
          sub,
          customerName: customersMap[sub.customer] || 'Cliente Asaas',
          endDateRef,
          daysUntilEnd,
          logKey
        });
      }
    }

    if (renewalAlertsToSend.length > 0) {
      const lines = renewalAlertsToSend.map(item => {
        const statusTxt = item.daysUntilEnd < 0
          ? `🔴 *VENCIDA há ${Math.abs(item.daysUntilEnd)} dia(s)*`
          : item.daysUntilEnd === 0
            ? `🟠 *VENCE HOJE*`
            : `🟡 *Vence em ${item.daysUntilEnd} dia(s)*`;
        return `• *${item.customerName}* — ${formatMoneyBr(item.sub.value)}/mês\n  ${statusTxt} (Fim: ${formatDateBrServer(item.endDateRef)})`;
      });

      const text =
        `🔔 *Alerta de Renovação de Contratos (Asaas)*\n\n` +
        `Assinaturas na régua de renovação/reajuste:\n\n` +
        lines.join('\n\n') +
        `\n\nAbra a aba *Financeiro* do Timesheet para renovar com IPCA automático ou marcar como não renovada.`;

      await sendEvolutionWhatsAppMessage({
        serverUrl: evoUrl,
        instance: evoInstance,
        apiKey: evoKey,
        number: targetPhone,
        text
      });

      renewalAlertsToSend.forEach(item => {
        sentLog[item.logKey] = new Date().toISOString();
      });
      sentMessages.push({ type: 'renewals', count: renewalAlertsToSend.length });
    }
  }

  // Persiste log de envios (mantendo só os últimos 150 registros)
  const logEntries = Object.entries(sentLog).slice(-150);
  await db.from('system_settings').upsert([
    {
      key: 'raffa_financial_alerts_sent_log_v1',
      value: Object.fromEntries(logEntries),
      updated_at: new Date().toISOString()
    }
  ], { onConflict: 'key' });

  return {
    success: true,
    today: todayIso,
    overdueFound: overduePayments.length,
    sentMessages,
    message: sentMessages.length > 0
      ? `Alertas enviados com sucesso via WhatsApp para ${targetPhone}! (${sentMessages.map(m => `${m.type}: ${m.count}`).join(', ')})`
      : 'Verificação concluída: nenhum alerta pendente para disparar neste momento.'
  };
}

const mcpHandlers = createMcpAndAiHandlers({
  getServerSupabase,
  getServerSettingsMap,
  encryptSecret,
  decryptSecretWithMeta,
  maskSecretToken,
  resolveAsaasConfigOnServer: () => resolveAsaasConfigOnServer({ readOnly: true }),
  requireAdminSession,
  readRawBodyBuffer
});

export async function handleApiRequest(req, res) {
  const fullUrl = req.url || '/';
  const cleanUrl = fullUrl.split('?')[0];
  const isExternalWebhook = cleanUrl === '/api/fiscal/iss-rates' || cleanUrl === '/api/mcp' || cleanUrl.startsWith('/api/ai/');
  setCors(res, { allowWildcard: isExternalWebhook });

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Healthcheck
  if (req.method === 'GET' && cleanUrl === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'timesheet-secure-backend' }));
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  // 0. API REST (IA) & Model Context Protocol (MCP) — Somente Leitura
  // ═══════════════════════════════════════════════════════════════
  if (cleanUrl === '/api/mcp/config') {
    try {
      await mcpHandlers.handleMcpAdminConfig(req, res, cleanUrl);
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao gerenciar configuração MCP.' }));
    }
    return;
  }

  if (cleanUrl === '/api/mcp') {
    try {
      await mcpHandlers.handleMcpProtocolRequest(req, res);
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: err.statusCode === 401 ? -32001 : -32000, message: err.message || 'Erro MCP.' },
        id: null
      }));
    }
    return;
  }

  if (req.method === 'GET' && cleanUrl.startsWith('/api/mcp/artifacts/')) {
    try {
      await mcpHandlers.handleArtifactDownload(req, res, cleanUrl);
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: false,
        error: { code: err.code || 'ARTIFACT_ERROR', message: err.message || 'Erro ao baixar artefato MCP.' }
      }));
    }
    return;
  }

  if (cleanUrl.startsWith('/api/ai/')) {
    try {
      await mcpHandlers.handleAiRestRequest(req, res, fullUrl);
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro na API de IA.' }));
    }
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  // 1. Autenticação (Admin Mestre + Usuários do Sistema via Cookie HttpOnly)
  // ═══════════════════════════════════════════════════════════════
  if (req.method === 'GET' && cleanUrl === '/api/auth/me') {
    const session = getAdminSessionFromReq(req);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (session) {
      res.end(JSON.stringify({
        authenticated: true,
        id: session.id || 'master-admin',
        email: session.email,
        name: session.name || '',
        role: session.role,
        isMaster: Boolean(session.isMaster),
        allowedTabs: session.allowedTabs || [...ALL_SYSTEM_TABS]
      }));
    } else {
      res.end(JSON.stringify({ authenticated: false }));
    }
    return;
  }

  if (req.method === 'POST' && cleanUrl === '/api/auth/logout') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': buildSessionCookie(req, '', 0)
    });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  if (req.method === 'POST' && cleanUrl === '/api/auth/login') {
    try {
      const clientIp = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
      checkLoginRateLimit(clientIp);
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const inputEmail = String(payload.email || '').trim().toLowerCase();
      const inputPass = String(payload.password || '').trim();

      if (!inputEmail || !inputPass) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ authenticated: false, error: 'E-mail e senha são obrigatórios.' }));
        return;
      }

      let storedEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
      let storedPass = String(process.env.ADMIN_PASSWORD || '').trim();

      if (!storedEmail || !storedPass) {
        const dbSettings = await getServerSettingsMap(['raffa_auth_email', 'raffa_auth_pass', 'raffa_auth_pass_enc_v1']);
        storedEmail = storedEmail || String(dbSettings.raffa_auth_email || 'contato@matheusraffa.com.br').trim().toLowerCase();
        const encMeta = dbSettings.raffa_auth_pass_enc_v1
          ? decryptSecretWithMeta(dbSettings.raffa_auth_pass_enc_v1)
          : { value: '', usedLegacyKey: false };
        const encPass = encMeta.value;
        storedPass = storedPass || encPass || String(dbSettings.raffa_auth_pass || 'admin123').trim();

        // Re-criptografa automaticamente com o novo SESSION_SECRET se foi criptografada antes da variável ser definida
        if (encMeta.usedLegacyKey && encPass) {
          try {
            const db = getServerSupabase();
            await db.from('system_settings').upsert([
              { key: 'raffa_auth_pass_enc_v1', value: encryptSecret(encPass), updated_at: new Date().toISOString() }
            ], { onConflict: 'key' });
            console.log('[Auth Security] Senha de administrador re-criptografada automaticamente com SESSION_SECRET.');
          } catch (_) {}
        }

        // Migra senha legada em texto puro para cofre criptografado automaticamente
        if (!encPass && dbSettings.raffa_auth_pass) {
          try {
            const db = getServerSupabase();
            await db.from('system_settings').upsert([
              { key: 'raffa_auth_pass_enc_v1', value: encryptSecret(dbSettings.raffa_auth_pass), updated_at: new Date().toISOString() }
            ], { onConflict: 'key' });
            await db.from('system_settings').delete().eq('key', 'raffa_auth_pass');
          } catch (_) {}
        }
      }

      const emailMatches =
        inputEmail === storedEmail ||
        inputEmail === storedEmail.split('@')[0];
      const passMatches = timingSafeEqualsStr(inputPass, storedPass);

      if (emailMatches && passMatches) {
        clearFailedLogins(clientIp);
        const masterUser = {
          id: 'master-admin',
          email: storedEmail,
          name: 'Matheus Raffa',
          role: 'Administrador',
          isMaster: true,
          allowedTabs: [...ALL_SYSTEM_TABS]
        };
        const token = signAdminSession(masterUser);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': buildSessionCookie(req, token, SESSION_TTL_SECONDS)
        });
        res.end(JSON.stringify({ authenticated: true, user: masterUser }));
        return;
      }

      if (emailMatches && !passMatches) {
        recordFailedLogin(clientIp);
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          authenticated: false,
          reason: 'wrong_password',
          error: 'A senha informada está incorreta para a conta de Administrador.'
        }));
        return;
      }

      // 1b. Verifica usuários cadastrados em Gestão de Usuários (raffa_system_users_v1)
      let systemUsers = [];
      try {
        systemUsers = await getSystemUsersList();
      } catch (_) {}

      const matchedUser = systemUsers.find(u => {
        const ue = String(u.email || '').trim().toLowerCase();
        return ue === inputEmail || (ue.includes('@') && ue.split('@')[0] === inputEmail);
      });

      if (matchedUser) {
        if (matchedUser.isActive === false) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            authenticated: false,
            reason: 'inactive_user',
            error: 'Este usuário está desativado. Solicite acesso ao administrador.'
          }));
          return;
        }
        const passMeta = decryptSecretWithMeta(matchedUser.passwordEnc || '');
        if (!passMeta.value || !timingSafeEqualsStr(inputPass, passMeta.value)) {
          recordFailedLogin(clientIp);
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            authenticated: false,
            reason: 'wrong_password',
            error: 'A senha informada está incorreta para este usuário.'
          }));
          return;
        }

        // Rotação transparente de chave se necessário
        if (passMeta.usedLegacyKey) {
          try {
            const rotated = systemUsers.map(u =>
              u.id === matchedUser.id ? { ...u, passwordEnc: encryptSecret(passMeta.value) } : u
            );
            await saveSystemUsersList(rotated);
          } catch (_) {}
        }

        clearFailedLogins(clientIp);
        const sessionUser = {
          id: matchedUser.id,
          email: matchedUser.email,
          name: matchedUser.name || matchedUser.email,
          role: matchedUser.role === 'Administrador' ? 'Administrador' : 'Usuario',
          isMaster: false,
          allowedTabs: matchedUser.role === 'Administrador'
            ? [...ALL_SYSTEM_TABS]
            : sanitizeAllowedTabs(matchedUser.allowedTabs)
        };
        const token = signAdminSession(sessionUser);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': buildSessionCookie(req, token, SESSION_TTL_SECONDS)
        });
        res.end(JSON.stringify({ authenticated: true, user: sessionUser }));
        return;
      }

      recordFailedLogin(clientIp);
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        authenticated: false,
        reason: 'not_found',
        error: 'Credenciais inválidas.'
      }));
      return;
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ authenticated: false, error: err.message || 'Erro ao autenticar.' }));
      return;
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // 1c. Gestão de Usuários & Permissões (/api/users)
  // ═══════════════════════════════════════════════════════════════
  if (cleanUrl === '/api/users' && req.method === 'GET') {
    try {
      requireAdminSession(req, ['settings']);
      const list = await getSystemUsersList();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, users: list.map(sanitizeUserForClient) }));
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao listar usuários.' }));
    }
    return;
  }

  if (cleanUrl === '/api/users' && req.method === 'POST') {
    try {
      requireAdminSession(req, ['settings']);
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const name = String(payload.name || '').trim();
      const email = String(payload.email || '').trim().toLowerCase();
      const password = String(payload.password || '').trim();
      const role = payload.role === 'Administrador' ? 'Administrador' : 'Usuario';
      const allowedTabs = role === 'Administrador' ? [...ALL_SYSTEM_TABS] : sanitizeAllowedTabs(payload.allowedTabs);

      if (!name || !email || !email.includes('@')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Informe nome e um e-mail válido.' }));
        return;
      }
      if (!password || password.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'A senha deve ter pelo menos 6 caracteres.' }));
        return;
      }

      const list = await getSystemUsersList();
      if (list.some(u => String(u.email || '').toLowerCase() === email)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Já existe um usuário cadastrado com este e-mail.' }));
        return;
      }

      const nowIso = new Date().toISOString();
      const newUser = {
        id: `usr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        name,
        email,
        passwordEnc: encryptSecret(password),
        role,
        allowedTabs,
        isActive: payload.isActive !== false,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      const nextList = [...list, newUser];
      await saveSystemUsersList(nextList);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: sanitizeUserForClient(newUser), users: nextList.map(sanitizeUserForClient) }));
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao criar usuário.' }));
    }
    return;
  }

  if (cleanUrl.startsWith('/api/users/') && (req.method === 'PUT' || req.method === 'DELETE')) {
    try {
      requireAdminSession(req, ['settings']);
      const targetId = decodeURIComponent(cleanUrl.slice('/api/users/'.length));
      const list = await getSystemUsersList();
      const idx = list.findIndex(u => u.id === targetId);
      if (idx === -1) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Usuário não encontrado.' }));
        return;
      }

      if (req.method === 'DELETE') {
        const nextList = list.filter(u => u.id !== targetId);
        await saveSystemUsersList(nextList);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, users: nextList.map(sanitizeUserForClient) }));
        return;
      }

      // PUT (editar usuário)
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const current = list[idx];
      const nextEmail = payload.email !== undefined ? String(payload.email).trim().toLowerCase() : current.email;
      if (!nextEmail || !nextEmail.includes('@')) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Informe um e-mail válido.' }));
        return;
      }
      if (list.some(u => u.id !== targetId && String(u.email || '').toLowerCase() === nextEmail)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Já existe outro usuário com este e-mail.' }));
        return;
      }

      const nextRole = payload.role === 'Administrador' ? 'Administrador' : (payload.role === 'Usuario' ? 'Usuario' : current.role);
      const nextPass = String(payload.password || '').trim();
      if (nextPass && nextPass.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'A nova senha deve ter pelo menos 6 caracteres.' }));
        return;
      }

      const updatedUser = {
        ...current,
        name: payload.name !== undefined ? String(payload.name).trim() : current.name,
        email: nextEmail,
        role: nextRole,
        allowedTabs: nextRole === 'Administrador'
          ? [...ALL_SYSTEM_TABS]
          : (payload.allowedTabs !== undefined ? sanitizeAllowedTabs(payload.allowedTabs) : current.allowedTabs),
        isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : current.isActive,
        passwordEnc: nextPass ? encryptSecret(nextPass) : current.passwordEnc,
        updatedAt: new Date().toISOString()
      };

      const nextList = list.map((u, i) => (i === idx ? updatedUser : u));
      await saveSystemUsersList(nextList);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: sanitizeUserForClient(updatedUser), users: nextList.map(sanitizeUserForClient) }));
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao atualizar usuário.' }));
    }
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  // 1d. Status em tempo real das integrações externas (Supabase, Asaas, Evolution)
  // ═══════════════════════════════════════════════════════════════
  if (req.method === 'GET' && cleanUrl === '/api/integrations/status') {
    try {
      requireAdminSession(req);
      const force = fullUrl.includes('force=true') || fullUrl.includes('force=1');
      const statusData = await checkIntegrationsStatus({ force });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...statusData }));
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao verificar integrações.' }));
    }
    return;
  }

  if (req.method === 'POST' && cleanUrl === '/api/auth/credentials') {
    try {
      requireAdminSession(req);
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const newEmail = String(payload.email || '').trim().toLowerCase();
      const newPass = String(payload.password || '').trim();
      if (!newEmail || !newPass || newPass.length < 6) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Informe um e-mail válido e uma senha com pelo menos 6 caracteres.' }));
        return;
      }
      const db = getServerSupabase();
      const nowIso = new Date().toISOString();
      await db.from('system_settings').upsert([
        { key: 'raffa_auth_email', value: newEmail, updated_at: nowIso },
        { key: 'raffa_auth_pass_enc_v1', value: encryptSecret(newPass), updated_at: nowIso }
      ], { onConflict: 'key' });
      await db.from('system_settings').delete().eq('key', 'raffa_auth_pass');

      const refreshedToken = signAdminSession(newEmail);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': buildSessionCookie(req, refreshedToken, SESSION_TTL_SECONDS)
      });
      res.end(JSON.stringify({ success: true, email: newEmail }));
      return;
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao atualizar credenciais.' }));
      return;
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // 2. Asaas Backend-Only: Configuração Segura & Proxy Encapsulado
  // ═══════════════════════════════════════════════════════════════
  if (req.method === 'GET' && cleanUrl === '/api/asaas/config') {
    try {
      requireAdminSession(req);
      const cfg = await resolveAsaasConfigOnServer();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        configured: Boolean(cfg.token),
        env: cfg.env,
        source: cfg.source,
        maskedToken: maskSecretToken(cfg.token)
      }));
      return;
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao consultar configuração do Asaas.' }));
      return;
    }
  }

  if (req.method === 'POST' && cleanUrl === '/api/asaas/config') {
    try {
      requireAdminSession(req);
      const rawBuf = await readRawBodyBuffer(req, 65536);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
      const incomingToken = String(payload.token || '').trim();
      const incomingEnv = String(payload.env || '').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'production';

      const currentCfg = await resolveAsaasConfigOnServer();
      const effectiveToken = incomingToken || currentCfg.token;
      if (!effectiveToken) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Informe uma Chave de API do Asaas válida.' }));
        return;
      }

      // Valida a chave direto pelo backend antes de salvar
      const asaasBase = incomingEnv === 'production' ? 'https://api.asaas.com/v3' : 'https://sandbox.asaas.com/v3';
      const testRes = await fetch(`${asaasBase}/customers?limit=1`, {
        method: 'GET',
        headers: {
          access_token: effectiveToken,
          Accept: 'application/json',
          'User-Agent': BACKEND_USER_AGENT
        }
      });
      if (!testRes.ok) {
        let errDetail = `HTTP ${testRes.status}`;
        try {
          const j = await testRes.json();
          if (j.errors?.[0]?.description) errDetail = j.errors[0].description;
        } catch (_) {}
        res.writeHead(testRes.status === 401 ? 401 : 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: false,
          error: testRes.status === 401
            ? 'Chave de API do Asaas inválida ou não autorizada para este ambiente (Produção/Sandbox).'
            : `Falha ao validar no Asaas: ${errDetail}`
        }));
        return;
      }

      const db = getServerSupabase();
      const nowIso = new Date().toISOString();
      const rows = [{ key: 'raffa_asaas_env', value: incomingEnv, updated_at: nowIso }];
      if (incomingToken && currentCfg.source !== 'env') {
        rows.push({ key: 'raffa_asaas_token_enc_v1', value: encryptSecret(incomingToken), updated_at: nowIso });
      }
      await db.from('system_settings').upsert(rows, { onConflict: 'key' });
      // Garante que nenhuma cópia em texto puro permaneça em system_settings
      await db.from('system_settings').delete().eq('key', 'raffa_asaas_token');

      const updated = await resolveAsaasConfigOnServer();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        configured: Boolean(updated.token),
        env: updated.env,
        source: updated.source,
        maskedToken: maskSecretToken(updated.token),
        message: updated.source === 'env'
          ? 'Conexão validada! A chave está protegida via variável de ambiente ASAAS_API_KEY no servidor.'
          : 'Chave validada e salva com criptografia AES-256-GCM exclusivamente no backend!'
      }));
      return;
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao salvar configuração do Asaas.' }));
      return;
    }
  }

  if (cleanUrl.startsWith('/api/asaas/proxy/') || cleanUrl === '/api/asaas/proxy') {
    try {
      await handleAsaasBackendProxy(req, res, fullUrl);
    } catch (err) {
      console.error('[Asaas Backend Proxy] Erro:', err.message);
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ description: err.message || 'Erro interno ao comunicar com o Asaas.' }] }));
    }
    return;
  }

  // ═══════════════════════════════════════════════════════════════
  // 3. Fiscal (IPCA BCB + Webhook ISS externo com x-api-key)
  // ═══════════════════════════════════════════════════════════════
  if (req.method === 'GET' && cleanUrl === '/api/fiscal/ipca-12m') {
    try {
      const result = await fetchLatestIpca12mFromBcb();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao consultar IPCA no Banco Central.' }));
    }
    return;
  }

  if (req.method === 'GET' && cleanUrl === '/api/fiscal/iss-rates') {
    try {
      const result = await getFiscalIssRates(req);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao consultar alíquotas de ISS.' }));
    }
    return;
  }

  const allowedPostEndpoints = [
    '/api/test-smtp',
    '/api/send-email',
    '/api/evolution/test-connection',
    '/api/evolution/send-message',
    '/api/fiscal/iss-rates',
    '/api/fiscal/run-whatsapp-alerts'
  ];

  if (req.method === 'POST' && allowedPostEndpoints.includes(cleanUrl)) {
    try {
      // Todas as rotas administrativas exigem sessão Admin (exceto webhook fiscal que usa x-api-key)
      if (cleanUrl !== '/api/fiscal/iss-rates') {
        requireAdminSession(req);
      }

      const rawBuf = await readRawBodyBuffer(req, 26214400);
      const payload = JSON.parse(rawBuf.toString('utf8') || '{}');

      if (cleanUrl === '/api/test-smtp') {
        const result = await verifySmtp(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (cleanUrl === '/api/send-email') {
        const result = await sendMail(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          messageId: result.messageId,
          message: 'E-mail enviado diretamente via SMTP com o relatório em PDF anexo!'
        }));
        return;
      }

      if (cleanUrl === '/api/evolution/test-connection') {
        const result = await verifyEvolutionConnection(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (cleanUrl === '/api/evolution/send-message') {
        const result = await sendEvolutionWhatsAppMessage(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (cleanUrl === '/api/fiscal/iss-rates') {
        const result = await updateFiscalIssRates(req, payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }

      if (cleanUrl === '/api/fiscal/run-whatsapp-alerts') {
        const result = await runFinancialWhatsAppAlerts({ force: Boolean(payload.force) });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
        return;
      }
    } catch (err) {
      console.error(`Erro ao processar ${cleanUrl}:`, err.message);
      res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: false,
        error: err.message || 'Erro interno no servidor ao processar requisição.'
      }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Rota não encontrada' }));
}

const server = http.createServer(handleApiRequest);

import { fileURLToPath } from 'url';

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[API Server] Servidor de e-mails, Evolution API e Alertas Financeiros ativo na porta ${PORT}`);
  });

  // Agendador diário automático de alertas financeiros via WhatsApp (verifica a cada 30 min a partir das 09h BRT)
  let lastAutoCheckDay = '';
  setInterval(async () => {
    try {
      const todayBrt = getBrasiliaDateIso();
      const hourBrt = getBrasiliaHour();
      if (hourBrt >= 9 && lastAutoCheckDay !== todayBrt) {
        lastAutoCheckDay = todayBrt;
        const res = await runFinancialWhatsAppAlerts({ force: false });
        console.log('[Financial Alerts Scheduler]', todayBrt, res);
      }
    } catch (err) {
      console.warn('[Financial Alerts Scheduler] Aviso:', err.message || err);
    }
  }, 30 * 60 * 1000);
}

export default server;

