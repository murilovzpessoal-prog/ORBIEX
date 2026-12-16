import React, { useEffect, useState } from 'react';

const MAX_THUMB_CACHE = 160;
const INLINE_THRESHOLD_CHARS = 28_000;
const thumbCache = new Map<string, string>();
const inFlightThumbs = new Map<string, Promise<string>>();

type QueueTask = () => void;
const thumbQueue: QueueTask[] = [];
let activeThumbWorkers = 0;
const MAX_CONCURRENT_THUMB_WORKERS = 2;

function setBoundedCache(key: string, value: string): void {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, value);
  if (thumbCache.size > MAX_THUMB_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (oldest) thumbCache.delete(oldest);
  }
}

function pumpThumbQueue(): void {
  while (activeThumbWorkers < MAX_CONCURRENT_THUMB_WORKERS && thumbQueue.length > 0) {
    const next = thumbQueue.shift();
    if (!next) break;
    activeThumbWorkers++;
    next();
  }
}

/**
 * Downscales an inline giant base64 data:image URI into a compact JPEG thumbnail
 * (<= maxSide px) inside a concurrency-bounded queue so mobile WebKit never decodes
 * dozens of multi-megabyte textures at once.
 */
export function compactInlineImage(src: string, maxSide = 380, quality = 0.74): Promise<string> {
  if (!src) return Promise.resolve('');
  if (!src.startsWith('data:image/') || src.length <= INLINE_THRESHOLD_CHARS) {
    return Promise.resolve(src);
  }
  const cacheKey = `${maxSide}:${src.slice(0, 64)}:${src.length}`;
  const cached = thumbCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  const pending = inFlightThumbs.get(cacheKey);
  if (pending) return pending;

  const promise = new Promise<string>((resolve) => {
    const run = () => {
      if (typeof document === 'undefined' || typeof Image === 'undefined') {
        activeThumbWorkers = Math.max(0, activeThumbWorkers - 1);
        pumpThumbQueue();
        resolve(src);
        return;
      }

      const img = new Image();
      let settled = false;
      const finish = (result: string) => {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        try {
          img.src = '';
        } catch {
          // ignore
        }
        inFlightThumbs.delete(cacheKey);
        activeThumbWorkers = Math.max(0, activeThumbWorkers - 1);
        pumpThumbQueue();
        resolve(result);
      };

      const safetyTimer = window.setTimeout(() => finish(src), 2500);

      img.onload = () => {
        window.clearTimeout(safetyTimer);
        try {
          const nw = img.naturalWidth || img.width;
          const nh = img.naturalHeight || img.height;
          if (!nw || !nh) {
            finish(src);
            return;
          }
          let w = nw;
          let h = nh;
          if (w > maxSide || h > maxSide) {
            if (w >= h) {
              h = Math.max(1, Math.round((h * maxSide) / w));
              w = maxSide;
            } else {
              w = Math.max(1, Math.round((w * maxSide) / h));
              h = maxSide;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            canvas.width = 0;
            canvas.height = 0;
            finish(src);
            return;
          }
          ctx.fillStyle = '#0d0c0a';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL('image/jpeg', quality);
          canvas.width = 0;
          canvas.height = 0;
          const compact = out && out.length < src.length ? out : src;
          setBoundedCache(cacheKey, compact);
          finish(compact);
        } catch {
          finish(src);
        }
      };

      img.onerror = () => {
        window.clearTimeout(safetyTimer);
        finish(src);
      };

      img.src = src;
    };

    thumbQueue.push(run);
    pumpThumbQueue();
  });

  inFlightThumbs.set(cacheKey, promise);
  return promise;
}

/**
 * Compresses a user-selected File (such as a 12MP mobile camera photo) into a
 * bounded JPEG data URL before holding it in React state or sending to an API.
 */
export function compressImageFile(file: File, maxSide = 820, quality = 0.84): Promise<string> {
  return new Promise((resolve, reject) => {
    const readFallback = () => {
      if (file.size > 4_500_000) {
        reject(new Error('Imagem muito grande. Escolha uma foto menor ou em JPG/PNG.'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('Falha ao ler arquivo de imagem.'));
      reader.readAsDataURL(file);
    };

    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof document === 'undefined') {
      readFallback();
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    let done = false;

    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      try {
        img.src = '';
      } catch {
        // ignore
      }
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // ignore
      }
    };

    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      cleanup();
      readFallback();
    }, 5000);

    img.onload = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      try {
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (!width || !height) {
          cleanup();
          readFallback();
          return;
        }
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.max(1, Math.round((height * maxSide) / width));
            width = maxSide;
          } else {
            width = Math.max(1, Math.round((width * maxSide) / height));
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          canvas.width = 0;
          canvas.height = 0;
          cleanup();
          readFallback();
          return;
        }
        ctx.fillStyle = '#0d0c0a';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const result = canvas.toDataURL('image/jpeg', quality);
        canvas.width = 0;
        canvas.height = 0;
        cleanup();
        resolve(result);
      } catch {
        cleanup();
        readFallback();
      }
    };

    img.onerror = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      cleanup();
      readFallback();
    };

    img.src = objectUrl;
  });
}

export function useCompactImageSrc(src: string, maxSide = 380): string {
  const needsCompact = Boolean(src && src.startsWith('data:image/') && src.length > INLINE_THRESHOLD_CHARS);
  const cacheKey = needsCompact ? `${maxSide}:${src.slice(0, 64)}:${src.length}` : '';

  const [resolved, setResolved] = useState<string>(() => {
    if (!src) return '';
    if (!needsCompact) return src;
    return thumbCache.get(cacheKey) || '';
  });

  useEffect(() => {
    let active = true;
    if (!src) {
      setResolved('');
      return () => {
        active = false;
      };
    }
    if (!needsCompact) {
      setResolved(src);
      return () => {
        active = false;
      };
    }
    const cached = thumbCache.get(cacheKey);
    if (cached) {
      setResolved(cached);
      return () => {
        active = false;
      };
    }
    setResolved('');
    compactInlineImage(src, maxSide).then((compact) => {
      if (active) setResolved(compact || src);
    });
    return () => {
      active = false;
    };
  }, [src, needsCompact, cacheKey, maxSide]);

  return resolved;
}

interface SafeCatalogImageProps {
  src: string;
  alt: string;
  className?: string;
  maxSide?: number;
  eager?: boolean;
}

/**
 * Renders catalog thumbnails safely with async decoding, bounded inline base64
 * downscaling, and a clean placeholder if an image is loading or unavailable.
 */
export const SafeCatalogImage: React.FC<SafeCatalogImageProps> = ({
  src,
  alt,
  className = 'h-full w-full object-cover object-center',
  maxSide = 380,
  eager = false,
}) => {
  const displaySrc = useCompactImageSrc(src, maxSide);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#141310] text-[11px] font-bold uppercase tracking-wider text-white/35">
        Prévia indisponível
      </div>
    );
  }

  if (!displaySrc) {
    return <div className="h-full w-full animate-pulse bg-[#141310]" aria-label={alt} />;
  }

  return (
    <img
      src={displaySrc}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};
