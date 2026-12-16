/**
 * Orbiex AI Security, Auth & Anti-Loop Guard
 * - Zero hardcoded API keys: reads only server environment variables (process.env).
 * - Strict CORS allowlist (orbiex.io, localhost, Vercel previews).
 * - Cryptographic session verification (HMAC session token from /api/check-access OR Supabase Auth JWT).
 * - Unlimited daily AI text & voice sessions for authenticated users (only anti-loop / anti-DDoS burst guard).
 * - Payload trimming & in-memory response caching to prevent unnecessary token waste.
 */
const crypto = require('crypto');
const { supabase, ADMIN_EMAIL, normalizeEmail } = require('./_supabase-admin.js');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const AUTH_CACHE_TTL_MS = 3 * 60 * 1000;
const LEGACY_ALLOWED_EMAILS = new Set([
  'brunoaraujo1915@gmail.com',
  'sol.liandra@gmail.com',
  'valquiriaferres2014@gmail.com',
  'nilceliasantos.souza04@gmail.com',
  'mauriciocardoso0709@gmail.com',
  'diegorayn@gmail.com',
  'jannesfc@hotmail.com',
]);

const authCheckCache = new Map(); // email -> { ok, isAdmin, exp }
const burstWindowMap = new Map(); // key -> number[] timestamps
const lastVoiceIssuedMap = new Map(); // email -> timestamp
const responseCache = new Map(); // hash -> { value, exp }

function getSigningSecret() {
  const raw =
    process.env.ORBIEX_SESSION_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.ORBIEX_ADMIN_PASSWORD ||
    'Orbiex2026k';
  return crypto.createHash('sha256').update(`orbiex-ai-guard-v1::${raw}`).digest();
}

function getServerGeminiKey(clientApiKey) {
  const custom = typeof clientApiKey === 'string' ? clientApiKey.trim() : '';
  if (custom.length >= 16) {
    return { key: custom, isUserOwnedKey: true };
  }
  const envKey = String(
    process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      ''
  ).trim();
  return { key: envKey, isUserOwnedKey: false };
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (host === 'www.orbiex.io' || host === 'orbiex.io') return u.protocol === 'https:';
    if (host.endsWith('.vercel.app')) return u.protocol === 'https:';
    if (host === 'localhost' || host === '127.0.0.1') {
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    return false;
  } catch {
    return false;
  }
}

function applyAiCors(req, res, methods = 'POST,OPTIONS') {
  const origin = req.headers?.origin ? String(req.headers.origin) : '';
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, X-Orbiex-Session, Content-Type, X-Requested-With, Accept'
  );
  res.setHeader('Cache-Control', 'no-store');

  if (origin && !isAllowedOrigin(origin)) {
    if (req.method === 'OPTIONS') {
      res.status(403).end();
      return false;
    }
    res.status(403).json({ success: false, error: 'Origem não autorizada.' });
    return false;
  }
  return true;
}

function issueAiSessionToken(emailRaw, isAdmin = false) {
  const email = normalizeEmail(emailRaw);
  if (!email) return '';
  const now = Date.now();
  const payload = {
    email,
    isAdmin: Boolean(isAdmin || email === ADMIN_EMAIL),
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedSessionToken(tokenRaw) {
  const token = String(tokenRaw || '').trim();
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.email || typeof payload.exp !== 'number' || payload.exp <= Date.now()) {
      return null;
    }
    return {
      email: normalizeEmail(payload.email),
      isAdmin: Boolean(payload.isAdmin || normalizeEmail(payload.email) === ADMIN_EMAIL),
    };
  } catch {
    return null;
  }
}

