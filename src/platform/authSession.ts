import { supabase } from '../lib/supabaseClient';

const SESSION_TOKEN_KEY = 'orbiex_session_token_v1';
const ACCESS_TOKEN_KEY = 'orbiex_supabase_access_v1';
const EXP_SKEW_MS = 60_000;

export const AI_AUTH_REQUIRED_EVENT = 'orbiex:auth-required';

let inflightRefresh: Promise<boolean> | null = null;
let inflightKey = '';

function normalizeEmail(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

function getActiveLoggedEmail(): string {
  try {
    return normalizeEmail(
      localStorage.getItem('orbiex_user_email') ||
        localStorage.getItem('orbix_user_email') ||
        localStorage.getItem('orbiex_last_account')
    );
  } catch {
    return '';
  }
}

export function decodeBase64UrlJson(b64Url: string): Record<string, unknown> | null {
  try {
    const clean = String(b64Url || '').trim();
    if (!clean) return null;
    const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? b64 : b64 + '='.repeat(4 - (b64.length % 4));
    let jsonStr = '';
    if (typeof atob === 'function') {
      const bin = atob(pad);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      jsonStr = typeof TextDecoder !== 'undefined' ? new TextDecoder().decode(bytes) : bin;
    } else if (typeof Buffer !== 'undefined') {
      jsonStr = Buffer.from(pad, 'base64').toString('utf8');
    } else {
      return null;
    }
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface TokenInspection {
  valid: boolean;
  email: string;
  expired: boolean;
  emailMismatch: boolean;
}

export function inspectSignedSessionToken(tokenRaw: string, expectedEmailRaw?: string): TokenInspection {
  const token = String(tokenRaw || '').trim();
  const expectedEmail = normalizeEmail(expectedEmailRaw);
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, email: '', expired: true, emailMismatch: false };
  }
  const payload = decodeBase64UrlJson(parts[0]);
  if (!payload || typeof payload.exp !== 'number') {
    return { valid: false, email: '', expired: true, emailMismatch: false };
  }
  const email = normalizeEmail(typeof payload.email === 'string' ? payload.email : '');
  const expMs = payload.exp < 1e12 ? payload.exp * 1000 : payload.exp;
  const expired = expMs - EXP_SKEW_MS <= Date.now();
  const emailMismatch = Boolean(expectedEmail && email && expectedEmail !== email);
  const valid = Boolean(email) && !expired && !emailMismatch;
  return { valid, email, expired, emailMismatch };
}

export function inspectJwtAccessToken(tokenRaw: string, expectedEmailRaw?: string): TokenInspection {
  const token = String(tokenRaw || '').trim();
  const expectedEmail = normalizeEmail(expectedEmailRaw);
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { valid: false, email: '', expired: true, emailMismatch: false };
  }
  const payload = decodeBase64UrlJson(parts[1]);
  if (!payload || typeof payload.exp !== 'number') {
    return { valid: false, email: '', expired: true, emailMismatch: false };
  }
  const email = normalizeEmail(typeof payload.email === 'string' ? payload.email : '');
  const expMs = payload.exp < 1e12 ? payload.exp * 1000 : payload.exp;
  const expired = expMs - EXP_SKEW_MS <= Date.now();
  const emailMismatch = Boolean(expectedEmail && email && expectedEmail !== email);
  const valid = !expired && !emailMismatch;
  return { valid, email, expired, emailMismatch };
}

export function saveAiSessionTokens(sessionToken?: string | null, accessToken?: string | null): void {
  try {
    if (sessionToken && sessionToken.includes('.')) {
      localStorage.setItem(SESSION_TOKEN_KEY, sessionToken.trim());
    }
    if (accessToken && accessToken.length > 20) {
      localStorage.setItem(ACCESS_TOKEN_KEY, accessToken.trim());
    }
  } catch {
    /* ignore storage limits */
  }
}

export function clearAiSessionTokens(): void {
  try {
    localStorage.removeItem(SESSION_TOKEN_KEY);
    localStorage.removeItem(ACCESS_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

export function getStoredAiSessionToken(expectedEmailRaw?: string): string {
  try {
    const raw = String(localStorage.getItem(SESSION_TOKEN_KEY) || '').trim();
    if (!raw) return '';
    const expected = normalizeEmail(expectedEmailRaw) || getActiveLoggedEmail();
    const check = inspectSignedSessionToken(raw, expected);
    if (!check.valid) {
      localStorage.removeItem(SESSION_TOKEN_KEY);
      return '';
    }
    return raw;
  } catch {
    return '';
  }
}

async function resolveBearerToken(expectedEmailRaw?: string): Promise<string> {
  const expected = normalizeEmail(expectedEmailRaw) || getActiveLoggedEmail();

  try {
    const { data } = await supabase.auth.getSession();
    const session = data?.session;
    const token = session?.access_token;
    if (token) {
      const sessionEmail = normalizeEmail(session.user?.email);
      const emailMismatch = Boolean(expected && sessionEmail && expected !== sessionEmail);
      const check = inspectJwtAccessToken(token, expected);
      if (!emailMismatch && check.valid) {
        saveAiSessionTokens(undefined, token);
        return token;
      }
    }
  } catch {
    /* ignore */
  }

  try {
    const stored = String(localStorage.getItem(ACCESS_TOKEN_KEY) || '').trim();
    if (!stored) return '';
    const check = inspectJwtAccessToken(stored, expected);
    if (!check.valid) {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      return '';
    }
    return stored;
  } catch {
    return '';
  }
}

export async function getAiAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extra || {}),
  };

  const sessionToken = getStoredAiSessionToken();
  if (sessionToken) {
    headers['X-Orbiex-Session'] = sessionToken;
  }

  const bearer = await resolveBearerToken();
  if (bearer) {
    headers['Authorization'] = `Bearer ${bearer}`;
  }

  return headers;
}

