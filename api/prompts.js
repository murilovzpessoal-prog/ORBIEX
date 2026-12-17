/**
 * Orbiex Backend — Biblioteca Global de Prompts do ADM (visível para todos os usuários)
 * GET    /api/prompts?action=resolve_video&url=... -> resolve link do Imgur / hospedagem para .mp4 direto
 * GET    /api/prompts                              -> lista todos os prompts globais publicados + IDs base ocultos
 * POST   /api/prompts                              -> publica novo prompt global com vídeo (apenas ADM)
 * DELETE /api/prompts?id=...                       -> remove prompt global ou oculta prompt base (apenas ADM)
 */
const {
  supabase,
  setCorsHeaders,
  verifyAdminRequest,
  normalizeExternalUrl,
  isImgurAlbumOrPageUrl,
  resolveVideoMediaUrl,
  getJsonSettingArray,
  setJsonSettingArray,
  deleteOrTombstoneProfileRow,
} = require('./_supabase-admin.js');

const PROMPT_ROW_PREFIX = 'orbiex_prompt::';
const MEDIA_ROW_PREFIX = 'orbiex_media::';
const HIDDEN_BASE_PROMPTS_KEY = 'orbiex_catalog::hidden_base_prompts_v1';
const CUSTOM_PROMPT_FILTERS_KEY = 'orbiex_catalog::custom_prompt_filters_v1';
const HIDDEN_PROMPT_FILTERS_KEY = 'orbiex_catalog::hidden_prompt_filters_v1';
const DEFAULT_PROMPT_FILTERS = [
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
];
const MAX_DB_FALLBACK_MEDIA_BYTES = 3_600_000;

function parsePromptRow(row) {
  if (!row || !row.avatar_url) return null;
  try {
    const parsed = JSON.parse(row.avatar_url);
    if (!parsed || parsed.deleted) return null;
    if (!parsed.title || !parsed.mediaUrl) return null;
    const isRef = Boolean(parsed.isReference);
    const promptVal = String(parsed.prompt || '').trim();
    if (!promptVal && parsed.mediaType !== 'image' && !isRef) return null;
    return {
      ...parsed,
      prompt: promptVal || String(parsed.description || parsed.title || 'Imagem de referência oficial Orbiex'),
      isReference: isRef,
      mediaType: parsed.mediaType === 'image' ? 'image' : 'video',
      isGlobalAdmin: true,
    };
  } catch {
    return null;
  }
}

function normalizeFilterName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 48);
}

function isProtectedPromptFilter(name) {
  const lower = String(name || '').trim().toLowerCase();
  return lower === 'todos' || lower === 'favoritos';
}

async function ensureCustomPromptFilterSaved(filterName) {
  const clean = normalizeFilterName(filterName);
  if (!clean || isProtectedPromptFilter(clean)) {
    const [customFilters, hiddenFilters] = await Promise.all([
      getJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY),
      getJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY),
    ]);
    return { ok: true, customFilters, hiddenFilters };
  }

  const isDefault = DEFAULT_PROMPT_FILTERS.some((c) => c.toLowerCase() === clean.toLowerCase());
  const [curCustom, curHidden] = await Promise.all([
    getJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY),
    getJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY),
  ]);

  let nextCustom = curCustom;
  let nextHidden = curHidden.filter((h) => h.toLowerCase() !== clean.toLowerCase());

  if (!isDefault && !curCustom.some((c) => c.toLowerCase() === clean.toLowerCase())) {
    nextCustom = [...curCustom, clean];
  }

  const ops = [];
  if (nextCustom !== curCustom) {
    ops.push(setJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY, 'custom_prompt_filters', nextCustom));
  }
  if (nextHidden.length !== curHidden.length) {
    ops.push(setJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY, 'hidden_prompt_filters', nextHidden));
  }
  if (ops.length > 0) await Promise.all(ops);

  return { ok: true, customFilters: nextCustom, hiddenFilters: nextHidden };
}

