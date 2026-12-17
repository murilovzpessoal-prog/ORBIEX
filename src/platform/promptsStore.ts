import { useState, useEffect, useCallback } from 'react';
import { PROMPT_CARDS, type PromptCard } from './promptCards';
import { supabase } from '../lib/supabaseClient';
import { buildAdminHeaders, isCurrentUserAdmin } from './adminConfig';
import { readCatalogCache, writeCatalogCache } from './catalogIdbCache';
import { compressImageFile } from './imageMemory';

export interface AdminPromptCard extends PromptCard {
  isGlobalAdmin?: boolean;
  createdAt?: number;
}

export const PROMPT_CATEGORIES = [
  'Animações',
  'Imagens',
  'Ambientes',
  'Trocas',
  'Influenciadoras',
  'YouTube Create',
  'POV',
  'Cabide',
  'Boomerang',
  'Plus Size',
  'One Prompt',
  'Mirror No Face',
  'No Face',
] as const;

export const PROMPT_FILTER_CATEGORIES = ['Todos', ...PROMPT_CATEGORIES, 'Favoritos'] as const;

function normPromptFilterText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Resolve um termo falado (ex.: "vai no filtro POV 1.0", "filtro de Cabide", "Mirror No Face") para a categoria exata da Biblioteca de Prompts. */
export function resolvePromptFilterCategory(
  raw: string,
  opts?: { allowShortStandalones?: boolean; currentIsPrompts?: boolean; categories?: string[] }
): string | null {
  const n = normPromptFilterText(raw);
  if (!n) return null;

  const hasFilterWord = /\b(filtro|filtrar|categoria|aba)\b/.test(n);
  const stripped = n
    .replace(/\b(filtro|filtrar|categoria|aba|botao|clica|clicar|vai|va|ir|entra|entrar|coloca|colocar|poe|para|no|na|em|de|do|da|os|as|o|a)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const q = stripped || n;

  // 1) Verifica filtros visíveis dinâmicos/personalizados (ex.: "POV 1.0") do maior para o menor
  //    antes dos aliases curtos ("POV"), garantindo que nomes compostos personalizados tenham prioridade.
  const restrictedStandalone = new Set(['ambientes', 'trocas', 'plus size', 'imagens', 'todos', 'youtube']);
  const candidateCategories = (opts?.categories ?? getVisiblePromptCategories())
    .map((cat) => ({ raw: cat, norm: normPromptFilterText(cat) }))
    .filter((entry) => entry.norm.length > 0)
    .sort((a, b) => b.norm.length - a.norm.length);

  for (const entry of candidateCategories) {
    const canMatchStandalone =
      hasFilterWord ||
      opts?.currentIsPrompts ||
      (opts?.allowShortStandalones !== false && !restrictedStandalone.has(entry.norm));
    if (!canMatchStandalone) continue;

    const escaped = entry.norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryRx = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`);
    if (
      q === entry.norm ||
      n === entry.norm ||
      ((hasFilterWord || opts?.currentIsPrompts || entry.norm.includes(' ')) &&
        (boundaryRx.test(q) || boundaryRx.test(n)))
    ) {
      return entry.raw;
    }
  }

  const directAliases: Array<[RegExp, string, boolean]> = [
    [/\bmirror no face\b|\bespelho sem rosto\b/, 'Mirror No Face', true],
    [/\byoutube create\b/, 'YouTube Create', true],
    [/\bno face\b|\bsem rosto\b/, 'No Face', true],
    [/\bone prompt\b|\bum prompt\b/, 'One Prompt', true],
    [/\bplus size\b/, 'Plus Size', false],
    [/\bboomerang\b|\bbumerangue\b/, 'Boomerang', true],
    [/\bcabide\b/, 'Cabide', true],
    [/\bpov\b/, 'POV', true],
    [/\binfluenciador(a|as|es)?\b/, 'Influenciadoras', true],
    [/\btroca(s)?\b/, 'Trocas', false],
    [/\banimac(ao|oes)\b/, 'Animações', true],
    [/\bambiente(s)?\b|\bcenario(s)?\b/, 'Ambientes', false],
    [/\bfavorito(s)?\b/, 'Favoritos', true],
    [/\byoutube\b/, 'YouTube Create', false],
    [/\bimagen(s|)\b/, 'Imagens', false],
    [/\btodos?\b|\btudo\b/, 'Todos', false],
  ];

  for (const [rx, cat, safeWithoutFilterWord] of directAliases) {
    if (rx.test(q) || rx.test(n)) {
      if (hasFilterWord || opts?.currentIsPrompts || (opts?.allowShortStandalones !== false && safeWithoutFilterWord)) {
        return cat;
      }
    }
  }
  return null;
}

const GLOBAL_CACHE_KEY = 'orbiex_global_prompts_cache_v1';
const GLOBAL_HIDDEN_CACHE_KEY = 'orbiex_global_hidden_prompts_v1';
const GLOBAL_CUSTOM_FILTERS_KEY = 'orbiex_global_prompt_filters_v1';
const GLOBAL_HIDDEN_FILTERS_KEY = 'orbiex_global_hidden_prompt_filters_v1';
const EVENT_KEY = 'orbiex_prompts_updated';
const PROMPT_ROW_PREFIX = 'orbiex_prompt::';
const HIDDEN_BASE_ROW_KEY = 'orbiex_catalog::hidden_base_prompts_v1';
const CUSTOM_FILTERS_ROW_KEY = 'orbiex_catalog::custom_prompt_filters_v1';
const HIDDEN_FILTERS_ROW_KEY = 'orbiex_catalog::hidden_prompt_filters_v1';
const IDB_PROMPTS_KEY = 'prompts_v1';
const GLOBAL_PROMPTS_TTL_MS = 15000;

const BASE_PROMPT_IDS = new Set(PROMPT_CARDS.map((p) => p.id));

let memoryGlobalPrompts: AdminPromptCard[] | null = null;
let memoryHiddenBaseIds: string[] | null = null;
let memoryCustomPromptFilters: string[] | null = null;
let memoryHiddenPromptFilters: string[] | null = null;
let inflightGlobalFetch: Promise<AdminPromptCard[]> | null = null;
let idbHydrated = false;
let lastGlobalFetchAt = 0;

export async function hydratePromptsCache(): Promise<boolean> {
  if (idbHydrated) return Boolean(memoryGlobalPrompts?.length);
  idbHydrated = true;
  try {
    const rec = await readCatalogCache<AdminPromptCard>(IDB_PROMPTS_KEY);
    if (!rec?.items?.length) return false;
    if (!memoryGlobalPrompts || !memoryGlobalPrompts.length) {
      memoryGlobalPrompts = rec.items;
      if (Array.isArray(rec.hiddenBaseIds)) {
        memoryHiddenBaseIds = rec.hiddenBaseIds.map(String);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(EVENT_KEY));
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function prefetchPromptsCatalog(): void {
  void hydratePromptsCache();
  void fetchGlobalPrompts(false);
}

export function normalizePromptMediaUrl(raw?: string): string {
  const s = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!s) return '';
  if (s.startsWith('/') || s.startsWith('./') || s.startsWith('data:')) return s;
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s.replace(/^\/+/, '')}`;

  try {
    const u = new URL(withScheme);
    const host = u.hostname.toLowerCase();

    if (host.includes('dropbox.com')) {
      u.searchParams.delete('dl');
      u.searchParams.set('raw', '1');
      return u.toString();
    }

    if (host.includes('drive.google.com')) {
      const m = u.pathname.match(/\/file\/d\/([^/]+)/i);
      if (m?.[1]) {
        return `https://drive.google.com/uc?export=download&id=${m[1]}`;
      }
    }

    if (host === 'i.imgur.com') {
      const cleanPath = u.pathname.replace(/\/+$/, '');
      const gifv = cleanPath.match(/^\/([A-Za-z0-9]{4,14})\.gifv$/i);
      if (gifv) return `https://i.imgur.com/${gifv[1]}.mp4`;
      const noExt = cleanPath.match(/^\/([A-Za-z0-9]{4,14})$/i);
      if (noExt) return `https://i.imgur.com/${noExt[1]}.mp4`;
      if (/^\/([A-Za-z0-9]{4,14})\.mp4$/i.test(cleanPath)) {
        return `https://i.imgur.com${cleanPath}`;
      }
    }

    if (host === 'imgur.com' || host === 'www.imgur.com' || host === 'm.imgur.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (
        parts.length === 1 &&
        /^[A-Za-z0-9]{5,12}$/.test(parts[0]) &&
        !['upload', 'signin', 'register', 'search', 'hot', 'new', 'top', 'user', 'jobs'].includes(parts[0].toLowerCase())
      ) {
        return `https://i.imgur.com/${parts[0]}.mp4`;
      }
      if (parts.length >= 3 && (parts[0] === 't' || parts[0] === 'r') && /^[A-Za-z0-9]{5,12}$/.test(parts[2])) {
        return `https://i.imgur.com/${parts[2]}.mp4`;
      }
    }
  } catch {
    /* ignore malformed URL fallback */
  }

  return withScheme;
}

export function isImgurPageUrl(raw?: string): boolean {
  try {
    const s = String(raw || '').trim();
    if (!s || s.startsWith('/') || s.startsWith('data:')) return false;
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const host = u.hostname.toLowerCase();
    return host === 'imgur.com' || host === 'www.imgur.com' || host === 'm.imgur.com';
  } catch {
    return false;
  }
}

export function needsRemoteVideoResolve(raw?: string): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  const normalized = normalizePromptMediaUrl(s);
  return isImgurPageUrl(normalized) || /\.gifv(\?|$)/i.test(normalized);
}

