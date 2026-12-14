import { useState, useEffect } from 'react';
import {
  Mic,
  ExternalLink,
  ShieldCheck,
  Check,
  Sparkles,
  Download,
  Puzzle,
  Copy,
  X,
  MousePointerClick,
  FolderOpen,
  Image as ImageIcon,
} from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { useCopilotInfo } from './copilotBridge';
import { copyText } from './clipboard';
import { downloadCopilotExtensionZip } from './extensionBundle';
import {
  getLocalMediaSummary,
  isDirectoryPickerSupported,
  isMobileDevice,
  pickImagesFromDevice,
  requestAuthorizedMediaFolder,
} from './localMediaVault';

const OPEN_COPILOT_EVENT = 'orbiex:open_copilot_modal';
const CHROME_STORE_URL = (import.meta.env.VITE_CHROME_WEBSTORE_URL as string | undefined) || '';

export function openCopilotInstallModal() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_COPILOT_EVENT));
  }
}

function getUserEmail(): string {
  try {
    return (
      localStorage.getItem('orbiex_user_email') ||
      localStorage.getItem('orbix_user_email') ||
      localStorage.getItem('orbiex_last_account') ||
      'guest'
    )
      .trim()
      .toLowerCase();
  } catch {
    return 'guest';
  }
}

export function getPermissionsKey(email?: string): string {
  return `orbiex_voice_terms_v1_${(email || getUserEmail()).trim().toLowerCase()}`;
}

export function getPermissionsDismissedKey(email?: string): string {
  return `orbiex_voice_terms_dismissed_v1_${(email || getUserEmail()).trim().toLowerCase()}`;
}

export function hasAcceptedVoiceTerms(): boolean {
  try {
    return localStorage.getItem(getPermissionsKey()) === 'accepted';
  } catch {
    return false;
  }
}