async function tryUploadToSupabaseStorage(filename, buf, mimeType) {
  try {
    try {
      await supabase.storage.createBucket('orbiex-media', { public: true });
    } catch {
      /* ignore existing/restricted create */
    }
    const { error } = await supabase.storage
      .from('orbiex-media')
      .upload(filename, buf, { contentType: mimeType, upsert: true });
    if (error) return null;
    const { data } = supabase.storage.from('orbiex-media').getPublicUrl(filename);
    return data?.publicUrl || null;
  } catch {
    return null;
  }
}

async function serveStoredMedia(req, res) {
  const mediaId = String(req.query?.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!mediaId) return res.status(400).json({ success: false, error: 'ID de mídia inválido.' });

  const { data: metaRow, error: metaErr } = await supabase
    .from('profiles')
    .select('avatar_url')
    .eq('user_email', `${MEDIA_ROW_PREFIX}${mediaId}`)
    .maybeSingle();

  if (metaErr || !metaRow?.avatar_url) {
    return res.status(404).json({ success: false, error: 'Mídia não encontrada.' });
  }

  let meta;
  try {
    meta = JSON.parse(metaRow.avatar_url);
  } catch {
    return res.status(404).json({ success: false, error: 'Mídia inválida.' });
  }

  if (meta.publicUrl && typeof meta.publicUrl === 'string') {
    res.setHeader('Location', meta.publicUrl);
    return res.status(302).end();
  }

  let fullBuf;
  if (typeof meta.dataBase64 === 'string' && meta.dataBase64) {
    fullBuf = Buffer.from(meta.dataBase64, 'base64');
  } else if (Number(meta.totalChunks) > 0) {
    const n = Number(meta.totalChunks);
    const keys = Array.from({ length: n }, (_, i) => `${MEDIA_ROW_PREFIX}${mediaId}::chunk_${i}`);
    const { data: chunkRows, error: chunkErr } = await supabase
      .from('profiles')
      .select('user_email, avatar_url')
      .in('user_email', keys);
    if (chunkErr || !Array.isArray(chunkRows) || chunkRows.length < n) {
      return res.status(404).json({ success: false, error: 'Partes da mídia incompletas.' });
    }
    const map = new Map(chunkRows.map((r) => [r.user_email, r.avatar_url]));
    const parts = [];
    for (let i = 0; i < n; i++) {
      const b64 = map.get(`${MEDIA_ROW_PREFIX}${mediaId}::chunk_${i}`);
      if (!b64) return res.status(404).json({ success: false, error: 'Chunk ausente.' });
      parts.push(Buffer.from(b64, 'base64'));
    }
    fullBuf = Buffer.concat(parts);
  } else {
    return res.status(404).json({ success: false, error: 'Conteúdo da mídia ausente.' });
  }

  const total = fullBuf.length;
  const mimeType = String(meta.mimeType || 'application/octet-stream');
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

  const range = req.headers?.range ? String(req.headers.range) : '';
  if (range.startsWith('bytes=')) {
    const [rawStart, rawEnd] = range.replace('bytes=', '').split('-');
    const start = Math.max(0, parseInt(rawStart, 10) || 0);
    const end = rawEnd ? Math.min(total - 1, parseInt(rawEnd, 10)) : total - 1;
    if (start >= total || end < start) {
      res.setHeader('Content-Range', `bytes */${total}`);
      return res.status(416).end();
    }
    const slice = fullBuf.subarray(start, end + 1);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(slice.length));
    return res.status(206).send(slice);
  }

  res.setHeader('Content-Length', String(total));
  return res.status(200).send(fullBuf);
}

