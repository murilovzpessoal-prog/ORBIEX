/**
 * Orbiex Copilot v2.5 — Background Service Worker
 * - Busca GLOBAL em todas as janelas e abas por URL, domínio canonical (incluindo flow.google.com!), título da aba e tabId
 * - FOCUS_EXISTING_TAB, FOCUS_TAB_BY_ID e returnOnly NUNCA criam aba nova (zero duplicação de Google Flow / Kling / TikTok)
 * - Modo Turbo Local (FAST_LOCAL_ACTION) + Fetch/Injeção direta de imagem sem CORS (FETCH_AND_ATTACH_IMAGE)
 */

let orbiexTabId = null;
let lastControlledTabId = null;
let serviceTabMap = {};
let stateLoaded = false;
let loadPromise = null;

const STATE_KEY = 'orbiex_copilot_state_v2';
const EXT_VERSION = '2.6.7';
const FLOW_DEFAULT_URL = 'https://labs.google/fx/pt/tools/flow';
let attachInFlightPromise = null;
let lastBgAttachKey = '';
let lastBgAttachAt = 0;

function sanitizeAsciiFlowFilename(name, outMime) {
  const ext = outMime === 'image/png' ? '.png' : '.jpg';
  const stem = String(name || 'orbiex-imagem')
    .replace(/\.[^.]+$/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return `${stem || 'orbiex-imagem'}${ext}`;
}

/**
 * Normaliza pixels reais no próprio Service Worker (OffscreenCanvas) antes de entrar na aba do Google Flow:
 * evita bloqueio CSP de blob:/img-src, remove WebP/AVIF disfarçado de JPEG e garante sRGB < 2MB.
 */
async function normalizeImagePayloadInWorker(payload) {
  const { base64Data, mimeType = 'image/jpeg', fileName = 'orbiex-produto.jpg' } = payload || {};
  const cleanB64 = String(base64Data || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!cleanB64) {
    return { ok: false, invalidImage: true, error: 'Dados da imagem ausentes.' };
  }

  let bytes;
  try {
    if (typeof atob === 'function') {
      const bin = atob(cleanB64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
      const pad = cleanB64.endsWith('==') ? 2 : cleanB64.endsWith('=') ? 1 : 0;
      const out = new Uint8Array(Math.floor((cleanB64.length * 3) / 4) - pad);
      let p = 0;
      for (let i = 0; i < cleanB64.length; i += 4) {
        const a = chars.indexOf(cleanB64[i]);
        const b = chars.indexOf(cleanB64[i + 1]);
        const c = cleanB64[i + 2] === '=' ? 0 : chars.indexOf(cleanB64[i + 2]);
        const d = cleanB64[i + 3] === '=' ? 0 : chars.indexOf(cleanB64[i + 3]);
        const n = (a << 18) | (b << 12) | (c << 6) | d;
        out[p++] = (n >> 16) & 255;
        if (cleanB64[i + 2] !== '=') out[p++] = (n >> 8) & 255;
        if (cleanB64[i + 3] !== '=') out[p++] = n & 255;
      }
      bytes = out;
    }
  } catch {
    return { ok: false, invalidImage: true, error: 'Base64 de imagem inválido.' };
  }

  const magic = detectImageMagicMime(bytes);
  if (magic === 'invalid') {
    return {
      ok: false,
      invalidImage: true,
      error: 'O arquivo baixado retornou HTML/texto em vez de uma imagem válida.',
    };
  }
  const rawType = magic || (mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg');

  // JPEGs e PNGs já válidos (<= 4MB) seguem byte-a-byte originais sem re-encodificação de canvas no Service Worker
  if ((magic === 'image/jpeg' || magic === 'image/png') && bytes.length >= 512 && bytes.length <= 4 * 1024 * 1024) {
    return {
      ok: true,
      payload: {
        ...payload,
        base64Data: cleanB64,
        mimeType: magic,
        fileName: sanitizeAsciiFlowFilename(fileName, magic),
      },
    };
  }

  if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
    let bmp = null;
    try {
      const rawBlob = new Blob([bytes], { type: rawType });
      try {
        bmp = await createImageBitmap(rawBlob, { imageOrientation: 'from-image' });
      } catch {
        bmp = await createImageBitmap(rawBlob);
      }
      const imgW = bmp?.width || 0;
      const imgH = bmp?.height || 0;
      if (!bmp || imgW < 16 || imgH < 16) {
        return {
          ok: false,
          invalidImage: true,
          error: 'A imagem é inválida ou pequena demais para o Google Flow.',
        };
      }

      let targetW = imgW;
      let targetH = imgH;
      const maxEdge = Math.max(imgW, imgH);
      const minEdge = Math.min(imgW, imgH);
      if (maxEdge > 1600) {
        const s = 1600 / maxEdge;
        targetW = Math.round(imgW * s);
        targetH = Math.round(imgH * s);
      } else if (minEdge < 256) {
        const s = Math.min(8, 256 / minEdge);
        targetW = Math.round(imgW * s);
        targetH = Math.round(imgH * s);
      }

      const canvas = new OffscreenCanvas(Math.max(1, targetW), Math.max(1, targetH));
      const ctx2d = canvas.getContext('2d');
      if (ctx2d) {
        if (rawType !== 'image/png') {
          ctx2d.fillStyle = '#ffffff';
          ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx2d.drawImage(bmp, 0, 0, canvas.width, canvas.height);

        let outType = rawType === 'image/png' ? 'image/png' : 'image/jpeg';
        let outBlob = await canvas.convertToBlob({
          type: outType,
          quality: outType === 'image/jpeg' ? 0.92 : undefined,
        });
        if (!outBlob || (outType === 'image/png' && outBlob.size > 2.4 * 1024 * 1024)) {
          outType = 'image/jpeg';
          const jpgCanvas = new OffscreenCanvas(canvas.width, canvas.height);
          const jctx = jpgCanvas.getContext('2d');
          jctx.fillStyle = '#ffffff';
          jctx.fillRect(0, 0, jpgCanvas.width, jpgCanvas.height);
          jctx.drawImage(canvas, 0, 0);
          outBlob = await jpgCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
        }
        if (outBlob && outBlob.size > 0) {
          const buf = await outBlob.arrayBuffer();
          return {
            ok: true,
            payload: {
              ...payload,
              base64Data: arrayBufferToBase64(buf),
              mimeType: outType,
              fileName: sanitizeAsciiFlowFilename(fileName, outType),
            },
          };
        }
      }
    } catch {
      if (magic === 'image/heic' || magic === 'image/avif' || magic === 'image/webp') {
        return {
          ok: false,
          invalidImage: true,
          error: `Não foi possível converter esta imagem (${magic}) no navegador.`,
        };
      }
    } finally {
      if (bmp && typeof bmp.close === 'function') bmp.close();
    }
  }

  return {
    ok: true,
    payload: {
      ...payload,
      base64Data: cleanB64,
      mimeType: rawType,
      fileName: sanitizeAsciiFlowFilename(fileName, rawType),
    },
  };
}

/**
 * Executada diretamente no world: 'MAIN' da aba do Google Flow para garantir
 * File, Blob, DataTransfer, DragEvent e ClipboardEvent 100% nativos do DOM da página
 * sem bloqueio CSP nem fronteira de Isolated World.
 */
async function mainWorldAttachToFlow(payload) {
  const {
    base64Data,
    mimeType = 'image/jpeg',
    fileName = 'orbiex-produto.jpg',
    allowDuplicate = false,
  } = payload || {};
  if (!base64Data) return { ok: false, error: 'Dados da imagem ausentes.' };

  const rootEl = document.documentElement || document.body;
  const nowTs = Date.now();
  const inflightAt = Number(rootEl?.getAttribute?.('data-orbiex-attach-inflight') || '0');
  if (inflightAt && nowTs - inflightAt < 10000) {
    return {
      ok: true,
      attached: true,
      deduped: true,
      method: 'deduped_inflight',
      fileName,
      message: 'Anexo já em andamento no Google Flow.',
    };
  }

  const attachSig = `${fileName}|${String(base64Data).length}|${String(base64Data).slice(0, 24)}`;
  const lastRaw = rootEl?.getAttribute?.('data-orbiex-last-attach') || '';
  if (!allowDuplicate && lastRaw) {
    const sep = lastRaw.indexOf('::');
    const lastTs = Number(sep >= 0 ? lastRaw.slice(0, sep) : '0');
    const lastSig = sep >= 0 ? lastRaw.slice(sep + 2) : '';
    if (lastSig === attachSig && nowTs - lastTs < 6500) {
      return {
        ok: true,
        attached: true,
        deduped: true,
        method: 'deduped_recent',
        fileName,
        message: `Imagem "${fileName}" já foi entregue uma única vez no chat do Google Flow.`,
      };
    }
  }

  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  function collectAll(root, out = []) {
    if (!root) return out;
    const list = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el.id === 'orbiex-copilot-hud-host' || el.id === 'orbiex-som-overlay') continue;
      out.push(el);
      if (el.shadowRoot) collectAll(el.shadowRoot, out);
    }
    return out;
  }

  function isVis(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return false;
    const st = window.getComputedStyle(el);
    return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') >= 0.05;
  }

  function isEditable(el) {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea') return !el.disabled && !el.readOnly;
    if (tag === 'input') {
      const tp = (el.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'search', 'url', ''].includes(tp) && !el.disabled && !el.readOnly;
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only') {
      return true;
    }
    return (el.getAttribute('role') || '').toLowerCase() === 'textbox';
  }

  function deepAncs(el, maxD = 6) {
    const out = [];
    let cur = el;
    for (let i = 0; i < maxD && cur; i++) {
      let nx = cur.parentElement;
      if (!nx && typeof cur.getRootNode === 'function') {
        const rt = cur.getRootNode();
        if (rt && rt.host) nx = rt.host;
      }
      if (!nx || nx === cur) break;
      out.push(nx);
      cur = nx;
    }
    return out;
  }

  function collectErrorSignals() {
    const all = collectAll(document);
    const messages = [];
    for (const el of all) {
      if (!isVis(el)) continue;
      const role = (el.getAttribute?.('role') || '').toLowerCase();
      const cls = String(el.className || '');
      const isToastOrCard =
        role === 'alert' ||
        role === 'status' ||
        /snack|toast|error|failed|mat-mdc-snack/i.test(cls) ||
        (el.querySelectorAll ? el.querySelectorAll('*').length <= 3 : el.childElementCount <= 4);
      if (!isToastOrCard) continue;
      const rawTxt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      const txt = norm(rawTxt);
      if (!txt || txt.length > 220) continue;
      if (
        /image upload failed|falha no upload|upload failed|failed to upload|violate our policies|not supported|too small|too large|unusual activity/i.test(
          txt
        )
      ) {
        messages.push(rawTxt);
      }
    }
    const unique = Array.from(new Set(messages));
    return { count: messages.length, messages: unique };
  }

  function collectBatchHttpFailuresSince(sincePerfMs) {
    try {
      const entries = performance.getEntriesByType?.('resource') || [];
      const bad = [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!e || e.responseEnd < sincePerfMs) continue;
        if (!/batchexecute|upload/i.test(e.name || '')) continue;
        if (typeof e.responseStatus === 'number' && e.responseStatus >= 400) {
          bad.push(e.responseStatus);
        }
      }
      return bad;
    } catch {
      return [];
    }
  }

  function isVisibleWithBg(el) {
    if (!isVis(el)) return false;
    return /url\(['"]?(blob:|data:|https:\/\/[^)]*(googleusercontent|storage\.googleapis))/i.test(
      String(el.style?.backgroundImage || window.getComputedStyle(el)?.backgroundImage || '')
    );
  }

  function countSignals(composerRoot) {
    const all = collectAll(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    let readyCount = 0;
    let loadingCount = 0;
    let tileCount = 0;
    for (const el of all) {
      const inComp = composerRoot ? composerRoot === el || Boolean(composerRoot.contains?.(el)) : false;
      const tag = (el.tagName || '').toLowerCase();
      const cls = String(el.className || '');
      if (tag === 'img' && isVis(el)) {
        const src = el.getAttribute('src') || '';
        const r = el.getBoundingClientRect();
        const isAvatar = r.top < 90 && r.right > vw - 140 && r.width <= 52;
        if (
          !isAvatar &&
          r.width >= 18 &&
          r.height >= 18 &&
          (src.startsWith('blob:') ||
            src.startsWith('data:') ||
            /storage\.googleapis|googleusercontent/i.test(src) ||
            (inComp && r.top >= vh * 0.22))
        ) {
          readyCount++;
        }
      } else if (tag === 'canvas' && isVis(el)) {
        const r = el.getBoundingClientRect();
        if (r.width >= 24 && r.height >= 24 && r.top >= vh * 0.25) readyCount++;
      } else if (tag === 'button' && isVis(el)) {
        const meta = norm(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`);
        const txt = norm(el.innerText || el.textContent || '');
        if (
          (/\b(remover|remove|excluir|delete|clear|descartar)\b/.test(meta) &&
            (/image|imagem|frame|quadro|asset|anexo|ingredient|media|midia/.test(meta) || inComp)) ||
          (inComp && /^(close|cancel|x)$/.test(txt))
        ) {
          readyCount++;
        }
      } else if (inComp && isVisibleWithBg(el)) {
        readyCount++;
      }
      if (
        isVis(el) &&
        (tag === 'mat-spinner' ||
          tag === 'mat-progress-spinner' ||
          tag === 'mat-progress-bar' ||
          (el.getAttribute('role') || '').toLowerCase() === 'progressbar' ||
          el.getAttribute('aria-busy') === 'true' ||
          /\b(loading|spinner|uploading|is-loading)\b/i.test(cls))
      ) {
        loadingCount++;
      }
      if (
        !inComp &&
        isVis(el) &&
        (/flow-media-grid-item|media-tile|asset-tile|tile-container/i.test(cls) ||
          (tag !== 'button' && /uploaded image/i.test(norm(el.innerText || '')) && el.childElementCount <= 6))
      ) {
        tileCount++;
      }
    }
    return { readyCount, loadingCount, tileCount };
  }

  async function waitUploadOutcome(baseline, composerRoot, maxMs = 4200, actionStartPerf = performance.now()) {
    const step = 110;
    const tries = Math.max(1, Math.ceil(maxMs / step));
    let sawLoadingOrTile = false;
    for (let i = 0; i < tries; i++) {
      await new Promise((r) => setTimeout(r, step));
      const errNow = collectErrorSignals();
      const newMsg = errNow.messages.find((m) => !baseline.errorMessages.has(m));
      const badHttp = collectBatchHttpFailuresSince(actionStartPerf);
      if (newMsg || errNow.count > baseline.errorCount) {
        const suffix = badHttp.length ? ` (HTTP ${badHttp[0]})` : '';
        return {
          status: 'error_toast',
          errorText: `${newMsg || errNow.messages[errNow.messages.length - 1] || 'Image upload failed.'}${suffix}`,
        };
      }
      const sigNow = countSignals(composerRoot);
      if (sigNow.loadingCount > baseline.loadingCount || sigNow.tileCount > baseline.tileCount) {
        sawLoadingOrTile = true;
      }
      if (sigNow.readyCount > baseline.readyCount) {
        await new Promise((r) => setTimeout(r, 420));
        const errAfter = collectErrorSignals();
        const lateMsg = errAfter.messages.find((m) => !baseline.errorMessages.has(m));
        const lateHttp = collectBatchHttpFailuresSince(actionStartPerf);
        if (lateMsg || errAfter.count > baseline.errorCount) {
          const suffix = lateHttp.length ? ` (HTTP ${lateHttp[0]})` : '';
          return {
            status: 'error_toast',
            errorText: `${lateMsg || 'Image upload failed.'}${suffix}`,
          };
        }
        const sigStable = countSignals(composerRoot);
        if (sigStable.readyCount > baseline.readyCount) {
          return { status: 'increased' };
        }
      }
      if (badHttp.length && sawLoadingOrTile && i >= 12) {
        return {
          status: 'error_toast',
          errorText: `Google Flow retornou erro HTTP ${badHttp[0]} ao subir a imagem.`,
        };
      }
      if (!sawLoadingOrTile && !badHttp.length && (i + 1) * step >= 950) {
        break;
      }
    }
    const finalErr = collectErrorSignals();
    const finalMsg = finalErr.messages.find((m) => !baseline.errorMessages.has(m));
    if (finalMsg || finalErr.count > baseline.errorCount) {
      return {
        status: 'error_toast',
        errorText: finalMsg || 'Image upload failed.',
      };
    }
    if (sawLoadingOrTile) {
      return { status: 'loading_started' };
    }
    return { status: 'unchanged' };
  }

  async function verifyDecodableImageInPage(file) {
    try {
      const url = URL.createObjectURL(file);
      return await new Promise((resolve) => {
        const img = new Image();
        let done = false;
        const finish = (res) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          img.onload = null;
          img.onerror = null;
          try {
            URL.revokeObjectURL(url);
          } catch {
            /* ignore */
          }
          resolve(res);
        };
        const t = setTimeout(() => finish({ ok: false, error: 'Tempo esgotado ao decodificar imagem.' }), 2500);
        img.onload = () =>
          finish(
            img.naturalWidth > 0 && img.naturalHeight > 0
              ? { ok: true, width: img.naturalWidth, height: img.naturalHeight }
              : { ok: false, error: 'Imagem com dimensões inválidas (0px).' }
          );
        img.onerror = () => finish({ ok: false, error: 'Arquivo de imagem corrompido ou bloqueado no navegador.' });
        img.src = url;
      });
    } catch {
      return { ok: true };
    }
  }

  function clickSafe(el) {
    try {
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    } catch {
      /* ignore */
    }
    for (const evName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      try {
        el.dispatchEvent(new MouseEvent(evName, { bubbles: true, cancelable: true, view: window }));
      } catch {
        /* ignore */
      }
    }
    try {
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      }
    } catch {
      /* ignore */
    }
  }

  function findChatContext() {
    const all = collectAll(document);
    const vh = Math.max(1, window.innerHeight);
    let editable = null;
    let bestSc = -999;
    for (const el of all) {
      if (!isEditable(el) || !isVis(el)) continue;
      const meta = norm(
        `${el.getAttribute('aria-label') || ''} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('type') || ''}`
      );
      if ((el.getAttribute('type') || '').toLowerCase() === 'search') continue;
      if (/\b(pesquisar|search|buscar|filtrar|filter|nome do projeto|project title)\b/.test(meta)) continue;
      const r = el.getBoundingClientRect();
      const yPct = ((r.top + r.height / 2) / vh) * 100;
      let sc =
        (yPct >= 42 ? 48 : 0) +
        (meta.includes('prompt') || meta.includes('descrev') || meta.includes('video') ? 32 : 0);
      if ((el.tagName || '').toLowerCase() === 'textarea' || el.isContentEditable) sc += 14;
      sc += Math.min(18, (r.width * r.height) / 5500);
      if (sc > bestSc) {
        bestSc = sc;
        editable = el;
      }
    }

    const edAncs = editable ? deepAncs(editable, 6) : [];
    const composerRoot = edAncs[Math.min(2, edAncs.length - 1)] || editable?.parentElement || null;
    const outerComposer = edAncs[Math.min(3, edAncs.length - 1)] || composerRoot;

    const fileInputs = all.filter((el) => {
      if ((el.tagName || '').toLowerCase() !== 'input') return false;
      if ((el.getAttribute('type') || '').toLowerCase() !== 'file') return false;
      if (el.disabled) return false;
      const ac = (el.getAttribute('accept') || '').toLowerCase();
      return !ac || ac.includes('image') || ac.includes('*');
    });

    const getRefBox = (el) => {
      const r = el?.getBoundingClientRect?.();
      if (r && (r.width > 0 || r.height > 0 || r.top > 0 || r.left > 0)) return r;
      return el?.parentElement?.getBoundingClientRect?.() || null;
    };

    let bestInput = null;
    let hiddenPortalInput = null;
    if (fileInputs.length && editable) {
      const map = new Map(edAncs.map((p, idx) => [p, idx]));
      let bestD = 999;
      for (const fi of fileInputs) {
        for (const p of deepAncs(fi, 6)) {
          if (map.has(p) && map.get(p) < bestD) {
            bestD = map.get(p);
            bestInput = fi;
            break;
          }
        }
      }
      if (!bestInput) {
        const edBox = getRefBox(editable);
        bestInput =
          fileInputs.find((fi) => {
            const box = getRefBox(fi);
            if (!box) return false;
            if (box.top >= vh * 0.4) return true;
            return Boolean(edBox && Math.abs(box.top - edBox.top) <= 180 && box.top >= vh * 0.28);
          }) || null;
      }
      if (!bestInput && fileInputs.length <= 2) {
        hiddenPortalInput =
          fileInputs.find((fi) => {
            const box = getRefBox(fi);
            return !box || (box.width <= 2 && box.height <= 2 && box.top <= 2);
          }) || null;
      }
    } else if (!editable && fileInputs.length === 1) {
      bestInput = fileInputs[0];
    }

    return { all, vh, editable, composerRoot, outerComposer, bestInput, hiddenPortalInput };
  }

  async function tryAttachOnceOnInput(file, bestInput, baseline, composerRoot) {
    if (!bestInput) return null;
    const t0 = performance.now();
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'files')?.set;
      if (setter) setter.call(bestInput, dt.files);
      else bestInput.files = dt.files;
      bestInput.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

      const outcome = await waitUploadOutcome(baseline, composerRoot, 4800, t0);
      if (outcome.status === 'error_toast') {
        return {
          ok: false,
          uploadRejectedByFlow: true,
          fileName: file.name,
          error: `Google Flow recusou "${file.name}": ${outcome.errorText}`,
        };
      }
      if (outcome.status === 'increased' || outcome.status === 'loading_started') {
        rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
        return {
          ok: true,
          attached: true,
          previewDetected: outcome.status === 'increased',
          method: 'main_file_input',
          fileName: file.name,
          message: 'Imagem enviada 1 única vez no chat do Google Flow.',
        };
      }
      try {
        bestInput.value = '';
      } catch {
        /* ignore */
      }
    } catch {
      /* segue */
    }
    return null;
  }

  async function tryPasteOnEditable(file, editableEl, baseline, composerRoot) {
    if (!editableEl) return null;
    const t0 = performance.now();
    try {
      try {
        if (typeof window.focus === 'function') window.focus();
      } catch {
        /* ignore */
      }
      clickSafe(editableEl);
      if (typeof editableEl.focus === 'function') editableEl.focus();
      await new Promise((r) => setTimeout(r, 25));
      const dtPaste = new DataTransfer();
      dtPaste.items.add(file);
      editableEl.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          composed: true,
          clipboardData: dtPaste,
        })
      );
      const outcome = await waitUploadOutcome(baseline, composerRoot, 4800, t0);
      if (outcome.status === 'error_toast') {
        return {
          ok: false,
          uploadRejectedByFlow: true,
          fileName: file.name,
          error: `Google Flow recusou "${file.name}": ${outcome.errorText}`,
        };
      }
      if (outcome.status === 'increased' || outcome.status === 'loading_started') {
        rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
        return {
          ok: true,
          attached: true,
          previewDetected: outcome.status === 'increased',
          method: 'main_paste',
          fileName: file.name,
          message: 'Imagem enviada 1 única vez no chat do Google Flow.',
        };
      }
    } catch {
      /* segue */
    }
    return null;
  }

  /** Aciona o botão nativo "+" / Upload do Flow interceptando o <input type="file"> transitório (Gcc) sem abrir janela do SO */
  async function tryInterceptPlusUploadPicker(file, ctx0, baseline, composerRoot) {
    const promptBoxEl =
      (ctx0.all || []).find((el) => /flow-base-prompt-box|flow-prompt-box/i.test(String(el.tagName || ''))) ||
      ctx0.outerComposer ||
      composerRoot;
    const scopeBtns = (ctx0.all || []).filter((el) => {
      if ((el.tagName || '').toLowerCase() !== 'button' || !isVis(el) || el.disabled) return false;
      if (promptBoxEl && (promptBoxEl === el || promptBoxEl.contains?.(el) || deepAncs(el, 6).includes(promptBoxEl))) {
        return true;
      }
      const r = el.getBoundingClientRect();
      return r.top >= ctx0.vh * 0.45 && r.width <= 140 && r.height <= 90;
    });
    const plusBtn = scopeBtns.find((btn) => {
      const iconTxt = norm(btn.querySelector('mat-icon, .material-icons, .material-symbols-outlined')?.textContent || '');
      const meta = norm(`${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.innerText || ''}`);
      if (/^(send|arrow|close|remover|remove|delete|excluir)/.test(iconTxt || meta)) return false;
      return iconTxt === 'add' || iconTxt === 'add photo alternate' || /\b(adicionar midia|add media|upload|anexar|attach)\b/.test(meta);
    });
    if (!plusBtn) return null;

    const protoClick = window.HTMLInputElement?.prototype?.click;
    if (typeof protoClick !== 'function') return null;

    let capturedInput = null;
    const patchedClick = function (...args) {
      if ((this.tagName || '').toLowerCase() === 'input' && (this.getAttribute('type') || '').toLowerCase() === 'file') {
        capturedInput = this;
        return undefined;
      }
      return protoClick.apply(this, args);
    };

    const t0 = performance.now();
    window.HTMLInputElement.prototype.click = patchedClick;
    try {
      clickSafe(plusBtn);
      await new Promise((r) => setTimeout(r, 140));

      if (!capturedInput) {
        const menuItems = collectAll(document).filter((el) => {
          const role = (el.getAttribute?.('role') || '').toLowerCase();
          const tag = (el.tagName || '').toLowerCase();
          if (tag !== 'button' && role !== 'menuitem' && role !== 'option') return false;
          if (!isVis(el)) return false;
          const r = el.getBoundingClientRect();
          if (r.top < ctx0.vh * 0.08) return false;
          const txt = norm(`${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''}`);
          return /\b(upload|fazer upload|enviar imagem|carregar|computador|dispositivo|device)\b/.test(txt);
        });
        if (menuItems[0]) {
          clickSafe(menuItems[0]);
          await new Promise((r) => setTimeout(r, 140));
        }
      }
    } finally {
      window.HTMLInputElement.prototype.click = protoClick;
    }

    if (!capturedInput) {
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      } catch {
        /* ignore */
      }
      return null;
    }

    const rCaptured = await tryAttachOnceOnInput(file, capturedInput, baseline, composerRoot);
    if (rCaptured) {
      return { ...rCaptured, method: 'main_plus_picker' };
    }
    const extraCheck = await waitUploadOutcome(baseline, composerRoot, 2200, t0);
    if (extraCheck.status === 'error_toast') {
      return {
        ok: false,
        uploadRejectedByFlow: true,
        fileName: file.name,
        error: `Google Flow recusou "${file.name}": ${extraCheck.errorText}`,
      };
    }
    return null;
  }

  async function tryDropSingleTarget(file, targetEl, editableToFocus, baseline, composerRoot, bubbleWatchEl = null) {
    if (!targetEl) return { result: null, bubbledToWatch: false };
    let bubbledToWatch = false;
    const onWatchDrop = () => {
      bubbledToWatch = true;
    };
    if (bubbleWatchEl && bubbleWatchEl !== targetEl && typeof bubbleWatchEl.addEventListener === 'function') {
      bubbleWatchEl.addEventListener('drop', onWatchDrop, { once: true });
    }
    const t0 = performance.now();
    try {
      try {
        if (typeof window.focus === 'function') window.focus();
      } catch {
        /* ignore */
      }
      if (editableToFocus) {
        clickSafe(editableToFocus);
        if (typeof editableToFocus.focus === 'function') editableToFocus.focus();
        await new Promise((r) => setTimeout(r, 25));
      }
      const box = targetEl.getBoundingClientRect?.() || { left: 200, top: 500, width: 400, height: 80 };
      const clientX = Math.round(box.left + Math.max(8, (box.width || 40) / 2));
      const clientY = Math.round(box.top + Math.max(8, (box.height || 40) / 2));
      const dtDrop = new DataTransfer();
      dtDrop.items.add(file);
      try {
        dtDrop.dropEffect = 'copy';
        dtDrop.effectAllowed = 'copy';
      } catch {
        /* ignore */
      }
      for (const evType of ['dragenter', 'dragover', 'drop']) {
        targetEl.dispatchEvent(
          new DragEvent(evType, {
            bubbles: true,
            cancelable: true,
            composed: true,
            clientX,
            clientY,
            dataTransfer: dtDrop,
          })
        );
        if (evType !== 'drop') await new Promise((r) => setTimeout(r, 12));
      }
      const outcome = await waitUploadOutcome(baseline, composerRoot, bubbledToWatch ? 4500 : 2200, t0);
      if (outcome.status === 'error_toast') {
        return {
          bubbledToWatch,
          result: {
            ok: false,
            uploadRejectedByFlow: true,
            fileName: file.name,
            error: `Google Flow recusou "${file.name}": ${outcome.errorText}`,
          },
        };
      }
      if (outcome.status === 'increased' || outcome.status === 'loading_started') {
        rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
        return {
          bubbledToWatch,
          result: {
            ok: true,
            attached: true,
            previewDetected: outcome.status === 'increased',
            method: 'main_drop',
            fileName: file.name,
            message: 'Imagem entregue 1 única vez no Google Flow.',
          },
        };
      }
    } catch {
      /* segue */
    } finally {
      if (bubbleWatchEl && bubbleWatchEl !== targetEl && typeof bubbleWatchEl.removeEventListener === 'function') {
        bubbleWatchEl.removeEventListener('drop', onWatchDrop);
      }
    }
    return { result: null, bubbledToWatch };
  }

  rootEl?.setAttribute?.('data-orbiex-attach-inflight', String(nowTs));
  try {
    const cleanB64 = String(base64Data || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const bin = atob(cleanB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], fileName, {
      type: mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
      lastModified: Date.now(),
    });

    const decoded = await verifyDecodableImageInPage(file);
    if (!decoded.ok) {
      return {
        ok: false,
        invalidImage: true,
        fileName: file.name,
        error: decoded.error || 'Imagem inválida ou corrompida no navegador.',
      };
    }

    const ctx0 = findChatContext();
    const { editable, composerRoot, outerComposer, bestInput, hiddenPortalInput } = ctx0;
    const baseSig = countSignals(composerRoot);
    const baseErr = collectErrorSignals();
    const baseline = {
      ...baseSig,
      errorCount: baseErr.count,
      errorMessages: new Set(baseErr.messages),
    };

    // 1. Input[type="file"] nativo já visível/escopado no compositor
    const rInput = await tryAttachOnceOnInput(file, bestInput, baseline, composerRoot);
    if (rInput) return rInput;

    // 2. Canal prioritário no Flow: ClipboardEvent('paste') no editor (source PROMPT_BOX_PASTE, 1x isolado sem duplicar drag-drop global)
    const rPaste = await tryPasteOnEditable(file, editable, baseline, composerRoot);
    if (rPaste) return rPaste;

    // 3. Botão nativo "+" -> Upload do Flow com captura do <input type="file"> transitório (source PLUS_BUTTON, zero dialog SO)
    const rPlus = await tryInterceptPlusUploadPicker(file, ctx0, baseline, composerRoot);
    if (rPlus) return rPlus;

    // 4. Último recurso no compositor: DragEvent('drop') 1x (somente se nem paste nem +/Upload responderam)
    let dropAlreadyBubbled = false;
    if (editable) {
      const watchTarget = outerComposer && outerComposer !== editable ? outerComposer : null;
      const edRes = await tryDropSingleTarget(file, editable, editable, baseline, composerRoot, watchTarget);
      if (edRes.result) return edRes.result;
      dropAlreadyBubbled = Boolean(edRes.bubbledToWatch);
    }

    if (!dropAlreadyBubbled && outerComposer && outerComposer !== editable) {
      const outerRes = await tryDropSingleTarget(file, outerComposer, editable, baseline, composerRoot, null);
      if (outerRes.result) return outerRes.result;
    }

    if (!editable && !outerComposer) {
      const fallbackRes = await tryDropSingleTarget(
        file,
        document.querySelector('main') || document.body,
        null,
        baseline,
        composerRoot,
        null
      );
      if (fallbackRes.result) return fallbackRes.result;
    }

    // 4. Slot de frame ou troca para "Frames"/"Ingredientes"
    const frameSlot = ctx0.all.find((el) => {
      if (!isVis(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.top < ctx0.vh * 0.4) return false;
      const lbl = norm(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`);
      return /\b(primeiro quadro|start frame|add start frame|adicionar imagem|add image|add frame|add_photo_alternate)\b/.test(
        lbl
      );
    });
    if (frameSlot) {
      const rSlotDrop = await tryDropSingleTarget(file, frameSlot, null, baseline, composerRoot, null);
      if (rSlotDrop.result) return rSlotDrop.result;
    }

    const modeSwitchBtn = ctx0.all.find((el) => {
      const tag = (el.tagName || '').toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      if (tag !== 'button' && role !== 'tab' && role !== 'combobox') return false;
      if (!isVis(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.top < ctx0.vh * 0.4) return false;
      const txt = norm(`${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''}`);
      return /\b(frames|frames para video|frames to video|imagem para video|image to video|ingredientes|ingredients)\b/.test(
        txt
      );
    });
    if (modeSwitchBtn) {
      clickSafe(modeSwitchBtn);
      await new Promise((r) => setTimeout(r, 380));
      const ctx1 = findChatContext();
      const frameInput = ctx1.bestInput || ctx1.hiddenPortalInput;
      if (frameInput) {
        const rFrameInput = await tryAttachOnceOnInput(file, frameInput, baseline, ctx1.composerRoot);
        if (rFrameInput) return rFrameInput;
      }
      const rFrameDrop = await tryDropSingleTarget(
        file,
        ctx1.outerComposer || ctx1.editable,
        ctx1.editable,
        baseline,
        ctx1.composerRoot,
        null
      );
      if (rFrameDrop.result) return rFrameDrop.result;
    }

    // 5. Último recurso: input[type="file"] portal oculto 0x0 no body/overlay
    if (hiddenPortalInput) {
      const rPortal = await tryAttachOnceOnInput(file, hiddenPortalInput, baseline, composerRoot);
      if (rPortal) return rPortal;
    }

    return {
      ok: Boolean(editable || bestInput),
      attached: false,
      previewDetected: false,
      method: 'unconfirmed',
      fileName: file.name,
      message: !editable
        ? 'Abra um Novo projeto no Google Flow para o editor aparecer antes de enviar a imagem.'
        : 'Tentei enviar a imagem para o chat do Flow, mas o editor não exibiu a miniatura. Mude no Flow para "Frames" ou "Ingredientes" e tente de novo.',
    };
  } finally {
    rootEl?.removeAttribute?.('data-orbiex-attach-inflight');
  }
}

async function sendSingleAttachToTab(tab, attachPayload) {
  const prep = await normalizeImagePayloadInWorker(attachPayload);
  if (!prep.ok) {
    return {
      ok: false,
      invalidImage: true,
      url: tab.url,
      fileName: attachPayload.fileName,
      version: EXT_VERSION,
      error: prep.error,
    };
  }
  const cleanPayload = prep.payload;
  const sig = `${tab.id}|${cleanPayload.fileName || ''}|${String(cleanPayload.base64Data || '').length}|${String(cleanPayload.base64Data || '').slice(0, 24)}`;
  const now = Date.now();
  if (attachInFlightPromise) {
    return attachInFlightPromise;
  }
  if (!cleanPayload.allowDuplicate && lastBgAttachKey === sig && now - lastBgAttachAt < 4500) {
    return {
      ok: true,
      attached: true,
      deduped: true,
      url: tab.url,
      fileName: cleanPayload.fileName,
      version: EXT_VERSION,
      message: `Imagem "${cleanPayload.fileName}" já foi enviada 1 única vez ao Google Flow.`,
    };
  }

  attachInFlightPromise = (async () => {
    let res = null;
    if (chrome.scripting?.executeScript) {
      try {
        const execOut = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: mainWorldAttachToFlow,
          args: [cleanPayload],
        });
        if (Array.isArray(execOut) && execOut[0]?.result && typeof execOut[0].result.ok === 'boolean') {
          res = execOut[0].result;
        }
      } catch {
        res = null;
      }
    }

    if (!res) {
      res = await sendToTabWithAutoInject(tab.id, {
        type: 'ORBIEX_ATTACH_IMAGE',
        payload: cleanPayload,
      });
    }

    if (res?.ok && (res.attached || res.previewDetected)) {
      lastBgAttachKey = sig;
      lastBgAttachAt = Date.now();
    }
    return res
      ? { ...res, url: tab.url, fileName: res.fileName || cleanPayload.fileName, version: EXT_VERSION }
      : { ok: false, version: EXT_VERSION, error: 'Sem resposta da aba ao anexar imagem.' };
  })();

  try {
    return await attachInFlightPromise;
  } finally {
    attachInFlightPromise = null;
  }
}

