import {
  copilotAttachImage,
  copilotAttachLatestDownload,
  copilotSmartAction,
} from './copilotBridge';

export interface LocalImageRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  lastModified: number;
  dataUrl: string;
  source: 'folder' | 'picker' | 'download';
}

export interface VaultMediaLookupResult {
  ok: boolean;
  image?: LocalImageRecord;
  source?: 'folder' | 'vault';
  folderName?: string;
  needsPermission?: boolean;
  needsReauthorize?: boolean;
  totalVaultImages?: number;
  error?: string;
}

interface HandlePermissionCapable {
  name: string;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  values?: () => AsyncIterable<FileSystemHandle>;
}

const DB_NAME = 'orbiex_local_media_db_v1';
const DB_VERSION = 1;
const STORE_HANDLES = 'handles';
const STORE_IMAGES = 'images';
const FOLDER_KEY = 'authorized_media_folder';
const MAX_STORED_IMAGES = 28;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|avif|bmp|heic|heif)$/i;

export function isDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  const plat = navigator.platform || ua;
  return navigator.maxTouchPoints > 1 && /Macintosh|MacIntel/i.test(plat) && !/Chrome\//i.test(ua);
}

function normalizeText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_HANDLES)) {
          db.createObjectStore(STORE_HANDLES);
        }
        if (!db.objectStoreNames.contains(STORE_IMAGES)) {
          db.createObjectStore(STORE_IMAGES, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetHandle(): Promise<HandlePermissionCapable | null> {
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_HANDLES, 'readonly');
      const req = tx.objectStore(STORE_HANDLES).get(FOLDER_KEY);
      req.onsuccess = () => resolve((req.result as HandlePermissionCapable) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSetHandle(handle: unknown): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_HANDLES, 'readwrite');
      tx.objectStore(STORE_HANDLES).put(handle, FOLDER_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbGetAllImages(): Promise<LocalImageRecord[]> {
  const db = await openMediaDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_IMAGES, 'readonly');
      const req = tx.objectStore(STORE_IMAGES).getAll();
      req.onsuccess = () => {
        const list = Array.isArray(req.result) ? (req.result as LocalImageRecord[]) : [];
        list.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
        resolve(list);
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPutImages(newRecords: LocalImageRecord[]): Promise<void> {
  if (!newRecords.length) return;
  const db = await openMediaDb();
  if (!db) return;
  const existing = await idbGetAllImages();
  const mergedMap = new Map<string, LocalImageRecord>();
  for (const r of [...newRecords, ...existing]) {
    const key = `${r.name}_${r.size}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, r);
    }
  }
  const trimmed = Array.from(mergedMap.values())
    .sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))
    .slice(0, MAX_STORED_IMAGES);

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_IMAGES, 'readwrite');
      const store = tx.objectStore(STORE_IMAGES);
      store.clear();
      for (const item of trimmed) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Falha ao ler arquivo local.'));
    reader.readAsDataURL(file);
  });
}

async function toVaultRecord(file: File, source: 'folder' | 'picker' | 'download'): Promise<LocalImageRecord> {
  const dataUrl = await fileToDataUrl(file);
  return {
    id: `${source}_${file.lastModified}_${file.size}_${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || 'imagem-orbiex.jpg',
    mimeType: file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'),
    size: file.size || 0,
    lastModified: file.lastModified || Date.now(),
    dataUrl,
    source,
  };
}

function matchBestImageRecord<T extends { name: string }>(
  items: T[],
  query?: string,
  index = 1
): T | null {
  if (!items.length) return null;
  const qNorm = normalizeText(query || '');
  if (qNorm && !/^(ultima|ultimo|recente|mais recente|last|latest|foto|imagem|galeria|download)$/i.test(qNorm)) {
    const tokens = qNorm.split(' ').filter((t) => t.length >= 2);
    let best: T | null = null;
    let bestScore = 0;
    for (const it of items) {
      const hay = normalizeText(it.name);
      let sc = hay.includes(qNorm) ? 20 : 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) sc += 5;
      }
      if (sc > bestScore) {
        bestScore = sc;
        best = it;
      }
    }
    if (best && bestScore > 0) return best;
  }
  const idx = Math.max(0, (index || 1) - 1);
  return items[idx] || items[0];
}

async function scanDirectoryImages(dirHandle: HandlePermissionCapable): Promise<File[]> {
  if (!dirHandle.values) return [];
  const collected: File[] = [];
  const MAX_SCAN = 160;

  async function walkDir(handle: HandlePermissionCapable, depth: number) {
    if (!handle.values || collected.length >= MAX_SCAN) return;
    for await (const entry of handle.values()) {
      if (collected.length >= MAX_SCAN) break;
      if (entry.name.startsWith('.')) continue;
      if (entry.kind === 'file') {
        const fh = entry as FileSystemFileHandle;
        try {
          const f = await fh.getFile();
          if (f.type.startsWith('image/') || IMAGE_EXT_RE.test(f.name)) {
            collected.push(f);
          }
        } catch {
          /* ignora arquivo sem permissão */
        }
      } else if (entry.kind === 'directory' && depth < 1) {
        await walkDir(entry as unknown as HandlePermissionCapable, depth + 1);
      }
    }
  }

  await walkDir(dirHandle, 0);
  collected.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
  return collected;
}

export async function getLocalMediaSummary(): Promise<{
  hasFolder: boolean;
  folderName?: string;
  folderPermission?: 'granted' | 'prompt' | 'denied';
  savedCount: number;
}> {
  const [handle, imgs] = await Promise.all([idbGetHandle(), idbGetAllImages()]);
  let folderPermission: 'granted' | 'prompt' | 'denied' | undefined;
  if (handle?.queryPermission) {
    try {
      folderPermission = await handle.queryPermission({ mode: 'read' });
    } catch {
      folderPermission = 'prompt';
    }
  }
  return {
    hasFolder: Boolean(handle),
    folderName: handle?.name,
    folderPermission,
    savedCount: imgs.length,
  };
}

/**
 * Solicita ao usuário autorização ÚNICA para uma pasta local (Downloads / Imagens / Criativos).
 * Se o navegador bloquear a pasta raiz Downloads por restrição de sistema, sinaliza fallback limpo.
 */
export async function requestAuthorizedMediaFolder(): Promise<{
  ok: boolean;
  folderName?: string;
  importedCount: number;
  fallbackToFilePicker?: boolean;
  error?: string;
}> {
  if (!isDirectoryPickerSupported()) {
    return {
      ok: false,
      importedCount: 0,
      fallbackToFilePicker: true,
      error: 'Este navegador não suporta autorização permanente de pasta; use o seletor de Galeria/Arquivos.',
    };
  }

  try {
    const showDir = (
      window as unknown as {
        showDirectoryPicker: (opts?: Record<string, unknown>) => Promise<HandlePermissionCapable>;
      }
    ).showDirectoryPicker;

    const handle = await showDir({
      id: 'orbiex-media-vault',
      mode: 'read',
      startIn: 'downloads',
    });

    if (handle.requestPermission) {
      const perm = await handle.requestPermission({ mode: 'read' });
      if (perm !== 'granted') {
        return { ok: false, importedCount: 0, error: 'Permissão à pasta não foi concedida.' };
      }
    }

    await idbSetHandle(handle);
    const files = await scanDirectoryImages(handle);
    if (files.length > 0) {
      const topRecent = await Promise.all(files.slice(0, 6).map((f) => toVaultRecord(f, 'folder')));
      await idbPutImages(topRecent);
    }

    return {
      ok: true,
      folderName: handle.name,
      importedCount: files.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    const blockedSystemDir = /sensitive|system|abort/i.test(msg);
    return {
      ok: false,
      importedCount: 0,
      fallbackToFilePicker: blockedSystemDir,
      error: blockedSystemDir
        ? 'O Chrome bloqueou selecionar a raiz inteira ou a escolha foi cancelada. Você pode escolher uma subpasta (ex.: Imagens ou Downloads/Produtos) ou selecionar fotos direto da Galeria/Downloads.'
        : msg || 'Não foi possível autorizar a pasta.',
    };
  }
}

export async function reauthorizeSavedFolder(): Promise<boolean> {
  const handle = await idbGetHandle();
  if (!handle?.requestPermission) return false;
  try {
    const res = await handle.requestPermission({ mode: 'read' });
    return res === 'granted';
  } catch {
    return false;
  }
}

/**
 * Abre o seletor nativo do celular (Galeria / Arquivos) ou desktop para selecionar 1 ou mais imagens
 * e salva automaticamente no cofre local da Orbiex para reuso instantâneo.
 */
export async function pickImagesFromDevice(opts?: { multiple?: boolean }): Promise<{
  ok: boolean;
  images: LocalImageRecord[];
  error?: string;
}> {
  if (typeof document === 'undefined') {
    return { ok: false, images: [], error: 'Ambiente sem DOM.' };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = opts?.multiple !== false;
    input.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';

    let settled = false;
    const finish = (res: { ok: boolean; images: LocalImageRecord[]; error?: string }) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('focus', onWindowFocusBack);
      try {
        if (input.parentElement) input.parentElement.removeChild(input);
      } catch {
        /* ignore */
      }
      resolve(res);
    };

    const onWindowFocusBack = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish({ ok: false, images: [], error: 'Nenhuma imagem selecionada.' });
        }
      }, 650);
    };

    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []).filter(
        (f) => f.type.startsWith('image/') || IMAGE_EXT_RE.test(f.name)
      );
      if (!files.length) {
        finish({ ok: false, images: [], error: 'Nenhuma imagem selecionada.' });
        return;
      }
      files.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
      try {
        const records = await Promise.all(files.slice(0, 15).map((f) => toVaultRecord(f, 'picker')));
        await idbPutImages(records);
        finish({ ok: true, images: records });
      } catch (err) {
        finish({
          ok: false,
          images: [],
          error: err instanceof Error ? err.message : 'Falha ao processar imagens escolhidas.',
        });
      }
    });

    window.addEventListener('focus', onWindowFocusBack);
    document.body.appendChild(input);
    input.click();
  });
}

