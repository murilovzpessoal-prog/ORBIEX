import { getAllProducts, fetchGlobalProducts, type WinningProduct } from './productsStore';
import {
  getAllPrompts,
  fetchGlobalPrompts,
  PROMPT_CATEGORIES,
  type AdminPromptCard,
} from './promptsStore';
import {
  copilotAttachImage,
  copilotInspectFlow,
  copilotOpenTab,
  copilotSmartAction,
} from './copilotBridge';
import { copyText, setAgentClipboard } from './clipboard';
import {
  copyLocalImageToClipboard,
  saveDataUrlToVault,
  type LocalImageRecord,
} from './localMediaVault';

const GOOGLE_FLOW_URL = 'https://labs.google/fx/pt/tools/flow';

export interface VideoWorkflowState {
  active: boolean;
  product: WinningProduct | null;
  format: string | null;
  selectedPrompts: AdminPromptCard[];
  flowUrl?: string;
  imageAttachedInFlow: boolean;
  imageDownloadedBackup: boolean;
  startedAt: number;
}

let activeWorkflow: VideoWorkflowState = {
  active: false,
  product: null,
  format: null,
  selectedPrompts: [],
  imageAttachedInFlow: false,
  imageDownloadedBackup: false,
  startedAt: 0,
};

export function getActiveVideoWorkflow(): VideoWorkflowState {
  return activeWorkflow;
}

export function setActiveVideoWorkflow(patch: Partial<VideoWorkflowState>): VideoWorkflowState {
  activeWorkflow = { ...activeWorkflow, ...patch };
  return activeWorkflow;
}

export function resetActiveVideoWorkflow(): void {
  activeWorkflow = {
    active: false,
    product: null,
    format: null,
    selectedPrompts: [],
    imageAttachedInFlow: false,
    imageDownloadedBackup: false,
    startedAt: 0,
  };
}