function isOrbiexUrl(url = '') {
  return /https?:\/\/([a-z0-9-]+\.)?orbiex\.io/i.test(url) || /http:\/\/localhost:/i.test(url);
}

function getKnownServiceKey(url = '', title = '') {
  if (!url || !/^https?:\/\//i.test(url) || isOrbiexUrl(url)) return '';
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const path = (u.pathname || '').toLowerCase();
    const ttl = String(title || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (
      host === 'flow.google' ||
      host.endsWith('.flow.google') ||
      host === 'flow.google.com' ||
      host.endsWith('.flow.google.com') ||
      host === 'labs.google' ||
      host.endsWith('.labs.google') ||
      host === 'labs.google.com' ||
      host.endsWith('.labs.google.com') ||
      host.includes('aitestkitchen') ||
      host.includes('videofx') ||
      (host.includes('google') && (path.includes('/flow') || path.includes('/fx') || path.includes('videofx'))) ||
      /\bgoogle\s*flow\b/i.test(ttl) ||
      (/\bflow\b/i.test(ttl) && (host.includes('google') || ttl.includes('veo') || ttl.includes('labs')))
    ) {
      if (path.includes('/whisk')) return 'google_whisk';
      if (path.includes('/musicfx')) return 'google_musicfx';
      if (path.includes('/imagefx')) return 'google_imagefx';
      return 'google_flow';
    }
    if (
      host === 'accounts.google.com' &&
      (url.toLowerCase().includes('labs.google') || url.toLowerCase().includes('flow.google'))
    ) {
      return 'google_flow';
    }
    if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      if (host.includes('seller')) return 'tiktok_seller';
      if (path.includes('/tiktokstudio/upload')) return 'tiktok_studio_upload';
      if (path.includes('/tiktokstudio')) return 'tiktok_studio';
      return 'tiktok';
    }
    if (host.includes('klingai.com') || /\bkling\b/i.test(ttl)) return 'kling';
    if (host.includes('hailuo') || /\bhailuo\b/i.test(ttl)) return 'hailuo';
    if (host.includes('lumalabs.ai') || /\bluma\b/i.test(ttl)) return 'luma';
    if (host.includes('runwayml.com') || /\brunway\b/i.test(ttl)) return 'runway';
    if (host.includes('midjourney.com') || /\bmidjourney\b/i.test(ttl)) return 'midjourney';
    if (host.includes('capcut.com') || /\bcapcut\b/i.test(ttl)) return 'capcut';
    if (host.includes('canva.com')) return 'canva';
    if (host.includes('elevenlabs.io')) return 'elevenlabs';
    if (host.includes('chatgpt.com') || host.includes('openai.com')) return 'chatgpt';
    if (host.includes('youtube.com')) return 'youtube';
    if (host.includes('instagram.com')) return 'instagram';
    if (host.includes('whatsapp.com')) return 'whatsapp';
    if (host.includes('mail.google.com')) return 'gmail';
    if (host.includes('shopee.')) return 'shopee';
    if (host.includes('mercadolivre.') || host.includes('mercadolibre.')) return 'mercadolivre';
    if (host.includes('amazon.')) return 'amazon';
    if (host.includes('cakto.')) return 'cakto';
    return '';
  } catch {
    return '';
  }
}