const resolvedVideoMemoryCache = new Map<string, string>();

function extractImgurAlbumOrPostId(rawUrl: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const parts = u.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'a' || parts[0] === 'gallery') && parts[1]) {
      const dash = parts[1].split('-').pop() || parts[1];
      return /^[A-Za-z0-9]{5,12}$/.test(dash) ? dash : parts[1];
    }
    const last = parts[parts.length - 1] || '';
    const dash = last.split('-').pop() || last;
    return /^[A-Za-z0-9]{5,12}$/.test(dash) ? dash : '';
  } catch {
    return '';
  }
}

export async function resolveRemoteVideoUrl(rawUrl: string): Promise<{
  ok: boolean;
  mediaUrl: string;
  resolved?: boolean;
  error?: string;
}> {
  const original = String(rawUrl || '').trim();
  const normalized = normalizePromptMediaUrl(original);
  if (!normalized) return { ok: false, mediaUrl: '', error: 'URL do vídeo vazia.' };

  if (resolvedVideoMemoryCache.has(original)) {
    return { ok: true, mediaUrl: resolvedVideoMemoryCache.get(original)!, resolved: true };
  }

  const shouldQueryRemote =
    isImgurPageUrl(original) || isImgurPageUrl(normalized) || /\.gifv(\?|$)/i.test(original);

  if (!shouldQueryRemote) {
    return { ok: true, mediaUrl: normalized, resolved: normalized !== original };
  }

  // 1. Tenta o endpoint do servidor Vercel (/api/prompts?action=resolve_video)
  try {
    const res = await fetch(`/api/prompts?action=resolve_video&url=${encodeURIComponent(original)}`, {
      cache: 'no-store',
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.success && json.mediaUrl && !isImgurPageUrl(json.mediaUrl)) {
        resolvedVideoMemoryCache.set(original, json.mediaUrl);
        return { ok: true, mediaUrl: json.mediaUrl, resolved: true };
      }
    }
  } catch {
    /* fallback client-side Imgur public post API */
  }

  // 2. Fallback direto no endpoint público do Imgur via IP do usuário (suporta CORS)
  const postId = extractImgurAlbumOrPostId(original) || extractImgurAlbumOrPostId(normalized);
  if (postId) {
    const endpoints = [
      `https://api.imgur.com/post/v1/albums/${postId}?client_id=546c25a59c58ad7&include=media`,
      `https://api.imgur.com/post/v1/posts/${postId}?client_id=546c25a59c58ad7&include=media`,
    ];
    for (const ep of endpoints) {
      try {
        const resp = await fetch(ep, { referrerPolicy: 'no-referrer' });
        if (!resp.ok) continue;
        const json = await resp.json().catch(() => null);
        const mediaList = Array.isArray(json?.media) ? json.media : [];
        const videoMedia =
          mediaList.find(
            (m: { type?: string; mime_type?: string }) =>
              String(m?.type || '').toLowerCase() === 'video' || String(m?.mime_type || '').startsWith('video/')
          ) || mediaList[0];

        if (videoMedia?.url && /\.mp4/i.test(videoMedia.url)) {
          const clean = String(videoMedia.url).split('?')[0];
          resolvedVideoMemoryCache.set(original, clean);
          return { ok: true, mediaUrl: clean, resolved: true };
        }
        if (videoMedia?.id) {
          const clean = `https://i.imgur.com/${videoMedia.id}.mp4`;
          resolvedVideoMemoryCache.set(original, clean);
          return { ok: true, mediaUrl: clean, resolved: true };
        }
      } catch {
        /* tenta próximo endpoint */
      }
    }
  }

  if (!isImgurPageUrl(normalized)) {
    return { ok: true, mediaUrl: normalized, resolved: normalized !== original };
  }

  return {
    ok: false,
    mediaUrl: normalized,
    error:
      'Esse link do Imgur é uma página/álbum e não o vídeo .mp4 direto. No Imgur, clique com o botão direito em cima do vídeo > "Copiar endereço do vídeo" (link i.imgur.com/...mp4).',
  };
}