export function normalizeWorkflowText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function withQuickTimeout<T>(promise: Promise<T>, fallback: T, ms = 1500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function buildSafeProductFilename(name: string): string {
  const slug = normalizeWorkflowText(name).replace(/\s+/g, '-').slice(0, 40) || 'produto-orbiex';
  return `${slug}.jpg`;
}

export async function triggerSilentImageDownload(url: string, filename: string): Promise<boolean> {
  if (typeof window === 'undefined' || !url) return false;
  const resolvedUrl = url.startsWith('http') || url.startsWith('data:') ? url : url.startsWith('/') ? url : `/${url}`;
  try {
    const res = await fetch(resolvedUrl);
    if (!res.ok) return false;
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
    return true;
  } catch {
    return false;
  }
}

async function prepareProductMediaRecord(url: string, filename: string): Promise<LocalImageRecord | null> {
  if (!url) return null;
  const resolvedUrl = url.startsWith('http') || url.startsWith('data:') ? url : url.startsWith('/') ? url : `/${url}`;
  try {
    let dataUrl = resolvedUrl.startsWith('data:') ? resolvedUrl : '';
    let mime = 'image/jpeg';
    if (!dataUrl) {
      const res = await fetch(resolvedUrl);
      if (!res.ok) return null;
      const blob = await res.blob();
      mime = blob.type || 'image/jpeg';
      dataUrl = await new Promise<string>((resolve) => {
        try {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
          reader.onerror = () => resolve('');
          reader.readAsDataURL(blob);
        } catch {
          resolve('');
        }
      });
    } else {
      const m = /^data:([^;]+);/i.exec(dataUrl);
      if (m?.[1]) mime = m[1];
    }
    if (!dataUrl) return null;
    const rec = await saveDataUrlToVault(filename, mime, dataUrl, 'download');
    void copyLocalImageToClipboard(rec).catch(() => false);
    return rec;
  } catch {
    return null;
  }
}

const GENERIC_PREF_RE = /^(auto|default|recente|mais recente|newest|latest|primeiro|first|melhor|best|top|campeao)$/i;
const BEST_PREF_RE = /^(melhor|best|top|campeao)$/i;

/**
 * Seleciona automaticamente o produto mais recente (subido pelo ADM / custom) ou o melhor ranqueado,
 * ou busca por nome caso o usuário tenha citado um item específico.
 */
export async function selectWorkflowProduct(
  preference?: string,
  opts?: { syncCatalog?: boolean }
): Promise<{ product: WinningProduct | null; reason: 'query' | 'newest' | 'best_score'; alternatives: string[] }> {
  if (opts?.syncCatalog !== false) {
    await withQuickTimeout(fetchGlobalProducts(false), [], 1500);
  }

  const all = getAllProducts();
  if (!all.length) {
    return { product: null, reason: 'best_score', alternatives: [] };
  }

  const rawPref = String(preference || '').trim();
  const normPref = normalizeWorkflowText(rawPref);

  if (normPref && !GENERIC_PREF_RE.test(normPref)) {
    const tokens = normPref.split(' ').filter((t) => t.length >= 2);
    let bestMatch: WinningProduct | null = null;
    let bestScore = 0;

    for (const p of all) {
      const hay = normalizeWorkflowText(`${p.name} ${p.category} ${p.angle || ''} ${p.hook || ''}`);
      let sc = 0;
      if (hay.includes(normPref)) sc += 20;
      for (const t of tokens) {
        if (hay.includes(t)) sc += 5;
      }
      if (sc > bestScore) {
        bestScore = sc;
        bestMatch = p;
      }
    }

    if (bestMatch && bestScore > 0) {
      return {
        product: bestMatch,
        reason: 'query',
        alternatives: all.filter((p) => p.id !== bestMatch!.id).slice(0, 4).map((p) => p.name),
      };
    }
  }

  if (BEST_PREF_RE.test(normPref)) {
    const byScore = [...all].sort((a, b) => (b.score || 0) - (a.score || 0) || (b.createdAt || 0) - (a.createdAt || 0));
    const chosen = byScore[0];
    return {
      product: chosen,
      reason: 'best_score',
      alternatives: byScore.slice(1, 5).map((p) => p.name),
    };
  }

  // Padrão inteligente: prioriza o produto mais recente cadastrado (ADM global/custom) ou o campeão nº 1 de score
  const hasRecentAdminOrCustom = all.some((p) => Boolean(p.createdAt || p.isGlobalAdmin || p.isCustom));
  if (hasRecentAdminOrCustom) {
    const chosen = all[0];
    return {
      product: chosen,
      reason: 'newest',
      alternatives: all.slice(1, 5).map((p) => p.name),
    };
  }

  const byScore = [...all].sort((a, b) => (b.score || 0) - (a.score || 0));
  return {
    product: byScore[0],
    reason: 'best_score',
    alternatives: byScore.slice(1, 5).map((p) => p.name),
  };
}

const FORMAT_ALIASES: Array<[RegExp, string]> = [
  [/\bpov\b|ponto de vista/i, 'POV'],
  [/\banima|transic|efeito/i, 'Animações'],
  [/\btroca|mudanc|look|roupa/i, 'Trocas'],
  [/\bcabide|hanger/i, 'Cabide'],
  [/\bboomerang|loop/i, 'Boomerang'],
  [/\bmirror\b|espelho/i, 'Mirror No Face'],
  [/\bno face\b|sem rosto/i, 'No Face'],
  [/\bplus\s*size\b/i, 'Plus Size'],
  [/\bone\s*prompt\b|prompt unico/i, 'One Prompt'],
  [/\bambient|cenario|quarto|fundo/i, 'Ambientes'],
  [/\binfluenciador|modelo|pessoa/i, 'Influenciadoras'],
  [/\bimagem|imagens|foto/i, 'Imagens'],
  [/\byoutube/i, 'YouTube Create'],
];

export function resolveCanonicalPromptFormat(raw?: string): string | null {
  const n = normalizeWorkflowText(raw || '');
  if (!n) return null;

  for (const cat of PROMPT_CATEGORIES) {
    if (normalizeWorkflowText(cat) === n) return cat;
  }
  for (const [rx, cat] of FORMAT_ALIASES) {
    if (rx.test(n)) return cat;
  }
  for (const cat of PROMPT_CATEGORIES) {
    if (normalizeWorkflowText(cat).includes(n) || n.includes(normalizeWorkflowText(cat))) {
      return cat;
    }
  }
  return null;
}

const WORD_NUMBERS: Record<string, number> = {
  um: 1,
  uma: 1,
  primeiro: 1,
  primeira: 1,
  dois: 2,
  duas: 2,
  segundo: 2,
  segunda: 2,
  tres: 3,
  terceiro: 3,
  terceira: 3,
  quatro: 4,
  quarto: 4,
  quarta: 4,
  cinco: 5,
  quinto: 5,
  quinta: 5,
  seis: 6,
  sexto: 6,
  setimo: 7,
  sete: 7,
  oito: 8,
  oitavo: 8,
  nove: 9,
  nono: 9,
  dez: 10,
  decimo: 10,
};

interface ParsedPromptRef {
  raw: string;
  index?: number;
  query?: string;
}

function parsePromptRefTokens(input?: string | string[]): ParsedPromptRef[] {
  const pieces = Array.isArray(input)
    ? input.flatMap((x) => String(x || '').split(/[,;+&]|\be\b/i))
    : String(input || '').split(/[,;+&]|\be\b/i);

  const out: ParsedPromptRef[] = [];
  for (const piece of pieces) {
    const clean = piece.trim();
    if (!clean) continue;
    const normPiece = normalizeWorkflowText(clean);
    if (!normPiece) continue;

    // Extrai números explícitos (ex: "prompt 1", "#2", "número 3", "1")
    const numMatch = normPiece.match(/\b(\d{1,3})\b/);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10);
      if (idx >= 1) {
        out.push({ raw: clean, index: idx });
        continue;
      }
    }

    const stripped = normPiece
      .replace(/^(o|a|os|as|prompt|prompts|numero|card|formato)\s+/g, '')
      .trim();
    if (WORD_NUMBERS[stripped]) {
      out.push({ raw: clean, index: WORD_NUMBERS[stripped] });
      continue;
    }
    const wordHit = normPiece.split(' ').find((w) => WORD_NUMBERS[w]);
    if (wordHit && /^(prompt|numero|o|a|usar|usa|pega|manda|\s)+$/i.test(normPiece.replace(wordHit, ''))) {
      out.push({ raw: clean, index: WORD_NUMBERS[wordHit] });
      continue;
    }

    out.push({ raw: clean, query: normPiece });
  }

  return out;
}

