import { useState, useMemo, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Sparkles,
  Copy,
  Check,
  Heart,
  Search,
  X,
  Zap,
  SlidersHorizontal,
  Camera,
  ShieldCheck,
  Film,
  Image as ImageIcon,
  ChevronDown,
  Download,
  Trash2,
  Loader2,
} from 'lucide-react';
import { Pill } from '../ui';
import { type PromptCard } from '../promptCards';
import { usePrompts, type AdminPromptCard } from '../promptsStore';
import { PromptVideo } from '../PromptVideo';
import { isCurrentUserAdmin } from '../adminConfig';
import { copyText as copyToClipboard } from '../clipboard';
import { saveDataUrlToVault } from '../localMediaVault';

export type PromptCategoryFilter = string;

const DEFAULT_ROW_1_COUNT = 9;

/** Helper que identifica se o card é uma imagem de referência para download */
function isDownloadableReference(item: PromptCard): boolean {
  if (item.mediaType === 'video') return false;
  const title = (item.title || '').toLowerCase();

  // Exceções explícitas que continuam com botão de "Copiar Prompt"
  if (title.includes('recriar') || title.includes('recriando')) return false;
  if (title.includes('troca de') || title.includes('troca')) return false;
  if (title.includes('cenário') || title.includes('cenario')) return false;

  // Itens marcados como referência ou cujo título indica referência
  if (item.isReference) return true;
  if (title.includes('referência') || title.includes('referencia')) return true;

  // Categorias de biblioteca dedicadas a referências de imagem
  if (item.filterCategory === 'Mirror No Face' && !title.includes('recriar') && !title.includes('troca')) return true;
  if (item.filterCategory === 'No Face' && !title.includes('recriar') && !title.includes('troca')) return true;
  if (item.filterCategory === 'Influenciadoras') return true;
  if (item.filterCategory === 'Ambientes') return true;

  return false;
}