export function hasDismissedVoiceTerms(): boolean {
  try {
    const key = getPermissionsDismissedKey();
    return sessionStorage.getItem(key) === '1' || localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function PermissionsOnboardingModal() {
  const copilotInfo = useCopilotInfo();
  const copilotConnected = copilotInfo.installed;
  const needsV2Upgrade = copilotInfo.installed && !copilotInfo.isLatest;

  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'terms' | 'extension'>('terms');
  const [agreed, setAgreed] = useState(true);
  const [activating, setActivating] = useState(false);
  const [downloadedZip, setDownloadedZip] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [mediaStatus, setMediaStatus] = useState<string>('');
  const [mediaBusy, setMediaBusy] = useState(false);

  const refreshMediaStatus = async () => {
    const s = await getLocalMediaSummary();
    if (s.hasFolder && s.folderPermission === 'granted') {
      setMediaStatus(`Pasta autorizada: "${s.folderName}" (${s.savedCount} fotos em cache)`);
    } else if (s.savedCount > 0) {
      setMediaStatus(`${s.savedCount} foto(s) da Galeria/Downloads prontas para envio.`);
    } else if (s.hasFolder) {
      setMediaStatus(`Pasta "${s.folderName}" salva (requer 1 clique se precisar reativar).`);
    } else {
      setMediaStatus('');
    }
  };

  useEffect(() => {
    if (open && step === 'extension') {
      void refreshMediaStatus();
    }
  }, [open, step]);

  const handleAuthorizeMediaAccess = async () => {
    if (mediaBusy) return;
    setMediaBusy(true);
    try {
      if (!isMobileDevice() && isDirectoryPickerSupported()) {
        const res = await requestAuthorizedMediaFolder();
        if (res.ok) {
          setMediaStatus(`Pasta "${res.folderName}" autorizada (${res.importedCount} imagens encontradas).`);
          return;
        }
        if (!res.fallbackToFilePicker) {
          setMediaStatus(res.error || 'Não foi possível autorizar a pasta.');
          return;
        }
      }
      const picked = await pickImagesFromDevice({ multiple: true });
      if (picked.ok) {
        setMediaStatus(`${picked.images.length} foto(s) adicionada(s) ao cofre para enviar ao Flow!`);
      } else if (picked.error) {
        setMediaStatus(picked.error);
      }
    } finally {
      setMediaBusy(false);
    }
  };

  useEffect(() => {
    const onManualOpen = () => {
      setStep(isMobileDevice() ? 'terms' : 'extension');
      setOpen(true);
    };
    window.addEventListener(OPEN_COPILOT_EVENT, onManualOpen);
    return () => window.removeEventListener(OPEN_COPILOT_EVENT, onManualOpen);
  }, []);

  useEffect(() => {
    const email = getUserEmail();
    if (hasAcceptedVoiceTerms() || hasDismissedVoiceTerms()) return;

    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase.auth.getUser();
        if (data?.user?.user_metadata?.orbiex_voice_terms_v1 === true) {
          localStorage.setItem(getPermissionsKey(email), 'accepted');
          return;
        }
      } catch {
        /* ignore */
      }
      if (!cancelled && !hasAcceptedVoiceTerms() && !hasDismissedVoiceTerms()) {
        setStep('terms');
        setOpen(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleDismiss = () => {
    setOpen(false);
    if (step === 'terms') {
      const key = getPermissionsDismissedKey();
      try {
        sessionStorage.setItem(key, '1');
      } catch {
        /* ignore */
      }
      try {
        localStorage.setItem(key, '1');
      } catch {
        /* ignore */
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        if (step === 'terms') {
          const key = getPermissionsDismissedKey();
          try {
            sessionStorage.setItem(key, '1');
          } catch {
            /* ignore */
          }
          try {
            localStorage.setItem(key, '1');
          } catch {
            /* ignore */
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, step]);

  const saveTermsAccepted = () => {
    const email = getUserEmail();
    try {
      localStorage.setItem(getPermissionsKey(email), 'accepted');
    } catch {
      /* ignore */
    }
    try {
      supabase.auth.updateUser({ data: { orbiex_voice_terms_v1: true } }).catch(() => {});
    } catch {
      /* ignore */
    }
  };

  const handleAcceptTerms = async () => {
    if (!agreed || activating) return;
    setActivating(true);

    // 1. Dispara verificação de abertura de nova aba no mesmo clique do usuário
    try {
      const testWin = window.open('about:blank', '_blank');
      if (testWin) testWin.close();
    } catch {
      /* ignore */
    }

    // 2. Libera permissão de microfone no navegador
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
      }
    } catch {
      /* ignore */
    }

    // 3. Solicita permissão de área de transferência antecipadamente (se suportado pelo navegador)
    try {
      if (navigator.clipboard?.readText) {
        await Promise.race([
          navigator.clipboard.readText().catch(() => ''),
          new Promise((r) => setTimeout(r, 700)),
        ]);
      }
    } catch {
      /* ignore */
    }

    const isMobile = isMobileDevice();
    if (isMobile && typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        void Notification.requestPermission().catch(() => {});
      } catch {
        /* ignore */
      }
    }
    saveTermsAccepted();
    setActivating(false);

    // Se já estiver com a extensão instalada (ou estiver no celular), finaliza direto; senão mostra o passo da extensão!
    if (copilotConnected || isMobile) {
      setOpen(false);
    } else {
      setStep('extension');
    }
  };

  const handleDownloadExtension = () => {
    if (CHROME_STORE_URL) {
      window.open(CHROME_STORE_URL, '_blank', 'noopener,noreferrer');
      return;
    }
    downloadCopilotExtensionZip();
    setDownloadedZip(true);
  };

  const handleCopyExtensionsUrl = async () => {
    await copyText('chrome://extensions');
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2500);
  };

  if (!open) return null;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) handleDismiss();
      }}
      className="fixed inset-0 z-[300] flex items-center justify-center bg-black/85 p-3 sm:p-4 backdrop-blur-xl mvz-fade-up"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={step === 'terms' ? 'Permissões do Agente Orbiex' : 'Extensão Orbiex Copilot'}
        className="relative flex w-full max-w-[348px] sm:max-w-lg max-h-[76vh] sm:max-h-[90vh] flex-col overflow-hidden rounded-[22px] sm:rounded-[28px] border border-[var(--mvz-gold)]/35 bg-gradient-to-b from-[#12100b] via-[#0b0a08] to-[#060605] shadow-[0_30px_90px_rgba(0,0,0,0.95)]"
      >
        <div className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-[var(--mvz-gold)]/15 blur-[80px]" />

        {/* CABEÇALHO FIXO COM BOTÃO FECHAR SEMPRE VISÍVEL */}
        <div className="relative z-20 flex shrink-0 items-center justify-between gap-2.5 border-b border-white/[0.07] px-4 py-3 sm:border-b-0 sm:px-8 sm:pt-7 sm:pb-2">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <div className="flex h-9 w-9 sm:h-11 sm:w-11 shrink-0 items-center justify-center rounded-xl sm:rounded-2xl border border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)] shadow-[0_0_20px_rgba(212,175,55,0.25)]">
              {step === 'terms' ? <Sparkles size={18} className="sm:w-5 sm:h-5" /> : <Puzzle size={18} className="sm:w-5 sm:h-5" />}
            </div>
            <div className="min-w-0">
              <span className="block truncate text-[9.5px] sm:text-[10.5px] font-extrabold uppercase tracking-[0.18em] sm:tracking-[0.22em] text-[var(--mvz-gold)]">
                {step === 'terms'
                  ? 'Passo 1 de 2 • Configuração Inicial'
                  : '100% Gratuito • Controle de Tela'}
              </span>
              <h2 className="truncate text-[16px] sm:text-[22px] font-black tracking-tight text-white leading-tight">
                {step === 'terms' ? 'Permissões do Agente Orbiex' : 'Extensão Orbiex Copilot'}
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Fechar"
            className="flex h-8 w-8 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white/80 transition hover:bg-white/20 hover:text-white active:scale-95"
          >
            <X size={16} />
          </button>
        </div>

        {step === 'terms' ? (
          <>
            {/* CORPO ROLÁVEL NO MOBILE PARA NUNCA TRAVAR A TELA */}
            <div className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-2.5 sm:px-8 sm:py-2">
              <p className="text-[11.5px] sm:text-[13px] leading-snug sm:leading-relaxed text-white/75">
                Para conversar por voz em tempo real com o <strong className="text-white">Agente Orbiex</strong> e permitir que ele abra e interaja com ferramentas no seu navegador (<strong className="text-[var(--mvz-gold-light)]">Google Flow, TikTok, Kling AI, Seller Center</strong>), aceite os termos abaixo:
              </p>

              <div className="mt-2.5 sm:mt-4 space-y-2 sm:space-y-3">
                <div className="flex items-start gap-2.5 sm:gap-3.5 rounded-xl sm:rounded-2xl border border-white/10 bg-black/50 p-2.5 sm:p-3.5">
                  <div className="mt-0.5 flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                    <Mic size={14} className="sm:w-4 sm:h-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-[12px] sm:text-[13px] font-bold text-white leading-snug">
                      1. Diálogo por Voz em Tempo Real
                    </h4>
                    <p className="mt-0.5 text-[10.5px] sm:text-[11.5px] leading-snug sm:leading-relaxed text-white/60">
                      Libera seu microfone uma única vez para falar naturalmente com o Agente Orbiex sem precisar digitar.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 sm:gap-3.5 rounded-xl sm:rounded-2xl border border-white/10 bg-black/50 p-2.5 sm:p-3.5">
                  <div className="mt-0.5 flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                    <MousePointerClick size={14} className="sm:w-4 sm:h-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-[12px] sm:text-[13px] font-bold text-white leading-snug">
                      2. Abertura & Controle de Interface
                    </h4>
                    <p className="mt-0.5 text-[10.5px] sm:text-[11.5px] leading-snug sm:leading-relaxed text-white/60">
                      Autoriza abrir sites automaticamente e clicar em botões internos (como no Google Flow) via Extensão Orbiex Copilot.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 sm:gap-3.5 rounded-xl sm:rounded-2xl border border-[var(--mvz-gold)]/25 bg-black/55 p-2.5 sm:p-3.5">
                  <div className="mt-0.5 flex h-7 w-7 sm:h-8 sm:w-8 shrink-0 items-center justify-center rounded-lg sm:rounded-xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                    {isMobileDevice() ? <ImageIcon size={14} className="sm:w-4 sm:h-4" /> : <FolderOpen size={14} className="sm:w-4 sm:h-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="text-[12px] sm:text-[13px] font-bold text-white leading-snug">
                      3. Área de Transferência & Acesso a Imagens Baixadas
                    </h4>
                    <p className="mt-0.5 text-[10.5px] sm:text-[11.5px] leading-snug sm:leading-relaxed text-white/60">
                      {isMobileDevice()
                        ? 'Libere o acesso às fotos no celular quando quiser para deixar a imagem pronta para o Google Flow (o sistema do celular sempre exige escolher pela galeria).'
                        : 'Libera a área de transferência no navegador agora em 1 clique (sem abrir o Finder) e prepara a Extensão Orbiex Copilot v2.6.7 para ler seus downloads no Chrome.'}
                    </p>
                    {isMobileDevice() && (
                      <button
                        type="button"
                        disabled={mediaBusy}
                        onClick={handleAuthorizeMediaAccess}
                        className="mt-2 flex h-8 sm:h-9 w-full items-center justify-center gap-1.5 sm:gap-2 rounded-lg sm:rounded-xl border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/12 px-2.5 sm:px-3 text-[11px] sm:text-[11.5px] font-bold text-[#f4d77a] hover:bg-[var(--mvz-gold)]/20 transition disabled:opacity-50"
                      >
                        <ImageIcon size={13} />
                        <span>{mediaBusy ? 'Abrindo seletor...' : 'Selecionar Fotos da Galeria (Celular)'}</span>
                      </button>
                    )}
                    {mediaStatus && <p className="mt-1.5 text-[10.5px] sm:text-[11px] font-semibold text-emerald-300">{mediaStatus}</p>}
                  </div>
                </div>
              </div>
            </div>

            {/* RODAPÉ FIXO PARA O BOTÃO FICAR SEMPRE VISÍVEL NO MOBILE */}
            <div className="relative z-20 shrink-0 border-t border-white/[0.08] bg-[#080706]/95 px-4 pt-2.5 pb-3.5 sm:border-t-0 sm:bg-transparent sm:px-8 sm:pt-3 sm:pb-7">
              <label className="flex cursor-pointer items-start gap-2.5 sm:gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-2.5 sm:p-3.5 transition hover:border-[var(--mvz-gold)]/40">
                <button
                  type="button"
                  onClick={() => setAgreed((v) => !v)}
                  className={`mt-0.5 flex h-4.5 w-4.5 sm:h-5 sm:w-5 shrink-0 items-center justify-center rounded-md border transition ${
                    agreed
                      ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)] text-black'
                      : 'border-white/25 bg-black/60 text-transparent'
                  }`}
                >
                  <Check size={12} strokeWidth={3} />
                </button>
                <span className="text-[10.5px] sm:text-[12px] leading-snug sm:leading-relaxed text-white/80 select-none">
                  Li e concordo com os Termos de Interatividade da Orbiex e autorizo microfone, pasta Downloads/galeria, área de transferência e controle de navegação.
                </span>
              </label>

              <div className="mt-2.5 sm:mt-4">
                <button
                  type="button"
                  disabled={!agreed || activating}
                  onClick={handleAcceptTerms}
                  className="mvz-btn-grad flex h-10 sm:h-12 w-full items-center justify-center gap-2 rounded-xl text-[11.5px] sm:text-[13px] font-black uppercase tracking-wider disabled:opacity-40"
                >
                  <ShieldCheck size={16} />
                  <span>{activating ? 'Liberando Permissões...' : 'Concordar e Liberar Permissões'}</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-8 sm:pt-3 sm:pb-7">
            {/* PASSO 2: ATIVAÇÃO DA EXTENSÃO ORBIEX COPILOT (100% GRÁTIS) */}
            {copilotInfo.isLatest ? (
              <div className="space-y-3.5 sm:space-y-5">
                <div className="rounded-xl sm:rounded-2xl border border-emerald-500/40 bg-emerald-500/12 p-3.5 sm:p-5 text-center space-y-2">
                  <div className="mx-auto flex h-10 w-10 sm:h-12 sm:w-12 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                    <Check size={22} strokeWidth={2.8} />
                  </div>
                  <h3 className="text-[14px] sm:text-[16px] font-black text-emerald-300">
                    Copilot v2.6.7 (Downloads + Modo Turbo + Chat do Flow) Conectado!
                  </h3>
                  <p className="text-[11.5px] sm:text-[12.5px] leading-relaxed text-white/75">
                    Tudo pronto! Agora o Agente pega suas últimas imagens baixadas no computador ou da galeria autorizada e entrega direto dentro do Google Flow (<code className="text-white">flow.google.com</code>), respeita 3s de silêncio e abre páginas em sequência.
                  </p>
                </div>

                <div className="rounded-xl sm:rounded-2xl border border-white/10 bg-black/55 p-3 sm:p-4 space-y-2 text-[11px] sm:text-[12px] text-white/80">
                  <div className="text-[10px] sm:text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--mvz-gold-light)]">
                    Acesso às Fotos Baixadas / Galeria (1 única vez):
                  </div>
                  <p className="text-[10.5px] sm:text-[11.5px] text-white/70">
                    Para o agente pegar qualquer print, imagem do WhatsApp ou foto da galeria sem você precisar buscar toda hora, autorize sua pasta de imagens uma vez — ou em <code className="text-white">chrome://extensions</code> &gt; Detalhes ative <strong className="text-white">“Permitir acesso a URLs de arquivo”</strong>.
                  </p>
                  <button
                    type="button"
                    disabled={mediaBusy}
                    onClick={handleAuthorizeMediaAccess}
                    className="flex h-9 sm:h-10 w-full items-center justify-center gap-2 rounded-xl border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/12 px-3 text-[11px] sm:text-[12px] font-bold text-[#f4d77a] hover:bg-[var(--mvz-gold)]/20 transition disabled:opacity-50"
                  >
                    {isMobileDevice() ? <ImageIcon size={14} /> : <FolderOpen size={14} />}
                    <span>{mediaBusy ? 'Abrindo seletor...' : 'Autorizar Pasta de Imagens / Selecionar Fotos'}</span>
                  </button>
                  {mediaStatus && <p className="text-[10.5px] sm:text-[11px] font-semibold text-emerald-300">{mediaStatus}</p>}
                </div>

                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="mvz-btn-grad flex h-10 sm:h-12 w-full items-center justify-center gap-2 rounded-xl text-[12px] sm:text-[13px] font-black uppercase tracking-wider"
                >
                  <Check size={16} />
                  <span>Começar a Usar Agora</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 sm:space-y-4">
                <p className="text-[11.5px] sm:text-[12.5px] leading-relaxed text-white/75">
                  {needsV2Upgrade ? (
                    <>
                      <strong className="text-amber-300">Nova atualização gratuita disponível (v2.6.7 — Paste/Upload Nativo no Chat do Flow + Zero Delay):</strong>{' '}
                      Atualize em 10 segundos e <strong className="text-white">remova todas as versões antigas repetidas</strong> em <code className="text-white">chrome://extensions</code> para o agente enviar a foto direto no chat do Google Flow sem erros:
                    </>
                  ) : (
                    <>
                      Ative a extensão oficial gratuita <strong className="text-white">v2.6.7 (Downloads + Turbo + Visão IA)</strong> no seu navegador para o Agente Orbiex conseguir <strong className="text-white">pegar fotos baixadas, abrir o Google Flow sem duplicar e subir imagens direto no chat</strong>:
                    </>
                  )}
                </p>

                {/* Botão Principal de Download / Loja */}
                <button
                  type="button"
                  onClick={handleDownloadExtension}
                  className="mvz-btn-grad flex h-10 sm:h-12 w-full items-center justify-center gap-2 rounded-xl text-[11.5px] sm:text-[13px] font-black uppercase tracking-wider shadow-[0_0_25px_rgba(212,175,55,0.3)]"
                >
                  {CHROME_STORE_URL ? <ExternalLink size={16} /> : <Download size={16} />}
                  <span>
                    {CHROME_STORE_URL
                      ? 'Adicionar Extensão no Chrome (Grátis)'
                      : downloadedZip
                      ? 'Pacote v2.6.7 Baixado! (Baixar Novamente)'
                      : needsV2Upgrade
                      ? '1. Baixar Atualização Copilot v2.6.7'
                      : '1. Baixar Extensão Orbiex Copilot v2.6.7 (Grátis)'}
                  </span>
                </button>

                {!CHROME_STORE_URL && (
                  <div className="rounded-xl sm:rounded-2xl border border-white/10 bg-black/55 p-3 sm:p-4 space-y-2 text-[11px] sm:text-[12px] text-white/80">
                    <div className="text-[10px] sm:text-[10.5px] font-extrabold uppercase tracking-wider text-[var(--mvz-gold-light)]">
                      {needsV2Upgrade
                        ? 'Como atualizar em 10 segundos para a v2.6.7 (MUITO IMPORTANTE):'
                        : 'Ativação rápida em 15 segundos:'}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span>
                        <strong className="text-white">1.</strong> Abra o painel de extensões do Chrome:
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyExtensionsUrl}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/10 px-2.5 py-1 font-mono text-[10.5px] sm:text-[11px] font-bold text-[#f4d77a] hover:bg-[var(--mvz-gold)]/20 transition"
                      >
                        {copiedUrl ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                        <span>{copiedUrl ? 'Copiado! Cole na barra do Chrome' : 'Copiar chrome://extensions'}</span>
                      </button>
                    </div>
                    {needsV2Upgrade ? (
                      <>
                        <p>
                          <strong className="text-white">2.</strong> Em <code className="text-white">chrome://extensions</code>, ative o <strong className="text-white">“Modo do desenvolvedor”</strong> (topo direito) e clique em <strong className="text-rose-300">“Remover”</strong> em <strong className="text-white">TODOS os cards antigos do Orbiex Copilot</strong> (<code className="text-white">{copilotInfo.version || 'antigos'}</code>) — deixe a tela limpa sem versões antigas!
                        </p>
                        <p>
                          <strong className="text-white">3.</strong> Dê um duplo clique no <code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">Orbiex-Copilot.zip</code> v2.6.7 baixado para extrair a pasta nova, clique em <strong className="text-[#f4d77a]">“Carregar sem compactação”</strong> apontando para a pasta extraída (com <code className="text-white">v2.6.7</code>), ative <strong className="text-white">“Permitir acesso a URLs de arquivo”</strong> nos Detalhes para ler seus downloads sem abrir Finder e recarregue esta aba!
                        </p>
                      </>
                    ) : (
                      <>
                        <p>
                          <strong className="text-white">2.</strong> Ative a chave <strong className="text-white">“Modo do desenvolvedor”</strong> lá no canto superior direito.
                        </p>
                        <p>
                          <strong className="text-white">3.</strong> Dê um duplo clique no <strong className="text-[#f4d77a]"><code className="rounded bg-white/10 px-1 py-0.5 text-[11px]">Orbiex-Copilot.zip</code></strong> para abrir a pasta, clique em <strong className="text-[#f4d77a]">“Carregar sem compactação”</strong> apontando para ela e ative <strong className="text-white">“Permitir acesso a URLs de arquivo”</strong> em Detalhes para liberar leitura direta de downloads!
                        </p>
                      </>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <span className="inline-flex items-center gap-2 text-[10.5px] sm:text-[11px] text-white/45">
                    <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
                    {needsV2Upgrade ? 'Aguardando atualização v2.6.7...' : 'Aguardando ativação automática...'}
                  </span>

                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="text-[11px] sm:text-[11.5px] font-semibold text-white/50 hover:text-white transition"
                  >
                    {needsV2Upgrade ? 'Fechar' : 'Ativar depois'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