function getServiceKey(url = '', title = '') {
  const known = getKnownServiceKey(url, title);
  if (known) return known;
  if (!url || !/^https?:\/\//i.test(url) || isOrbiexUrl(url)) return '';
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    return host.split('.').slice(-2).join('.');
  } catch {
    return '';
  }
}

function getServiceKeyFromHint(hint = '') {
  const h = String(hint || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!h) return '';
  if (h.includes('flow') || h.includes('veo') || h.includes('labs')) return 'google_flow';
  if (h.includes('kling')) return 'kling';
  if (h.includes('hailuo') || h.includes('minimax')) return 'hailuo';
  if (h.includes('luma')) return 'luma';
  if (h.includes('runway')) return 'runway';
  if (h.includes('midjourney')) return 'midjourney';
  if (h.includes('capcut')) return 'capcut';
  if (h.includes('canva')) return 'canva';
  if (h.includes('seller')) return 'tiktok_seller';
  if (h.includes('studio')) return 'tiktok_studio';
  if (h.includes('tiktok')) return 'tiktok';
  if (h.includes('chatgpt')) return 'chatgpt';
  if (h.includes('youtube')) return 'youtube';
  if (h.includes('whatsapp') || h.includes('zap')) return 'whatsapp';
  return '';
}

async function ensureLoaded() {
  if (stateLoaded) return;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const res = await chrome.storage.local.get(STATE_KEY);
        const st = res?.[STATE_KEY];
        if (st && typeof st === 'object') {
          if (typeof st.orbiexTabId === 'number') orbiexTabId = st.orbiexTabId;
          if (typeof st.lastControlledTabId === 'number') lastControlledTabId = st.lastControlledTabId;
          if (st.serviceTabMap && typeof st.serviceTabMap === 'object') {
            serviceTabMap = { ...st.serviceTabMap };
          }
        }
      } catch {
        /* ignore */
      }
      stateLoaded = true;
    })();
  }
  await loadPromise;
}