export function PromptsView({
  onUse,
  isActive = true,
}: {
  onUse: (text: string) => void;
  isActive?: boolean;
}) {
  const { prompts, categories, removeGlobalPrompt, refreshGlobal } = usePrompts();
  const isAdmin = isCurrentUserAdmin();

  const row1Filters = useMemo(
    () => ['Todos', ...categories.slice(0, DEFAULT_ROW_1_COUNT)],
    [categories]
  );
  const row2Filters = useMemo(
    () => [...categories.slice(DEFAULT_ROW_1_COUNT), 'Favoritos'],
    [categories]
  );
  const [activeFilter, setActiveFilter] = useState<PromptCategoryFilter>('Todos');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(24);
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('orbiex_favorite_prompts') || localStorage.getItem('orbix_favorite_prompts');
      return saved ? JSON.parse(saved) : ['prompt-1', 'prompt-2', 'prompt-55'];
    } catch {
      return ['prompt-1', 'prompt-2', 'prompt-55'];
    }
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteToast, setDeleteToast] = useState<string | null>(null);
  const [activeModalPrompt, setActiveModalPrompt] = useState<AdminPromptCard | null>(null);
  const [modalCopied, setModalCopied] = useState(false);

  useEffect(() => {
    if (!isActive) {
      setActiveModalPrompt(null);
    }
  }, [isActive]);

  useEffect(() => {
    const onSelectFilter = (ev: Event) => {
      const cat = (ev as CustomEvent<{ category?: string }>).detail?.category;
      const validFilters = ['Todos', ...categories, 'Favoritos'];
      const match = validFilters.find(
        (item) => item.toLowerCase() === String(cat || '').trim().toLowerCase()
      );
      if (match) {
        setActiveFilter(match as PromptCategoryFilter);
        const sec = document.getElementById('prompts-filters-section');
        sec?.scrollIntoView({ behavior: 'instant', block: 'start' });
      }
    };
    window.addEventListener('orbiex:select-prompt-filter', onSelectFilter);
    return () => window.removeEventListener('orbiex:select-prompt-filter', onSelectFilter);
  }, [categories]);

  const handleDeletePrompt = async (id: string, title: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!isAdmin) return;
    setDeletingId(id);
    try {
      const res = await removeGlobalPrompt(id);
      if (res.ok) {
        if (activeModalPrompt?.id === id) setActiveModalPrompt(null);
        setDeleteToast(`"${title}" excluído para todos os usuários.`);
      } else {
        setDeleteToast(res.error || 'Não foi possível excluir o prompt.');
      }
      setTimeout(() => setDeleteToast(null), 3200);
    } finally {
      setDeletingId(null);
    }
  };

  // Lock body scroll when modal is open
  useEffect(() => {
    if (isActive && activeModalPrompt) {
      const orig = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = orig;
      };
    }
  }, [isActive, activeModalPrompt]);

  // Sincroniza prompts e filtros globais ao abrir a aba
  useEffect(() => {
    if (isActive) {
      void refreshGlobal(false);
    }
  }, [isActive, refreshGlobal]);

  // Se o ADM excluir o filtro ativo, volta para "Todos"
  useEffect(() => {
    if (
      activeFilter !== 'Todos' &&
      activeFilter !== 'Favoritos' &&
      !categories.some((c) => c.toLowerCase() === activeFilter.toLowerCase())
    ) {
      setActiveFilter('Todos');
    }
  }, [activeFilter, categories]);

  // Reset pagination when filter or search changes
  useEffect(() => {
    setVisibleCount(24);
  }, [activeFilter, searchQuery]);

  const toggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      try {
        localStorage.setItem('orbix_favorite_prompts', JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const copyPrompt = (
    id: string,
    promptText: string,
    fallbackText: string,
    e?: React.MouseEvent
  ) => {
    if (e) e.stopPropagation();
    const textToCopy = promptText && promptText.trim().length > 0 ? promptText : fallbackText;
    copyToClipboard(textToCopy);
    setCopiedId(id);
    setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
  };

  const downloadInfluencer = (
    id: string,
    url: string,
    filename?: string,
    e?: React.MouseEvent
  ) => {
    if (e) e.stopPropagation();
    const name = filename || `${id}.jpg`;
    setDownloadedId(id);
    setTimeout(() => setDownloadedId((curr) => (curr === id ? null : curr)), 2500);

    fetch(url)
      .then((res) => res.blob())
      .then((blob) => {
        const blobUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(blobUrl);
        try {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string' && reader.result) {
              void saveDataUrlToVault(name, blob.type || 'image/jpeg', reader.result, 'download');
            }
          };
          reader.readAsDataURL(blob);
        } catch {
          /* ignore */
        }
      })
      .catch(() => {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      });
  };

  const resolveMediaUrl = (url: string) => {
    if (!url) return 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80';
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url;
    if (url.startsWith('./')) return '/' + url.slice(2);
    if (!url.startsWith('/')) return '/' + url;
    return url;
  };

  const filteredPrompts = useMemo(() => {
    return prompts.filter((item) => {
      // Category match: estritamente pela seção da biblioteca
      let matchesCategory = true;
      if (activeFilter === 'Todos') {
        matchesCategory = true;
      } else if (activeFilter === 'Favoritos') {
        matchesCategory = favorites.includes(item.id);
      } else {
        matchesCategory = item.filterCategory.toLowerCase() === activeFilter.toLowerCase();
      }

      // Search match
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        q === '' ||
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.prompt.toLowerCase().includes(q);

      return matchesCategory && matchesSearch;
    });
  }, [prompts, activeFilter, searchQuery, favorites]);

  const displayedPrompts = useMemo(() => {
    return filteredPrompts.slice(0, visibleCount);
  }, [filteredPrompts, visibleCount]);

  // Compute category card counts de forma exata por seção
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { Todos: prompts.length };
    [...row1Filters, ...row2Filters].forEach((cat) => {
      if (cat === 'Todos') return;
      if (cat === 'Favoritos') {
        counts[cat] = favorites.length;
      } else {
        counts[cat] = prompts.filter((c) => c.filterCategory.toLowerCase() === cat.toLowerCase()).length;
      }
    });
    return counts;
  }, [prompts, favorites, row1Filters, row2Filters]);

  return (
    <div className="pb-16">
      {/* ────────────────────────────────────────────────────────────
          1. ELEMENTO VISUAL HERO BANNER (Luxo Tech Black & Dourado)
      ──────────────────────────────────────────────────────────── */}
      <div className="relative mb-10 overflow-hidden rounded-[30px] border border-[rgba(212,175,55,0.25)] bg-gradient-to-br from-[#17140e] via-[#0d0c0a] to-[#050505] p-6 shadow-[0_24px_70px_rgba(0,0,0,0.85)] sm:p-9 lg:p-11">
        {/* Ambient glow effects */}
        <div className="pointer-events-none absolute -right-20 -top-24 h-96 w-96 rounded-full bg-[radial-gradient(circle,_rgba(212,175,55,0.18)_0%,_transparent_70%)] blur-2xl" />
        <div className="pointer-events-none absolute -bottom-20 left-1/4 h-72 w-72 rounded-full bg-[radial-gradient(circle,_rgba(243,226,164,0.08)_0%,_transparent_70%)] blur-2xl" />

        {/* Subtle grid mesh background */}
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.2) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.2) 1px, transparent 1px)',
            backgroundSize: '36px 36px',
          }}
        />

        <div className="relative z-10 grid grid-cols-1 items-center gap-8 lg:grid-cols-12">
          {/* Left Column: Headline, Description & Features */}
          <div className="lg:col-span-7 xl:col-span-8">
            {/* Eyebrow badge */}
            <div className="inline-flex items-center gap-2 rounded-full border border-[rgba(212,175,55,0.35)] bg-black/50 px-3.5 py-1.5 backdrop-blur-md">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--mvz-gold)] opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-[var(--mvz-gold)]" />
              </span>
              <span className="text-[10.5px] font-bold uppercase tracking-[0.2em] text-[var(--mvz-gold-light)]">
                Orbiex Neural Prompt Lab • v6.1
              </span>
            </div>

            {/* Title */}
            <h1 className="mt-4 text-[28px] font-black tracking-tight text-white sm:text-[38px] lg:text-[42px] leading-[1.12]">
              Engenharia Visual de{' '}
              <span className="mvz-grad-text">Prompts Virais</span>
            </h1>

            {/* Subtitle */}
            <p className="mt-3.5 max-w-2xl text-[14px] leading-relaxed text-[var(--mvz-muted)] sm:text-[15px]">
              Comandos mestres e vídeos de demonstração contínua validados para Midjourney, Kling AI,
              Luma e Runway. Crie criativos ultrarrealistas, trocas dinâmicas de looks e modelos sem
              rosto que retêm atenção e escalam produtos vencedores no TikTok Shop.
            </p>

            {/* Feature pills */}
            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--mvz-line)] bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-medium text-white/90">
                <Zap size={13} className="text-[var(--mvz-gold)]" />
                Vídeos em Loop Contínuo
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--mvz-line)] bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-medium text-white/90">
                <Camera size={13} className="text-[var(--mvz-gold)]" />
                Proporção 9:16 Vertical Nativa
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--mvz-line)] bg-white/[0.03] px-3 py-1.5 text-[11.5px] font-medium text-white/90">
                <ShieldCheck size={13} className="text-[#7fcf9f]" />
                Estética UGC Anti-Bloqueio
              </span>
            </div>

            {/* Call to action buttons */}
            <div className="mt-7 flex flex-wrap items-center gap-3">
              <button
                onClick={() =>
                  onUse(
                    'Crie um prompt visual cinematográfico em 9:16 para gerar no Midjourney e animar no Kling AI uma modelo brasileira com transição tapando a câmera.'
                  )
                }
                className="mvz-btn-grad flex h-11 items-center gap-2 px-6 text-[12.5px] font-bold"
              >
                <Sparkles size={14} />
                Gerar Novo Prompt com Agente
              </button>

              <button
                onClick={() => {
                  const el = document.getElementById('prompts-filters-section');
                  el?.scrollIntoView({ behavior: 'smooth' });
                }}
                className="flex h-11 items-center gap-2 rounded-xl border border-[var(--mvz-line-strong)] bg-white/[0.03] px-5 text-[12.5px] font-semibold text-white/80 transition hover:border-[var(--mvz-gold)] hover:bg-[rgba(212,175,55,0.08)] hover:text-white"
              >
                <SlidersHorizontal size={13} className="text-[var(--mvz-gold)]" />
                Explorar Categorias ({prompts.length})
              </button>
            </div>
          </div>

          {/* Right Column: Holographic Terminal Mockup */}
          <div className="lg:col-span-5 xl:col-span-4">
            <div className="relative rounded-2xl border border-[rgba(212,175,55,0.3)] bg-black/60 p-5 shadow-[0_12px_40px_rgba(0,0,0,0.6)] backdrop-blur-xl">
              {/* Header with dots */}
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2">
                  <div className="h-2.5 w-2.5 rounded-full bg-[#ff5f56]" />
                  <div className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e]" />
                  <div className="h-2.5 w-2.5 rounded-full bg-[#27c93f]" />
                  <span className="ml-2 font-mono text-[10.5px] text-white/50">prompt_engine.sh</span>
                </div>
                <span className="flex items-center gap-1 font-mono text-[10px] text-[var(--mvz-gold)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--mvz-gold)] animate-pulse" />
                  ONLINE
                </span>
              </div>

              {/* Code display */}
              <div className="mt-3.5 space-y-2 font-mono text-[11px] leading-relaxed">
                <p className="text-[var(--mvz-dim)]"># Modelo Validado de Retenção</p>
                <p className="text-[var(--mvz-gold-light)]">
                  <span className="text-[#a78bfa]">/imagine</span> prompt: 9:16 POV fashion transition, young female creator covering lens with hand...
                </p>
                <div className="rounded-lg bg-white/[0.04] p-2.5 text-[10.5px] text-white/80 border border-white/5">
                  <span className="text-[#7fcf9f]">--ar 9:16</span>{' '}
                  <span className="text-[var(--mvz-gold)]">--v 6.1</span>{' '}
                  <span className="text-[#60a5fa]">--style raw</span>{' '}
                  <span className="text-white/50">--chaos 10</span>
                </div>
              </div>

              {/* Mini stats */}
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-white/10 pt-3">
                <div className="text-center">
                  <div className="text-[17px] font-black text-white">99.4%</div>
                  <div className="text-[9.5px] font-semibold uppercase text-[var(--mvz-dim)]">
                    Fidelidade Visual
                  </div>
                </div>
                <div className="text-center border-l border-white/10">
                  <div className="text-[17px] font-black text-[var(--mvz-gold)]">
                    {prompts.length}
                  </div>
                  <div className="text-[9.5px] font-semibold uppercase text-[var(--mvz-dim)]">
                    Cards Prontos
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────
          2. TÍTULO "Biblioteca de Prompts" & BARRA DE BUSCA
      ──────────────────────────────────────────────────────────── */}
      <div id="prompts-filters-section" className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h2 className="text-[28px] font-black tracking-tight sm:text-[34px]">
            Biblioteca de <span className="mvz-grad-text">Prompts</span>
          </h2>
          <p className="mt-1 text-[13.5px] text-[var(--mvz-muted)]">
            Cada card conta com vídeo/mídia em execução e o prompt pronto no botão para cópia instantânea.
          </p>
        </div>

        {/* Input de Busca */}
        <div className="relative w-full sm:w-72">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--mvz-dim)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar prompt, estilo, câmera..."
            className="h-10 w-full rounded-full border border-[var(--mvz-line)] bg-white/[0.03] pl-10 pr-4 text-[12.5px] text-white placeholder-[var(--mvz-dim)] outline-none transition focus:border-[var(--mvz-gold)]"
          />
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────
          3. FILTROS EM DUAS LINHAS (Fiel ao print do usuário)
      ──────────────────────────────────────────────────────────── */}
      <div data-prompt-filters-bar="1" className="mb-8 space-y-3">
        {/* Linha 1 de Filtros */}
        <div className="mvz-scroll flex items-center gap-2 overflow-x-auto pb-1">
          {row1Filters.map((cat) => {
            const isActive = activeFilter === cat;
            const count = categoryCounts[cat] || 0;
            return (
              <button
                key={cat}
                type="button"
                data-prompt-filter={cat}
                aria-label={`Filtro ${cat}`}
                aria-pressed={isActive}
                onClick={() => setActiveFilter(cat)}
                className={`shrink-0 flex items-center gap-1.5 rounded-full border px-4 py-1.5 text-[12px] font-semibold transition ${
                  isActive
                    ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)] text-[#120d02] shadow-[0_0_15px_rgba(212,175,55,0.35)]'
                    : 'border-[var(--mvz-line)] bg-white/[0.02] text-[var(--mvz-muted)] hover:border-[var(--mvz-line-strong)] hover:text-white'
                }`}
              >
                <span>{cat}</span>
                {cat === 'Todos' && count > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] font-extrabold ${
                      isActive ? 'bg-black/20 text-[#120d02]' : 'bg-white/10 text-[var(--mvz-dim)]'
                    }`}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Linha 2 de Filtros */}
        <div className="mvz-scroll flex items-center gap-2 overflow-x-auto pb-1">
          {row2Filters.map((cat) => {
            const isActive = activeFilter === cat;
            const isFav = cat === 'Favoritos';
            const count = categoryCounts[cat] || 0;

            return (
              <button
                key={cat}
                type="button"
                data-prompt-filter={cat}
                aria-label={`Filtro ${cat}`}
                aria-pressed={isActive}
                onClick={() => setActiveFilter(cat)}
                className={`shrink-0 flex items-center gap-1.5 rounded-full border px-4 py-1.5 text-[12px] font-semibold transition ${
                  isActive
                    ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)] text-[#120d02] shadow-[0_0_15px_rgba(212,175,55,0.35)]'
                    : 'border-[var(--mvz-line)] bg-white/[0.02] text-[var(--mvz-muted)] hover:border-[var(--mvz-line-strong)] hover:text-white'
                }`}
              >
                {isFav && (
                  <Heart
                    size={12}
                    className={
                      isActive
                        ? 'fill-[#120d02] text-[#120d02]'
                        : count > 0
                        ? 'fill-red-400 text-red-400'
                        : 'text-[var(--mvz-muted)]'
                    }
                  />
                )}
                <span>{cat}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ────────────────────────────────────────────────────────────
          4. GRID DE CARDS COM VÍDEO / MÍDIA EM LOOPING
      ──────────────────────────────────────────────────────────── */}
      {displayedPrompts.length === 0 ? (
        <div className="rounded-3xl border border-[var(--mvz-line)] bg-white/[0.02] py-20 text-center">
          <p className="text-[15px] font-semibold text-white/80">
            Nenhum prompt encontrado para esse filtro.
          </p>
          <p className="mt-1 text-[13px] text-[var(--mvz-muted)]">
            Tente selecionar "Todos" ou limpar sua busca.
          </p>
          <button
            onClick={() => {
              setActiveFilter('Todos');
              setSearchQuery('');
            }}
            className="mt-4 rounded-xl border border-[var(--mvz-gold)] px-4 py-2 text-[12px] font-bold text-[var(--mvz-gold)] hover:bg-[var(--mvz-gold)] hover:text-black transition"
          >
            Ver Todos os Prompts
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {displayedPrompts.map((item, idx) => {
            const isFav = favorites.includes(item.id);
            const isCopied = copiedId === item.id;
            const isVideo = item.mediaType === 'video';
            const fullPromptText =
              item.prompt && item.prompt.trim().length > 0 ? item.prompt : item.description || item.mediaUrl;

            return (
              <div
                key={item.id}
                data-card-context={`Card ${idx + 1} · ${item.title} (${item.filterCategory})`}
                onClick={() => setActiveModalPrompt(item)}
                className="group relative flex aspect-[3/4] w-full cursor-pointer flex-col justify-between overflow-hidden rounded-[26px] border border-[var(--mvz-line)] bg-[#0d0c0a] shadow-[0_14px_35px_rgba(0,0,0,0.7)] transition-all duration-300 hover:-translate-y-1 hover:border-[var(--mvz-line-strong)] hover:shadow-[0_20px_50px_rgba(212,175,55,0.14)]"
              >
                {/* Background media: Video or Image */}
                {isVideo ? (
                  <PromptVideo
                    src={resolveMediaUrl(item.mediaUrl)}
                    showUnavailableFallback
                    className="absolute inset-0 h-full w-full object-cover object-center"
                  />
                ) : (
                  <img
                    src={resolveMediaUrl(item.mediaUrl)}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80';
                    }}
                    className="absolute inset-0 h-full w-full object-cover object-center transition-transform duration-700 ease-out group-hover:scale-105"
                  />
                )}

                {/* Dark gradient overlay */}
                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent opacity-95 transition-opacity duration-300 group-hover:opacity-100" />

                {/* Top card action bar */}
                <div className="relative z-10 flex items-center justify-between gap-2 p-4">
                  <div>
                    {item.isGlobalAdmin && (
                      <span className="inline-flex items-center rounded-full border border-[var(--mvz-gold)]/55 bg-black/90 px-2.5 py-1 text-[10px] font-black uppercase tracking-wider text-[var(--mvz-gold-light)]">
                        Novo
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {isAdmin && (
                      <button
                        type="button"
                        disabled={deletingId === item.id}
                        onClick={(e) => void handleDeletePrompt(item.id, item.title, e)}
                        className="flex h-9 items-center gap-1 rounded-full border border-red-500/45 bg-red-600/95 px-3 text-[10.5px] font-extrabold text-white transition hover:bg-red-500 disabled:opacity-50 shadow-[0_4px_12px_rgba(0,0,0,0.6)]"
                        title="Excluir prompt da conta de todos os usuários"
                        aria-label="Excluir Prompt"
                      >
                        {deletingId === item.id ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Trash2 size={12} />
                        )}
                        <span>Excluir</span>
                      </button>
                    )}

                    {/* Top action button: Download direto para referências OU Coração Favorito */}
                    {isDownloadableReference(item) ? (
                      <button
                        onClick={(e) =>
                          downloadInfluencer(
                            item.id,
                            resolveMediaUrl(item.mediaUrl),
                            `${item.filterCategory.toLowerCase().replace(/\s+/g, '-')}-${
                              item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
                              item.cardNum ||
                              item.id
                            }.jpg`,
                            e
                          )
                        }
                        className="flex h-9 w-9 items-center justify-center rounded-full border border-white/25 bg-black/85 text-white transition-all duration-200 hover:scale-110 hover:border-[var(--mvz-gold)] hover:bg-black/95 shadow-[0_4px_12px_rgba(0,0,0,0.6)]"
                        title={`Baixar ${item.title}`}
                        aria-label={`Download rápido ${item.title}`}
                      >
                        {downloadedId === item.id ? (
                          <Check size={16} className="text-[#7fcf9f]" />
                        ) : (
                          <Download size={16} />
                        )}
                      </button>
                    ) : (
                      <button
                        onClick={(e) => toggleFavorite(item.id, e)}
                        className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white/85 transition-all duration-200 hover:scale-110 hover:border-white/30"
                        aria-label="Favoritar"
                      >
                        <Heart
                          size={15}
                          className={
                            isFav
                              ? 'fill-red-500 text-red-500 drop-shadow-[0_0_8px_rgba(239,68,68,0.6)]'
                              : 'text-white/80'
                          }
                        />
                      </button>
                    )}
                  </div>
                </div>

                {/* Bottom card content: Title, Description/Prompt preview & Action Button */}
                <div className="relative z-10 p-5 pt-0">
                  <h3 className="line-clamp-2 text-[13px] font-black uppercase tracking-wide text-white drop-shadow-md">
                    {item.title}
                  </h3>

                  <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-white/80">
                    {item.description || item.prompt}
                  </p>

                  {/* Botão Baixar Imagem (para referências) vs Copiar Prompt */}
                  {isDownloadableReference(item) ? (
                    <button
                      aria-label={`Baixar ${item.title}`}
                      onClick={(e) =>
                        downloadInfluencer(
                          item.id,
                          resolveMediaUrl(item.mediaUrl),
                          `${item.filterCategory.toLowerCase().replace(/\s+/g, '-')}-${
                            item.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
                            item.cardNum ||
                            item.id
                          }.jpg`,
                          e
                        )
                      }
                      className={`mt-3.5 flex h-10 w-full items-center justify-center gap-2 rounded-xl border text-[11.5px] font-bold uppercase tracking-wider transition-all duration-200 ${
                        downloadedId === item.id
                          ? 'border-[#7fcf9f] bg-[#7fcf9f]/20 text-[#7fcf9f]'
                          : 'border-[var(--mvz-gold)]/60 bg-[#1a1509] text-[var(--mvz-gold)] hover:border-[var(--mvz-gold)] hover:bg-[var(--mvz-gold)] hover:text-black shadow-[0_0_12px_rgba(212,175,55,0.15)]'
                      }`}
                    >
                      {downloadedId === item.id ? <Check size={14} /> : <Download size={13} />}
                      <span>
                        {downloadedId === item.id
                          ? 'Imagem Baixada!'
                          : item.filterCategory === 'Influenciadoras'
                          ? 'Baixar Influencer'
                          : item.filterCategory === 'Ambientes'
                          ? 'Baixar Ambiente'
                          : 'Baixar Imagem'}
                      </span>
                    </button>
                  ) : (
                    <button
                      data-copy-text={fullPromptText}
                      onClick={(e) => copyPrompt(item.id, item.prompt, item.description || item.mediaUrl, e)}
                      className={`mt-3.5 flex h-10 w-full items-center justify-center gap-2 rounded-xl border text-[11.5px] font-bold uppercase tracking-wider transition-all duration-200 ${
                        isCopied
                          ? 'border-[#7fcf9f] bg-[#7fcf9f]/15 text-[#7fcf9f]'
                          : 'border-[var(--mvz-line)] bg-[#141310] text-white/90 hover:border-[var(--mvz-gold)] hover:bg-[#1f1a0d] hover:text-white'
                      }`}
                    >
                      {isCopied ? <Check size={14} /> : <Copy size={13} />}
                      <span>
                        {isCopied ? 'Prompt Copiado!' : 'Copiar Prompt'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────
          Botão "Carregar Mais Prompts" (quando houver mais itens)
      ──────────────────────────────────────────────────────────── */}
      {filteredPrompts.length > visibleCount && (
        <div className="mt-10 flex justify-center">
          <button
            onClick={() => setVisibleCount((prev) => prev + 24)}
            className="flex items-center gap-2 rounded-2xl border border-[var(--mvz-line-strong)] bg-white/[0.03] px-7 py-3 text-[13px] font-bold text-white transition-all duration-200 hover:border-[var(--mvz-gold)] hover:bg-[rgba(212,175,55,0.08)]"
          >
            <ChevronDown size={16} className="text-[var(--mvz-gold)]" />
            Carregar Mais Prompts ({filteredPrompts.length - visibleCount} restantes)
          </button>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────
          5. MODAL DE DETALHES DO PROMPT (Centro absoluto via Portal)
      ──────────────────────────────────────────────────────────── */}
      {activeModalPrompt &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/85 p-4"
            onClick={() => setActiveModalPrompt(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="mvz-pop mvz-scroll relative my-auto max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-[var(--mvz-line-strong)] bg-[#0d0c0a] p-6 shadow-[0_25px_80px_rgba(0,0,0,0.95)] sm:p-8"
            >
              {/* Close Button */}
              <button
                onClick={() => setActiveModalPrompt(null)}
                className="absolute right-5 top-5 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/60 transition hover:bg-white/10 hover:text-white"
                aria-label="Fechar"
              >
                <X size={16} />
              </button>

              {/* Modal Header with Video or Image preview */}
              <div className="flex items-start gap-4">
                <div className="relative h-32 w-24 shrink-0 overflow-hidden rounded-2xl border border-[var(--mvz-line)] bg-black">
                  {activeModalPrompt.mediaType === 'video' ? (
                    <PromptVideo
                      src={resolveMediaUrl(activeModalPrompt.mediaUrl)}
                      showUnavailableFallback
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <img
                      src={resolveMediaUrl(activeModalPrompt.mediaUrl)}
                      alt={activeModalPrompt.title}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=800&q=80';
                      }}
                      className="h-full w-full object-cover"
                    />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Pill tone="amber">{activeModalPrompt.filterCategory}</Pill>
                    <span className="flex items-center gap-1 text-[11px] font-semibold text-[var(--mvz-gold)]">
                      {activeModalPrompt.mediaType === 'video' ? <Film size={12} /> : <ImageIcon size={12} />}
                      {activeModalPrompt.mediaType === 'video' ? 'Vídeo (.mp4)' : 'Imagem'}
                    </span>
                  </div>
                  <h2 className="mt-2 text-[17px] font-extrabold leading-snug text-white">
                    {activeModalPrompt.title}
                  </h2>
                  {activeModalPrompt.description && (
                    <p className="mt-1 text-[12.5px] text-[var(--mvz-muted)]">
                      {activeModalPrompt.description}
                    </p>
                  )}
                </div>
              </div>

              {/* Full Prompt Display Box */}
              <div className="mt-5 rounded-2xl border border-[var(--mvz-line)] bg-black/60 p-4">
                <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--mvz-gold)]">
                    Prompt Pronto para Execução
                  </span>
                  <button
                    data-copy-text={
                      activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                        ? activeModalPrompt.prompt
                        : activeModalPrompt.description || activeModalPrompt.mediaUrl
                    }
                    onClick={() => {
                      const text =
                        activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                          ? activeModalPrompt.prompt
                          : activeModalPrompt.description || activeModalPrompt.mediaUrl;
                      copyToClipboard(text);
                      setModalCopied(true);
                      setTimeout(() => setModalCopied(false), 2000);
                    }}
                    className="flex items-center gap-1 text-[11px] font-semibold text-[var(--mvz-muted)] hover:text-white transition"
                  >
                    {modalCopied ? <Check size={12} className="text-[#7fcf9f]" /> : <Copy size={12} />}
                    {modalCopied ? 'Copiado!' : 'Copiar'}
                  </button>
                </div>
                <p className="mt-3 max-h-56 overflow-y-auto font-mono text-[12px] leading-relaxed text-white/90 selection:bg-[var(--mvz-gold)] selection:text-black">
                  {activeModalPrompt.prompt || activeModalPrompt.description}
                </p>
              </div>

              {/* Action Buttons */}
              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                {isDownloadableReference(activeModalPrompt) ? (
                  <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                    <button
                      aria-label={`Baixar ${activeModalPrompt.title}`}
                      onClick={(e) =>
                        downloadInfluencer(
                          activeModalPrompt.id,
                          resolveMediaUrl(activeModalPrompt.mediaUrl),
                          `${activeModalPrompt.filterCategory.toLowerCase().replace(/\s+/g, '-')}-${
                            activeModalPrompt.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
                            activeModalPrompt.cardNum ||
                            activeModalPrompt.id
                          }.jpg`,
                          e
                        )
                      }
                      className="mvz-btn-grad flex h-11 flex-1 items-center justify-center gap-2 text-[12.5px]"
                    >
                      {downloadedId === activeModalPrompt.id ? <Check size={15} /> : <Download size={15} />}
                      {downloadedId === activeModalPrompt.id
                        ? 'Imagem Baixada com Sucesso!'
                        : 'Baixar Imagem de Referência (Alta Resolução)'}
                    </button>
                    <button
                      data-copy-text={
                        activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                          ? activeModalPrompt.prompt
                          : activeModalPrompt.description
                      }
                      onClick={() => {
                        const text =
                          activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                            ? activeModalPrompt.prompt
                            : activeModalPrompt.description;
                        copyToClipboard(text);
                        setModalCopied(true);
                        setTimeout(() => setModalCopied(false), 2000);
                      }}
                      className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--mvz-line-strong)] bg-white/[0.04] px-5 text-[12.5px] font-semibold text-white transition hover:border-[var(--mvz-gold)] hover:bg-[rgba(212,175,55,0.1)]"
                    >
                      {modalCopied ? <Check size={14} className="text-[#7fcf9f]" /> : <Copy size={13} />}
                      {modalCopied ? 'Prompt Copiado!' : 'Copiar Prompt'}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-1 flex-col gap-2 sm:flex-row">
                    <button
                      data-copy-text={
                        activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                          ? activeModalPrompt.prompt
                          : activeModalPrompt.description
                      }
                      onClick={() => {
                        const text =
                          activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                            ? activeModalPrompt.prompt
                            : activeModalPrompt.description;
                        copyToClipboard(text);
                        setModalCopied(true);
                        setTimeout(() => setModalCopied(false), 2000);
                      }}
                      className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--mvz-gold)]/50 bg-[rgba(212,175,55,0.12)] px-5 text-[12.5px] font-bold text-[var(--mvz-gold-light)] transition hover:bg-[var(--mvz-gold)] hover:text-black"
                    >
                      {modalCopied ? <Check size={14} /> : <Copy size={13} />}
                      {modalCopied ? 'Prompt Copiado!' : 'Copiar Prompt'}
                    </button>
                    <button
                      onClick={() => {
                        const text =
                          activeModalPrompt.prompt && activeModalPrompt.prompt.trim().length > 0
                            ? activeModalPrompt.prompt
                            : activeModalPrompt.description;
                        onUse(
                          `Execute este prompt e gere variações inéditas de roteiro e criativos visuais para o Orbiex AI:\n\n"${text}"`
                        );
                        setActiveModalPrompt(null);
                      }}
                      className="mvz-btn-grad flex h-11 flex-1 items-center justify-center gap-2 text-[12.5px]"
                    >
                      <Sparkles size={14} />
                      Criar Variações no Agente IA
                    </button>
                  </div>
                )}

                {isAdmin && (
                  <button
                    type="button"
                    disabled={deletingId === activeModalPrompt.id}
                    onClick={(e) => void handleDeletePrompt(activeModalPrompt.id, activeModalPrompt.title, e)}
                    className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-red-500/40 bg-red-600/85 px-4 text-[12px] font-extrabold text-white transition hover:bg-red-500 disabled:opacity-50"
                  >
                    {deletingId === activeModalPrompt.id ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Trash2 size={14} />
                    )}
                    <span>Excluir</span>
                  </button>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {deleteToast && (
        <div className="fixed bottom-5 right-5 z-[10000] rounded-2xl border border-emerald-500/35 bg-[#0e0c0a] px-4 py-3 text-xs font-bold text-emerald-300 shadow-2xl">
          {deleteToast}
        </div>
      )}
    </div>
  );
}