async function healPromptIfNeeded(promptCard) {
  if (!promptCard || promptCard.mediaType !== 'video') return promptCard;
  const current = String(promptCard.mediaUrl || '').trim();
  const normalized = normalizeExternalUrl(current);

  const needsRemoteResolve =
    isImgurAlbumOrPageUrl(normalized) ||
    /(?:^|\/\/)imgur\.com\//i.test(current) ||
    /\.gifv(\?|$)/i.test(current);

  let nextUrl = normalized;
  if (needsRemoteResolve) {
    try {
      const resolved = await resolveVideoMediaUrl(current);
      if (resolved?.ok && resolved.mediaUrl) {
        nextUrl = resolved.mediaUrl;
      }
    } catch {
      /* mantém normalized como fallback */
    }
  }

  if (nextUrl && nextUrl !== current) {
    const healed = { ...promptCard, mediaUrl: nextUrl };
    // Persiste correção em segundo plano para acelerar carregamentos futuros
    supabase
      .from('profiles')
      .upsert(
        {
          user_email: `${PROMPT_ROW_PREFIX}${healed.id}`,
          name: healed.filterCategory || 'Animações',
          avatar_url: JSON.stringify(healed),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      )
      .then(() => {})
      .catch(() => {});
    return healed;
  }

  return promptCard;
}

async function removeGlobalPrompt(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, status: 400, error: 'ID do prompt não informado.' };

  if (!cleanId.startsWith('global-prompt-')) {
    const current = await getJsonSettingArray(HIDDEN_BASE_PROMPTS_KEY);
    const saved = await setJsonSettingArray(HIDDEN_BASE_PROMPTS_KEY, 'hidden_base_prompts', [...current, cleanId]);
    if (!saved.ok) return { ok: false, status: 500, error: saved.error };
    return { ok: true, id: cleanId, hiddenBaseIds: saved.ids };
  }

  const res = await deleteOrTombstoneProfileRow(`${PROMPT_ROW_PREFIX}${cleanId}`, cleanId);
  if (!res.ok) return { ok: false, status: 500, error: res.error };
  return { ok: true, id: cleanId };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res, 'GET,OPTIONS,POST,DELETE');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    if (req.method === 'GET' && req.query?.action === 'media') {
      return await serveStoredMedia(req, res);
    }

    if (req.method === 'GET' && req.query?.action === 'resolve_video') {
      const rawUrl = String(req.query?.url || '').trim();
      if (!rawUrl) {
        return res.status(400).json({ success: false, error: 'URL não informada.' });
      }
      const resolved = await resolveVideoMediaUrl(rawUrl);
      if (!resolved.ok) {
        return res.status(200).json({
          success: false,
          mediaUrl: resolved.mediaUrl,
          error: resolved.error,
        });
      }
      return res.status(200).json({
        success: true,
        mediaUrl: resolved.mediaUrl,
        resolved: Boolean(resolved.resolved),
      });
    }

    if (req.method === 'GET') {
      const [{ data, error }, hiddenBaseIds, savedCustomFilters, hiddenFilters] = await Promise.all([
        supabase
          .from('profiles')
          .select('user_email, name, avatar_url, updated_at')
          .like('user_email', `${PROMPT_ROW_PREFIX}%`)
          .order('updated_at', { ascending: false })
          .limit(200),
        getJsonSettingArray(HIDDEN_BASE_PROMPTS_KEY),
        getJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY),
        getJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY),
      ]);

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      const rawPrompts = (data || [])
        .map(parsePromptRow)
        .filter(Boolean)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      const prompts = await Promise.all(rawPrompts.map(healPromptIfNeeded));

      const defaultLower = new Set(DEFAULT_PROMPT_FILTERS.map((c) => c.toLowerCase()));
      const hiddenSet = new Set(hiddenFilters.map((h) => h.toLowerCase()));
      const customFilters = [...savedCustomFilters];
      const customLower = new Set(customFilters.map((c) => c.toLowerCase()));
      for (const p of prompts) {
        const fc = normalizeFilterName(p.filterCategory);
        if (fc && !isProtectedPromptFilter(fc) && !defaultLower.has(fc.toLowerCase()) && !customLower.has(fc.toLowerCase()) && !hiddenSet.has(fc.toLowerCase())) {
          customLower.add(fc.toLowerCase());
          customFilters.push(fc);
        }
      }

      return res.status(200).json({
        success: true,
        prompts,
        hiddenBaseIds,
        customFilters,
        hiddenFilters,
      });
    }

    const auth = await verifyAdminRequest(req);
    if (!auth.ok) {
      return res.status(403).json({ success: false, error: auth.error });
    }

    if (req.method === 'DELETE' || req.body?.action === 'delete') {
      const result = await removeGlobalPrompt(req.query?.id || req.body?.id);
      if (!result.ok) {
        return res.status(result.status || 500).json({ success: false, error: result.error });
      }
      return res.status(200).json({ success: true, id: result.id, hiddenBaseIds: result.hiddenBaseIds });
    }

    if (req.method === 'POST' && req.body?.action === 'restore_base') {
      const targetId = req.body?.id ? String(req.body.id).trim() : '';
      const current = await getJsonSettingArray(HIDDEN_BASE_PROMPTS_KEY);
      const next = targetId ? current.filter((x) => x !== targetId) : [];
      const saved = await setJsonSettingArray(HIDDEN_BASE_PROMPTS_KEY, 'hidden_base_prompts', next);
      if (!saved.ok) return res.status(500).json({ success: false, error: saved.error });
      return res.status(200).json({ success: true, hiddenBaseIds: saved.ids });
    }

    if (req.method === 'POST' && req.body?.action === 'add_filter') {
      const cleanName = normalizeFilterName(req.body?.name);
      if (!cleanName || isProtectedPromptFilter(cleanName)) {
        return res.status(400).json({ success: false, error: 'Informe um nome válido para o novo filtro.' });
      }
      const saved = await ensureCustomPromptFilterSaved(cleanName);
      return res.status(200).json({
        success: true,
        name: cleanName,
        customFilters: saved.customFilters,
        hiddenFilters: saved.hiddenFilters,
      });
    }

    if (req.method === 'POST' && req.body?.action === 'remove_filter') {
      const cleanName = normalizeFilterName(req.body?.name);
      if (!cleanName || isProtectedPromptFilter(cleanName)) {
        return res.status(400).json({ success: false, error: 'Este filtro padrão não pode ser removido.' });
      }
      const [curCustom, curHidden] = await Promise.all([
        getJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY),
        getJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY),
      ]);
      const nextCustom = curCustom.filter((c) => c.toLowerCase() !== cleanName.toLowerCase());
      const isDefault = DEFAULT_PROMPT_FILTERS.some((c) => c.toLowerCase() === cleanName.toLowerCase());
      const nextHidden = isDefault
        ? Array.from(new Set([...curHidden, DEFAULT_PROMPT_FILTERS.find((c) => c.toLowerCase() === cleanName.toLowerCase()) || cleanName]))
        : curHidden;
      await Promise.all([
        setJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY, 'custom_prompt_filters', nextCustom),
        setJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY, 'hidden_prompt_filters', nextHidden),
      ]);
      return res.status(200).json({
        success: true,
        customFilters: nextCustom,
        hiddenFilters: nextHidden,
      });
    }

    if (req.method === 'POST' && req.body?.action === 'restore_filters') {
      await setJsonSettingArray(HIDDEN_PROMPT_FILTERS_KEY, 'hidden_prompt_filters', []);
      const customFilters = await getJsonSettingArray(CUSTOM_PROMPT_FILTERS_KEY);
      return res.status(200).json({ success: true, customFilters, hiddenFilters: [] });
    }

    if (req.method === 'POST' && req.body?.action === 'upload_media') {
      const rawDataUrl = String(req.body?.dataUrl || '').trim();
      const match = rawDataUrl.match(/^data:((?:image|video)\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
      if (!match) {
        return res.status(400).json({ success: false, error: 'Arquivo inválido. Envie imagem ou vídeo MP4/WebM.' });
      }
      const mimeType = match[1].toLowerCase();
      const rawB64 = match[2];
      const buf = Buffer.from(rawB64, 'base64');
      if (!buf.length) {
        return res.status(400).json({ success: false, error: 'Arquivo vazio.' });
      }
      const mediaId = `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/g, '') || (mimeType.startsWith('image/') ? 'jpg' : 'mp4');
      const publicUrl = await tryUploadToSupabaseStorage(`${mediaId}.${ext}`, buf, mimeType);
      if (publicUrl) {
        return res.status(200).json({ success: true, mediaId, mediaUrl: publicUrl, storage: 'supabase' });
      }
      if (buf.length > MAX_DB_FALLBACK_MEDIA_BYTES) {
        return res.status(400).json({
          success: false,
          error: 'Vídeo acima de 3,5 MB no envio direto. Envie um clipe menor ou cole o link do vídeo (Imgur/Dropbox/Drive).',
        });
      }
      const { error: upErr } = await supabase.from('profiles').upsert(
        {
          user_email: `${MEDIA_ROW_PREFIX}${mediaId}`,
          name: mimeType,
          avatar_url: JSON.stringify({ mimeType, totalBytes: buf.length, dataBase64: rawB64 }),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      );
      if (upErr) return res.status(500).json({ success: false, error: upErr.message });
      return res.status(200).json({
        success: true,
        mediaId,
        mediaUrl: `/api/prompts?action=media&id=${encodeURIComponent(mediaId)}`,
        storage: 'db',
      });
    }

    if (req.method === 'POST' && req.body?.action === 'upload_media_chunk') {
      const mediaId = String(req.body?.mediaId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const chunkIndex = Number(req.body?.chunkIndex);
      const totalChunks = Number(req.body?.totalChunks);
      const mimeType = String(req.body?.mimeType || 'video/mp4').toLowerCase();
      const chunkData = String(req.body?.chunkData || '').trim();
      if (
        !mediaId ||
        mediaId.length < 4 ||
        !Number.isInteger(chunkIndex) ||
        chunkIndex < 0 ||
        !Number.isInteger(totalChunks) ||
        totalChunks < 1 ||
        totalChunks > 8 ||
        chunkIndex >= totalChunks ||
        !chunkData ||
        (!mimeType.startsWith('video/') && !mimeType.startsWith('image/'))
      ) {
        return res.status(400).json({ success: false, error: 'Dados de upload inválidos.' });
      }

      const chunkKey = `${MEDIA_ROW_PREFIX}${mediaId}::chunk_${chunkIndex}`;
      const { error: chunkSaveErr } = await supabase.from('profiles').upsert(
        {
          user_email: chunkKey,
          name: `chunk_${chunkIndex}`,
          avatar_url: chunkData,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      );
      if (chunkSaveErr) return res.status(500).json({ success: false, error: chunkSaveErr.message });

      if (chunkIndex < totalChunks - 1) {
        return res.status(200).json({ success: true, partial: true, chunkIndex });
      }

      const keys = Array.from({ length: totalChunks }, (_, i) => `${MEDIA_ROW_PREFIX}${mediaId}::chunk_${i}`);
      const { data: rows, error: loadErr } = await supabase
        .from('profiles')
        .select('user_email, avatar_url')
        .in('user_email', keys);
      if (loadErr || !Array.isArray(rows) || rows.length < totalChunks) {
        return res.status(500).json({ success: false, error: 'Falha ao montar arquivo enviado.' });
      }
      const rowMap = new Map(rows.map((r) => [r.user_email, r.avatar_url]));
      const chunkBuffers = keys.map((k) => Buffer.from(rowMap.get(k) || '', 'base64'));
      const fullBuf = Buffer.concat(chunkBuffers);
      const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/g, '') || 'mp4';
      const publicUrl = await tryUploadToSupabaseStorage(`${mediaId}.${ext}`, fullBuf, mimeType);
      if (publicUrl) {
        await supabase.from('profiles').delete().in('user_email', keys);
        await supabase.from('profiles').upsert(
          {
            user_email: `${MEDIA_ROW_PREFIX}${mediaId}`,
            name: mimeType,
            avatar_url: JSON.stringify({ mimeType, totalBytes: fullBuf.length, publicUrl }),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'user_email' }
        );
        return res.status(200).json({ success: true, mediaId, mediaUrl: publicUrl, storage: 'supabase' });
      }

      if (fullBuf.length > MAX_DB_FALLBACK_MEDIA_BYTES) {
        await supabase.from('profiles').delete().in('user_email', keys);
        return res.status(400).json({
          success: false,
          error: 'Vídeo acima de 3,5 MB. Use um clipe menor ou cole o link do vídeo (Imgur/Dropbox/Drive).',
        });
      }

      const { error: metaSaveErr } = await supabase.from('profiles').upsert(
        {
          user_email: `${MEDIA_ROW_PREFIX}${mediaId}`,
          name: mimeType,
          avatar_url: JSON.stringify({ mimeType, totalChunks, totalBytes: fullBuf.length }),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_email' }
      );
      if (metaSaveErr) return res.status(500).json({ success: false, error: metaSaveErr.message });

      return res.status(200).json({
        success: true,
        mediaId,
        mediaUrl: `/api/prompts?action=media&id=${encodeURIComponent(mediaId)}`,
        storage: 'db',
      });
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      const title = String(body.title || body.name || '').trim();
      const rawMediaUrl = String(body.mediaUrl || body.videoUrl || body.imageUrl || '').trim();
      const isReference = Boolean(body.isReference);
      const mediaType = body.mediaType === 'image' ? 'image' : 'video';
      const rawPromptText = String(body.prompt || '').trim();
      const description = String(body.description || '').trim();
      const promptText =
        rawPromptText ||
        (mediaType === 'image' || isReference
          ? description || title || 'Imagem de referência oficial Orbiex'
          : '');
      const filterCategory =
        normalizeFilterName(body.filterCategory || body.category || (isReference ? 'Imagens' : 'Animações')) ||
        (isReference ? 'Imagens' : 'Animações');

      if (!rawMediaUrl) {
        return res.status(400).json({
          success: false,
          error: mediaType === 'image' ? 'Envie ou cole a URL da imagem de referência.' : 'Envie o vídeo ou cole a URL do vídeo.',
        });
      }
      if (!title) return res.status(400).json({ success: false, error: 'Informe o nome do item.' });
      if (!promptText) return res.status(400).json({ success: false, error: 'Cole o texto do prompt.' });

      let mediaUrl = rawMediaUrl.startsWith('/api/prompts?') || rawMediaUrl.startsWith('data:')
        ? rawMediaUrl
        : normalizeExternalUrl(rawMediaUrl);
      if (
        mediaType === 'video' &&
        !mediaUrl.startsWith('/api/prompts?') &&
        !mediaUrl.startsWith('data:video/')
      ) {
        const resolved = await resolveVideoMediaUrl(rawMediaUrl);
        if (!resolved.ok) {
          return res.status(400).json({ success: false, error: resolved.error });
        }
        mediaUrl = resolved.mediaUrl;
      }

      const now = Date.now();
      const id = String(body.id || `global-prompt-${now}`);

      const promptCard = {
        id,
        originalId: id,
        cardNum: Number(body.cardNum) || 9000,
        title: title.toUpperCase(),
        filterCategory,
        mediaType,
        mediaUrl,
        description,
        prompt: promptText,
        isReference,
        isGlobalAdmin: true,
        createdAt: now,
        deleted: false,
      };

      const [{ error }, filterSync] = await Promise.all([
        supabase.from('profiles').upsert(
          {
            user_email: `${PROMPT_ROW_PREFIX}${id}`,
            name: filterCategory,
            avatar_url: JSON.stringify(promptCard),
            updated_at: new Date(now).toISOString(),
          },
          { onConflict: 'user_email' }
        ),
        ensureCustomPromptFilterSaved(filterCategory),
      ]);

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      return res.status(200).json({
        success: true,
        prompt: promptCard,
        customFilters: filterSync.customFilters,
        hiddenFilters: filterSync.hiddenFilters,
      });
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('Prompts API error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Internal server error' });
  }
};
