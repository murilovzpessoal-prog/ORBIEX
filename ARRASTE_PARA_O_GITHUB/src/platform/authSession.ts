import { supabase } from '../lib/supabaseClient';

const SESSION_TOKEN_KEY = 'orbiex_session_token_v1';
const ACCESS_TOKEN_KEY = 'orbiex_supabase_access_v1';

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

export function getStoredAiSessionToken(): string {
  try {
    return String(localStorage.getItem(SESSION_TOKEN_KEY) || '').trim();
  } catch {
    return '';
  }
}

async function resolveBearerToken(): Promise<string> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token) {
      saveAiSessionTokens(undefined, token);
      return token;
    }
  } catch {
    /* ignore */
  }
  try {
    return String(localStorage.getItem(ACCESS_TOKEN_KEY) || '').trim();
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

/**
 * Garante que sessões antigas pré-atualização tenham token criptográfico válido
 * usando a credencial salva localmente ou a sessão ativa do Supabase Auth.
 */
export async function refreshAiSessionIfNeeded(emailRaw: string): Promise<boolean> {
  const existing = getStoredAiSessionToken();
  const bearer = await resolveBearerToken();
  if (existing || bearer) return true;

  const email = String(emailRaw || '').trim().toLowerCase();
  if (!email) return false;

  try {
    const savedPwd = String(localStorage.getItem(`orbiex_user_pwd_${email}`) || '').trim();
    if (!savedPwd) return false;

    const res = await fetch('/api/check-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: savedPwd, mode: 'login' }),
    });
    if (!res.ok) return false;
    const json = await res.json().catch(() => null);
    if (json?.authorized && (json.sessionToken || json.accessToken)) {
      saveAiSessionTokens(json.sessionToken, json.accessToken);
      return true;
    }
  } catch {
    /* network hiccup */
  }
  return Boolean(getStoredAiSessionToken() || (await resolveBearerToken()));
}