/**
 * Resolve 1 ou mais prompts oficiais da Biblioteca filtrando primeiro pelo formato (ex.: POV, Animações, Trocas)
 * e caindo de forma inteligente para o catálogo completo quando necessário.
 */
export async function resolveLibraryPrompts(opts: {
  format?: string;
  promptRefs?: string | string[];
  syncCatalog?: boolean;
}): Promise<{
  canonicalFormat: string | null;
  prompts: AdminPromptCard[];
  availableCategories: string[];
}> {
  if (opts.syncCatalog !== false) {
    await withQuickTimeout(fetchGlobalPrompts(false), [], 1400);
  }

  const all = getAllPrompts();
  const canonicalFormat = resolveCanonicalPromptFormat(opts.format);

  const categoryAll = canonicalFormat
    ? all.filter((c) => normalizeWorkflowText(c.filterCategory) === normalizeWorkflowText(canonicalFormat))
    : [];
  const categoryPrimary = categoryAll.filter((c) => !c.isReference && c.prompt?.trim());
  const activePool =
    categoryPrimary.length > 0
      ? categoryPrimary
      : categoryAll.length > 0
      ? categoryAll
      : all.filter((c) => !c.isReference && c.prompt?.trim());

  const refs = parsePromptRefTokens(opts.promptRefs);
  const resolved: AdminPromptCard[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (card?: AdminPromptCard | null) => {
    if (card && card.prompt?.trim() && !seenIds.has(card.id)) {
      seenIds.add(card.id);
      resolved.push(card);
    }
  };

  if (refs.length === 0) {
    pushUnique(activePool[0] || all[0]);
  } else {
    for (const ref of refs) {
      if (typeof ref.index === 'number') {
        const n = ref.index;
        // 1º tenta índice dentro do formato escolhido (ex.: POV #1 -> 1º card da aba POV)
        if (canonicalFormat && activePool[n - 1]) {
          pushUnique(activePool[n - 1]);
          continue;
        }
        // 2º tenta cardNum exato ou índice global na biblioteca
        const byCardNum = all.find((c) => c.cardNum === n);
        pushUnique(byCardNum || activePool[n - 1] || all[n - 1] || activePool[0]);
        continue;
      }

      if (ref.query) {
        const qTokens = ref.query.split(' ').filter((t) => t.length >= 2);
        const searchList = activePool.length > 0 ? [...activePool, ...all] : all;
        let bestCard: AdminPromptCard | null = null;
        let bestScore = 0;

        for (const c of searchList) {
          const hay = normalizeWorkflowText(`${c.title} ${c.description} ${c.filterCategory}`);
          let sc = 0;
          if (canonicalFormat && normalizeWorkflowText(c.filterCategory) === normalizeWorkflowText(canonicalFormat)) {
            sc += 4;
          }
          if (hay.includes(ref.query)) sc += 25;
          for (const tok of qTokens) {
            if (hay.includes(tok)) sc += 6;
          }
          if (sc > bestScore) {
            bestScore = sc;
            bestCard = c;
          }
        }
        pushUnique(bestCard || activePool[0]);
      }
    }
  }

  return {
    canonicalFormat,
    prompts: resolved,
    availableCategories: [...PROMPT_CATEGORIES],
  };
}

/**
 * Mantém o prompt oficial validado íntegro e reforça regra anti-inglês caso haja fala.
 */
export function preparePromptForFlow(card: AdminPromptCard, _product?: WinningProduct | null): string {
  const base = String(card.prompt || card.description || '').trim();
  if (!base) return '';
  if (/no talking|no speech|sem fala/i.test(base) || /portugu|pt-br/i.test(base)) {
    return base;
  }
  return `${base}\n\n[LANGUAGE RULE: If any spoken voice or dialogue appears, speak strictly in natural Brazilian Portuguese (pt-BR). NO English speech.]`;
}

function hasExplicitVideoAutopilotTrigger(text?: string): boolean {
  const n = normalizeWorkflowText(text || '');
  if (!n) return false;
  return (
    /\b(gerar|gera|gerando|fazer|faz|fazendo|cria|criar|produzir|iniciar)\b.*\b(video|videos|criativo|anuncio)\b/.test(n) ||
    /\b(video|videos)\b.*\b(produto|produtos|flow|tiktok)\b/.test(n) ||
    /\b(pega|pegar|joga|jogar|manda|mandar|coloca|colocar|poe|por|envia|enviar|anexa|anexar|bota|botar)\b.*\b(produto|produtos|melhor produto|mais recente|primeiro produto|catalogo)\b/.test(n)
  );
}

/**
 * Proteção estrita: só libera o comando automático completo (pegar 1º produto + abrir Flow + Novo projeto + imagem)
 * quando existir de fato o gatilho "gerar vídeo" (nunca em "abre o Google Flow", "clica em novo projeto" ou fala vazia).
 */
export function shouldAllowAutopilotStartVideo(utteranceText?: string, confirmTriggerPhrase?: string): boolean {
  const spoken = normalizeWorkflowText(utteranceText || '');
  if (spoken) {
    return hasExplicitVideoAutopilotTrigger(spoken);
  }
  const argPhrase = normalizeWorkflowText(confirmTriggerPhrase || '');
  return hasExplicitVideoAutopilotTrigger(argPhrase);
}

/**
 * Proteção estrita: se o usuário pediu apenas para ABRIR/VOLTAR ao Google Flow (sem pedir
 * "gerar vídeo" nem pedir produto), NUNCA deve catar produto nem iniciar fluxo automático.
 */
export function shouldInterceptStartVideoAsOpenOnly(utteranceText?: string, confirmTriggerPhrase?: string): boolean {
  const n = normalizeWorkflowText(utteranceText || '');
  if (!n) {
    return !hasExplicitVideoAutopilotTrigger(confirmTriggerPhrase);
  }

  if (hasExplicitVideoAutopilotTrigger(n)) return false;

  const wantsOpenOrFocusFlow =
    /\b(abre|abrir|abra|vai|va|ir|entra|entrar|volta|voltar|retorna|retornar)\b.*\bflow\b|^(google\s*)?flow$/.test(n);
  return wantsOpenOrFocusFlow || !hasExplicitVideoAutopilotTrigger(confirmTriggerPhrase);
}

/**
 * Impede que o modelo clique em "Novo projeto" sozinho quando o usuário só pediu para abrir o Flow.
 */
export function shouldBlockUnrequestedNewProjectClick(utteranceText?: string, openedFlowRecently = false): boolean {
  const n = normalizeWorkflowText(utteranceText || '');
  if (!n) return openedFlowRecently;
  if (hasExplicitVideoAutopilotTrigger(n)) return false;
  return !/\b(novo projeto|criar projeto|cria projeto|new project|create project|projeto)\b/.test(n);
}

/**
 * Impede anexar foto local sozinho APENAS quando o usuário literalmente pediu só para abrir o Flow ou clicar em Novo projeto.
 */
export function shouldBlockUnrequestedLocalAttach(utteranceText?: string): boolean {
  const n = normalizeWorkflowText(utteranceText || '');
  if (!n) return false;
  if (hasExplicitVideoAutopilotTrigger(n)) return false;
  const hasUploadIntent =
    /\b(imagem|imagens|foto|fotos|galeria|print|baixad\w*|download\w*|arquivo|produto|anex\w*|jog\w*|coloc\w*|envi\w*|manda\w*|sobe|subir|puxa\w*|bota\w*|carreg\w*|adicion\w*|usa\w*|ultim\w*|penultim\w*|segund\w*|upload)\b/.test(
      n
    );
  if (hasUploadIntent) return false;
  return /\b(abre|abrir|vai|entra|volta|retorna|novo projeto|criar projeto)\b/.test(n);
}

function resolveAbsoluteImageUrl(rawUrl: string): string {
  const u = String(rawUrl || '').trim();
  if (!u || /^https?:\/\/|^data:/i.test(u)) return u;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return u.startsWith('/') ? `${window.location.origin}${u}` : `${window.location.origin}/${u}`;
  }
  return u;
}

