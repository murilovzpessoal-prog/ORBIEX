import { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Package, ExternalLink, Sparkles, ArrowRight, X, Copy, Check, ShieldCheck, Plus, Trash2, Loader2, RefreshCw, Globe, ChevronLeft, ChevronRight } from 'lucide-react';
import { SafeCatalogImage } from '../imageMemory';
import { Pill } from '../ui';
import type { ViewId } from '../data';
import {
  BASE_WINNING_PRODUCTS,
  useProducts,
  computeAffiliateCommission,
  normalizeProductLink,
  PRODUCT_MARKETS,
  getProductMarketMeta,
  normalizeProductCountry,
  type WinningProduct,
  type ProductCategory,
  type ProductCountry,
} from '../productsStore';
import { isCurrentUserAdmin } from '../adminConfig';
import { copyText as copyToClipboard } from '../clipboard';
import { aiGenerateJSON, getGenMemory, addGenMemory, shuffle } from '../aiGenerate';

/* ───── Ângulo + hook gerados por produto (IA + fallback local variado) ───── */

interface AngleHook {
  angle: string;
  hook: string;
}

const hasVisiblePrice = (p: WinningProduct) => Boolean(p.suggestedPrice && !p.hidePrice);

const ANGLE_POOL: ((p: WinningProduct) => string)[] = [
  (p) =>
    hasVisiblePrice(p)
      ? `Custo-benefício: mostrar ${p.name} lado a lado com uma peça de shopping e revelar o preço de ${p.suggestedPrice} só no final.`
      : `Diferencial exclusivo: mostrar ${p.name} lado a lado com uma peça comum destacando qualidade e acabamento premium.`,
  (p) => `Prova no corpo: provador rápido de ${p.name} em 3 tipos de movimento (andar, sentar, agachar) para provar o caimento.`,
  (p) => `Quebra de objeção: responder em vídeo a dúvida nº 1 de quem pensa em comprar ${p.name} (tamanho, tecido ou transparência).`,
  (p) => `Transformação: antes com a peça antiga x depois com ${p.name}, destacando o benefício principal de ${String(p.category).toLowerCase()}.`,
  (p) => `Versatilidade: 3 looks diferentes com ${p.name} em menos de 20 segundos, cada um para uma ocasião.`,
  (p) => `Detalhe que vende: close em costura, tecido e acabamento de ${p.name} com legenda grande explicando o diferencial.`,
  (p) => `POV de cliente: "chegou: ${p.name}" com unboxing real e reação sincera no primeiro uso.`,
  (p) => `Prova social: prints de avaliações de ${p.name} na tela enquanto a peça é mostrada no corpo.`,
  (p) => `Urgência honesta: ${p.name} entre os mais vendidos de ${String(p.category).toLowerCase()} — mostrar que esgota e repõe.`,
  (p) => `Rotina real: ${p.name} usado do começo ao fim do dia, mostrando conforto e que não perde a forma.`,
];

const HOOK_POOL: ((p: WinningProduct) => string)[] = [
  (p) =>
    hasVisiblePrice(p)
      ? `Eu não acreditei que ${p.name} custava só ${p.suggestedPrice} até chegar aqui em casa.`
      : `Eu não acreditei na qualidade de ${p.name} até chegar aqui em casa.`,
  (p) => `Para de rolar: esse achado de ${String(p.category).toLowerCase()} tá esgotando no TikTok Shop.`,
  (p) => `Comprei ${p.name} com medo e olha o resultado no corpo.`,
  (p) => `Se você tem dúvida no tamanho, assiste esse provador de ${p.name}.`,
  (p) => `3 motivos pra ${p.name} ser a peça mais pedida da semana.`,
  (p) => `Peça de shopping ou TikTok Shop? Olha o acabamento de ${p.name}.`,
  (p) => `Fiz o teste mais difícil com ${p.name} — e passou.`,
  (p) => `Ninguém me contou que ${p.name} vestia tão bem assim.`,
  (p) =>
    hasVisiblePrice(p)
      ? `O achado de ${p.suggestedPrice} que parece peça de grife.`
      : `Esse achado viral que parece peça de grife internacional.`,
  (p) => `Antes de comprar qualquer peça de ${String(p.category).toLowerCase()}, olha esse detalhe aqui.`,
  (p) => `POV: você finalmente achou ${p.name} e não quer contar pra ninguém.`,
  (p) => `Vocês pediram tanto o link de ${p.name} que eu trouxe de perto.`,
];