async function saveState() {
  await ensureLoaded();
  try {
    await chrome.storage.local.set({
      [STATE_KEY]: { orbiexTabId, lastControlledTabId, serviceTabMap },
    });
  } catch {
    /* ignore */
  }
}

async function recordTab(tab, markAsLastControlled = true) {
  if (!tab || !tab.id) return;
  const tabUrl = tab.url || tab.pendingUrl || '';
  if (!tabUrl) return;
  await ensureLoaded();

  if (isOrbiexUrl(tabUrl)) {
    orbiexTabId = tab.id;
    await saveState();
    return;
  }
  if (/^https?:\/\//i.test(tabUrl)) {
    if (markAsLastControlled) lastControlledTabId = tab.id;
    const svc = getServiceKey(tabUrl, tab.title || '');
    if (svc) serviceTabMap[svc] = tab.id;
    await saveState();
  }
}

async function seedOpenTabsAndInjectBridge() {
  await ensureLoaded();
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      const tabUrl = tab.url || tab.pendingUrl || '';
      if (tab.id && isOrbiexUrl(tabUrl)) {
        orbiexTabId = tab.id;
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['orbiex-bridge.js'],
          });
        } catch {
          /* ignore */
        }
      } else if (tab.id && /^https?:\/\//i.test(tabUrl)) {
        const svc = getServiceKey(tabUrl, tab.title || '');
        if (svc && !serviceTabMap[svc]) {
          serviceTabMap[svc] = tab.id;
        }
      }
    }
    await saveState();
  } catch {
    /* ignore */
  }
}