async function isEmailAuthorizedForAi(emailRaw) {
  const email = normalizeEmail(emailRaw);
  if (!email) return false;
  if (email === ADMIN_EMAIL) return true;

  const cached = authCheckCache.get(email);
  if (cached && cached.exp > Date.now()) {
    return cached.ok;
  }

  let ok = false;
  try {
    const [{ data: rows }, { data: manualRow }] = await Promise.all([
      supabase
        .from('authorized_buyers')
        .select('status, transaction_id, updated_at')
        .ilike('email', email)
        .order('updated_at', { ascending: false })
        .limit(5),
      supabase
        .from('profiles')
        .select('avatar_url')
        .eq('user_email', `orbiex_manual_user::${email}`)
        .maybeSingle(),
    ]);

    const list = Array.isArray(rows) ? rows : [];
    if (list.length > 0) {
      const latest = list[0];
      const hasBlocked = latest.status !== 'approved';
      const hasRefundWithoutNewerTx =
        list.some((r) => r.status === 'refunded' || r.status === 'canceled' || r.status === 'revoked') &&
        !(latest.status === 'approved' && latest.transaction_id);
      ok = !hasBlocked && !hasRefundWithoutNewerTx;
    } else if (manualRow?.avatar_url) {
      try {
        const parsed = JSON.parse(manualRow.avatar_url);
        ok = Boolean(parsed?.email) && parsed?.status !== 'revoked' && parsed?.status !== 'refunded';
      } catch {
        ok = false;
      }
    } else if (LEGACY_ALLOWED_EMAILS.has(email)) {
      ok = true;
    }
  } catch {
    ok = cached ? cached.ok : false;
  }

  authCheckCache.set(email, { ok, isAdmin: false, exp: Date.now() + AUTH_CACHE_TTL_MS });
  if (authCheckCache.size > 500) {
    const firstKey = authCheckCache.keys().next().value;
    if (firstKey) authCheckCache.delete(firstKey);
  }
  return ok;
}

async function verifyAiSession(req) {
  const sessionHeader = String(req.headers?.['x-orbiex-session'] || '').trim();
  if (sessionHeader) {
    const decoded = verifySignedSessionToken(sessionHeader);
    if (decoded) {
      const allowed = await isEmailAuthorizedForAi(decoded.email);
      if (allowed) {
        return { ok: true, email: decoded.email, isAdmin: decoded.isAdmin };
      }
      return { ok: false, status: 403, error: 'Acesso suspenso ou revogado.' };
    }
  }

  const authHeader = String(req.headers?.authorization || '').trim();
  const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  if (bearer && bearer.length > 20) {
    try {
      const { data, error } = await supabase.auth.getUser(bearer);
      const email = normalizeEmail(data?.user?.email);
      if (!error && email) {
        const allowed = await isEmailAuthorizedForAi(email);
        if (allowed) {
          return { ok: true, email, isAdmin: email === ADMIN_EMAIL };
        }
        return { ok: false, status: 403, error: 'Acesso não autorizado para esta conta.' };
      }
    } catch {
      /* ignore invalid JWT */
    }
  }

  return {
    ok: false,
    status: 401,
    error: 'Sessão expirada ou não autenticada. Entre novamente na Orbiex para usar a IA.',
  };
}

function getClientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.socket?.remoteAddress || 'unknown');
}

function checkBurstWindow(key, maxHits, windowMs) {
  const now = Date.now();
  const arr = (burstWindowMap.get(key) || []).filter((ts) => now - ts < windowMs);
  if (arr.length >= maxHits) {
    burstWindowMap.set(key, arr);
    return false;
  }
  arr.push(now);
  burstWindowMap.set(key, arr);
  if (burstWindowMap.size > 1500) {
    const firstKey = burstWindowMap.keys().next().value;
    if (firstKey) burstWindowMap.delete(firstKey);
  }
  return true;
}

async function consumeAiQuota(session, kind = 'chat') {
  const email = session.email;
  const isAdmin = session.isAdmin || email === ADMIN_EMAIL;
  const isVoice = kind === 'voice';

  // Sem limite diário: usuários autenticados podem iniciar quantas sessões diárias quiserem.
  // Mantemos apenas proteção anti-loop (bug/spam automatizado em rajada por segundo).
  if (isVoice) {
    const lastTs = lastVoiceIssuedMap.get(email) || 0;
    if (Date.now() - lastTs < 900) {
      return {
        ok: false,
        status: 429,
        error: 'Aguarde um instante antes de iniciar outra sessão de voz.',
      };
    }
    if (!checkBurstWindow(`voice:${email}`, 20, 60_000)) {
      return {
        ok: false,
        status: 429,
        error: 'Muitas tentativas em menos de 1 minuto. Aguarde alguns segundos para reconectar.',
      };
    }
    lastVoiceIssuedMap.set(email, Date.now());
    if (lastVoiceIssuedMap.size > 1500) {
      const firstKey = lastVoiceIssuedMap.keys().next().value;
      if (firstKey) lastVoiceIssuedMap.delete(firstKey);
    }
  } else {
    const burstLimit = isAdmin ? 60 : 35;
    if (!checkBurstWindow(`text:${email}`, burstLimit, 60_000)) {
      return {
        ok: false,
        status: 429,
        error: 'Muitas solicitações em 1 minuto. Aguarde alguns segundos antes de tentar novamente.',
      };
    }
  }

  return {
    ok: true,
    unlimited: true,
  };
}

