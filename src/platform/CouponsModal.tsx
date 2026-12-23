import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Flame,
  Handshake,
  Link2,
  Loader2,
  Lock,
  Minus,
  Percent,
  Plus,
  QrCode,
  ShieldCheck,
  Ticket,
  User,
  X,
} from 'lucide-react';
import { Logo } from './ui';
import { copyText } from './clipboard';
import { getLoggedUserEmail, isCouponsOwnerEmail } from './adminConfig';
import type { UserProfile } from './ProfileSettingsModal';

type CouponStep = 'overview' | 'quantity' | 'payment' | 'available';
type PaymentMethod = 'credit' | 'pix';
type PaymentStage = 'idle' | 'connecting' | 'validating' | 'authorizing' | 'approved';

interface SavedCard {
  id: string;
  brand: 'visa' | 'mastercard';
  last4: string;
  expiry: string;
}

interface PurchaseReceipt {
  id: string;
  qty: number;
  totalCents: number;
  methodLabel: string;
  recipient?: string;
  createdAt: number;
}

interface CouponSessionState {
  purchasedCount: number;
  lastReceipt: PurchaseReceipt | null;
}

const COUPON_UNIT_PRICE_CENTS = 5980; // R$ 59,80 por cupom (5 cupons = R$ 299,00)
const SECRET_PARTNER_COUPON_CODE = 'CLUBEORBIEX';
const COUPON_TARGET_URL = 'https://www.orbiex.io/?cupom=CLUBEORBIEX';

const QUANTITY_PRESETS: Array<{ qty: number; label: string; tag?: string; totalCents: number }> = [
  { qty: 1, label: '1 cupom', totalCents: 5980 },
  { qty: 3, label: '3 cupons', totalCents: 17940 },
  { qty: 5, label: '5 cupons', tag: 'Mais pedido', totalCents: 29900 },
  { qty: 10, label: '10 cupons', tag: 'Melhor custo', totalCents: 54900 },
];

const SAVED_CARDS: SavedCard[] = [
  { id: 'card-visa-1830', brand: 'visa', last4: '1830', expiry: '04/28' },
  { id: 'card-mc-9921', brand: 'mastercard', last4: '9921', expiry: '02/34' },
];