chrome.runtime.onInstalled.addListener(() => {
  seedOpenTabsAndInjectBridge();
});
chrome.runtime.onStartup.addListener(() => {
  seedOpenTabsAndInjectBridge();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) return;
    recordTab(tab, true);
  });
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if ((changeInfo.url || changeInfo.status === 'complete') && tab) {
    recordTab(tab, Boolean(tab.active));
  }
});

function waitForTabComplete(tabId, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    const listener = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        setTimeout(finish, 60);
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) return;
      if (tab.status === 'complete') {
        clearTimeout(timer);
        setTimeout(finish, 30);
      }
    });
  });
}

async function focusTabAndWindow(tab) {
  if (!tab || !tab.id) return false;
  try {
    if (tab.windowId) {
      try {
        const win = await chrome.windows.get(tab.windowId);
        const upd = { focused: true };
        if (win?.state === 'minimized') upd.state = 'normal';
        await chrome.windows.update(tab.windowId, upd);
      } catch {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
    }
    await chrome.tabs.update(tab.id, { active: true });
    await new Promise((r) => setTimeout(r, 20));
    return true;
  } catch {
    return false;
  }
}

async function resolveTargetTab() {
  await ensureLoaded();

  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTabs[0] && activeTabs[0].id && !isOrbiexUrl(activeTabs[0].url || '')) {
    await recordTab(activeTabs[0], true);
    return activeTabs[0];
  }

  if (lastControlledTabId) {
    try {
      const tab = await chrome.tabs.get(lastControlledTabId);
      if (tab && tab.id && /^https?:\/\//i.test(tab.url || '') && !isOrbiexUrl(tab.url || '')) {
        await focusTabAndWindow(tab);
        return tab;
      }
    } catch {
      lastControlledTabId = null;
    }
  }

  const allTabs = await chrome.tabs.query({});
  const candidates = allTabs.filter(
    (t) => t.id && t.url && /^https?:\/\//i.test(t.url) && !isOrbiexUrl(t.url)
  );
  candidates.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const candidate = candidates[0] || null;
  if (candidate) {
    await recordTab(candidate, true);
    await focusTabAndWindow(candidate);
    return candidate;
  }

  return null;
}

