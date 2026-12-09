import { getAllProducts, fetchGlobalProducts } from './productsStore';
import { PROMPT_CARDS } from './promptCards';
import { saveDataUrlToVault } from './localMediaVault';

function norm(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dataUrlToBlobFast(dataUrl: string): { blob: Blob; mime: string; cleanDataUrl: string } | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    const header = dataUrl.slice(5, commaIdx);
    const semiIdx = header.indexOf(';');
    const mime = (semiIdx >= 0 ? header.slice(0, semiIdx) : header) || 'image/jpeg';
    const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return {
      blob: new Blob([bytes], { type: mime }),
      mime,
      cleanDataUrl: dataUrl,
    };
  } catch {
    return null;
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    } catch {
      resolve('');
    }
  });
}

async function triggerDownload(url: string, filename: string): Promise<void> {
  const isData = url.startsWith('data:');
  const resolvedUrl = isData || url.startsWith('http') ? url : url.startsWith('/') ? url : `/${url}`;
  try {
    let blob: Blob;
    let dataUrlForVault = '';
    if (isData) {
      const parsed = dataUrlToBlobFast(resolvedUrl);
      if (parsed) {
        blob = parsed.blob;
        dataUrlForVault = parsed.cleanDataUrl;
      } else {
        const res = await fetch(resolvedUrl);
        blob = await res.blob();
      }
    } else {
      const res = await fetch(resolvedUrl);
      blob = await res.blob();
    }
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    // Sincroniza em segundo plano no cofre local (sem atrasar o download!)
    void (async () => {
      const vaultUrl = dataUrlForVault || (await blobToDataUrl(blob));
      if (vaultUrl) {
        await saveDataUrlToVault(filename, blob.type || 'image/jpeg', vaultUrl, 'download');
      }
    })();
  } catch {
    window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
  }
}

export async function downloadOrOpenWorkflowImages(opts: {
  productQuery?: string;
  influencerOrSceneQuery?: string;
  includeBothPair?: boolean;
}): Promise<{ ok: boolean; summary: string }> {
  const downloaded: string[] = [];
  let pQuery = norm(opts.productQuery || '');
  let iQuery = norm(opts.influencerOrSceneQuery || '');
  const wantPair = Boolean(opts.includeBothPair);

  // Detecta filtro ativo visível na Biblioteca de Prompts (ex.: Mirror No Face)
  const activePromptFilter =
    typeof document !== 'undefined' && typeof document.querySelector === 'function'
      ? document.querySelector('[data-prompt-filter][aria-pressed="true"]')?.getAttribute('data-prompt-filter') || ''
      : '';

  // Se o agente colocou "imagem referencia 2" em productQuery por engano, redireciona para referência!
  const pLooksLikeReference =
    /\b(referencia|mirror|no face|influenciador|ambiente)\b/.test(pQuery) ||
    (!iQuery && Boolean(activePromptFilter) && /^\s*(imagem\s*)?\d+\s*$/.test(pQuery));
  if (pLooksLikeReference && !iQuery) {
    iQuery = pQuery;
    pQuery = '';
  } else if (!pQuery && !iQuery && activePromptFilter === 'Mirror No Face' && !wantPair) {
    iQuery = 'imagem referencia 1';
  }

  const wantProduct = Boolean(pQuery) || wantPair || !iQuery;
  const wantRef = Boolean(iQuery) || wantPair;

  // Dispara refresh silencioso se ainda estiver frio sem travar o download imediato
  let products = getAllProducts();
  if (!products.length && wantProduct) {
    await fetchGlobalProducts(false).catch(() => {});
    products = getAllProducts();
  }

  // 1. Foto do Produto Campeão
  if (wantProduct) {
    let bestProd = products[0];
    if (pQuery) {
      const tokens = pQuery.split(' ').filter((t) => t.length > 2);
      let bestHits = -1;
      for (const p of products) {
        const pn = norm(`${p.name} ${p.category}`);
        const hits = tokens.filter((t) => pn.includes(t)).length + (pn.includes(pQuery) ? 4 : 0);
        if (hits > bestHits) {
          bestHits = hits;
          bestProd = p;
        }
      }
    }
    if (bestProd?.image) {
      const slug = norm(bestProd.name).replace(/\s+/g, '-').slice(0, 36) || 'produto';
      const ext = /^data:image\/png|\.png(\?|$)/i.test(bestProd.image) ? 'png' : 'jpg';
      await triggerDownload(bestProd.image, `1-produto-${slug}.${ext}`);
      downloaded.push(`Produto "${bestProd.name}"`);
    }
  }

  // 2. Imagem de Influenciadora / Referência / Ambiente da Biblioteca
  if (wantRef) {
    const refImages = PROMPT_CARDS.filter((c) => c.mediaType === 'image');
    const activeCatMatches = activePromptFilter ? refImages.filter((c) => c.filterCategory === activePromptFilter) : [];
    const influencers = refImages.filter((c) => c.filterCategory === 'Influenciadoras');
    let chosen = activeCatMatches[0] || influencers[0] || refImages[0];

    if (iQuery) {
      const tokens = iQuery.split(' ').filter((t) => t.length > 2 || /^\d+$/.test(t));
      const queryNums = iQuery.match(/\b\d+\b/g) || [];
      const activeNorm = norm(activePromptFilter);
      let bestHits = -1;
      for (const c of refImages) {
        const titleNorm = norm(c.title);
        const catNorm = norm(c.filterCategory);
        const cn = norm(`${c.title} ${c.description} ${c.filterCategory}`);
        let hits = tokens.filter((t) => cn.includes(t)).length + (titleNorm.includes(iQuery) ? 20 : cn.includes(iQuery) ? 8 : 0);
        if (activeNorm && catNorm === activeNorm) hits += 40;
        if (/\b(mirror|no face)\b/.test(iQuery) && catNorm.includes('mirror')) hits += 25;
        if (queryNums.length === 0 && catNorm === 'mirror no face') {
          /* mantem neutro se nao pediu numero nem mirror */
        } else {
          for (const num of queryNums) {
            if (new RegExp(`\\b${num}\\b`).test(titleNorm)) hits += 70;
          }
        }
        if (hits > bestHits) {
          bestHits = hits;
          chosen = c;
        }
      }
    }

    if (chosen?.mediaUrl) {
      if (downloaded.length > 0) {
        await new Promise((r) => window.setTimeout(r, 35));
      }
      const slug = norm(chosen.title).replace(/\s+/g, '-').slice(0, 36) || 'referencia';
      await triggerDownload(chosen.mediaUrl, `2-referencia-${slug}.jpg`);
      downloaded.push(`Referência "${chosen.title}"`);
    }
  }

  if (!downloaded.length) {
    return { ok: false, summary: 'Nenhuma imagem encontrada para baixar.' };
  }

  return {
    ok: true,
    summary: `Baixei ${downloaded.join(' e ')} direto para a pasta Downloads — prontas para subir no Google Flow!`,
  };
}