async function ensureFlowEditorReady(): Promise<{ ok: boolean; error?: string; needsUpdate?: boolean; url?: string }> {
  const openRes = await copilotOpenTab(GOOGLE_FLOW_URL, {
    forceNewTab: false,
    returnOnly: false,
    hint: 'Google Flow',
    waitForLoad: true,
  });
  if (!openRes.ok) {
    return {
      ok: false,
      error: openRes.error || 'Não foi possível abrir ou focar o Google Flow.',
      needsUpdate: Boolean((openRes as { needsUpdateToReturn?: boolean }).needsUpdateToReturn),
    };
  }

  const deadline = Date.now() + 2800;
  let clickedNew = false;
  let lastUrl = openRes.url || GOOGLE_FLOW_URL;

  while (Date.now() < deadline) {
    const inspect = await copilotInspectFlow();
    if (inspect.url) lastUrl = inspect.url;
    if (inspect.ok && (inspect.hasPromptBox || inspect.hasFileInput)) {
      return { ok: true, url: lastUrl };
    }
    if (!clickedNew && inspect.ok && inspect.hasNewProjectButton) {
      clickedNew = true;
      await copilotSmartAction({
        actionType: 'click',
        target: inspect.newProjectLabel || 'Novo projeto',
        userInstruction: 'Clicar em Novo projeto no Google Flow para abrir o editor',
      });
    }
    await new Promise((r) => setTimeout(r, 220));
  }

  return { ok: true, url: lastUrl };
}