async function performRefreshAiSession(email: string, forceRefresh: boolean): Promise<boolean> {
  if (!forceRefresh) {
    const existing = getStoredAiSessionToken(email);
    const bearer = await resolveBearerToken(email);
    if (existing || bearer) return true;
  } else {
    clearAiSessionTokens();
  }

  // 1. Tenta renovar sessão Supabase Auth se estiver ativa para este e-mail
  try {
    const { data } = await supabase.auth.refreshSession();
    const refreshedToken = data?.session?.access_token;
    if (refreshedToken) {
      const refreshedEmail = normalizeEmail(data.session?.user?.email);
      const emailMatches = !email || !refreshedEmail || email === refreshedEmail;
      const check = inspectJwtAccessToken(refreshedToken, email);
      if (emailMatches && check.valid) {
        saveAiSessionTokens(undefined, refreshedToken);
        return true;
      }
    }
  } catch {
    /* Supabase Auth não disponível ou sem refresh token */
  }

  // 2. Renovação silenciosa com credencial local validada pelo backend (/api/check-access)
  if (email) {
    try {
      const savedPwd = String(localStorage.getItem(`orbiex_user_pwd_${email}`) || '').trim();
      if (savedPwd) {
        const res = await fetch('/api/check-access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: savedPwd, mode: 'login' }),
        });
        if (res.ok) {
          const json = await res.json().catch(() => null);
          if (json?.authorized && (json.sessionToken || json.accessToken)) {
            saveAiSessionTokens(json.sessionToken, json.accessToken);
            return Boolean(getStoredAiSessionToken(email) || (await resolveBearerToken(email)));
          }
        }
      }
    } catch {
      /* network hiccup */
    }
  }

  return Boolean(getStoredAiSessionToken(email) || (await resolveBearerToken(email)));
}

/**
 * Garante que sessões antigas ou expiradas tenham token criptográfico válido
 * para a conta atual, usando single-flight para evitar rajadas concorrentes.
 */
export async function refreshAiSessionIfNeeded(emailRaw?: string, forceRefresh = false): Promise<boolean> {
  const email = normalizeEmail(emailRaw) || getActiveLoggedEmail();
  const key = `${email}::${forceRefresh ? 'force' : 'soft'}`;

  if (inflightRefresh && (inflightKey === key || (!forceRefresh && inflightKey.startsWith(`${email}::`)))) {
    return inflightRefresh;
  }

  inflightKey = key;
  const p = performRefreshAiSession(email, forceRefresh).finally(() => {
    if (inflightRefresh === p) {
      inflightRefresh = null;
      inflightKey = '';
    }
  });
  inflightRefresh = p;
  return p;
}

export function notifyAiAuthRequired(status = 401): void {
  try {
    if (typeof window === 'undefined') return;
    const isLoggedIn =
      localStorage.getItem('orbiex_auth') === 'true' ||
      localStorage.getItem('orbix_auth') === 'true';
    if (!isLoggedIn) return;
    window.dispatchEvent(new CustomEvent(AI_AUTH_REQUIRED_EVENT, { detail: { status } }));
  } catch {
    /* ignore */
  }
}

function mergeHeaders(base: Record<string, string>, custom?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = { ...base };
  if (!custom) return out;
  if (typeof Headers !== 'undefined' && custom instanceof Headers) {
    custom.forEach((v, k) => {
      out[k] = v;
    });
  } else if (Array.isArray(custom)) {
    for (const [k, v] of custom) out[k] = v;
  } else {
    Object.assign(out, custom);
  }
  return out;
}

/**
 * Wrapper oficial para endpoints /api/* protegidos:
 * - Valida/renova token expirado antes de enviar
 * - Em 401, força renovação única e repete a requisição 1x
 * - Se ainda não autorizado (401/403), dispara evento global para exibir CTA de reativação
 */
export async function fetchAiEndpoint(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const activeEmail = getActiveLoggedEmail();
  await refreshAiSessionIfNeeded(activeEmail, false);

  const authHeaders = await getAiAuthHeaders();
  const hadAnyToken = Boolean(authHeaders['X-Orbiex-Session'] || authHeaders['Authorization']);
  let res = await fetch(input, {
    ...init,
    headers: mergeHeaders(authHeaders, init.headers),
  });

  if (res.status === 401 && !init.signal?.aborted) {
    if (hadAnyToken) {
      const recovered = await refreshAiSessionIfNeeded(activeEmail, true);
      if (recovered && !init.signal?.aborted) {
        const retryHeaders = await getAiAuthHeaders();
        res = await fetch(input, {
          ...init,
          headers: mergeHeaders(retryHeaders, init.headers),
        });
      }
    }
    if (res.status === 401) {
      clearAiSessionTokens();
      notifyAiAuthRequired(401);
    }
  } else if (res.status === 403) {
    notifyAiAuthRequired(403);
  }

  return res;
}
