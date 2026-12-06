import http from 'http';
import nodemailer from 'nodemailer';
import { createClient } from '@supabase/supabase-js';

const PORT = process.env.SMTP_SERVER_PORT || 3001;

const DEFAULT_SUPABASE_URL = 'https://lvxluxcinohxnzddzhhh.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imx2eGx1eGNpbm9oeG56ZGR6aGhoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1NjYyMzIsImV4cCI6MjA5MTE0MjIzMn0.RnVdwMEaOmpZcPSGUqZCOC9yTt1QyKAq70QkIeUYaVQ';

function getServerSupabase() {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim();
  const key = (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();
  return createClient(url, key);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, apikey, x-api-key');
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

const server = http.createServer(async (req, res) => {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const cleanUrl = (req.url || '').split('?')[0];

  if (req.method === 'GET' && cleanUrl === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'smtp-and-evolution-server' }));
    return;
  }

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
    '/api/fiscal/iss-rates'
  ];

  if (req.method === 'POST' && allowedPostEndpoints.includes(cleanUrl)) {
    let rawBody = '';
    req.on('data', chunk => {
      rawBody += chunk;
      // Previne overflow de memória (máximo 25MB para suportar anexos PDF)
      if (rawBody.length > 26214400) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: 'Tamanho da requisição excedeu o limite máximo (25MB).' }));
        req.destroy();
      }
    });

    req.on('end', async () => {
      try {
        const payload = JSON.parse(rawBody || '{}');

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
      } catch (err) {
        console.error(`Erro ao processar ${cleanUrl}:`, err.message);
        res.writeHead(err.statusCode || 500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          success: false, 
          error: err.message || 'Erro interno no servidor ao processar requisição.' 
        }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Rota não encontrada' }));
});

import { fileURLToPath } from 'url';

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[API Server] Servidor de e-mails e Evolution API ativo na porta ${PORT}`);
  });
}

export default server;