export async function runVideoPromptsInFlow(opts: {
  format?: string;
  promptRefs?: string | string[];
  productPreference?: string;
  attachImage?: boolean;
  sendNow?: boolean;
  hasExtension: boolean;
  isMobile?: boolean;
  onStatus?: (label: string) => void;
}): Promise<{
  ok: boolean;
  summary: string;
  needsUpdate?: boolean;
  mobileMode?: boolean;
  flowUrl?: string;
  copiedPrompt?: string;
  preparedMedia?: LocalImageRecord | null;
}> {
  const prevState = getActiveVideoWorkflow();
  let product = prevState.product;

  if (opts.productPreference || !product) {
    const picked = await selectWorkflowProduct(opts.productPreference || 'auto');
    if (picked.product) product = picked.product;
  }

  const chosenFormat = opts.format || prevState.format || undefined;
  const { canonicalFormat, prompts } = await resolveLibraryPrompts({
    format: chosenFormat,
    promptRefs: opts.promptRefs,
  });

  if (!prompts.length) {
    return {
      ok: false,
      summary: 'Não encontrei prompts disponíveis na Biblioteca para enviar.',
    };
  }

  const preparedTexts = prompts.map((c) => preparePromptForFlow(c, product)).filter(Boolean);
  const combinedPrompt = preparedTexts[0] || '';
  if (combinedPrompt) {
    setAgentClipboard(combinedPrompt);
    void copyText(combinedPrompt).catch(() => false);
  }

  setActiveVideoWorkflow({
    active: true,
    product,
    format: canonicalFormat || chosenFormat || null,
    selectedPrompts: prompts,
  });

  if (!opts.hasExtension) {
    if (opts.isMobile) {
      const preparedMedia =
        opts.attachImage !== false && product?.image
          ? await prepareProductMediaRecord(product.image, buildSafeProductFilename(product.name))
          : null;
      const formatLabel = canonicalFormat || chosenFormat || prompts[0]?.filterCategory || 'Padrão';
      const namesList = prompts.map((p) => `"${p.title}"`).join(' e ');
      return {
        ok: true,
        mobileMode: true,
        flowUrl: GOOGLE_FLOW_URL,
        copiedPrompt: combinedPrompt,
        preparedMedia,
        summary: `Pronto para o celular! Copiei o prompt ${namesList} (${formatLabel}) para a área de transferência${preparedMedia ? ` e deixei a foto de "${product?.name || 'produto'}" no cartão na tela` : ''}. Toque para abrir o Google Flow, envie a foto e toque em Colar!`,
      };
    }
    return {
      ok: false,
      summary: `Copiei o prompt "${prompts[0].title}" para a memória, mas a Extensão Orbiex Copilot precisa estar ativa para colar e enviar dentro do Google Flow.`,
    };
  }

  opts.onStatus?.('Preparando Google Flow e enviando prompt...');
  const flowReady = await ensureFlowEditorReady();
  if (!flowReady.ok) {
    return {
      ok: false,
      summary: flowReady.error || 'Não consegui acessar a aba do Google Flow.',
      needsUpdate: flowReady.needsUpdate,
    };
  }

  const shouldAttachImage = opts.attachImage !== false && Boolean(product?.image);
  const sendNow = opts.sendNow !== false;
  const results: string[] = [];
  let backupDownloaded = prevState.imageDownloadedBackup;
  let anyAttached = prevState.imageAttachedInFlow;

  for (let i = 0; i < prompts.length; i++) {
    const card = prompts[i];
    const promptText = preparedTexts[i] || preparePromptForFlow(card, product);
    if (!promptText) continue;

    if (i > 0) {
      await new Promise((r) => setTimeout(r, 850));
    }

    setAgentClipboard(promptText);

    const alreadyHasFreshImageOnScene0 =
      i === 0 &&
      !opts.productPreference &&
      prevState.imageAttachedInFlow &&
      Date.now() - prevState.startedAt < 90000;

    if (shouldAttachImage && product?.image && !alreadyHasFreshImageOnScene0) {
      opts.onStatus?.(`Anexando produto no Flow (cena ${i + 1}/${prompts.length})...`);
      const fileName = buildSafeProductFilename(product.name);
      const resolvedImg = resolveAbsoluteImageUrl(product.image);
      const isDataUrl = resolvedImg.startsWith('data:');
      const attachRes = await copilotAttachImage({
        ...(isDataUrl ? { dataUrl: resolvedImg } : { imageUrl: resolvedImg }),
        fileName,
        promptFieldHint: 'prompt',
        preferFlow: true,
        openFlowIfMissing: true,
      });
      if (attachRes.ok && attachRes.attached) {
        anyAttached = true;
      } else if (!backupDownloaded) {
        backupDownloaded = await triggerSilentImageDownload(product.image, fileName);
      }
    }

    opts.onStatus?.(`Colando "${card.title}" no Flow (${i + 1}/${prompts.length})...`);
    const typeRes = await copilotSmartAction({
      actionType: 'type',
      target: 'campo de prompt do Google Flow',
      userInstruction: `Colar prompt "${card.title}" no Google Flow${sendNow ? ' e clicar em Gerar/Enviar' : ''}`,
      textToType: promptText,
      pressEnter: sendNow,
      clickAfter: sendNow ? 'Gerar' : undefined,
    });

    results.push(
      typeRes.ok
        ? `"${card.title}" (${typeRes.submitted ? 'enviado' : 'colado'})`
        : `"${card.title}" (falhou: ${typeRes.error || 'campo não localizado'})`
    );
  }

  setActiveVideoWorkflow({
    active: true,
    product,
    format: canonicalFormat || chosenFormat || null,
    selectedPrompts: prompts,
    flowUrl: flowReady.url,
    imageAttachedInFlow: anyAttached,
    imageDownloadedBackup: backupDownloaded,
  });

  const formatLabel = canonicalFormat || chosenFormat || prompts[0]?.filterCategory || 'Padrão';
  const productLabel = product ? ` com o produto "${product.name}"` : '';
  return {
    ok: true,
    flowUrl: flowReady.url,
    summary: `Pronto! No formato ${formatLabel}${productLabel}, executei no Google Flow: ${results.join('; ')}.${anyAttached ? ' Imagem anexada direto no editor.' : backupDownloaded ? ' Imagem também salva em Downloads como backup.' : ''}`,
  };
}