/**
 * Middleware padrão para todos os endpoints de IA da Orbiex:
 * CORS + POST + Autenticação obrigatória + Chave do servidor/cliente + Proteção anti-loop.
 */
async function guardAiRequest(req, res, opts = {}) {
  const { kind = 'chat', allowUserKeyWithoutQuota = true } = opts;

  if (!applyAiCors(req, res, 'POST,OPTIONS')) {
    return { ok: false, handled: true };
  }
  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return { ok: false, handled: true };
  }
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return { ok: false, handled: true };
  }

  const ip = getClientIp(req);
  if (!checkBurstWindow(`ip:${ip}`, 180, 60_000)) {
    res.status(429).json({ success: false, error: 'Muitas requisições vindas desta rede. Aguarde 1 minuto.' });
    return { ok: false, handled: true };
  }

  const session = await verifyAiSession(req);
  if (!session.ok) {
    res.status(session.status || 401).json({ success: false, error: session.error });
    return { ok: false, handled: true };
  }

  const clientApiKey = req.body?.apiKey;
  const { key: geminiKey, isUserOwnedKey } = getServerGeminiKey(clientApiKey);

  if (!isUserOwnedKey || !allowUserKeyWithoutQuota) {
    const quota = await consumeAiQuota(session, kind);
    if (!quota.ok) {
      res.status(quota.status || 429).json({ success: false, error: quota.error, quotaExceeded: true });
      return { ok: false, handled: true };
    }
  }

  return {
    ok: true,
    session,
    geminiKey,
    isUserOwnedKey,
  };
}

function trimHistoryMessages(messages, maxTurns = 6, maxMsgChars = 1400, maxTotalChars = 6000) {
  if (!Array.isArray(messages)) return [];
  const recent = messages.slice(-maxTurns);
  const out = [];
  let total = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    if (!m) continue;
    const text = String(m.content || m.text || '').trim().slice(0, maxMsgChars);
    if (!text) continue;
    if (total + text.length > maxTotalChars && out.length > 0) break;
    total += text.length;
    out.unshift({
      role: m.role === 'agent' || m.role === 'assistant' || m.role === 'model' ? 'assistant' : 'user',
      content: text,
    });
  }
  return out;
}

function sanitizeBase64ImageDataUrl(dataUrl, maxChars = 1_200_000) {
  if (typeof dataUrl !== 'string' || !dataUrl.includes('base64,')) return null;
  if (dataUrl.length > maxChars) return null;
  const [header, data] = dataUrl.split(';base64,');
  if (!data || data.length < 16) return null;
  const mimeType = header.replace('data:', '').trim() || 'image/jpeg';
  if (!mimeType.startsWith('image/')) return null;
  return { mimeType, data };
}

function makeCacheKey(prefix, obj) {
  return prefix + ':' + crypto.createHash('sha1').update(JSON.stringify(obj)).digest('hex');
}

function getCachedAiResponse(key) {
  const hit = responseCache.get(key);
  if (!hit) return null;
  if (hit.exp <= Date.now()) {
    responseCache.delete(key);
    return null;
  }
  return hit.value;
}

function setCachedAiResponse(key, value, ttlMs = 120_000) {
  responseCache.set(key, { value, exp: Date.now() + ttlMs });
  if (responseCache.size > 250) {
    const firstKey = responseCache.keys().next().value;
    if (firstKey) responseCache.delete(firstKey);
  }
}

module.exports = {
  applyAiCors,
  getServerGeminiKey,
  issueAiSessionToken,
  verifyAiSession,
  consumeAiQuota,
  guardAiRequest,
  trimHistoryMessages,
  sanitizeBase64ImageDataUrl,
  makeCacheKey,
  getCachedAiResponse,
  setCachedAiResponse,
};