function formatBrl(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function getPriceCentsForQty(qty: number): number {
  const preset = QUANTITY_PRESETS.find((p) => p.qty === qty);
  if (preset) return preset.totalCents;
  if (qty >= 10) return Math.round(qty * 5490);
  return qty * COUPON_UNIT_PRICE_CENTS;
}

const EMPTY_COUPON_SESSION: CouponSessionState = {
  purchasedCount: 0,
  lastReceipt: null,
};

export function CouponsModal({
  open,
  onClose,
  profile,
  userEmail,
}: {
  open: boolean;
  onClose: () => void;
  profile?: UserProfile;
  userEmail?: string;
}) {
  const canAccess = isCouponsOwnerEmail(userEmail || getLoggedUserEmail());
  const [step, setStep] = useState<CouponStep>('overview');
  // Nunca persiste saldo antigo: ao abrir a aba em live/sessão nova, sempre inicia zerado (0 cupons)
  const [couponState, setCouponState] = useState<CouponSessionState>(EMPTY_COUPON_SESSION);
  const [selectedQty, setSelectedQty] = useState<number>(5);
  const [recipientName, setRecipientName] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('credit');
  const [selectedCardId, setSelectedCardId] = useState<string>(SAVED_CARDS[0].id);
  const [paymentStage, setPaymentStage] = useState<PaymentStage>('idle');
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null);
  const [justPurchasedCount, setJustPurchasedCount] = useState<number | null>(null);
  const payTimersRef = useRef<number[]>([]);

  const clearPayTimers = () => {
    for (const id of payTimersRef.current) window.clearTimeout(id);
    payTimersRef.current = [];
  };

  useEffect(() => {
    if (!open) {
      clearPayTimers();
      setCouponState(EMPTY_COUPON_SESSION);
      setStep('overview');
      setSelectedQty(5);
      setRecipientName('');
      setPaymentStage('idle');
      setJustPurchasedCount(null);
      setCopiedBanner(null);
      return;
    }
    clearPayTimers();
    setCouponState(EMPTY_COUPON_SESSION);
    setStep('overview');
    setSelectedQty(5);
    setRecipientName('');
    setPaymentStage('idle');
    setJustPurchasedCount(null);
    setCopiedBanner(null);
    return () => clearPayTimers();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && paymentStage === 'idle') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, paymentStage]);

  if (!open || !canAccess) return null;

  const firstName =
    (profile?.name || '')
      .trim()
      .split(/\s+/)[0]
      .replace(/[^a-zA-ZÀ-ÿ0-9_-]/g, '') || 'Parceiro';
  const totalCents = getPriceCentsForQty(selectedQty);
  const selectedCard = SAVED_CARDS.find((c) => c.id === selectedCardId) || SAVED_CARDS[0];
  const isSplit = step !== 'overview';
  const isUnlocked = couponState.purchasedCount > 0;
  const latestReceipt = couponState.lastReceipt;

  const flashCopy = async (text: string, label: string) => {
    await copyText(text).catch(() => false);
    setCopiedBanner(label);
    window.setTimeout(() => {
      setCopiedBanner((prev) => (prev === label ? null : prev));
    }, 2200);
  };

  const handleSimulatePayment = () => {
    if (paymentStage !== 'idle') return;
    clearPayTimers();
    setPaymentStage('connecting');
    const chosenCard = SAVED_CARDS.find((c) => c.id === selectedCardId) || SAVED_CARDS[0];
    const methodLabel =
      paymentMethod === 'credit'
        ? `${chosenCard.brand === 'visa' ? 'Visa' : 'Mastercard'} •••• ${chosenCard.last4}`
        : 'Pix Instantâneo';
    const qtySnapshot = selectedQty;
    const totalSnapshot = totalCents;
    const recipientSnapshot = recipientName.trim();

    payTimersRef.current.push(
      window.setTimeout(() => setPaymentStage('validating'), 1500),
      window.setTimeout(() => setPaymentStage('authorizing'), 3100),
      window.setTimeout(() => {
        setPaymentStage('approved');
        const receipt: PurchaseReceipt = {
          id: `cup-${Date.now()}`,
          qty: qtySnapshot,
          totalCents: totalSnapshot,
          methodLabel,
          recipient: recipientSnapshot || undefined,
          createdAt: Date.now(),
        };
        setCouponState((prev) => ({
          purchasedCount: prev.purchasedCount + qtySnapshot,
          lastReceipt: receipt,
        }));
        setJustPurchasedCount(qtySnapshot);
      }, 4600),
      window.setTimeout(() => {
        setPaymentStage('idle');
        setStep('available');
      }, 5700),
    );
  };

  return (
    <div
      data-orbiex-coupons-modal="1"
      className="fixed inset-0 z-[260] flex items-center justify-center bg-black/80 p-3 sm:p-5 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget && paymentStage === 'idle') onClose();
      }}
    >
      <div
        className={`relative flex w-full flex-col overflow-hidden rounded-[24px] border border-white/15 bg-[#070707] shadow-[0_32px_90px_rgba(0,0,0,0.92)] transition-all duration-300 max-h-[92vh] ${
          isSplit ? 'max-w-[920px] lg:grid lg:grid-cols-[1.06fr_0.94fr]' : 'max-w-[740px]'
        }`}
      >
        {/* ── COLUNA ESQUERDA ESCURA (Tela inicial / painel fixo do parceiro) ── */}
        <div className="relative flex flex-col justify-between overflow-y-auto bg-[#070707] p-6 sm:p-7 text-white">
          {!isSplit && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar janela de cupons"
              className="absolute right-5 top-5 flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-white/65 transition hover:bg-white/10 hover:text-white"
            >
              <X size={16} />
            </button>
          )}

          <div>
            {/* Cabeçalho visual: Avatar usuário + conexão + Orbiex */}
            <div className="flex items-center gap-2.5">
              <div className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-white/15 bg-[#151515]">
                {profile?.avatarUrl ? (
                  <img src={profile.avatarUrl} alt={firstName} className="h-full w-full object-cover" />
                ) : (
                  <User size={18} className="text-white/85" />
                )}
              </div>
              <Handshake size={14} className="text-white/45" />
              <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-[#12100b] shadow-[0_0_16px_rgba(212,175,55,0.18)]">
                <Logo size={28} />
              </div>
            </div>

            {/* Badge Exclusivo (sem revelar código antes da compra) */}
            <div className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-white/85">
              <Lock size={11} className="text-white/75" />
              <span>ACESSO EXCLUSIVO - PARCEIROS ORBIEX</span>
            </div>

            <h2 className="mt-4 text-[26px] sm:text-[31px] font-extrabold leading-[1.12] tracking-tight text-white">
              Opa, {firstName}! Seus cupons estão liberados.
            </h2>

            <p className="mt-3 text-[13.5px] leading-relaxed text-white/65">
              Por ser um parceiro autorizado da plataforma, você pode adquirir pacotes de cupons exclusivos e distribuir para a sua audiência começar a vender online com o nosso sistema.
            </p>

            {/* 2 Blocos informativos */}
            <div className="mt-5 grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-white/12 bg-white/[0.025] p-4">
                <Percent size={15} className="text-white/60" />
                <div className="mt-2.5 text-[20px] font-extrabold leading-tight text-white">Até 50%</div>
                <div className="mt-0.5 text-[11.5px] text-white/55">de desconto por cupom</div>
              </div>
              <div className="rounded-2xl border border-white/12 bg-white/[0.025] p-4">
                <Clock size={15} className="text-white/60" />
                <div className="mt-2.5 text-[20px] font-extrabold leading-tight text-white">Imediato</div>
                <div className="mt-0.5 text-[11.5px] text-white/55">cupons liberados na hora</div>
              </div>
            </div>

            {/* Faixa Links prontos para divulgar */}
            <button
              type="button"
              onClick={() => {
                if (isUnlocked) {
                  void flashCopy(COUPON_TARGET_URL, 'link-left');
                } else {
                  setStep('quantity');
                }
              }}
              className="mt-3 flex w-full items-center justify-between gap-3 rounded-2xl border border-white/12 bg-white/[0.025] px-4 py-3.5 text-left transition hover:border-white/25 hover:bg-white/[0.05]"
            >
              <div className="min-w-0">
                <Link2 size={15} className="text-white/60" />
                <div className="mt-1.5 text-[13px] font-medium text-white/80">
                  {copiedBanner === 'link-left'
                    ? 'Link exclusivo copiado!'
                    : isUnlocked
                    ? 'links prontos para divulgar'
                    : 'links liberados após adquirir cupons'}
                </div>
              </div>
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-white/75">
                {copiedBanner === 'link-left' ? <Check size={15} className="text-emerald-400" /> : <Copy size={15} />}
              </div>
            </button>

            {/* Botões principais */}
            <div className="mt-5 space-y-2.5">
              <button
                type="button"
                data-coupons-btn="view-available"
                onClick={() => setStep('available')}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-white px-4 text-[13.5px] font-bold text-black transition hover:bg-white/90"
              >
                <Ticket size={16} />
                <span>Ver cupons disponíveis</span>
              </button>

              <button
                type="button"
                data-coupons-btn="buy-more"
                onClick={() => {
                  setPaymentStage('idle');
                  setStep('quantity');
                }}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-white/18 bg-transparent px-4 text-[13.5px] font-bold text-white transition hover:border-white/40 hover:bg-white/[0.05]"
              >
                <Plus size={16} />
                <span>Comprar mais cupons</span>
              </button>
            </div>
          </div>

          {/* Nota inferior */}
          <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-white/10 bg-white/[0.025] p-3.5 text-[11.5px] leading-relaxed text-white/60">
            <Flame size={15} className="mt-0.5 shrink-0 text-white/60" />
            <p>
              <strong className="font-bold text-white">Condição restrita a parceiros.</strong> Quanto mais cupons, mais pessoas da sua audiência entram com o menor preço da plataforma.
            </p>
          </div>
        </div>

        {/* ── COLUNA DIREITA BRANCA (Etapas 2, 3 e 4) ── */}
        {isSplit && (
          <div className="relative flex flex-col justify-between overflow-y-auto bg-[#f7f7f7] p-6 sm:p-7 text-[#111111]">
            {/* Fechar modal no topo direito */}
            <button
              type="button"
              disabled={paymentStage !== 'idle'}
              onClick={onClose}
              aria-label="Fechar janela de cupons"
              className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-black/55 transition hover:bg-black/8 hover:text-black disabled:opacity-40"
            >
              <X size={17} />
            </button>

            {/* ── ETAPA 2: ESCOLHER QUANTIDADE DE CUPONS ── */}
            {step === 'quantity' && (
              <div className="flex flex-1 flex-col justify-between space-y-5">
                <div>
                  <button
                    type="button"
                    onClick={() => setStep('overview')}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-black/65 transition hover:text-black"
                  >
                    <ArrowLeft size={14} />
                    <span>Voltar</span>
                  </button>

                  <div className="mt-4">
                    <div className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-black/45">
                      ADQUIRIR CUPONS
                    </div>
                    <div className="mt-1 flex items-baseline justify-between gap-2">
                      <h3 className="text-[22px] font-extrabold tracking-tight text-black">
                        Escolha a quantidade
                      </h3>
                      <span className="text-[18px] font-extrabold text-black">
                        {formatBrl(totalCents)}
                      </span>
                    </div>
                  </div>

                  {/* Pacotes rápidos */}
                  <div className="mt-4 grid grid-cols-2 gap-2.5">
                    {QUANTITY_PRESETS.map((preset) => {
                      const active = selectedQty === preset.qty;
                      return (
                        <button
                          key={preset.qty}
                          type="button"
                          onClick={() => setSelectedQty(preset.qty)}
                          className={`relative flex flex-col items-start rounded-xl border p-3.5 text-left transition ${
                            active
                              ? 'border-black bg-black text-white shadow-sm'
                              : 'border-black/12 bg-white text-black hover:border-black/35'
                          }`}
                        >
                          {preset.tag && (
                            <span
                              className={`mb-1 rounded-full px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider ${
                                active ? 'bg-white text-black' : 'bg-black/8 text-black/70'
                              }`}
                            >
                              {preset.tag}
                            </span>
                          )}
                          <span className="text-[14px] font-extrabold">{preset.label}</span>
                          <span className={`mt-0.5 text-[12px] font-semibold ${active ? 'text-white/75' : 'text-black/55'}`}>
                            {formatBrl(preset.totalCents)}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Ajuste manual +/- */}
                  <div className="mt-3.5 flex items-center justify-between rounded-xl border border-black/12 bg-white px-4 py-2.5">
                    <div>
                      <div className="text-[12px] font-bold text-black">Quantidade personalizada</div>
                      <div className="text-[11px] text-black/55">Código liberado somente após o pagamento</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedQty((q) => Math.max(1, q - 1))}
                        aria-label="Diminuir quantidade"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/15 bg-[#f5f5f5] text-black hover:bg-black/10"
                      >
                        <Minus size={14} />
                      </button>
                      <span
                        data-coupons-selected-qty={selectedQty}
                        className="w-8 text-center text-[15px] font-extrabold text-black"
                      >
                        {selectedQty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setSelectedQty((q) => Math.min(50, q + 1))}
                        aria-label="Aumentar quantidade"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-black/15 bg-[#f5f5f5] text-black hover:bg-black/10"
                      >
                        <Plus size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Para quem vai enviar (opcional) */}
                  <div className="mt-3">
                    <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-black/55">
                      Para quem é este cupom? (opcional)
                    </label>
                    <input
                      type="text"
                      value={recipientName}
                      onChange={(e) => setRecipientName(e.target.value)}
                      placeholder="Ex: Maria Clara ou Minha audiência"
                      className="h-10 w-full rounded-xl border border-black/15 bg-white px-3.5 text-[13px] font-medium text-black placeholder:text-black/35 focus:border-black focus:outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <button
                    type="button"
                    data-coupons-btn="go-payment"
                    onClick={() => setStep('payment')}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-black px-4 text-[13.5px] font-bold text-white transition hover:bg-black/85"
                  >
                    <CreditCard size={15} />
                    <span>Ir para pagamento • {formatBrl(totalCents)}</span>
                  </button>

                  <div className="rounded-xl border border-black/10 bg-[#efefef] p-3 text-[11.5px] leading-relaxed text-black/65">
                    Você não recebe nenhum benefício financeiro por esta indicação. O benefício é inteiramente dos seus usuários — use com sabedoria.
                  </div>
                </div>
              </div>
            )}

            {/* ── ETAPA 3: FORMA DE PAGAMENTO + CARTÕES SALVOS / PIX + SIMULAÇÃO REAL ── */}
            {step === 'payment' && (
              <div className="relative flex flex-1 flex-col justify-between space-y-5">
                {paymentStage !== 'idle' && (
                  <div
                    data-coupons-processing="1"
                    className="absolute inset-0 z-20 flex flex-col items-center justify-center rounded-2xl bg-[#f7f7f7]/95 p-6 text-center backdrop-blur-sm"
                  >
                    {paymentStage === 'approved' ? (
                      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
                        <CheckCircle2 size={34} />
                      </div>
                    ) : (
                      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-black text-white">
                        <Loader2 size={26} className="animate-spin" />
                      </div>
                    )}
                    <h4 className="mt-4 text-[18px] font-extrabold text-black">
                      {paymentStage === 'connecting'
                        ? 'Conectando ao gateway seguro...'
                        : paymentStage === 'validating'
                        ? paymentMethod === 'credit'
                          ? 'Validando dados e antifraude...'
                          : 'Gerando cobrança Pix segura...'
                        : paymentStage === 'authorizing'
                        ? paymentMethod === 'credit'
                          ? `Autorizando ${selectedCard.brand === 'visa' ? 'VISA' : 'Mastercard'} •••• ${selectedCard.last4}...`
                          : 'Confirmando liquidação Pix...'
                        : 'Pagamento aprovado!'}
                    </h4>
                    <p className="mt-1.5 max-w-xs text-[12.5px] text-black/60">
                      {paymentStage === 'approved'
                        ? `Liberando ${selectedQty} ${selectedQty === 1 ? 'cupom exclusivo' : 'cupons exclusivos'} para você...`
                        : paymentStage === 'authorizing'
                        ? `Aguardando confirmação da operadora para ${formatBrl(totalCents)}...`
                        : `Cobrança de ${formatBrl(totalCents)} criptografada ponta a ponta.`}
                    </p>
                    <div className="mt-4 h-1.5 w-48 overflow-hidden rounded-full bg-black/10">
                      <div
                        className={`h-full rounded-full transition-all duration-700 ${
                          paymentStage === 'approved'
                            ? 'w-full bg-emerald-600'
                            : paymentStage === 'authorizing'
                            ? 'w-[86%] bg-black'
                            : paymentStage === 'validating'
                            ? 'w-[58%] bg-black'
                            : 'w-[28%] bg-black'
                        }`}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <button
                    type="button"
                    disabled={paymentStage !== 'idle'}
                    onClick={() => setStep('quantity')}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-black/65 transition hover:text-black"
                  >
                    <ArrowLeft size={14} />
                    <span>Voltar</span>
                  </button>

                  <div className="mt-4 flex items-baseline justify-between gap-2">
                    <div>
                      <h3 className="text-[20px] font-extrabold tracking-tight text-black">
                        Forma de pagamento
                      </h3>
                      <p className="text-[11.5px] font-medium text-black/55">
                        {selectedQty} {selectedQty === 1 ? 'cupom exclusivo' : 'cupons exclusivos'}
                        {recipientName.trim() ? ` • Para ${recipientName.trim()}` : ''}
                      </p>
                    </div>
                    <span className="text-[20px] font-extrabold text-black">{formatBrl(totalCents)}</span>
                  </div>

                  {/* Alternar Cartão de crédito / Pix */}
                  <div className="mt-4 grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('credit')}
                      className={`flex h-11 items-center justify-center gap-2 rounded-xl border text-[13px] font-bold transition ${
                        paymentMethod === 'credit'
                          ? 'border-black bg-black text-white'
                          : 'border-black/12 bg-white text-black hover:border-black/30'
                      }`}
                    >
                      <CreditCard size={15} />
                      <span>Cartão de crédito</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentMethod('pix')}
                      className={`flex h-11 items-center justify-center gap-2 rounded-xl border text-[13px] font-bold transition ${
                        paymentMethod === 'pix'
                          ? 'border-black bg-black text-white'
                          : 'border-black/12 bg-white text-black hover:border-black/30'
                      }`}
                    >
                      <QrCode size={15} />
                      <span>Pix</span>
                    </button>
                  </div>

                  {paymentMethod === 'credit' ? (
                    <div className="mt-4 space-y-2.5">
                      {SAVED_CARDS.map((card) => {
                        const selected = selectedCardId === card.id;
                        return (
                          <button
                            key={card.id}
                            type="button"
                            onClick={() => setSelectedCardId(card.id)}
                            className={`flex w-full items-center justify-between gap-3 rounded-2xl border bg-white px-4 py-3.5 text-left transition ${
                              selected
                                ? 'border-black ring-1 ring-black'
                                : 'border-black/12 hover:border-black/35'
                            }`}
                          >
                            <div className="flex items-center gap-3.5">
                              {/* Badge realista VISA / Mastercard */}
                              <div className="flex h-9 w-14 shrink-0 items-center justify-center rounded-lg bg-[#0d0d0d] px-2">
                                {card.brand === 'visa' ? (
                                  <span className="font-sans text-[12px] font-black italic tracking-wider text-white">
                                    VISA
                                  </span>
                                ) : (
                                  <span className="flex items-center">
                                    <span className="h-4 w-4 rounded-full bg-white/95" />
                                    <span className="-ml-1.5 h-4 w-4 rounded-full bg-white/60" />
                                  </span>
                                )}
                              </div>
                              <div>
                                <div className="text-[14px] font-bold tracking-wider text-black">
                                  •••• •••• •••• {card.last4}
                                </div>
                                <div className="mt-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-black/50">
                                  VÁLIDO ATÉ {card.expiry}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
                                selected
                                  ? 'border-black bg-black text-white'
                                  : 'border-black/25 bg-transparent text-transparent'
                              }`}
                            >
                              <Check size={13} strokeWidth={3} />
                            </span>
                          </button>
                        );
                      })}
                      <div className="flex items-center gap-1.5 pt-1 text-[11px] font-medium text-black/55">
                        <ShieldCheck size={13} className="text-emerald-600" />
                        <span>Cartões salvos com cobrança em 1 clique e criptografia SSL</span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 rounded-2xl border border-black/12 bg-white p-4">
                      <div className="flex items-center gap-3.5">
                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-black/10 bg-[#f4f4f4] text-black">
                          <QrCode size={36} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-extrabold text-black">Pagamento instantâneo via Pix</div>
                          <p className="mt-0.5 text-[11.5px] text-black/60">
                            Aprovação imediata e liberação instantânea dos seus cupons.
                          </p>
                          <div className="mt-1.5 truncate rounded-lg bg-[#f3f3f3] px-2.5 py-1 font-mono text-[10px] text-black/65">
                            00020126580014BR.GOV.BCB.PIX0136orbiex-cupons-{selectedQty}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3 pt-2">
                  <button
                    type="button"
                    data-coupons-btn="pay-now"
                    disabled={paymentStage !== 'idle'}
                    onClick={handleSimulatePayment}
                    className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-black px-4 text-[14px] font-bold text-white transition hover:bg-black/85 disabled:opacity-50"
                  >
                    <Lock size={15} />
                    <span>
                      {paymentMethod === 'pix'
                        ? `Confirmar Pix ${formatBrl(totalCents)}`
                        : `Pagar ${formatBrl(totalCents)}`}
                    </span>
                  </button>

                  <div className="rounded-xl border border-black/10 bg-[#efefef] p-3 text-[11.5px] leading-relaxed text-black/65">
                    Você não recebe nenhum benefício financeiro por esta indicação. O benefício é inteiramente dos seus usuários — use com sabedoria.
                  </div>
                </div>
              </div>
            )}

            {/* ── ETAPA 4: MEUS CUPONS / CUPOM DISPONÍVEL (SÓ REVELA O CÓDIGO APÓS PAGAR!) ── */}
            {step === 'available' && (
              <div className="flex flex-1 flex-col justify-between space-y-5">
                <div>
                  <button
                    type="button"
                    onClick={() => setStep('quantity')}
                    className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-black/65 transition hover:text-black"
                  >
                    <ArrowLeft size={14} />
                    <span>Comprar mais cupons</span>
                  </button>

                  <div className="mt-4">
                    <div className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-black/45">
                      MEUS CUPONS
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-[22px] font-extrabold tracking-tight text-black">
                        Cupom disponível
                      </h3>
                      {justPurchasedCount && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-600/12 px-2.5 py-1 text-[10.5px] font-bold text-emerald-700">
                          <CheckCircle2 size={12} />
                          <span>+{justPurchasedCount} {justPurchasedCount === 1 ? 'cupom comprado' : 'cupons comprados'}!</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Card preto de exibição do cupom */}
                  <div className="mt-4 rounded-2xl bg-[#070707] px-5 py-6 text-center text-white shadow-sm">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/60">
                      {couponState.purchasedCount}{' '}
                      {couponState.purchasedCount === 1 ? 'CUPOM LIBERADO' : 'CUPONS LIBERADOS'}
                    </div>

                    {isUnlocked ? (
                      <>
                        <div
                          data-coupons-code="revealed"
                          className="mt-2 text-[28px] sm:text-[32px] font-black tracking-[0.06em] text-white"
                        >
                          {SECRET_PARTNER_COUPON_CODE}
                        </div>
                        {latestReceipt && (
                          <p className="mt-2 text-[11.5px] font-medium text-emerald-400">
                            {latestReceipt.recipient
                              ? `Cupom comprado para ${latestReceipt.recipient} (${latestReceipt.methodLabel})`
                              : `Compra confirmada via ${latestReceipt.methodLabel} • ${formatBrl(latestReceipt.totalCents)}`}
                          </p>
                        )}
                      </>
                    ) : (
                      <div className="mt-2.5 space-y-1.5">
                        <div className="inline-flex items-center gap-1.5 text-[18px] font-extrabold tracking-wide text-white/75">
                          <Lock size={17} />
                          <span>CÓDIGO BLOQUEADO</span>
                        </div>
                        <p className="text-[11.5px] text-white/50">
                          Adquira pelo menos 1 cupom para revelar o código e liberar o link de divulgação.
                        </p>
                      </div>
                    )}
                  </div>

                  {isUnlocked ? (
                    <>
                      <div className="mt-3 grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => void flashCopy(SECRET_PARTNER_COUPON_CODE, 'code')}
                          className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-black/12 bg-white px-3 text-[13px] font-bold text-black transition hover:border-black/35"
                        >
                          {copiedBanner === 'code' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                          <span>{copiedBanner === 'code' ? 'Cupom copiado!' : 'Copiar cupom'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void flashCopy(COUPON_TARGET_URL, 'link')}
                          className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-black/12 bg-white px-3 text-[13px] font-bold text-black transition hover:border-black/35"
                        >
                          {copiedBanner === 'link' ? <Check size={14} className="text-emerald-600" /> : <Link2 size={14} />}
                          <span>{copiedBanner === 'link' ? 'Link copiado!' : 'Copiar link'}</span>
                        </button>
                      </div>

                      <a
                        href={COUPON_TARGET_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2.5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-black px-4 text-[13.5px] font-bold text-white transition hover:bg-black/85"
                      >
                        <ExternalLink size={15} />
                        <span>Abrir página com cupom</span>
                      </a>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-coupons-btn="unlock-from-empty"
                      onClick={() => setStep('quantity')}
                      className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-black px-4 text-[13.5px] font-bold text-white transition hover:bg-black/85"
                    >
                      <Plus size={15} />
                      <span>Escolher quantidade e comprar cupom</span>
                    </button>
                  )}
                </div>

                <div className="rounded-xl border border-black/10 bg-[#efefef] p-3 text-[11.5px] leading-relaxed text-black/65">
                  Você não recebe nenhum benefício financeiro por esta indicação. O benefício é inteiramente dos seus usuários — use com sabedoria.
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