export async function runStartVideoWorkflow(opts: {
  productPreference?: string;
  formatHint?: string;
  promptRefs?: string;
  hasExtension: boolean;
  isMobile?: boolean;
  onStatus?: (label: string) => void;
}): Promise<{
  ok: boolean;
  summary: string;
  flowUrl?: string;
  needsUpdate?: boolean;
  mobileMode?: boolean;
  product?: WinningProduct | null;
  preparedMedia?: LocalImageRecord | null;
  copiedPrompt?: string;
}> {
  opts.onStatus?.('Selecionando produto campeão e preparando Flow...');

  const [{ product, reason, alternatives }] = await Promise.all([
    selectWorkflowProduct(opts.productPreference || 'auto'),
    withQuickTimeout(fetchGlobalPrompts(false), [], 1200),
  ]);

  if (!product) {
    return { ok: false, summary: 'Não encontrei produtos no catálogo para iniciar o vídeo.' };
  }

  const fileName = buildSafeProductFilename(product.name);

  if (!opts.hasExtension) {
    if (opts.isMobile) {
      const [dlOk, preparedMedia] = await Promise.all([
        triggerSilentImageDownload(product.image, fileName),
        prepareProductMediaRecord(product.image, fileName),
      ]);
      const resolvedFormat = resolveCanonicalPromptFormat(opts.formatHint);
      setActiveVideoWorkflow({
        active: true,
        product,
        format: resolvedFormat,
        selectedPrompts: [],
        flowUrl: GOOGLE_FLOW_URL,
        imageAttachedInFlow: false,
        imageDownloadedBackup: dlOk,
        startedAt: Date.now(),
      });
      if (resolvedFormat && opts.promptRefs) {
        const subRes = await runVideoPromptsInFlow({
          format: resolvedFormat,
          promptRefs: opts.promptRefs,
          attachImage: true,
          sendNow: true,
          hasExtension: false,
          isMobile: true,
          onStatus: opts.onStatus,
        });
        return {
          ...subRes,
          product,
          preparedMedia: subRes.preparedMedia || preparedMedia,
        };
      }
      const reasonTxt =
        reason === 'newest'
          ? 'produto mais recente da aba Produtos'
          : reason === 'best_score'
          ? `melhor produto do catálogo (score ${product.score})`
          : 'produto escolhido';
      return {
        ok: true,
        mobileMode: true,
        flowUrl: GOOGLE_FLOW_URL,
        product,
        preparedMedia,
        summary: `Modo celular pronto! Selecionei "${product.name}" (${reasonTxt}, ${product.category}) e já deixei a foto pronta no cartão na tela para compartilhar/abrir no Google Flow. Pergunte qual formato e prompt da Biblioteca o usuário quer copiar agora (ex.: POV, Trocas, Animações, Cabide). Outras opções: ${alternatives.slice(0, 3).join(', ')}.`,
      };
    }

    const dlOk = await triggerSilentImageDownload(product.image, fileName);
    setActiveVideoWorkflow({
      active: true,
      product,
      format: resolveCanonicalPromptFormat(opts.formatHint) || null,
      selectedPrompts: [],
      flowUrl: GOOGLE_FLOW_URL,
      imageAttachedInFlow: false,
      imageDownloadedBackup: dlOk,
      startedAt: Date.now(),
    });
    return {
      ok: false,
      flowUrl: GOOGLE_FLOW_URL,
      product,
      summary: `Selecionei o produto "${product.name}" (${dlOk ? 'foto baixada para Downloads' : 'sem download'}), mas a Extensão Orbiex Copilot precisa estar ativa para abrir o Google Flow e anexar a imagem direto lá.`,
    };
  }

  const flowReady = await ensureFlowEditorReady();
  if (!flowReady.ok) {
    return {
      ok: false,
      product,
      needsUpdate: flowReady.needsUpdate,
      summary: flowReady.error || 'Não consegui focar ou abrir o Google Flow.',
    };
  }

  opts.onStatus?.(`Entregando foto de "${product.name}" no Flow...`);
  const resolvedProductImg = resolveAbsoluteImageUrl(product.image);
  const isProductDataUrl = resolvedProductImg.startsWith('data:');
  const attachRes = await copilotAttachImage({
    ...(isProductDataUrl ? { dataUrl: resolvedProductImg } : { imageUrl: resolvedProductImg }),
    fileName,
    promptFieldHint: 'prompt',
    preferFlow: true,
    openFlowIfMissing: true,
  });

  let downloadedBackup = false;
  if (!attachRes.ok || !attachRes.previewDetected) {
    downloadedBackup = await triggerSilentImageDownload(product.image, fileName);
  }

  const resolvedFormat = resolveCanonicalPromptFormat(opts.formatHint);
  setActiveVideoWorkflow({
    active: true,
    product,
    format: resolvedFormat,
    selectedPrompts: [],
    flowUrl: flowReady.url || GOOGLE_FLOW_URL,
    imageAttachedInFlow: Boolean(attachRes.ok && attachRes.attached),
    imageDownloadedBackup: downloadedBackup,
    startedAt: Date.now(),
  });

  // Se o usuário já falou formato e prompt na mesma frase, executa tudo na sequência!
  if (resolvedFormat && opts.promptRefs) {
    return runVideoPromptsInFlow({
      format: resolvedFormat,
      promptRefs: opts.promptRefs,
      attachImage: !attachRes.previewDetected,
      sendNow: true,
      hasExtension: opts.hasExtension,
      onStatus: opts.onStatus,
    });
  }

  const reasonTxt =
    reason === 'newest'
      ? 'produto mais recente da aba Produtos'
      : reason === 'best_score'
      ? `melhor produto do catálogo (score ${product.score})`
      : 'produto escolhido';
  const imgStatus =
    attachRes.ok && attachRes.previewDetected
      ? 'e já entreguei a imagem dele direto dentro do Google Flow'
      : attachRes.ok
      ? 'enviei a imagem para o editor do Flow (e salvei uma cópia em Downloads)'
      : 'abri o Google Flow e baixei a imagem dele em Downloads para soltar no editor';

  return {
    ok: true,
    flowUrl: flowReady.url || GOOGLE_FLOW_URL,
    product,
    summary: `Fluxo iniciado! Peguei "${product.name}" (${reasonTxt}, ${product.category}, ${product.suggestedPrice && !product.hidePrice ? product.suggestedPrice : `${product.country || 'Internacional'} • ${product.language || 'Inglês'}`}), ${imgStatus}. Pergunte agora ao usuário qual formato ele quer fazer (ex.: POV, Animações, Trocas, Cabide, Mirror No Face) e qual prompt ou números de prompt da Biblioteca deseja usar. Outras opções recentes: ${alternatives.slice(0, 3).join(', ')}.`,
  };
}