function getGlobalCache(): AdminPromptCard[] {
  if (memoryGlobalPrompts) return memoryGlobalPrompts;
  try {
    const raw = localStorage.getItem(GLOBAL_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryGlobalPrompts = parsed;
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return [];
}

function saveGlobalCache(list: AdminPromptCard[]): void {
  const clean = list.filter((p) => p && p.title && p.mediaUrl && p.prompt);
  memoryGlobalPrompts = clean;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_KEY));
  }
  void writeCatalogCache(IDB_PROMPTS_KEY, {
    items: clean,
    hiddenBaseIds: getHiddenBaseCache(),
    updatedAt: Date.now(),
  });
  try {
    const serialized = JSON.stringify(clean);
    if (serialized.length <= 1200000) {
      localStorage.setItem(GLOBAL_CACHE_KEY, serialized);
    } else {
      localStorage.removeItem(GLOBAL_CACHE_KEY);
    }
  } catch {
    try {
      localStorage.removeItem(GLOBAL_CACHE_KEY);
    } catch {
      /* ignore */
    }
  }
}

function getHiddenBaseCache(): string[] {
  if (memoryHiddenBaseIds) return memoryHiddenBaseIds;
  try {
    const raw = localStorage.getItem(GLOBAL_HIDDEN_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryHiddenBaseIds = parsed.map(String);
      return memoryHiddenBaseIds;
    }
  } catch {
    /* ignore */
  }
  return [];
}