async function findExistingServiceTab(targetUrl, hintText = '') {
  await ensureLoaded();
  const targetSvc = getKnownServiceKey(targetUrl, hintText) || getServiceKeyFromHint(hintText);
  const hintClean = String(hintText || '')
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stopWords = new Set([
    'para',
    'com',
    'aba',
    'aberta',
    'abrir',
    'voltar',
    'retornar',
    'site',
    'pagina',
    'novo',
    'projeto',
    'veo',
    'google',
  ]);
  const hintTokens = hintClean.split(' ').filter((w) => w.length >= 3 && !stopWords.has(w));
  const tabs = await chrome.tabs.query({});
  const preferredId = targetSvc ? serviceTabMap[targetSvc] : lastControlledTabId;

  const matchTab = (t) => {
    const openUrl = t.url || t.pendingUrl || '';
    if (!openUrl || !/^https?:\/\//i.test(openUrl) || isOrbiexUrl(openUrl)) return false;
    if (!targetUrl && !targetSvc && !hintClean) return true;

    const titleNorm = String(t.title || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const urlLower = openUrl.toLowerCase();
    const combined = `${urlLower} ${titleNorm}`;

    const openSvc = getKnownServiceKey(openUrl, t.title || '');
    if (targetSvc && openSvc) {
      return openSvc === targetSvc;
    }

    // Lembrar diretamente do tab.id salvo se ainda pertence ao serviço ou ainda não mudou para outro serviço conhecido
    if (preferredId && t.id === preferredId && (!openSvc || !targetSvc || openSvc === targetSvc)) {
      return true;
    }

    if (targetSvc === 'google_flow') {
      if (
        urlLower.includes('flow.google') ||
        urlLower.includes('labs.google') ||
        urlLower.includes('/tools/flow') ||
        urlLower.includes('aitestkitchen') ||
        urlLower.includes('videofx') ||
        /\bgoogle\s*flow\b/i.test(combined) ||
        (/\bflow\b/i.test(titleNorm) && (urlLower.includes('google') || !openSvc))
      ) {
        return true;
      }
    }

    if (hintClean && hintClean.length >= 3 && combined.includes(hintClean)) return true;
    if (hintTokens.length > 0 && hintTokens.every((tk) => combined.includes(tk))) return true;
    if (hintTokens.length > 0 && hintTokens.some((tk) => tk.length >= 4 && titleNorm.includes(tk))) return true;

    if (targetUrl && !targetSvc) {
      try {
        const a = new URL(openUrl);
        const b = new URL(targetUrl);
        const ha = a.hostname.replace(/^www\./i, '').toLowerCase();
        const hb = b.hostname.replace(/^www\./i, '').toLowerCase();
        return ha === hb;
      } catch {
        return false;
      }
    }
    return false;
  };

  const matching = tabs.filter((t) => t.id && matchTab(t));
  if (!matching.length) return null;

  const scoreTab = (t) => {
    const u = (t.url || t.pendingUrl || '').toLowerCase();
    let score = 0;
    if (u.includes('/project/') || u.includes('/editor') || u.includes('/create')) score += 2000;
    if (preferredId && t.id === preferredId) score += 1200;
    if (lastControlledTabId && t.id === lastControlledTabId) score += 800;
    score += Math.min(300, u.length);
    score += Math.floor((t.lastAccessed || 0) / 1000000);
    return score;
  };
  matching.sort((a, b) => scoreTab(b) - scoreTab(a));
  return matching[0];
}

async function sendToTabWithAutoInject(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['copilot-agent.js'],
    });
    await new Promise((r) => setTimeout(r, 45));
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 8192;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function getBaseFilename(filePath = '') {
  const clean = String(filePath || '').split(/[\\/]/).filter(Boolean).pop() || 'imagem-orbiex.jpg';
  return clean;
}

function inferImageMime(filePath = '', fallback = 'image/jpeg') {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) return 'image/heic';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return fallback;
}

