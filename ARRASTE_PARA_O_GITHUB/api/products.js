/**
 * Orbiex Backend — Catálogo Global de Produtos (visível para todos os usuários)
 * GET    /api/products                -> lista todos os produtos globais publicados pelo ADM
 * POST   /api/products                -> publica novo produto global (apenas ADM)
 * DELETE /api/products?id=prod_...    -> remove um produto global (apenas ADM)
 */
const {
  supabase,
  setCorsHeaders,
  verifyAdminRequest,
  getJsonSettingArray,
  setJsonSettingArray,
} = require('./_supabase-admin.js');

const PRODUCT_ROW_PREFIX = 'orbiex_product::';
const HIDDEN_BASE_ROW_KEY = 'orbiex_catalog::hidden_base_products_v1';
const CUSTOM_PRODUCT_FILTERS_KEY = 'orbiex_catalog::custom_product_filters_v1';
const HIDDEN_PRODUCT_FILTERS_KEY = 'orbiex_catalog::hidden_product_filters_v1';
const DEFAULT_PRODUCT_CATEGORIES = [
  'Plus Size',
  'Fitness',
  'Vestidos',
  'Croppeds',
  'Alfaiataria',
  'Moda Praia',
  'Modeladores',
  'Externo',
];

function normalizeProductFilterName(raw) {
  return String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 48);
}

function isProtectedProductFilter(name) {
  return String(name || '').trim().toLowerCase() === 'todos';
}

async function ensureCustomProductFilterSaved(filterName) {
  const clean = normalizeProductFilterName(filterName);
  if (!clean || isProtectedProductFilter(clean)) {
    const [customFilters, hiddenFilters] = await Promise.all([
      getJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY),
      getJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY),
    ]);
    return { ok: true, customFilters, hiddenFilters };
  }
  const isDefault = DEFAULT_PRODUCT_CATEGORIES.some((c) => c.toLowerCase() === clean.toLowerCase());
  const [curCustom, curHidden] = await Promise.all([
    getJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY),
    getJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY),
  ]);
  let nextCustom = curCustom;
  const nextHidden = curHidden.filter((h) => h.toLowerCase() !== clean.toLowerCase());
  if (!isDefault && !curCustom.some((c) => c.toLowerCase() === clean.toLowerCase())) {
    nextCustom = [...curCustom, clean];
  }
  const ops = [];
  if (nextCustom !== curCustom) {
    ops.push(setJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY, 'custom_product_filters', nextCustom));
  }
  if (nextHidden.length !== curHidden.length) {
    ops.push(setJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY, 'hidden_product_filters', nextHidden));
  }
  if (ops.length > 0) await Promise.all(ops);
  return { ok: true, customFilters: nextCustom, hiddenFilters: nextHidden };
}

async function getHiddenBaseIds() {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('avatar_url')
      .eq('user_email', HIDDEN_BASE_ROW_KEY)
      .maybeSingle();
    if (error || !data?.avatar_url) return [];
    const parsed = JSON.parse(data.avatar_url);
    return Array.isArray(parsed?.ids) ? parsed.ids.map(String) : [];
  } catch {
    return [];
  }
}

async function setHiddenBaseIds(ids) {
  const uniqueIds = Array.from(new Set((ids || []).map(String).filter(Boolean)));
  const { error } = await supabase.from('profiles').upsert(
    {
      user_email: HIDDEN_BASE_ROW_KEY,
      name: 'hidden_base_products',
      avatar_url: JSON.stringify({ ids: uniqueIds, updatedAt: Date.now() }),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_email' }
  );
  if (error) return { ok: false, error: error.message };
  return { ok: true, hiddenBaseIds: uniqueIds };
}

function formatPriceBRL(raw) {
  const str = String(raw || '').trim();
  if (!str) return 'R$ 49,90';
  if (/r\$/i.test(str)) return str;
  const cleaned = str.replace(/[^\d.,]/g, '');
  if (!cleaned) return str;
  const normalized = cleaned.includes(',') ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned;
  const num = parseFloat(normalized);
  if (Number.isNaN(num)) return `R$ ${str}`;
  return `R$ ${num.toFixed(2).replace('.', ',')}`;
}

function computeCommission(priceStr, rateStr) {
  const clean = String(priceStr || '').replace(/[^\d,.-]/g, '').replace(',', '.');
  const price = parseFloat(clean);
  if (Number.isNaN(price) || price <= 0) {
    return { rate: '20%', amount: 'R$ 20,00' };
  }
  let rateNum = 0.2;
  if (rateStr) {
    const parsedRate = parseFloat(String(rateStr).replace(/[^\d.]/g, ''));
    if (!Number.isNaN(parsedRate) && parsedRate > 0) {
      rateNum = parsedRate > 1 ? parsedRate / 100 : parsedRate;
    }
  }
  const amountNum = price * rateNum;
  return {
    rate: `${Math.round(rateNum * 100)}%`,
    amount: `R$ ${amountNum.toFixed(2).replace('.', ',')}`,
  };
}

function normalizeCountry(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'estados unidos' || s === 'eua' || s === 'usa' || s === 'us') return 'Estados Unidos';
  if (s === 'espanha' || s === 'spain' || s === 'es') return 'Espanha';
  if (s === 'reino unido' || s === 'uk' || s === 'gb' || s.includes('inglaterra')) return 'Reino Unido';
  return 'Brasil';
}