export async function listProductsOrPromptsForVoice(opts: {
  kind: string;
  categoryFilter?: string;
}): Promise<string> {
  const kind = normalizeWorkflowText(opts.kind || 'products');
  if (kind.includes('format') || kind.includes('categor')) {
    return `Formatos disponíveis na Biblioteca de Prompts: ${PROMPT_CATEGORIES.join(', ')}.`;
  }
  if (kind.includes('prompt')) {
    await withQuickTimeout(fetchGlobalPrompts(false), [], 1200);
    const fmt = resolveCanonicalPromptFormat(opts.categoryFilter);
    const all = getAllPrompts();
    const list = fmt
      ? all.filter((c) => normalizeWorkflowText(c.filterCategory) === normalizeWorkflowText(fmt))
      : all;
    const sample = list
      .slice(0, 8)
      .map((c, idx) => `${idx + 1}. ${c.title} (${c.filterCategory})`)
      .join('; ');
    return sample
      ? `Prompts encontrados${fmt ? ` no formato ${fmt}` : ''}: ${sample}.`
      : 'Nenhum prompt encontrado para esse filtro.';
  }

  await withQuickTimeout(fetchGlobalProducts(false), [], 1200);
  const prods = getAllProducts()
    .slice(0, 6)
    .map((p, idx) => `${idx + 1}. ${p.name} (${p.category}, ${p.suggestedPrice && !p.hidePrice ? p.suggestedPrice : `${p.country || 'Internacional'} • ${p.language || 'Inglês'}`}, score ${p.score})`);
  return `Produtos disponíveis: ${prods.join('; ')}.`;
}