function isImageDownloadItem(item) {
  if (!item || item.exists === false) return false;
  if (item.state && item.state !== 'complete') return false;
  const mime = String(item.mime || '').toLowerCase();
  const fname = String(item.filename || '').toLowerCase();
  const u = String(item.finalUrl || item.url || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  if (/\.(png|jpe?g|webp|gif|avif|bmp|heic|heif)(\?|#|$)/i.test(fname)) return true;
  if (/\.(png|jpe?g|webp|gif|avif|bmp)(\?|#|$)/i.test(u)) return true;
  return false;
}

function pathToFileUrl(localPath = '') {
  let normalized = String(localPath || '').replace(/\\/g, '/').trim();
  if (!normalized) return '';
  if (!normalized.startsWith('/')) normalized = '/' + normalized;
  return 'file://' + encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

function normalizeMatchText(s = '') {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectImageMagicMime(bytes) {
  if (!bytes || bytes.length < 4) return 'invalid';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    let brand = '';
    for (let i = 8; i < 12; i++) brand += String.fromCharCode(bytes[i]);
    if (/^(avif|avis)$/i.test(brand)) return 'image/avif';
    if (/^(heic|heix|mif1|msf1)$/i.test(brand)) return 'image/heic';
  }
  let head = '';
  for (let i = 0; i < Math.min(24, bytes.length); i++) head += String.fromCharCode(bytes[i]);
  if (/^\s*(<!doctype|<html|<svg|<xml|\{)/i.test(head)) return 'invalid';
  return '';
}

async function readDownloadItemBytes(item) {
  const fileName = getBaseFilename(item.filename || item.url || 'imagem.jpg');
  const fallbackMime = inferImageMime(item.filename || item.url, item.mime || 'image/jpeg');

  // 1. Tenta ler o arquivo físico local via file:// (funciona quando "Permitir acesso a URLs de arquivo" está ligado)
  const fileUrl = pathToFileUrl(item.filename || '');
  if (fileUrl) {
    try {
      const localResp = await fetch(fileUrl);
      if (localResp.ok) {
        const buf = await localResp.arrayBuffer();
        const magic = detectImageMagicMime(new Uint8Array(buf));
        if (buf.byteLength > 0 && magic !== 'invalid' && (magic || fallbackMime.startsWith('image/'))) {
          return {
            ok: true,
            base64Data: arrayBufferToBase64(buf),
            mimeType: magic || fallbackMime,
            fileName,
            source: 'local_file',
          };
        }
      }
    } catch {
      /* segue para URL remota se file:// estiver bloqueado no Chrome */
    }
  }

  // 2. Fallback direto via URL HTTP original — valida Content-Type e assinatura binária (NUNCA injeta HTML/erro como imagem!)
  const remoteUrl = item.finalUrl || item.url || '';
  if (/^https?:\/\//i.test(remoteUrl)) {
    try {
      const rResp = await fetch(remoteUrl);
      if (rResp.ok) {
        const ct = String(rResp.headers.get('content-type') || '').toLowerCase();
        if (ct && /text\/|html|json|xml|javascript|svg/i.test(ct)) {
          throw new Error('non_image_content_type');
        }
        const buf = await rResp.arrayBuffer();
        const magic = detectImageMagicMime(new Uint8Array(buf));
        if (buf.byteLength > 0 && magic && magic !== 'invalid') {
          return {
            ok: true,
            base64Data: arrayBufferToBase64(buf),
            mimeType: magic || (ct.includes('image/') ? ct.split(';')[0].trim() : fallbackMime),
            fileName,
            source: 'download_url',
          };
        }
      }
    } catch {
      /* URL expirada, privada ou HTML */
    }
  }

  return {
    ok: false,
    fileAccessBlocked: true,
    fileName,
    filePath: item.filename || '',
  };
}

async function ensureFlowTabAndProjectForAttach(openIfMissing = true) {
  let tab = await findExistingServiceTab(FLOW_DEFAULT_URL, 'Google Flow');
  if (tab?.id) {
    await recordTab(tab, true);
    await focusTabAndWindow(tab);
    if (tab.status !== 'complete') {
      await waitForTabComplete(tab.id, 5500);
    }
  } else if (openIfMissing) {
    tab = await chrome.tabs.create({ url: FLOW_DEFAULT_URL, active: true });
    if (tab?.id) {
      lastControlledTabId = tab.id;
      serviceTabMap.google_flow = tab.id;
      await saveState();
      await waitForTabComplete(tab.id, 8000);
      try {
        const updated = await chrome.tabs.get(tab.id);
        if (updated) {
          tab = updated;
          await recordTab(updated, true);
        }
      } catch {
        /* ignore */
      }
    }
  } else {
    tab = await resolveTargetTab();
  }

  if (!tab || !tab.id) return null;

  try {
    const startAt = Date.now();
    let clickedNew = false;
    while (Date.now() - startAt < 3200) {
      const inspect = await sendToTabWithAutoInject(tab.id, {
        type: 'ORBIEX_FAST_ACTION',
        payload: { actionType: 'inspect_flow' },
      });
      if (inspect?.ok && (inspect.hasPromptBox || inspect.hasFileInput)) {
        break;
      }
      if (!clickedNew && inspect?.ok && inspect.hasNewProjectButton) {
        clickedNew = true;
        await sendToTabWithAutoInject(tab.id, {
          type: 'ORBIEX_FAST_ACTION',
          payload: { actionType: 'click', target: inspect.newProjectLabel || 'Novo projeto' },
        });
      } else if (!clickedNew && Date.now() - startAt >= 1200) {
        break;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch {
    /* segue com envio normal */
  }
  return tab;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ensureLoaded();

    if (sender?.tab?.id && isOrbiexUrl(sender.tab.url || '')) {
      orbiexTabId = sender.tab.id;
      await saveState();
    }

    const type = msg?.type;
    const payload = msg?.payload || {};

    if (type === 'PING') {
      return { ok: true, version: EXT_VERSION };
    }

    if (type === 'LIST_OPEN_TABS') {
      const tabs = await chrome.tabs.query({});
      return {
        ok: true,
        version: EXT_VERSION,
        tabs: tabs
          .filter((t) => t.id && t.url && /^https?:\/\//i.test(t.url))
          .map((t) => ({
            id: t.id,
            title: t.title || '',
            url: t.url || '',
            serviceKey: getServiceKey(t.url || '', t.title || ''),
            lastAccessed: t.lastAccessed || 0,
          })),
      };
    }

    // Retorno direto por ID exato da aba (NUNCA cria aba nova!)
    if (type === 'FOCUS_TAB_BY_ID') {
      const tabId = Number(payload.tabId);
      if (!tabId) return { ok: false, version: EXT_VERSION, error: 'tabId inválido.' };
      try {
        const target = await chrome.tabs.get(tabId);
        if (!target || !target.id) {
          return { ok: false, version: EXT_VERSION, notFound: true, error: 'Aba não encontrada.' };
        }
        await recordTab(target, true);
        const focused = await focusTabAndWindow(target);
        if (!focused) {
          return { ok: false, version: EXT_VERSION, notFound: true, error: 'Não foi possível focar essa aba.' };
        }
        return {
          ok: true,
          version: EXT_VERSION,
          reused: true,
          tabId: target.id,
          url: target.url,
          title: target.title,
        };
      } catch {
        return { ok: false, version: EXT_VERSION, notFound: true, error: 'Aba fechada ou inacessível.' };
      }
    }

    // Retorno ESTRITO: NUNCA cria aba nova! Só procura e foca onde o usuário estava.
    if (type === 'FOCUS_EXISTING_TAB') {
      const url = String(payload.url || '').trim();
      const hint = String(payload.hint || '').trim();
      let target = null;

      if (url || hint) {
        target = await findExistingServiceTab(url, hint);
      }
      if (!target && !url && !hint) {
        target = await resolveTargetTab();
      }

      if (target && target.id) {
        await recordTab(target, true);
        await focusTabAndWindow(target);
        return {
          ok: true,
          version: EXT_VERSION,
          reused: true,
          tabId: target.id,
          url: target.url,
          title: target.title,
        };
      }

      const tabs = await chrome.tabs.query({});
      const externalTitles = tabs
        .filter((t) => t.url && /^https?:\/\//i.test(t.url) && !isOrbiexUrl(t.url))
        .map((t) => t.title || t.url)
        .slice(0, 6);

      return {
        ok: false,
        version: EXT_VERSION,
        notFound: true,
        openTabs: externalTitles,
        error: externalTitles.length
          ? `Não achei nenhuma aba de ${hint || 'Google Flow'} aberta agora. Abas abertas visíveis: ${externalTitles.join(', ')}.`
          : 'Não há nenhuma aba externa aberta além da Orbiex no momento.',
      };
    }

    if (type === 'FOCUS_PREVIOUS_TAB') {
      const targetTab = await resolveTargetTab();
      if (!targetTab) {
        return { ok: false, version: EXT_VERSION, error: 'Nenhuma aba anterior encontrada para retornar.' };
      }
      await focusTabAndWindow(targetTab);
      return {
        ok: true,
        version: EXT_VERSION,
        reused: true,
        tabId: targetTab.id,
        url: targetTab.url,
        title: targetTab.title,
      };
    }

    if (type === 'FOCUS_OR_OPEN_TAB' || type === 'OPEN_TAB') {
      const url = String(payload.url || '').trim();
      const hint = String(payload.hint || '').trim();
      const forceNewTab = Boolean(payload.forceNewTab);
      const returnOnly = Boolean(payload.returnOnly);
      const waitForLoad = Boolean(payload.waitForLoad);

      if (!forceNewTab) {
        const existing = await findExistingServiceTab(url, hint);
        if (existing && existing.id) {
          await recordTab(existing, true);
          await focusTabAndWindow(existing);
          return {
            ok: true,
            version: EXT_VERSION,
            reused: true,
            tabId: existing.id,
            url: existing.url,
            title: existing.title,
          };
        }

        if (returnOnly) {
          return {
            ok: false,
            version: EXT_VERSION,
            notFound: true,
            error: `Nenhuma aba aberta de ${hint || 'Google Flow'} foi encontrada para retornar (não abri uma nova para proteger seu progresso).`,
          };
        }
      }

      if (!url) return { ok: false, version: EXT_VERSION, error: 'URL vazia' };

      const tab = await chrome.tabs.create({ url, active: true });
      if (tab?.id) {
        lastControlledTabId = tab.id;
        const svc = getKnownServiceKey(url) || getServiceKey(url);
        if (svc) serviceTabMap[svc] = tab.id;
        await saveState();
        if (waitForLoad) {
          await waitForTabComplete(tab.id, 7500);
        } else {
          await new Promise((r) => setTimeout(r, 60));
        }
        try {
          const updated = await chrome.tabs.get(tab.id);
          if (updated) await recordTab(updated, true);
        } catch {
          /* ignore */
        }
      }
      return { ok: true, version: EXT_VERSION, reused: false, tabId: tab?.id, url };
    }

    if (type === 'OPEN_DOWNLOADS_FOLDER') {
      try {
        if (chrome.downloads && typeof chrome.downloads.showDefaultFolder === 'function') {
          chrome.downloads.showDefaultFolder();
          return { ok: true, version: EXT_VERSION, opened: 'os_downloads_folder' };
        }
      } catch {
        // fallback abaixo para chrome://downloads
      }
      await chrome.tabs.create({ url: 'chrome://downloads', active: true });
      return { ok: true, version: EXT_VERSION, opened: 'chrome_downloads' };
    }

    if (type === 'FOCUS_ORBIEX') {
      if (orbiexTabId) {
        try {
          const t = await chrome.tabs.get(orbiexTabId);
          if (t?.id && isOrbiexUrl(t.url || '')) {
            await focusTabAndWindow(t);
            return { ok: true, version: EXT_VERSION };
          }
        } catch {
          orbiexTabId = null;
        }
      }
      const tabs = await chrome.tabs.query({});
      const found = tabs.find((t) => isOrbiexUrl(t.url || ''));
      if (found?.id) {
        orbiexTabId = found.id;
        await saveState();
        await focusTabAndWindow(found);
        return { ok: true, version: EXT_VERSION };
      }
      await chrome.tabs.create({ url: 'https://www.orbiex.io/', active: true });
      return { ok: true, version: EXT_VERSION };
    }

    if (type === 'CAPTURE_SCREEN_CONTEXT') {
      const tab = await resolveTargetTab();
      if (!tab || !tab.id) {
        return { ok: false, version: EXT_VERSION, error: 'Nenhuma aba externa aberta.' };
      }
      if (!/^https?:\/\//i.test(tab.url || '')) {
        return { ok: false, version: EXT_VERSION, error: 'Aba interna do navegador não permite inspeção.' };
      }
      if (tab.status !== 'complete') {
        await waitForTabComplete(tab.id, 5000);
      }

      let scanRes = null;
      try {
        scanRes = await sendToTabWithAutoInject(tab.id, {
          type: 'ORBIEX_SCAN_SOM',
          payload: { showBadges: true },
        });
      } catch {
        scanRes = null;
      }

      let screenshot = null;
      try {
        await new Promise((r) => setTimeout(r, 25));
        screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: 'jpeg',
          quality: 60,
        });
      } catch {
        screenshot = null;
      }

      sendToTabWithAutoInject(tab.id, { type: 'ORBIEX_CLEAR_SOM' }).catch(() => {});

      return {
        ok: true,
        version: EXT_VERSION,
        url: tab.url,
        title: tab.title,
        screenshot,
        elements: scanRes?.elements || [],
        viewport: scanRes?.viewport || null,
      };
    }

    if (type === 'FAST_LOCAL_ACTION') {
      const tab = await resolveTargetTab();
      if (!tab || !tab.id) {
        return { ok: false, version: EXT_VERSION, tryVision: false, error: 'Nenhuma aba externa aberta.' };
      }
      if (!/^https?:\/\//i.test(tab.url || '')) {
        return { ok: false, version: EXT_VERSION, tryVision: false, error: 'Aba interna do navegador não permite automação.' };
      }
      if (tab.status !== 'complete') {
        await waitForTabComplete(tab.id, 4500);
      }
      const res = await sendToTabWithAutoInject(tab.id, {
        type: 'ORBIEX_FAST_ACTION',
        payload,
      });
      return res ? { ...res, version: EXT_VERSION } : { ok: false, tryVision: true, version: EXT_VERSION };
    }

    if (type === 'FETCH_AND_ATTACH_IMAGE') {
      const tab = payload.preferFlow
        ? await ensureFlowTabAndProjectForAttach(payload.openFlowIfMissing !== false)
        : await resolveTargetTab();
      if (!tab || !tab.id) {
        return { ok: false, version: EXT_VERSION, error: 'Nenhuma aba externa aberta para receber a imagem.' };
      }
      if (!/^https?:\/\//i.test(tab.url || '')) {
        return { ok: false, version: EXT_VERSION, error: 'Aba interna do navegador não permite anexo de imagem.' };
      }
      if (tab.status !== 'complete') {
        await waitForTabComplete(tab.id, 5500);
      }

      let base64Data = '';
      let mimeType = String(payload.mimeType || 'image/jpeg');
      const dataUrl = String(payload.dataUrl || '');
      const imageUrl = String(payload.imageUrl || '');

      const rawDataUrl =
        dataUrl.startsWith('data:') && dataUrl.includes('base64,')
          ? dataUrl
          : imageUrl.startsWith('data:') && imageUrl.includes('base64,')
          ? imageUrl
          : '';

      if (rawDataUrl) {
        const [hdr, b64] = rawDataUrl.split(';base64,');
        mimeType = hdr.replace('data:', '') || mimeType;
        base64Data = b64 || '';
      } else if (/^https?:\/\//i.test(imageUrl)) {
        const imgResp = await fetch(imageUrl);
        if (!imgResp.ok) {
          return { ok: false, version: EXT_VERSION, error: `Falha ao baixar imagem (${imgResp.status}).` };
        }
        const ct = String(imgResp.headers.get('content-type') || '').toLowerCase();
        if (ct && /text\/|html|json|xml|javascript|svg/i.test(ct)) {
          return { ok: false, version: EXT_VERSION, invalidImage: true, error: 'A URL da imagem retornou HTML/texto em vez de uma foto.' };
        }
        const buf = await imgResp.arrayBuffer();
        const magic = detectImageMagicMime(new Uint8Array(buf));
        if (magic === 'invalid' || !buf.byteLength) {
          return { ok: false, version: EXT_VERSION, invalidImage: true, error: 'Arquivo de imagem inválido ou vazio.' };
        }
        mimeType = magic || (ct && ct.includes('image/') ? ct.split(';')[0].trim() : mimeType);
        base64Data = arrayBufferToBase64(buf);
      } else {
        return { ok: false, version: EXT_VERSION, error: 'URL ou dados da imagem inválidos.' };
      }

      return sendSingleAttachToTab(tab, {
        base64Data,
        mimeType,
        fileName: payload.fileName || 'orbiex-produto.jpg',
        promptFieldHint: payload.promptFieldHint || 'prompt',
        allowDuplicate: Boolean(payload.allowDuplicate),
      });
    }

    if (type === 'LIST_RECENT_DOWNLOADS') {
      if (!chrome.downloads?.search) {
        return { ok: false, version: EXT_VERSION, needsUpdate: true, error: 'Permissão downloads indisponível nesta extensão.' };
      }
      const rawItems = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 40 });
      const images = rawItems.filter(isImageDownloadItem).slice(0, 15).map((item) => ({
        id: item.id,
        fileName: getBaseFilename(item.filename || item.url),
        filePath: item.filename || '',
        mime: inferImageMime(item.filename, item.mime || 'image/jpeg'),
        startTime: item.startTime || '',
        fileSize: item.fileSize || 0,
      }));
      return { ok: true, version: EXT_VERSION, items: images };
    }

    if (type === 'ATTACH_LATEST_DOWNLOAD') {
      if (!chrome.downloads?.search) {
        return { ok: false, version: EXT_VERSION, needsLocalPermission: true, error: 'Permissão downloads ausente.' };
      }
      const rawItems = await chrome.downloads.search({ orderBy: ['-startTime'], limit: 40 });
      const images = rawItems.filter(isImageDownloadItem);
      if (!images.length) {
        return {
          ok: false,
          version: EXT_VERSION,
          needsLocalPermission: true,
          noDownloads: true,
          error: 'Não há nenhuma imagem recente no histórico de downloads do Chrome.',
        };
      }

      let chosen = null;
      const queryNorm = normalizeMatchText(payload.query || '');
      const indexOneBased = Math.max(1, parseInt(String(payload.index || 1), 10) || 1);

      if (queryNorm) {
        const tokens = queryNorm.split(' ').filter((t) => t.length >= 2);
        let bestScore = 0;
        for (const it of images) {
          const hay = normalizeMatchText(`${getBaseFilename(it.filename)} ${it.url}`);
          let sc = hay.includes(queryNorm) ? 20 : 0;
          for (const tok of tokens) {
            if (hay.includes(tok)) sc += 5;
          }
          if (sc > bestScore) {
            bestScore = sc;
            chosen = it;
          }
        }
      }
      if (!chosen) {
        chosen = images[indexOneBased - 1] || images[0];
      }

      const readRes = await readDownloadItemBytes(chosen);
      if (!readRes.ok) {
        return {
          ok: false,
          version: EXT_VERSION,
          needsLocalPermission: true,
          fileAccessBlocked: true,
          fileName: readRes.fileName,
          filePath: readRes.filePath,
          error: `Localizei "${readRes.fileName}" nos seus downloads, mas o Chrome ainda precisa de permissão única para ler o arquivo local.`,
        };
      }

      const tab = await ensureFlowTabAndProjectForAttach(payload.openFlowIfMissing !== false);
      if (!tab || !tab.id) {
        return { ok: false, version: EXT_VERSION, error: 'Não foi possível abrir nem localizar o Google Flow.' };
      }

      const singleRes = await sendSingleAttachToTab(tab, {
        base64Data: readRes.base64Data,
        mimeType: readRes.mimeType,
        fileName: readRes.fileName,
        promptFieldHint: 'prompt',
        allowDuplicate: Boolean(payload.allowDuplicate),
      });
      return singleRes?.ok ? { ...singleRes, source: readRes.source } : singleRes;
    }

    if (type === 'EXECUTE_GROUNDED') {
      const tab = await resolveTargetTab();
      if (!tab || !tab.id) {
        return { ok: false, version: EXT_VERSION, error: 'Nenhuma aba externa aberta.' };
      }
      const res = await sendToTabWithAutoInject(tab.id, {
        type: 'ORBIEX_EXECUTE_GROUNDED',
        payload,
      });
      return res || { ok: false, error: 'Sem resposta ao executar ação.' };
    }

    if (type === 'INTERACT_PAGE') {
      const tab = await resolveTargetTab();
      if (!tab || !tab.id) {
        return {
          ok: false,
          version: EXT_VERSION,
          error: 'Nenhuma aba externa aberta para interagir. Peça primeiro para abrir o site desejado.',
        };
      }
      if (!/^https?:\/\//i.test(tab.url || '')) {
        return { ok: false, version: EXT_VERSION, error: 'Esta página interna do navegador não permite automação.' };
      }
      if (tab.status !== 'complete') {
        await waitForTabComplete(tab.id, 6000);
      }

      const result = await sendToTabWithAutoInject(tab.id, {
        type: 'ORBIEX_DOM_ACTION',
        payload,
      });
      return result || { ok: false, error: 'Sem resposta da página' };
    }

    return { ok: false, error: 'Comando desconhecido' };
  })()
    .then((res) => sendResponse(res))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

  return true;
});