export async function saveDataUrlToVault(
  name: string,
  mimeType: string,
  dataUrl: string,
  source: 'download' | 'picker' = 'download'
): Promise<LocalImageRecord> {
  const rec: LocalImageRecord = {
    id: `${source}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: name || 'imagem-orbiex.jpg',
    mimeType: mimeType || 'image/jpeg',
    size: dataUrl.length,
    lastModified: Date.now(),
    dataUrl,
    source,
  };
  await idbPutImages([rec]);
  return rec;
}

/**
 * Busca a imagem local mais recente (ou correspondente ao pedido) da Pasta Autorizada
 * ou do cofre de fotos importadas da Galeria/Celular.
 */
export async function getLatestLocalMedia(opts?: {
  query?: string;
  index?: number;
}): Promise<VaultMediaLookupResult> {
  const handle = await idbGetHandle();
  if (handle) {
    let perm: 'granted' | 'prompt' | 'denied' = 'prompt';
    try {
      perm = handle.queryPermission ? await handle.queryPermission({ mode: 'read' }) : 'granted';
    } catch {
      perm = 'prompt';
    }

    if (perm === 'granted') {
      try {
        const files = await scanDirectoryImages(handle);
        const picked = matchBestImageRecord(files, opts?.query, opts?.index || 1);
        if (picked) {
          const rec = await toVaultRecord(picked, 'folder');
          return {
            ok: true,
            source: 'folder',
            folderName: handle.name,
            image: rec,
          };
        }
      } catch {
        /* fallback para cofre salvo */
      }
    } else if (perm === 'prompt') {
      return {
        ok: false,
        needsReauthorize: true,
        folderName: handle.name,
        error: `Clique 1 vez para reativar a permissão da pasta "${handle.name}".`,
      };
    }
  }

  const vaultImages = await idbGetAllImages();
  if (vaultImages.length > 0) {
    const picked = matchBestImageRecord(vaultImages, opts?.query, opts?.index || 1);
    if (picked) {
      return {
        ok: true,
        source: 'vault',
        image: picked,
        totalVaultImages: vaultImages.length,
      };
    }
  }

  return {
    ok: false,
    needsPermission: true,
    totalVaultImages: 0,
    error: 'Nenhuma pasta local ou foto da galeria foi autorizada ainda.',
  };
}

export async function dataUrlToFile(image: LocalImageRecord): Promise<File> {
  const res = await fetch(image.dataUrl);
  const blob = await res.blob();
  return new File([blob], image.name || 'orbiex-imagem.jpg', {
    type: image.mimeType || blob.type || 'image/jpeg',
    lastModified: image.lastModified || Date.now(),
  });
}

async function dataUrlToPngBlob(dataUrl: string): Promise<Blob> {
  if (dataUrl.startsWith('data:image/png')) {
    const res = await fetch(dataUrl);
    return res.blob();
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Canvas indisponível'));
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha PNG'))), 'image/png');
    };
    img.onerror = () => reject(new Error('Falha ao carregar imagem para cópia'));
    img.src = dataUrl;
  });
}

export async function copyLocalImageToClipboard(image: LocalImageRecord): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return false;
  }
  try {
    const pngBlob = await dataUrlToPngBlob(image.dataUrl);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  } catch {
    return false;
  }
}

export async function shareLocalImageOnMobile(image: LocalImageRecord): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  try {
    const file = await dataUrlToFile(image);
    if (navigator.canShare && !navigator.canShare({ files: [file] })) return false;
    await navigator.share({
      files: [file],
      title: image.name,
      text: 'Imagem pronta para o Google Flow',
    });
    return true;
  } catch {
    return false;
  }
}

export interface LocalMediaDeliverResult {
  ok: boolean;
  attachedInFlow?: boolean;
  mobileReady?: boolean;
  needsMediaPermission?: boolean;
  permissionMode?: 'grant' | 'reauthorize';
  folderName?: string;
  fileAccessBlocked?: boolean;
  blockedFileName?: string;
  image?: LocalImageRecord;
  fileName?: string;
  flowUrl?: string;
  copiedToClipboard?: boolean;
  summary: string;
}

export async function attachImageRecordToFlow(
  image: LocalImageRecord,
  opts: { hasExtension: boolean; promptText?: string }
): Promise<LocalMediaDeliverResult> {
  if (opts.hasExtension) {
    const attachRes = await copilotAttachImage({
      dataUrl: image.dataUrl,
      mimeType: image.mimeType,
      fileName: image.name,
      promptFieldHint: 'prompt',
      preferFlow: true,
      openFlowIfMissing: true,
    });

    if (attachRes.ok) {
      if (opts.promptText) {
        await copilotSmartAction({
          actionType: 'type',
          target: 'campo de prompt do Google Flow',
          textToType: opts.promptText,
          clickAfter: 'Gerar',
          pressEnter: true,
        });
      }
      return {
        ok: true,
        attachedInFlow: true,
        image,
        fileName: image.name,
        flowUrl: attachRes.url,
        summary: `Imagem "${image.name}" pega do armazenamento local e entregue direto dentro do Google Flow!`,
      };
    }

    return {
      ok: false,
      image,
      fileName: image.name,
      flowUrl: attachRes.url,
      summary: attachRes.error || `Selecionei "${image.name}", mas não consegui anexar na aba do Google Flow agora.`,
    };
  }

  const copied = await copyLocalImageToClipboard(image);
  return {
    ok: true,
    attachedInFlow: false,
    mobileReady: true,
    image,
    fileName: image.name,
    copiedToClipboard: copied,
    summary: copied
      ? `Separei a imagem "${image.name}" da sua galeria e copiei para você colar ou enviar direto no Google Flow pelo cartão na tela.`
      : `Separei a imagem "${image.name}" da sua galeria no cartão na tela para enviar ou compartilhar direto com o Google Flow.`,
  };
}

/**
 * Busca a última imagem baixada (via Chrome Downloads na extensão v2.6 OU via Pasta Autorizada / Galeria no IndexedDB)
 * e entrega automaticamente no Google Flow.
 */
export async function deliverLocalMediaToFlow(opts: {
  query?: string;
  index?: number;
  hasExtension: boolean;
  promptText?: string;
}): Promise<LocalMediaDeliverResult> {
  let fileAccessBlocked = false;
  let blockedFileName = '';

  // 1. Desktop com Extensão v2.6+: tenta direto no histórico de downloads do Chrome sem pedir nada ao usuário
  if (opts.hasExtension) {
    const dlRes = await copilotAttachLatestDownload({
      query: opts.query,
      index: opts.index || 1,
      openFlowIfMissing: true,
    });

    if (dlRes.ok && (dlRes.attached || dlRes.previewDetected)) {
      if (opts.promptText) {
        await copilotSmartAction({
          actionType: 'type',
          target: 'campo de prompt do Google Flow',
          textToType: opts.promptText,
          clickAfter: 'Gerar',
          pressEnter: true,
        });
      }
      return {
        ok: true,
        attachedInFlow: true,
        fileName: dlRes.fileName,
        flowUrl: dlRes.url,
        summary: dlRes.previewDetected
          ? `Peguei sua imagem baixada "${dlRes.fileName || 'recente'}" e já joguei direto dentro do Google Flow!`
          : dlRes.message || `Enviei "${dlRes.fileName || 'imagem'}" para o Google Flow!`,
      };
    }

    if (dlRes.ok && !dlRes.attached) {
      // Encontrou o download e tentou injetar, mas o Flow não confirmou miniatura: informa de forma transparente sem fingir sucesso
      return {
        ok: false,
        attachedInFlow: false,
        fileName: dlRes.fileName,
        flowUrl: dlRes.url,
        summary:
          dlRes.message ||
          `Tentei anexar "${dlRes.fileName || 'imagem'}" no Google Flow, mas a miniatura não apareceu. Confira se está em Novo projeto / Frames e tente de novo.`,
      };
    }

    if (dlRes.uploadRejectedByFlow || dlRes.invalidImage || (!dlRes.ok && !dlRes.fileAccessBlocked && !dlRes.noDownloads && dlRes.error)) {
      return {
        ok: false,
        fileName: dlRes.fileName,
        flowUrl: dlRes.url,
        summary:
          dlRes.error ||
          'Não foi possível anexar essa imagem no Google Flow agora. Confira se a aba do Flow está aberta em Novo projeto.',
      };
    }

    fileAccessBlocked = Boolean(dlRes.fileAccessBlocked);
    blockedFileName = String(dlRes.fileName || '');
  }

  // 2. Fallback inteligente: Pasta Autorizada (PC) ou Cofre da Galeria (Celular / PC) no IndexedDB
  const vault = await getLatestLocalMedia({
    query: opts.query,
    index: opts.index || 1,
  });

  if (vault.ok && vault.image) {
    return attachImageRecordToFlow(vault.image, {
      hasExtension: opts.hasExtension,
      promptText: opts.promptText,
    });
  }

  return {
    ok: false,
    needsMediaPermission: true,
    permissionMode: vault.needsReauthorize ? 'reauthorize' : 'grant',
    folderName: vault.folderName,
    fileAccessBlocked,
    blockedFileName,
    summary: opts.hasExtension
      ? 'Abri na tela o botão para você autorizar sua pasta de imagens ou escolher a foto uma vez; assim que aceitar, já jogo direto no Google Flow.'
      : 'Abri na tela o botão para você selecionar suas fotos da galeria do celular uma vez; assim que escolher, deixo pronta para enviar no Google Flow.',
  };
}