function resolveLanguageForCountry(country, rawLang) {
  const clean = String(rawLang || '').trim();
  if (clean) return clean;
  if (country === 'Estados Unidos' || country === 'Reino Unido') return 'Inglês';
  if (country === 'Espanha') return 'Espanhol';
  return 'Português';
}

function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '#';
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s.replace(/^\/+/, '')}`;
}

function parseRow(row) {
  if (!row || !row.avatar_url) return null;
  try {
    const parsed = JSON.parse(row.avatar_url);
    if (!parsed || parsed.deleted) return null;
    if (!parsed.name || !parsed.image) return null;
    return {
      ...parsed,
      isCustom: false,
      isGlobalAdmin: true,
    };
  } catch {
    return null;
  }
}

async function removeGlobalProduct(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return { ok: false, status: 400, error: 'ID do produto não informado.' };

  if (cleanId.startsWith('wp-')) {
    const current = await getHiddenBaseIds();
    const res = await setHiddenBaseIds([...current, cleanId]);
    if (!res.ok) return { ok: false, status: 500, error: res.error };
    return { ok: true, id: cleanId, hiddenBaseIds: res.hiddenBaseIds };
  }

  const rowKey = `${PRODUCT_ROW_PREFIX}${cleanId}`;
  let deleted = false;
  try {
    const { error: delErr } = await supabase.from('profiles').delete().eq('user_email', rowKey);
    if (!delErr) deleted = true;
  } catch {
    deleted = false;
  }

  // Fallback seguro caso a policy de DELETE restrinja anon/RLS: grava marcador deleted=true
  if (!deleted) {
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
      return { ok: false, status: 500, error: updErr.message };
    }
  }

  return { ok: true, id: cleanId };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res, 'GET,OPTIONS,POST,DELETE');
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    if (req.method === 'GET') {
      const [{ data, error }, hiddenBaseIds, savedCustomFilters, hiddenFilters] = await Promise.all([
        supabase
          .from('profiles')
          .select('user_email, name, avatar_url, updated_at')
          .like('user_email', `${PRODUCT_ROW_PREFIX}%`)
          .order('updated_at', { ascending: false })
          .limit(200),
        getHiddenBaseIds(),
        getJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY),
        getJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY),
      ]);

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      const products = (data || [])
        .map(parseRow)
        .filter(Boolean)
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      const defaultLower = new Set(DEFAULT_PRODUCT_CATEGORIES.map((c) => c.toLowerCase()));
      const hiddenSet = new Set(hiddenFilters.map((h) => h.toLowerCase()));
      const customFilters = [...savedCustomFilters];
      const customLower = new Set(customFilters.map((c) => c.toLowerCase()));
      for (const p of products) {
        const cat = normalizeProductFilterName(p.category);
        if (cat && !isProtectedProductFilter(cat) && !defaultLower.has(cat.toLowerCase()) && !customLower.has(cat.toLowerCase()) && !hiddenSet.has(cat.toLowerCase())) {
          customLower.add(cat.toLowerCase());
          customFilters.push(cat);
        }
      }

      return res.status(200).json({
        success: true,
        products,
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
      const result = await removeGlobalProduct(req.query?.id || req.body?.id);
      if (!result.ok) {
        return res.status(result.status || 500).json({ success: false, error: result.error });
      }
      return res.status(200).json({ success: true, id: result.id, hiddenBaseIds: result.hiddenBaseIds });
    }

    if (req.method === 'POST' && req.body?.action === 'restore_base') {
      const targetId = req.body?.id ? String(req.body.id).trim() : '';
      const current = await getHiddenBaseIds();
      const next = targetId ? current.filter((x) => x !== targetId) : [];
      const saved = await setHiddenBaseIds(next);
      if (!saved.ok) return res.status(500).json({ success: false, error: saved.error });
      return res.status(200).json({ success: true, hiddenBaseIds: saved.hiddenBaseIds });
    }

    if (req.method === 'POST' && req.body?.action === 'add_filter') {
      const cleanName = normalizeProductFilterName(req.body?.name);
      if (!cleanName || isProtectedProductFilter(cleanName)) {
        return res.status(400).json({ success: false, error: 'Informe um nome válido para o novo filtro de produtos.' });
      }
      const saved = await ensureCustomProductFilterSaved(cleanName);
      return res.status(200).json({
        success: true,
        name: cleanName,
        customFilters: saved.customFilters,
        hiddenFilters: saved.hiddenFilters,
      });
    }

    if (req.method === 'POST' && req.body?.action === 'remove_filter') {
      const cleanName = normalizeProductFilterName(req.body?.name);
      if (!cleanName || isProtectedProductFilter(cleanName)) {
        return res.status(400).json({ success: false, error: 'O filtro "Todos" não pode ser removido.' });
      }
      const [curCustom, curHidden] = await Promise.all([
        getJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY),
        getJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY),
      ]);
      const nextCustom = curCustom.filter((c) => c.toLowerCase() !== cleanName.toLowerCase());
      const isDefault = DEFAULT_PRODUCT_CATEGORIES.some((c) => c.toLowerCase() === cleanName.toLowerCase());
      const nextHidden = isDefault
        ? Array.from(new Set([...curHidden, DEFAULT_PRODUCT_CATEGORIES.find((c) => c.toLowerCase() === cleanName.toLowerCase()) || cleanName]))
        : curHidden;
      await Promise.all([
        setJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY, 'custom_product_filters', nextCustom),
        setJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY, 'hidden_product_filters', nextHidden),
      ]);
      return res.status(200).json({
        success: true,
        customFilters: nextCustom,
        hiddenFilters: nextHidden,
      });
    }

    if (req.method === 'POST' && req.body?.action === 'restore_filters') {
      await setJsonSettingArray(HIDDEN_PRODUCT_FILTERS_KEY, 'hidden_product_filters', []);
      const customFilters = await getJsonSettingArray(CUSTOM_PRODUCT_FILTERS_KEY);
      return res.status(200).json({ success: true, customFilters, hiddenFilters: [] });
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      const name = String(body.name || '').trim();
      const image = String(body.image || '').trim();
      const country = normalizeCountry(body.country || body.market);
      const isInternational =
        country === 'Estados Unidos' || country === 'Espanha' || country === 'Reino Unido';
      const language = resolveLanguageForCountry(country, body.language);
      const rawPrice = String(body.suggestedPrice ?? body.price ?? '').trim();
      const rawLink = String(body.link || body.url || '').trim();

      if (!name) return res.status(400).json({ success: false, error: 'Informe o nome do produto.' });
      if (!image) return res.status(400).json({ success: false, error: 'Adicione a imagem do produto.' });
      if (!isInternational && !rawPrice) {
        return res.status(400).json({ success: false, error: 'Informe o valor do produto.' });
      }
      if (!rawLink) return res.status(400).json({ success: false, error: 'Informe o link do produto.' });

      const now = Date.now();
      const id = String(body.id || `global-${now}`);
      const suggestedPrice = isInternational ? '' : formatPriceBRL(rawPrice);
      const comm = isInternational
        ? { rate: String(body.commissionRate || '20%').trim() || '20%', amount: '' }
        : computeCommission(suggestedPrice, body.commissionRate || '20%');
      const category = String(body.category || 'Fitness').trim() || 'Fitness';

      const product = {
        id,
        name: name.toUpperCase(),
        category,
        image,
        score: Number(body.score) || 97,
        sales: String(body.sales || (isInternational ? `Catálogo ${country}` : 'Lançamento Oficial Orbiex')),
        suggestedPrice,
        costPrice: isInternational ? '' : 'R$ 19,90',
        margin: '72%',
        commissionRate: comm.rate,
        commissionAmount: comm.amount,
        country,
        language,
        hidePrice: isInternational,
        angle:
          String(body.angle || '').trim() ||
          (isInternational
            ? `Mostre os detalhes de ${name} destacando acabamento e diferenciais para o mercado de ${country} (${language}).`
            : `Mostre os detalhes de ${name} no corpo destacando acabamento e valor de ${suggestedPrice}.`),
        hook:
          String(body.hook || '').trim() ||
          (isInternational
            ? `Esse achado viral para ${country} (${language}) acabou de entrar no catálogo: ${name}.`
            : `Esse achado viral acabou de entrar no catálogo: ${name} por ${suggestedPrice}.`),
        link: normalizeUrl(rawLink),
        isCustom: false,
        isGlobalAdmin: true,
        createdAt: now,
        deleted: false,
      };

      const [{ error }, filterSync] = await Promise.all([
        supabase.from('profiles').upsert(
          {
            user_email: `${PRODUCT_ROW_PREFIX}${id}`,
            name: category,
            avatar_url: JSON.stringify(product),
            updated_at: new Date(now).toISOString(),
          },
          { onConflict: 'user_email' }
        ),
        ensureCustomProductFilterSaved(category),
      ]);

      if (error) {
        return res.status(500).json({ success: false, error: error.message });
      }

      return res.status(200).json({
        success: true,
        product,
        customFilters: filterSync.customFilters,
        hiddenFilters: filterSync.hiddenFilters,
      });
    }

    return res.status(405).json({ success: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('Products API error:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Internal server error' });
  }
};