function saveHiddenBaseCache(ids: string[], emitEvent = true): void {
  const clean = Array.from(new Set(ids.map(String).filter(Boolean)));
  memoryHiddenBaseIds = clean;
  try {
    localStorage.setItem(GLOBAL_HIDDEN_CACHE_KEY, JSON.stringify(clean));
  } catch {
    /* ignore */
  }
  if (emitEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_KEY));
  }
}

function getCustomPromptFiltersCache(): string[] {
  if (memoryCustomPromptFilters) return memoryCustomPromptFilters;
  try {
    const raw = localStorage.getItem(GLOBAL_CUSTOM_FILTERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryCustomPromptFilters = parsed.map(String).filter(Boolean);
      return memoryCustomPromptFilters;
    }
  } catch {
    /* ignore */
  }
  return [];
}

function getHiddenPromptFiltersCache(): string[] {
  if (memoryHiddenPromptFilters) return memoryHiddenPromptFilters;
  try {
    const raw = localStorage.getItem(GLOBAL_HIDDEN_FILTERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryHiddenPromptFilters = parsed.map(String).filter(Boolean);
      return memoryHiddenPromptFilters;
    }
  } catch {
    /* ignore */
  }
  return [];
}

function savePromptFilterCaches(custom: string[], hidden: string[], emitEvent = true): void {
  memoryCustomPromptFilters = Array.from(new Set((custom || []).map((s) => String(s).trim()).filter(Boolean)));
  memoryHiddenPromptFilters = Array.from(new Set((hidden || []).map((s) => String(s).trim()).filter(Boolean)));
  try {
    localStorage.setItem(GLOBAL_CUSTOM_FILTERS_KEY, JSON.stringify(memoryCustomPromptFilters));
    localStorage.setItem(GLOBAL_HIDDEN_FILTERS_KEY, JSON.stringify(memoryHiddenPromptFilters));
  } catch {
    /* ignore */
  }
  if (emitEvent && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_KEY));
  }
}

export function getVisiblePromptCategories(): string[] {
  const hiddenLower = new Set(getHiddenPromptFiltersCache().map((s) => s.toLowerCase()));
  const custom = getCustomPromptFiltersCache();
  const out: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (raw: string) => {
    const clean = String(raw || '').trim();
    const low = clean.toLowerCase();
    if (!clean || low === 'todos' || low === 'favoritos' || seen.has(low) || hiddenLower.has(low)) return;
    seen.add(low);
    out.push(clean);
  };

  for (const cat of PROMPT_CATEGORIES) pushUnique(cat);
  for (const cat of custom) pushUnique(cat);
  for (const item of getAllPrompts()) pushUnique(item.filterCategory);
  return out;
}