function localAngleHook(p: WinningProduct, avoid: string[]): AngleHook {
  const avoidSet = new Set(avoid.map((s) => s.toLowerCase()));
  const angle = shuffle(ANGLE_POOL).map((f) => f(p)).find((a) => !avoidSet.has(a.toLowerCase())) ?? ANGLE_POOL[0](p);
  const hook = shuffle(HOOK_POOL).map((f) => f(p)).find((h) => !avoidSet.has(h.toLowerCase())) ?? HOOK_POOL[0](p);
  return { angle, hook };
}

export type { ProductCategory, WinningProduct };
export const WINNING_PRODUCTS: WinningProduct[] = BASE_WINNING_PRODUCTS;

const CATEGORIES = [
  'Todos',
  'Plus Size',
  'Fitness',
  'Vestidos',
  'Croppeds',
  'Alfaiataria',
  'Moda Praia',
  'Modeladores',
  'Externo',
] as const;

export function WinningProductsView({
  onUseInAgent,
  onNavigate,
  isActive = true,
}: {
  onUseInAgent: (prompt: string) => void;
  onNavigate: (view: ViewId) => void;
  isActive?: boolean;
}) {
  const { products, addProduct, deleteProduct, removeGlobalProduct } = useProducts();
  const isAdmin = isCurrentUserAdmin();
  const [adminDeleteToast, setAdminDeleteToast] = useState<string | null>(null);
  const [selectedCat, setSelectedCat] = useState<(typeof CATEGORIES)[number]>('Todos');
  const [selectedCountry, setSelectedCountry] = useState<'Todos' | ProductCountry>('Todos');
  const [activeModal, setActiveModal] = useState<WinningProduct | null>(null);
  const [copiedHook, setCopiedHook] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newProdName, setNewProdName] = useState('');
  const [newProdImage, setNewProdImage] = useState('');
  const [newProdPrice, setNewProdPrice] = useState('R$ 49,90');
  const [newProdCost, setNewProdCost] = useState('20%');
  const [newProdCat, setNewProdCat] = useState<string>('Croppeds');
  const [newProdCountry, setNewProdCountry] = useState<ProductCountry>('Brasil');

  useEffect(() => {
    if (!isActive) {
      setActiveModal(null);
      setShowAddModal(false);
    }
  }, [isActive]);

  useEffect(() => {
    if (isActive && (activeModal || showAddModal)) {
      const orig = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = orig;
      };
    }
  }, [isActive, activeModal, showAddModal]);

  const filtered = useMemo(() => products.filter((p) => {
    const matchesCat = selectedCat === 'Todos' || p.category === selectedCat;
    const prodCountry = normalizeProductCountry(p.country);
    const matchesCountry = selectedCountry === 'Todos' || prodCountry === selectedCountry;
    return matchesCat && matchesCountry;
  }), [products, selectedCat, selectedCountry]);

  const PAGE_SIZE = 20;
  const [catalogPage, setCatalogPage] = useState(0);
  useEffect(() => {
    setCatalogPage(0);
  }, [selectedCat, selectedCountry]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(catalogPage, totalPages - 1);
  const paginatedFiltered = useMemo(
    () => filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE),
    [filtered, safePage]
  );

  const handleCopy = (text: string) => {
    copyToClipboard(text);
    setCopiedHook(true);
    setTimeout(() => setCopiedHook(false), 2000);
  };

  const [gen, setGen] = useState<AngleHook | null>(null);
  const [genLoading, setGenLoading] = useState(false);
  const genReq = useRef(0);
  const productAngleCacheRef = useRef<Map<string, AngleHook>>(new Map());

  const generateAngleHook = async (p: WinningProduct, forceFresh = false) => {
    const cacheKey = p.id || p.name;
    if (!forceFresh) {
      const cached = productAngleCacheRef.current.get(cacheKey);
      if (cached) {
        setGen(cached);
        setGenLoading(false);
        return;
      }
    }
    const id = ++genReq.current;
    setGenLoading(true);
    setGen(null);
    setCopiedHook(false);
    const memoryKey = `winning-angle-hook:${p.name}:${p.country || 'Brasil'}`;
    const market = getProductMarketMeta(p.country);
    const showPrice = hasVisiblePrice(p);
    const comm = showPrice ? computeAffiliateCommission(p.suggestedPrice, p.commissionRate) : null;
    const ai = await aiGenerateJSON<{ angle?: unknown; hook?: unknown }>({
      memoryKey,
      task:
        `Você é estrategista de vendas para afiliados do TikTok Shop (${market.country} • idioma ${p.language || market.language}). Para o produto "${p.name}" (categoria ${p.category}` +
        (showPrice ? `, preço ${p.suggestedPrice}` : '') +
        `), crie 1 ÂNGULO DE VENDA novo (a ideia central do vídeo: qual benefício/dor explorar e como mostrar, 1–2 frases) ` +
        'e 1 HOOK para os 3 primeiros segundos (frase falada, máximo 18 palavras) coerente com esse ângulo. ' +
        'Seja específico para esta peça (tecido, caimento, ocasião, público). Não reutilize o ângulo e o hook de referência nem os anteriores; ' +
        'escolha um gatilho diferente (curiosidade, prova, objeção, comparação, POV, urgência, humor). Português do Brasil, sem hashtags e sem emojis.',
      input: {
        produto: p.name,
        categoria: p.category,
        pais: market.country,
        idioma: p.language || market.language,
        ...(showPrice && comm
          ? {
              preco: p.suggestedPrice,
              comissao: p.commissionRate || comm.rate,
              lucroPorVenda: p.commissionAmount || comm.amount,
            }
          : {}),
        vendas: p.sales,
        anguloDeReferencia: p.angle,
        hookDeReferencia: p.hook,
      },
      format: '{"angle": "string", "hook": "string"}',
      remember: (d) => [String(d?.angle ?? ''), String(d?.hook ?? '')],
    });
    if (id !== genReq.current) return;
    const clean = (v: unknown) => String(v ?? '').replace(/^["“]|["”]$/g, '').trim();
    const aiAngle = clean(ai?.angle);
    const aiHook = clean(ai?.hook);
    let result: AngleHook;
    if (aiAngle && aiHook) {
      result = { angle: aiAngle, hook: aiHook };
    } else {
      const local = localAngleHook(p, [...getGenMemory(memoryKey), p.angle, p.hook]);
      result = { angle: aiAngle || local.angle, hook: aiHook || local.hook };
      addGenMemory(memoryKey, [result.angle, result.hook]);
    }
    productAngleCacheRef.current.set(cacheKey, result);
    setGen(result);
    setGenLoading(false);
  };

  useEffect(() => {
    if (activeModal) {
      generateAngleHook(activeModal);
    } else {
      genReq.current++;
      setGen(null);
      setGenLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModal]);

  const currentAngle = gen?.angle ?? activeModal?.angle ?? '';
  const currentHook = gen?.hook ?? activeModal?.hook ?? '';

  const newProdMarket = getProductMarketMeta(newProdCountry);

  const handleSaveProduct = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProdName.trim() || !newProdImage.trim()) return;

    addProduct({
      name: newProdName,
      category: newProdCat,
      image: newProdImage,
      suggestedPrice: newProdMarket.hidePrice ? '' : newProdPrice,
      commissionRate: newProdCost,
      country: newProdMarket.country,
      language: newProdMarket.language,
    });

    setNewProdName('');
    setNewProdImage('');
    setShowAddModal(false);
  };
  return (
    <div className="pb-12">
      {/* ── Top Eyebrow & Headline ── */}
      <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--mvz-line-strong)] bg-[#0f0e0b] px-3.5 py-1.5">
            <Package size={13} className="text-[var(--mvz-gold)]" />
            <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--mvz-gold-light)]">
              Arsenal de Vendas
            </span>
          </div>

          <h1 className="mt-3.5 text-[32px] font-extrabold tracking-tight sm:text-[42px]">
            Produtos <span className="mvz-grad-text">Vencedores</span>
          </h1>

          <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-[var(--mvz-muted)]">
            Acesse os produtos validados que estão gerando mais lucro no mercado. Modele as ofertas ou
            adicione-os diretamente na sua esteira de vendas.
          </p>
        </div>

        <button
          onClick={() => setShowAddModal(true)}
          className="flex h-11 items-center gap-2 rounded-xl border border-[var(--mvz-gold)]/50 bg-[#1a1509] px-4 py-2 text-[12.5px] font-bold text-[var(--mvz-gold-light)] transition hover:bg-[var(--mvz-gold)]/20 hover:border-[var(--mvz-gold)]"
        >
          <Plus size={15} />
          <span>Cadastrar Produto Externo</span>
        </button>
      </div>

      {/* ── Filter Bar ── */}
      {adminDeleteToast && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300">
          <span>{adminDeleteToast}</span>
          <button
            type="button"
            onClick={() => setAdminDeleteToast(null)}
            className="text-emerald-200/70 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="mvz-scroll mb-3 flex items-center gap-2 overflow-x-auto pb-2">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            data-product-filter={cat}
            aria-label={`Filtro Categoria ${cat}`}
            aria-pressed={selectedCat === cat}
            onClick={() => setSelectedCat(cat)}
            className={`shrink-0 flex items-center rounded-full border px-4 py-1.5 text-[12px] font-semibold transition ${
              selectedCat === cat
                ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)] text-[#120d02]'
                : 'border-[var(--mvz-line)] bg-white/[0.02] text-[var(--mvz-muted)] hover:border-[var(--mvz-line-strong)] hover:text-white'
            }`}
          >
            <span>{cat}</span>
          </button>
        ))}
      </div>

      {/* Filtro de País / Idioma do Produto */}
      <div className="mvz-scroll mb-7 flex items-center gap-2 overflow-x-auto pb-2">
        <span className="shrink-0 inline-flex items-center gap-1.5 pr-1 text-[11px] font-bold uppercase tracking-wider text-white/55">
          <Globe size={12} className="text-[var(--mvz-gold)]" />
          Idioma / País:
        </span>
        <button
          type="button"
          data-country-filter="Todos"
          aria-label="Filtro País Todos"
          aria-pressed={selectedCountry === 'Todos'}
          onClick={() => setSelectedCountry('Todos')}
          className={`shrink-0 flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-[11.5px] font-semibold transition ${
            selectedCountry === 'Todos'
              ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)]/20 text-[var(--mvz-gold-light)]'
              : 'border-[var(--mvz-line)] bg-white/[0.02] text-[var(--mvz-muted)] hover:border-[var(--mvz-line-strong)] hover:text-white'
          }`}
        >
          <span>Todos</span>
        </button>
        {PRODUCT_MARKETS.map((m) => (
          <button
            key={m.country}
            type="button"
            data-country-filter={m.country}
            aria-label={`Filtro País ${m.country}`}
            aria-pressed={selectedCountry === m.country}
            onClick={() => setSelectedCountry(m.country)}
            className={`shrink-0 flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-[11.5px] font-semibold transition ${
              selectedCountry === m.country
                ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)] text-[#120d02]'
                : 'border-[var(--mvz-line)] bg-white/[0.02] text-[var(--mvz-muted)] hover:border-[var(--mvz-line-strong)] hover:text-white'
            }`}
          >
            <span>{m.flag}</span>
            <span>{m.country}</span>
            <span className={`text-[10px] ${selectedCountry === m.country ? 'text-[#120d02]/75 font-bold' : 'text-white/45'}`}>
              ({m.language})
            </span>
          </button>
        ))}
      </div>

      {/* ── Product Cards Grid (fiel ao Print 1) ── */}
      {filtered.length === 0 ? (
        <div className="rounded-3xl border border-white/10 bg-[#0d0c0a] p-10 text-center">
          <Globe size={28} className="mx-auto text-[var(--mvz-gold)]/70" />
          <p className="mt-3 text-sm font-bold text-white">
            Nenhum produto encontrado com esses filtros.
          </p>
          <p className="mt-1 text-xs text-[var(--mvz-muted)]">
            Tente selecionar outra categoria ou idioma/país acima.
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedCat('Todos');
              setSelectedCountry('Todos');
            }}
            className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/15 px-4 py-2 text-xs font-bold text-[var(--mvz-gold-light)] hover:bg-[var(--mvz-gold)]/25"
          >
            Mostrar Todos os Produtos
          </button>
        </div>
      ) : (
      <div className="space-y-5">
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0d0c0a] px-4 py-2.5 text-[12px] text-white/75">
          <span>
            Mostrando <strong className="text-white">{safePage * PAGE_SIZE + 1}–{Math.min(filtered.length, (safePage + 1) * PAGE_SIZE)}</strong> de <strong className="text-[var(--mvz-gold-light)]">{filtered.length}</strong> produtos
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 0}
              onClick={() => setCatalogPage((p) => Math.max(0, p - 1))}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/15 bg-black/60 px-2.5 text-[11px] font-bold text-white transition hover:border-[var(--mvz-gold)] disabled:opacity-35"
            >
              <ChevronLeft size={13} />
              Anterior
            </button>
            <span className="px-1.5 text-[11px] font-extrabold text-[var(--mvz-gold-light)]">
              {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setCatalogPage((p) => Math.min(totalPages - 1, p + 1))}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/15 bg-black/60 px-2.5 text-[11px] font-bold text-white transition hover:border-[var(--mvz-gold)] disabled:opacity-35"
            >
              Próxima
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
      )}
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
        {paginatedFiltered.map((prod, idx) => (
          <div
            key={prod.id}
            data-card-context={`Card ${safePage * PAGE_SIZE + idx + 1} · ${prod.name}`}
            style={{ contentVisibility: 'auto', containIntrinsicSize: '260px 390px' }}
            className="group flex flex-col"
          >
            {/* Image card with rounded corners, aspect ratio and bottom gradient */}
            <div
              role="button"
              tabIndex={0}
              aria-label={`Abrir detalhes de ${prod.name}`}
              onClick={() => setActiveModal(prod)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActiveModal(prod);
                }
              }}
              className="relative aspect-[3/4] w-full cursor-pointer overflow-hidden rounded-[26px] border border-[var(--mvz-line)] bg-[#0d0c0a] shadow-[0_12px_30px_rgba(0,0,0,0.6)] transition-all duration-300 hover:-translate-y-1 hover:border-[var(--mvz-line-strong)] hover:shadow-[0_18px_40px_rgba(212,175,55,0.12)]"
            >
              {/* Product background image */}
              <SafeCatalogImage
                src={prod.image}
                alt={prod.name}
                maxSide={360}
                eager={idx < 4}
                className="h-full w-full object-cover object-center transition-transform duration-700 ease-out group-hover:scale-105"
              />

              {/* Dark subtle overlay on hover/base */}
              <div className="absolute inset-0 bg-gradient-to-t from-black via-black/35 to-transparent opacity-90 transition-opacity duration-300 group-hover:opacity-95" />

              {/* Custom / Global Admin badge & delete na frente do card */}
              {(prod.isCustom || prod.isGlobalAdmin || isAdmin) && (
                <div className="absolute left-3.5 top-3.5 right-3.5 z-10 flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    {(prod.isCustom || prod.isGlobalAdmin) && (
                      <span className="rounded-full border border-[var(--mvz-gold)]/45 bg-[#241c09]/95 px-2.5 py-0.5 text-[9.5px] font-extrabold uppercase text-[var(--mvz-gold-light)]">
                        {prod.isGlobalAdmin ? 'Novo' : 'Externo'}
                      </span>
                    )}
                  </div>
                  {(isAdmin || (prod.isCustom && !prod.isGlobalAdmin)) && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isAdmin && !prod.isCustom) {
                          void removeGlobalProduct(prod.id).then((res) => {
                            if (res.ok) {
                              setAdminDeleteToast(`"${prod.name}" foi excluído para todos os usuários.`);
                              window.setTimeout(() => setAdminDeleteToast(null), 3500);
                            }
                          });
                        } else {
                          deleteProduct(prod.id);
                        }
                      }}
                      className="flex items-center gap-1 rounded-full border border-red-500/40 bg-red-600/95 px-2.5 py-1 text-[10px] font-bold text-white shadow-md transition hover:bg-red-500 cursor-pointer"
                      title={isAdmin && !prod.isCustom ? 'Excluir produto para todos os usuários (ADM)' : 'Excluir produto externo'}
                    >
                      <Trash2 size={11} />
                      {isAdmin && <span>Excluir</span>}
                    </button>
                  )}
                </div>
              )}

              {/* Bottom text inside card overlay */}
              <div className="absolute inset-x-0 bottom-0 p-5 text-center">
                <h3 className="line-clamp-2 text-[12px] font-black uppercase leading-tight tracking-wide text-white drop-shadow-md">
                  {prod.name}
                </h3>
              </div>
            </div>

            {/* Acessar Produto Button below card (redireciona para o link do produto) */}
            <a
              href={normalizeProductLink(prod.link)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--mvz-line)] bg-white/[0.03] text-[11.5px] font-bold uppercase tracking-wider text-white/80 transition-all duration-200 hover:border-[var(--mvz-gold)] hover:bg-[rgba(212,175,55,0.08)] hover:text-white"
            >
              <ExternalLink size={13} className="text-[var(--mvz-gold)]" />
              Acessar Produto
            </a>
          </div>
        ))}
      </div>
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
          <button
            type="button"
            disabled={safePage <= 0}
            onClick={() => {
              setCatalogPage((p) => Math.max(0, p - 1));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-[#0d0c0a] px-3.5 text-[12px] font-bold text-white transition hover:border-[var(--mvz-gold)] disabled:opacity-35"
          >
            <ChevronLeft size={14} />
            Anterior
          </button>
          <span className="px-3 text-[12px] font-extrabold text-[var(--mvz-gold-light)]">
            Página {safePage + 1} de {totalPages}
          </span>
          <button
            type="button"
            disabled={safePage >= totalPages - 1}
            onClick={() => {
              setCatalogPage((p) => Math.min(totalPages - 1, p + 1));
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-[#0d0c0a] px-3.5 text-[12px] font-bold text-white transition hover:border-[var(--mvz-gold)] disabled:opacity-35"
          >
            Próxima
            <ChevronRight size={14} />
          </button>
        </div>
      )}
      </div>
      )}

      {/* ── Product Detail Modal (Renderizado no centro absoluto da tela via Portal) ── */}
      {activeModal &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/85 p-4"
            onClick={() => setActiveModal(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="mvz-pop mvz-scroll relative my-auto max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-[var(--mvz-line-strong)] bg-[#0d0c0a] p-6 shadow-[0_25px_80px_rgba(0,0,0,0.95)] sm:p-8"
            >
              {/* Close button */}
              <button
                onClick={() => setActiveModal(null)}
                className="absolute right-5 top-5 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/60 transition hover:bg-white/10 hover:text-white"
                aria-label="Fechar"
              >
                <X size={16} />
              </button>

              {/* Modal header */}
              <div className="flex items-start gap-4">
                <SafeCatalogImage
                  src={activeModal.image}
                  alt={activeModal.name}
                  maxSide={420}
                  eager
                  className="h-24 w-20 shrink-0 rounded-xl object-cover border border-[var(--mvz-line)]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone="amber">{activeModal.category}</Pill>
                    {(() => {
                      const modalMarket = getProductMarketMeta(activeModal.country);
                      if (!modalMarket.hidePrice) return null;
                      return (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/12 px-2.5 py-0.5 text-[10.5px] font-bold text-[var(--mvz-gold-light)]">
                          <span>{modalMarket.flag}</span>
                          <span>{modalMarket.country} • {activeModal.language || modalMarket.language}</span>
                        </span>
                      );
                    })()}
                    <span className="flex items-center gap-1 text-[11px] font-bold text-[var(--mvz-gold)]">
                      <ShieldCheck size={13} /> Validado TikTok Shop
                    </span>
                  </div>
                  <h2 className="mt-1.5 text-[16px] font-extrabold leading-snug">
                    {activeModal.name}
                  </h2>
                  <div className="mt-1 text-[12px] text-[var(--mvz-dim)]">{activeModal.sales}</div>
                </div>
              </div>

              {/* Metrics Grid — Inteligência de Afiliado TikTok Shop */}
              {(() => {
                const modalMarket = getProductMarketMeta(activeModal.country);
                const showPrice = hasVisiblePrice(activeModal);
                const comm = computeAffiliateCommission(
                  activeModal.suggestedPrice || '0',
                  activeModal.commissionRate
                );
                const commRate = activeModal.commissionRate || comm.rate;
                const commAmount = activeModal.commissionAmount || comm.amount;

                return (
                  <div className="my-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                        Score Orbiex
                      </div>
                      <div className="mt-1 text-2xl font-black text-[var(--mvz-gold)]">
                        {activeModal.score}
                      </div>
                    </div>
                    {showPrice ? (
                      <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                          Preço no TikTok
                        </div>
                        <div className="mt-1 text-lg font-extrabold text-white">
                          {activeModal.suggestedPrice}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                          País / Mercado
                        </div>
                        <div className="mt-1 text-sm font-extrabold text-white">
                          {modalMarket.flag} {modalMarket.country}
                        </div>
                      </div>
                    )}
                    <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                        Comissão Afiliado
                      </div>
                      <div className="mt-1 text-2xl font-black text-[var(--mvz-gold)]">
                        {commRate}
                      </div>
                    </div>
                    {showPrice ? (
                      <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                          Lucro por Venda
                        </div>
                        <div className="mt-1 text-2xl font-black text-[#7fcf9f]">
                          {commAmount}
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-[var(--mvz-line)] bg-white/[0.02] p-3 text-center">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">
                          Idioma do Produto
                        </div>
                        <div className="mt-1 text-base font-black text-[#7fcf9f]">
                          {activeModal.language || modalMarket.language}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Angle & Hook section */}
              <div className="space-y-4 rounded-2xl border border-[var(--mvz-line)] bg-white/[0.02] p-4">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--mvz-gold)]">
                      Ângulo de Venda Campeão
                    </span>
                    <button
                      onClick={() => generateAngleHook(activeModal, true)}
                      disabled={genLoading}
                      className="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-[var(--mvz-muted)] hover:text-white disabled:opacity-50"
                    >
                      {genLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                      {genLoading ? 'Gerando…' : 'Gerar novo'}
                    </button>
                  </div>
                  {genLoading ? (
                    <div className="mt-2 space-y-1.5">
                      <div className="mvz-shimmer h-4 rounded-md" />
                      <div className="mvz-shimmer h-4 w-2/3 rounded-md" />
                    </div>
                  ) : (
                    <p className="mt-1 text-[13px] leading-relaxed text-white/85">
                      {currentAngle}
                    </p>
                  )}
                </div>

                <div className="border-t border-[var(--mvz-line)] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-bold uppercase tracking-wider text-[var(--mvz-gold)]">
                      Hook Recomendado (3 Primeiros Segundos)
                    </span>
                    <button
                      onClick={() => handleCopy(currentHook)}
                      disabled={genLoading}
                      className="flex items-center gap-1 text-[11px] font-semibold text-[var(--mvz-muted)] hover:text-white disabled:opacity-50"
                    >
                      {copiedHook ? <Check size={12} className="text-[#7fcf9f]" /> : <Copy size={12} />}
                      {copiedHook ? 'Copiado' : 'Copiar'}
                    </button>
                  </div>
                  {genLoading ? (
                    <div className="mvz-shimmer mt-2 h-4 w-4/5 rounded-md" />
                  ) : (
                    <p className="mt-1 font-medium italic text-[13px] text-white">
                      “{currentHook}”
                    </p>
                  )}
                </div>
              </div>

              {/* Action buttons connecting to the Agent & Analyzers */}
              <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
                <button
                  onClick={() => {
                    const modalMarket = getProductMarketMeta(activeModal.country);
                    const pricePart = hasVisiblePrice(activeModal)
                      ? `, ${activeModal.suggestedPrice}`
                      : `, mercado ${modalMarket.country} - ${activeModal.language || modalMarket.language}`;
                    onUseInAgent(`Crie um roteiro completo de 30s sem aparecer para o produto vencedor: "${activeModal.name}" (${activeModal.category}${pricePart}). Ângulo: "${currentAngle}". Use o gancho: "${currentHook}"`);
                    setActiveModal(null);
                  }}
                  className="mvz-btn-grad flex h-11 flex-1 items-center justify-center gap-2 text-[12.5px]"
                >
                  <Sparkles size={14} />
                  Gerar Roteiro no Agente Orbiex
                </button>

                <a
                  href={normalizeProductLink(activeModal.link)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--mvz-line-strong)] px-5 text-[12.5px] font-semibold text-white/80 transition hover:border-[var(--mvz-gold)] hover:bg-[rgba(212,175,55,0.08)] hover:text-white"
                >
                  <ExternalLink size={13} className="text-[var(--mvz-gold)]" />
                  Abrir no TikTok
                </a>

                <button
                  onClick={() => {
                    onNavigate('product');
                    setActiveModal(null);
                  }}
                  className="flex h-11 items-center justify-center gap-2 rounded-xl border border-[var(--mvz-line-strong)] px-5 text-[12.5px] font-semibold text-white/80 transition hover:bg-white/5 hover:text-white"
                >
                  Auditar
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Modal para Cadastrar Produto Externo */}
      {showAddModal &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/85"
              onClick={() => setShowAddModal(false)}
            />
            <div className="mvz-scroll relative z-10 max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-[26px] border border-[var(--mvz-gold)]/40 bg-[#0e0d0b] p-6 shadow-[0_20px_70px_rgba(0,0,0,0.95)] sm:p-8 animate-in fade-in zoom-in-95 duration-200">
              <div className="flex items-center justify-between border-b border-white/10 pb-4">
                <div className="flex items-center gap-2">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                    <Plus size={18} />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Cadastrar Produto Externo</h3>
                    <p className="text-xs text-[var(--mvz-muted)]">
                      Adicione um produto de fora na sua esteira do TikTok Shop
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg p-1.5 text-white/50 hover:bg-white/10 hover:text-white"
                >
                  <X size={18} />
                </button>
              </div>

              <form onSubmit={handleSaveProduct} className="mt-5 space-y-4">
                <div>
                  <label className="text-xs font-semibold text-white/80">Nome da Peça / Produto *</label>
                  <input
                    type="text"
                    required
                    placeholder="Ex: Cropped Canelado Tomara que Caia"
                    value={newProdName}
                    onChange={(e) => setNewProdName(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[var(--mvz-line)] bg-black/60 px-3.5 py-2.5 text-sm text-white placeholder-white/30 focus:border-[var(--mvz-gold)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-white/80">URL da Imagem da Peça *</label>
                  <input
                    type="url"
                    required
                    placeholder="https://exemplo.com/foto-produto.jpg"
                    value={newProdImage}
                    onChange={(e) => setNewProdImage(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[var(--mvz-line)] bg-black/60 px-3.5 py-2.5 text-sm text-white placeholder-white/30 focus:border-[var(--mvz-gold)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-white/80">Qual idioma / país é o produto?</label>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    {PRODUCT_MARKETS.map((m) => {
                      const active = newProdCountry === m.country;
                      return (
                        <button
                          key={m.country}
                          type="button"
                          onClick={() => {
                            setNewProdCountry(m.country);
                            if (m.hidePrice) setNewProdPrice('');
                          }}
                          className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                            active
                              ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)]/15 text-white'
                              : 'border-[var(--mvz-line)] bg-black/50 text-white/70 hover:text-white'
                          }`}
                        >
                          <span className="text-xs font-bold">{m.flag} {m.country}</span>
                          <span className="text-[10px] text-white/55">Idioma: {m.language}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className={`grid gap-3 ${newProdMarket.hidePrice ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  <div>
                    <label className="text-xs font-semibold text-white/80">Categoria</label>
                    <select
                      value={newProdCat}
                      onChange={(e) => setNewProdCat(e.target.value)}
                      className="mt-1.5 w-full rounded-xl border border-[var(--mvz-line)] bg-black/60 px-3 py-2.5 text-sm text-white focus:border-[var(--mvz-gold)] focus:outline-none"
                    >
                      <option value="Croppeds">Croppeds / Tops</option>
                      <option value="Vestidos">Vestidos / Looks</option>
                      <option value="Fitness">Fitness / Treino</option>
                      <option value="Alfaiataria">Alfaiataria / Calças</option>
                      <option value="Modeladores">Modeladores / Cintas</option>
                      <option value="Moda Praia">Moda Praia</option>
                      <option value="Plus Size">Plus Size</option>
                    </select>
                  </div>

                  {!newProdMarket.hidePrice && (
                    <div>
                      <label className="text-xs font-semibold text-white/80">Preço no TikTok Shop</label>
                      <input
                        type="text"
                        value={newProdPrice}
                        onChange={(e) => setNewProdPrice(e.target.value)}
                        placeholder="Ex: R$ 89,90"
                        className="mt-1.5 w-full rounded-xl border border-[var(--mvz-line)] bg-black/60 px-3.5 py-2.5 text-sm text-white focus:border-[var(--mvz-gold)] focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-white/80">Comissão de Afiliado (Opcional)</label>
                  <input
                    type="text"
                    value={newProdCost}
                    onChange={(e) => setNewProdCost(e.target.value)}
                    placeholder="Ex: 20%"
                    className="mt-1.5 w-full rounded-xl border border-[var(--mvz-line)] bg-black/60 px-3.5 py-2.5 text-sm text-white focus:border-[var(--mvz-gold)] focus:outline-none"
                  />
                </div>

                <div className="mt-6 flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="rounded-xl border border-white/10 px-4 py-2.5 text-xs font-bold text-white/70 hover:bg-white/5 hover:text-white"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="mvz-btn-grad flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold shadow-[0_0_20px_rgba(212,175,55,0.25)]"
                  >
                    <Check size={14} />
                    <span>Salvar Produto</span>
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