export function getAllPrompts(): AdminPromptCard[] {
  const globalItems = getGlobalCache();
  const hiddenSet = new Set(getHiddenBaseCache());
  const visibleBase: AdminPromptCard[] = PROMPT_CARDS.filter((p) => !hiddenSet.has(p.id));
  const merged = [...globalItems, ...visibleBase];
  const seen = new Set<string>();
  return merged.filter((item) => {
    if (!item?.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function parseSupabasePromptRows(rows: Array<{ avatar_url?: string | null }>): AdminPromptCard[] {
  const items: AdminPromptCard[] = [];
  for (const r of rows || []) {
    if (!r?.avatar_url) continue;
    try {
      const p = JSON.parse(r.avatar_url);
      if (!p || p.deleted || !p.title || !p.mediaUrl || !p.prompt) continue;
      items.push({ ...p, mediaUrl: normalizePromptMediaUrl(p.mediaUrl), isGlobalAdmin: true });
    } catch {
      /* ignore malformed row */
    }
  }
  return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function fetchGlobalPrompts(force = false): Promise<AdminPromptCard[]> {
  if (!force && !memoryGlobalPrompts && !idbHydrated) {
    await hydratePromptsCache();
  }
  const now = Date.now();
  if (!force && inflightGlobalFetch) return inflightGlobalFetch;
  if (!force && now - lastGlobalFetchAt < GLOBAL_PROMPTS_TTL_MS && memoryGlobalPrompts) {
    return memoryGlobalPrompts;
  }

  inflightGlobalFetch = (async () => {
    try {
      const url = force ? `/api/prompts?t=${Date.now()}` : '/api/prompts';
      const res = await fetch(url, force ? { cache: 'no-store' } : undefined);
      if (res.ok) {
        const json = await res.json();
        if (json?.success && Array.isArray(json.prompts)) {
          lastGlobalFetchAt = Date.now();
          if (Array.isArray(json.hiddenBaseIds)) {
            saveHiddenBaseCache(json.hiddenBaseIds, false);
          }
          if (Array.isArray(json.customFilters) || Array.isArray(json.hiddenFilters)) {
            savePromptFilterCaches(
              Array.isArray(json.customFilters) ? json.customFilters : getCustomPromptFiltersCache(),
              Array.isArray(json.hiddenFilters) ? json.hiddenFilters : getHiddenPromptFiltersCache(),
              false
            );
          }
          saveGlobalCache(json.prompts);
          return json.prompts;
        }
      }
    } catch {
      /* fallback direto para Supabase */
    }

    try {
      const [{ data, error }, { data: hiddenRow }, { data: customFltRow }, { data: hiddenFltRow }] = await Promise.all([
        supabase
          .from('profiles')
          .select('user_email, name, avatar_url, updated_at')
          .like('user_email', `${PROMPT_ROW_PREFIX}%`)
          .order('updated_at', { ascending: false })
          .limit(200),
        supabase
          .from('profiles')
          .select('avatar_url')
          .eq('user_email', HIDDEN_BASE_ROW_KEY)
          .maybeSingle(),
        supabase
          .from('profiles')
          .select('avatar_url')
          .eq('user_email', CUSTOM_FILTERS_ROW_KEY)
          .maybeSingle(),
        supabase
          .from('profiles')
          .select('avatar_url')
          .eq('user_email', HIDDEN_FILTERS_ROW_KEY)
          .maybeSingle(),
      ]);

      try {
        const parsedCF = customFltRow?.avatar_url ? JSON.parse(customFltRow.avatar_url) : null;
        const parsedHF = hiddenFltRow?.avatar_url ? JSON.parse(hiddenFltRow.avatar_url) : null;
        if (Array.isArray(parsedCF?.ids) || Array.isArray(parsedHF?.ids)) {
          savePromptFilterCaches(
            Array.isArray(parsedCF?.ids) ? parsedCF.ids : [],
            Array.isArray(parsedHF?.ids) ? parsedHF.ids : [],
            false
          );
        }
      } catch {
        /* ignore */
      }

      if (hiddenRow?.avatar_url) {
        try {
          const parsedHidden = JSON.parse(hiddenRow.avatar_url);
          if (Array.isArray(parsedHidden?.ids)) {
            saveHiddenBaseCache(parsedHidden.ids, false);
          }
        } catch {
          /* ignore */
        }
      } else if (!error) {
        saveHiddenBaseCache([], false);
      }

      if (!error && Array.isArray(data)) {
        const parsed = parseSupabasePromptRows(data);
        lastGlobalFetchAt = Date.now();
        saveGlobalCache(parsed);
        return parsed;
      }
    } catch {
      /* ignore */
    }
    return getGlobalCache();
  })().finally(() => {
    inflightGlobalFetch = null;
  });

  return inflightGlobalFetch;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

export async function uploadGlobalMediaFile(file: File): Promise<{ ok: boolean; mediaUrl?: string; error?: string }> {
  if (!isCurrentUserAdmin()) {
    return { ok: false, error: 'Apenas a conta ADM pode enviar mídias globais.' };
  }
  const headers = await buildAdminHeaders();
  const isImage = file.type.startsWith('image/');
  const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name);

  if (!isImage && !isVideo) {
    return { ok: false, error: 'Formato não suportado. Envie imagem (JPG/PNG/WebP) ou vídeo (MP4/WebM/MOV).' };
  }

  if (isImage) {
    try {
      const compressed = await compressImageFile(file, 1080, 0.85);
      const res = await fetch('/api/prompts', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'upload_media',
          dataUrl: compressed,
          adminEmail: headers['x-orbiex-admin-email'],
          adminSecret: headers['x-orbiex-admin-secret'],
        }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json.mediaUrl) {
        return { ok: true, mediaUrl: json.mediaUrl };
      }
      return { ok: true, mediaUrl: compressed };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Erro ao processar imagem.' };
    }
  }

  if (file.size > 9_000_000) {
    return {
      ok: false,
      error: 'Vídeo acima de 9 MB. Use um clipe menor ou cole o link do vídeo (Imgur, Dropbox ou Drive).',
    };
  }

  const rawBuf = new Uint8Array(await file.arrayBuffer());
  const CHUNK_SIZE = 1_200_000;
  const totalChunks = Math.max(1, Math.ceil(rawBuf.length / CHUNK_SIZE));
  const mediaId = `vid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const mimeType = file.type || 'video/mp4';

  for (let i = 0; i < totalChunks; i++) {
    const slice = rawBuf.subarray(i * CHUNK_SIZE, Math.min(rawBuf.length, (i + 1) * CHUNK_SIZE));
    const chunkData = uint8ToBase64(slice);
    const res = await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'upload_media_chunk',
        mediaId,
        chunkIndex: i,
        totalChunks,
        mimeType,
        chunkData,
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      return { ok: false, error: json?.error || 'Falha ao enviar vídeo. Tente um arquivo de até 3,5 MB ou cole o link.' };
    }
    if (json.mediaUrl) {
      return { ok: true, mediaUrl: json.mediaUrl };
    }
  }

  return { ok: false, error: 'Não foi possível concluir o envio do vídeo.' };
}

export async function createGlobalPromptFilter(name: string): Promise<{ ok: boolean; name?: string; error?: string }> {
  if (!isCurrentUserAdmin()) return { ok: false, error: 'Acesso restrito ao ADM.' };
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 48);
  if (!clean || ['todos', 'favoritos'].includes(clean.toLowerCase())) {
    return { ok: false, error: 'Informe um nome válido para o filtro.' };
  }
  const prevCustom = getCustomPromptFiltersCache();
  const prevHidden = getHiddenPromptFiltersCache();
  const nextHidden = prevHidden.filter((h) => h.toLowerCase() !== clean.toLowerCase());
  const isDefault = PROMPT_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase());
  const nextCustom =
    !isDefault && !prevCustom.some((c) => c.toLowerCase() === clean.toLowerCase())
      ? [...prevCustom, clean]
      : prevCustom;
  savePromptFilterCaches(nextCustom, nextHidden);

  try {
    const headers = await buildAdminHeaders();
    const res = await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'add_filter',
        name: clean,
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) {
      savePromptFilterCaches(json.customFilters || nextCustom, json.hiddenFilters || nextHidden);
      return { ok: true, name: json.name || clean };
    }
  } catch {
    /* fallback Supabase */
  }
  await Promise.all([
    supabase.from('profiles').upsert({ user_email: CUSTOM_FILTERS_ROW_KEY, name: 'custom_prompt_filters', avatar_url: JSON.stringify({ ids: nextCustom, updatedAt: Date.now() }), updated_at: new Date().toISOString() }, { onConflict: 'user_email' }),
    supabase.from('profiles').upsert({ user_email: HIDDEN_FILTERS_ROW_KEY, name: 'hidden_prompt_filters', avatar_url: JSON.stringify({ ids: nextHidden, updatedAt: Date.now() }), updated_at: new Date().toISOString() }, { onConflict: 'user_email' }),
  ]);
  return { ok: true, name: clean };
}

export async function removeGlobalPromptFilter(name: string): Promise<{ ok: boolean; error?: string }> {
  if (!isCurrentUserAdmin()) return { ok: false, error: 'Acesso restrito ao ADM.' };
  const clean = name.replace(/\s+/g, ' ').trim();
  if (!clean || ['todos', 'favoritos'].includes(clean.toLowerCase())) {
    return { ok: false, error: 'Este filtro não pode ser excluído.' };
  }
  const prevCustom = getCustomPromptFiltersCache();
  const prevHidden = getHiddenPromptFiltersCache();
  const nextCustom = prevCustom.filter((c) => c.toLowerCase() !== clean.toLowerCase());
  const isDefault = PROMPT_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase());
  const nextHidden = isDefault
    ? Array.from(new Set([...prevHidden, PROMPT_CATEGORIES.find((c) => c.toLowerCase() === clean.toLowerCase()) || clean]))
    : prevHidden;
  savePromptFilterCaches(nextCustom, nextHidden);

  try {
    const headers = await buildAdminHeaders();
    const res = await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'remove_filter',
        name: clean,
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) {
      savePromptFilterCaches(json.customFilters || nextCustom, json.hiddenFilters || nextHidden);
      return { ok: true };
    }
  } catch {
    /* fallback Supabase */
  }
  await Promise.all([
    supabase.from('profiles').upsert({ user_email: CUSTOM_FILTERS_ROW_KEY, name: 'custom_prompt_filters', avatar_url: JSON.stringify({ ids: nextCustom, updatedAt: Date.now() }), updated_at: new Date().toISOString() }, { onConflict: 'user_email' }),
    supabase.from('profiles').upsert({ user_email: HIDDEN_FILTERS_ROW_KEY, name: 'hidden_prompt_filters', avatar_url: JSON.stringify({ ids: nextHidden, updatedAt: Date.now() }), updated_at: new Date().toISOString() }, { onConflict: 'user_email' }),
  ]);
  return { ok: true };
}

export async function restoreHiddenPromptFilters(): Promise<{ ok: boolean }> {
  if (!isCurrentUserAdmin()) return { ok: false };
  const custom = getCustomPromptFiltersCache();
  savePromptFilterCaches(custom, []);
  try {
    const headers = await buildAdminHeaders();
    await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'restore_filters',
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
  } catch {
    /* fallback */
    await supabase.from('profiles').upsert({ user_email: HIDDEN_FILTERS_ROW_KEY, name: 'hidden_prompt_filters', avatar_url: JSON.stringify({ ids: [], updatedAt: Date.now() }), updated_at: new Date().toISOString() }, { onConflict: 'user_email' });
  }
  return { ok: true };
}

export async function publishGlobalPrompt(input: {
  title: string;
  mediaUrl: string;
  prompt?: string;
  filterCategory?: string;
  description?: string;
  mediaType?: 'video' | 'image';
  isReference?: boolean;
}): Promise<{ ok: boolean; promptCard?: AdminPromptCard; error?: string }> {
  if (!isCurrentUserAdmin()) {
    return { ok: false, error: 'Apenas a conta ADM pode publicar prompts globais.' };
  }

  const cleanTitle = input.title.trim();
  const rawMedia = input.mediaUrl.trim();
  const mediaType: 'video' | 'image' = input.mediaType === 'image' ? 'image' : 'video';
  const isReference = Boolean(input.isReference ?? (mediaType === 'image'));
  const filterCategory =
    input.filterCategory?.replace(/\s+/g, ' ').trim().slice(0, 48) ||
    (isReference ? 'Imagens' : 'Animações');
  const rawPromptText = String(input.prompt || '').trim();
  const cleanPromptText =
    rawPromptText || (mediaType === 'image' || isReference ? input.description?.trim() || cleanTitle || 'Imagem de referência oficial Orbiex' : '');

  if (!rawMedia || !cleanTitle || !cleanPromptText) {
    return {
      ok: false,
      error:
        mediaType === 'image'
          ? 'Envie/cole a imagem e preencha o nome do item.'
          : 'Preencha o vídeo, o nome e o texto do prompt.',
    };
  }

  let cleanMediaUrl =
    rawMedia.startsWith('/api/prompts?') || rawMedia.startsWith('data:')
      ? rawMedia
      : normalizePromptMediaUrl(rawMedia);
  if (mediaType === 'video' && !cleanMediaUrl.startsWith('/api/prompts?') && !cleanMediaUrl.startsWith('data:video/')) {
    const resolved = await resolveRemoteVideoUrl(rawMedia);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error || 'Link de vídeo inválido ou não reproduzível.' };
    }
    cleanMediaUrl = resolved.mediaUrl;
  }

  const now = Date.now();
  const id = `global-prompt-${now}`;
  const payloadCard: AdminPromptCard = {
    id,
    originalId: id,
    cardNum: 9000 + (now % 1000),
    title: cleanTitle.toUpperCase(),
    filterCategory,
    mediaType,
    mediaUrl: cleanMediaUrl,
    description: input.description?.trim() || '',
    prompt: cleanPromptText,
    isReference,
    isGlobalAdmin: true,
    createdAt: now,
  };

  try {
    const headers = await buildAdminHeaders();
    const res = await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...payloadCard,
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success && json.prompt) {
      if (Array.isArray(json.customFilters) || Array.isArray(json.hiddenFilters)) {
        savePromptFilterCaches(
          json.customFilters || getCustomPromptFiltersCache(),
          json.hiddenFilters || getHiddenPromptFiltersCache(),
          false
        );
      }
      saveGlobalCache([json.prompt, ...getGlobalCache().filter((p) => p.id !== json.prompt.id)]);
      return { ok: true, promptCard: json.prompt };
    }
    if ((res.status === 400 || res.status === 403) && json?.error) {
      return { ok: false, error: json.error };
    }
  } catch {
    /* fallback direto para Supabase */
  }

  try {
    const { error } = await supabase.from('profiles').upsert(
      {
        user_email: `${PROMPT_ROW_PREFIX}${payloadCard.id}`,
        name: filterCategory,
        avatar_url: JSON.stringify({ ...payloadCard, deleted: false }),
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: 'user_email' }
    );
    if (error) {
      return { ok: false, error: error.message };
    }
    await createGlobalPromptFilter(filterCategory);
    saveGlobalCache([payloadCard, ...getGlobalCache().filter((p) => p.id !== payloadCard.id)]);
    return { ok: true, promptCard: payloadCard };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Erro ao publicar prompt.' };
  }
}

export async function removeGlobalPrompt(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!isCurrentUserAdmin()) {
    return { ok: false, error: 'Apenas a conta ADM pode remover prompts globais.' };
  }
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, error: 'ID inválido.' };

  const isBasePrompt = BASE_PROMPT_IDS.has(cleanId) || !cleanId.startsWith('global-prompt-');
  const prevGlobal = getGlobalCache();
  const prevHidden = getHiddenBaseCache();

  if (isBasePrompt) {
    saveHiddenBaseCache([...prevHidden, cleanId]);
  } else {
    saveGlobalCache(prevGlobal.filter((p) => p.id !== cleanId));
  }

  try {
    const headers = await buildAdminHeaders();
    const res = await fetch(`/api/prompts?id=${encodeURIComponent(cleanId)}`, {
      method: 'DELETE',
      headers,
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) {
      if (Array.isArray(json.hiddenBaseIds)) {
        saveHiddenBaseCache(json.hiddenBaseIds);
      }
      return { ok: true };
    }
  } catch {
    /* fallback direto Supabase */
  }

  try {
    if (isBasePrompt) {
      const { data: latestRow } = await supabase
        .from('profiles')
        .select('avatar_url')
        .eq('user_email', HIDDEN_BASE_ROW_KEY)
        .maybeSingle();
      let existingIds: string[] = [...prevHidden];
      if (latestRow?.avatar_url) {
        try {
          const parsed = JSON.parse(latestRow.avatar_url);
          if (Array.isArray(parsed?.ids)) existingIds = parsed.ids.map(String);
        } catch {
          /* ignore */
        }
      }
      const nextHidden = Array.from(new Set([...existingIds, cleanId]));
      const { error: updErr } = await supabase.from('profiles').upsert(
        {
          user_email: HIDDEN_BASE_ROW_KEY,
          name: 'hidden_base_prompts',
          avatar_url: JSON.stringify({ ids: nextHidden, updatedAt: Date.now() }),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      );
      if (updErr) {
        saveHiddenBaseCache(prevHidden);
        return { ok: false, error: updErr.message };
      }
      saveHiddenBaseCache(nextHidden);
      return { ok: true };
    }

    const rowKey = `${PROMPT_ROW_PREFIX}${cleanId}`;
    const { error: delErr } = await supabase.from('profiles').delete().eq('user_email', rowKey);
    if (delErr) {
      const { error: updErr } = await supabase.from('profiles').upsert(
        {
          user_email: rowKey,
          name: 'deleted',
          avatar_url: JSON.stringify({ id: cleanId, deleted: true }),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      );
      if (updErr) {
        saveGlobalCache(prevGlobal);
        return { ok: false, error: updErr.message };
      }
    }
    return { ok: true };
  } catch (err) {
    if (isBasePrompt) saveHiddenBaseCache(prevHidden);
    else saveGlobalCache(prevGlobal);
    return { ok: false, error: err instanceof Error ? err.message : 'Erro ao remover prompt.' };
  }
}

export async function restoreHiddenBasePrompts(): Promise<{ ok: boolean; error?: string }> {
  if (!isCurrentUserAdmin()) {
    return { ok: false, error: 'Apenas a conta ADM pode restaurar prompts.' };
  }
  saveHiddenBaseCache([]);
  try {
    const headers = await buildAdminHeaders();
    const res = await fetch('/api/prompts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'restore_base',
        adminEmail: headers['x-orbiex-admin-email'],
        adminSecret: headers['x-orbiex-admin-secret'],
      }),
    });
    if (res.ok) return { ok: true };
  } catch {
    /* fallback Supabase */
  }
  try {
    const { error } = await supabase.from('profiles').upsert(
      {
        user_email: HIDDEN_BASE_ROW_KEY,
        name: 'hidden_base_prompts',
        avatar_url: JSON.stringify({ ids: [], updatedAt: Date.now() }),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_email' }
    );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Erro ao restaurar prompts.' };
  }
}

export function usePrompts() {
  const [prompts, setPrompts] = useState<AdminPromptCard[]>(() => getAllPrompts());
  const [globalPrompts, setGlobalPrompts] = useState<AdminPromptCard[]>(() => getGlobalCache());
  const [hiddenBaseIds, setHiddenBaseIds] = useState<string[]>(() => getHiddenBaseCache());
  const [categories, setCategories] = useState<string[]>(() => getVisiblePromptCategories());
  const [customFilters, setCustomFilters] = useState<string[]>(() => getCustomPromptFiltersCache());
  const [hiddenFilters, setHiddenFilters] = useState<string[]>(() => getHiddenPromptFiltersCache());
  const [loadingGlobal, setLoadingGlobal] = useState<boolean>(false);

  const refresh = useCallback(() => {
    setPrompts(getAllPrompts());
    setGlobalPrompts(getGlobalCache());
    setHiddenBaseIds(getHiddenBaseCache());
    setCategories(getVisiblePromptCategories());
    setCustomFilters(getCustomPromptFiltersCache());
    setHiddenFilters(getHiddenPromptFiltersCache());
  }, []);

  const refreshGlobal = useCallback(async (force = false) => {
    const showLoading = force || !memoryGlobalPrompts;
    if (showLoading) setLoadingGlobal(true);
    try {
      await fetchGlobalPrompts(force);
    } finally {
      if (showLoading) setLoadingGlobal(false);
    }
  }, []);

  useEffect(() => {
    void hydratePromptsCache();
    if (!memoryGlobalPrompts || Date.now() - lastGlobalFetchAt >= GLOBAL_PROMPTS_TTL_MS) {
      void refreshGlobal(false);
    }
    const onFocus = () => {
      if (!memoryGlobalPrompts || Date.now() - lastGlobalFetchAt >= GLOBAL_PROMPTS_TTL_MS) {
        void fetchGlobalPrompts(false);
      }
    };
    window.addEventListener(EVENT_KEY, refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener(EVENT_KEY, refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, refreshGlobal]);

  return {
    prompts,
    globalPrompts,
    hiddenBaseIds,
    categories,
    customFilters,
    hiddenFilters,
    loadingGlobal,
    refresh,
    refreshGlobal,
    publishGlobalPrompt,
    removeGlobalPrompt,
    restoreHiddenBasePrompts,
    uploadGlobalMediaFile,
    createGlobalPromptFilter,
    removeGlobalPromptFilter,
    restoreHiddenPromptFilters,
  };
}
