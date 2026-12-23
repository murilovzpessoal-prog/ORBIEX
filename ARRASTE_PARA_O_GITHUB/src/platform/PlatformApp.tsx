import { useCallback, useEffect, useState } from 'react';
import './platform.css';
import type { ViewId } from './data';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { CommandPalette } from './CommandPalette';
import { ProfileSettingsModal } from './ProfileSettingsModal';
import { CouponsModal } from './CouponsModal';
import { useUserProfile, getStoredProfile } from './useUserProfile';
import { ensureAccountTracked } from './accountStorage';

ensureAccountTracked();
import { HomeView } from './views/HomeView';
import { AgentView } from './views/AgentView';
import { WinningProductsView } from './views/WinningProductsView';
import { ProductScoreView } from './views/ProductScoreView';
import { StoreScoreView } from './views/StoreScoreView';
import { ScannerView } from './views/ScannerView';
import { PromptsView } from './views/PromptsView';
import { PromptGeneratorView } from './views/PromptGeneratorView';
import { AntiRestrictionView } from './views/AntiRestrictionView';
import { HooksView } from './views/HooksView';
import { HeadlinesView } from './views/HeadlinesView';
import { MotionExtractorView } from './views/MotionExtractorView';
import { TurboView } from './views/TurboView';
import { JourneyView } from './views/JourneyView';
import { AutomationsView } from './views/AutomationsView';
import { CommunityView, CreditsView, HelpView } from './views/MiscViews';
import { SupportChatView } from './views/SupportChatView';
import { AccessInstructionsView } from './views/AccessInstructionsView';
import { MembersView } from './views/MembersView';
import { AdmView } from './views/AdmView';
import { PermissionsOnboardingModal } from './PermissionsOnboardingModal';
import { LoginView } from './views/LoginView';
import { VoiceMode } from './views/VoiceMode';
import { getLoggedUserEmail, isAdminEmail, isCouponsOwnerEmail } from './adminConfig';
import { AI_AUTH_REQUIRED_EVENT, clearAiSessionTokens, refreshAiSessionIfNeeded } from './authSession';
import { emitVoiceTurn, getVoiceHistory, onVoiceOpenRequest, type VoiceTurn } from './voiceBus';
import { prefetchProductsCatalog } from './productsStore';
import { prefetchPromptsCatalog } from './promptsStore';
import { ViewErrorBoundary } from './ViewErrorBoundary';

const VIEW_LABEL: Partial<Record<ViewId, string>> = {
  home: 'Início',
  members: 'Área de Membros',
  agent: 'Agente Orbiex',
  journey: 'Minha Jornada',
  products: 'Produtos Campeões',
  product: 'Score de Produto',
  store: 'Score Lojista',
  scanner: 'Scanner de Perfis',
  motion: 'Extrator de Movimentos',
  turbo: 'Turbo de Seguidores',
  headlines: 'Gerador de Headlines',
  hooks: 'Hooks Virais',
  prompts: 'Biblioteca de Prompts',
  'prompt-gen': 'Gerador de Prompts',
  antirestriction: 'Scanner Antirrestrição',
  support: 'Suporte',
  adm: 'Painel ADM',
};

const VALID: ViewId[] = [
  'home',
  'members',
  'agent',
  'journey',
  'products',
  'product',
  'store',
  'scanner',
  'motion',
  'turbo',
  'headlines',
  'hooks',
  'prompts',
  'prompt-gen',
  'antirestriction',
  'automations',
  'credits',
  'community',
  'support',
  'help',
  'adm',
];

const fromHash = (): ViewId => {
  const h = window.location.hash.replace('#/', '') as ViewId;
  if (h === 'adm' && !isAdminEmail(getLoggedUserEmail())) return 'members';
  return VALID.includes(h) ? h : 'members';
};

export default function PlatformApp() {
  const [userEmail, setUserEmail] = useState<string>(() => getLoggedUserEmail());
  const isAdmin = isAdminEmail(userEmail);
  const canAccessCoupons = isCouponsOwnerEmail(userEmail);
  const [view, setView] = useState<ViewId>(fromHash);
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const [seed, setSeed] = useState<string>();
  const [startNew, setStartNew] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [couponsOpen, setCouponsOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' &&
    isCouponsOwnerEmail(getLoggedUserEmail()) &&
    window.location.hash.toLowerCase().includes('cupons')
  );
  const [authRequiredMsg, setAuthRequiredMsg] = useState<string | null>(null);
  const [voiceIdleToast, setVoiceIdleToast] = useState<string | null>(null);

  // Orbiex Voice GLOBAL: a sessão de voz sobrevive à troca de abas
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceHistory, setVoiceHistory] = useState<VoiceTurn[]>([]);
  const [keepProductsAlive, setKeepProductsAlive] = useState<boolean>(() => fromHash() === 'products');
  const [keepPromptsAlive, setKeepPromptsAlive] = useState<boolean>(() => fromHash() === 'prompts');
  const openVoice = useCallback(() => {
    setVoiceIdleToast(null);
    setVoiceHistory(getVoiceHistory());
    setVoiceOpen(true);
  }, []);
  useEffect(() => onVoiceOpenRequest(openVoice), [openVoice]);
  const closeVoice = useCallback(() => setVoiceOpen(false), []);

  // Controle oficial de autenticação na plataforma
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const hash = window.location.hash.toLowerCase();
      if (hash.includes('login') || hash.includes('entrar')) return false;
      const loggedOut = localStorage.getItem('orbiex_logged_out') === 'true';
      if (loggedOut) return false;
      const isAuth =
        localStorage.getItem('orbiex_auth') === 'true' ||
        localStorage.getItem('orbix_auth') === 'true';
      return isAuth;
    } catch {
      return false;
    }
  });

  const [showingInstructions, setShowingInstructions] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const p = window.location.pathname.toLowerCase();
    const h = window.location.hash.toLowerCase();
    return (
      p.includes('acesso') ||
      p.includes('instrucoes') ||
      p.includes('boas-vindas') ||
      h.includes('acesso') ||
      h.includes('instrucoes') ||
      h.includes('boas-vindas')
    );
  });

  // User Profile state with persistence & instant event sync
  const { profile, saveProfile: handleSaveProfile } = useUserProfile();

  const navigate = useCallback((v: ViewId) => {
    if (v === 'adm' && !isAdminEmail(getLoggedUserEmail())) return;
    if (v === 'products') setKeepProductsAlive(true);
    if (v === 'prompts') setKeepPromptsAlive(true);
    setView(v);
    window.location.hash = `#/${v}`;
    document.getElementById('mvz-main')?.scrollTo({ top: 0 });
  }, []);

  const handleLogout = useCallback(() => {
    try {
      clearAiSessionTokens();
      localStorage.removeItem('orbiex_auth');
      localStorage.removeItem('orbix_auth');
      localStorage.removeItem('projeto_member_authenticated');
      localStorage.setItem('orbiex_logged_out', 'true');
    } catch {}
    setSettingsOpen(false);
    setCouponsOpen(false);
    setAuthRequiredMsg(null);
    setUserEmail('');
    setIsAuthenticated(false);
    setView('members');
    window.location.hash = '#/login';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const prefetchView = useCallback((v: ViewId) => {
    if (v === 'products' || v === 'product' || v === 'headlines' || v === 'hooks') {
      prefetchProductsCatalog();
      if (v === 'products') setKeepProductsAlive(true);
    } else if (v === 'prompts') {
      prefetchPromptsCatalog();
      setKeepPromptsAlive(true);
    }
  }, []);

  // Pré-carrega catálogo global e aquece abas Produtos e Prompts em segundo plano logo após autenticar
  useEffect(() => {
    if (!isAuthenticated || showingInstructions) return;
    prefetchProductsCatalog();
    prefetchPromptsCatalog();
    const timer = window.setTimeout(() => {
      setKeepProductsAlive(true);
      setKeepPromptsAlive(true);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [isAuthenticated, showingInstructions]);

  // Revalida em segundo plano se a sessão logada pertence realmente a um comprador aprovado da Cakto ou ADM
  useEffect(() => {
    if (!isAuthenticated || showingInstructions) return;
    const activeEmail = getLoggedUserEmail();
    if (!activeEmail) {
      handleLogout();
      return;
    }
    if (isAdminEmail(activeEmail)) {
      let adminCancelled = false;
      void refreshAiSessionIfNeeded(activeEmail).then(async (sessionOk) => {
        if (adminCancelled || sessionOk) return;
        try {
          const ping = await fetch('/api/check-access', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: activeEmail, mode: 'session' }),
          });
          if (!adminCancelled && ping.ok) {
            setAuthRequiredMsg(
              'Sua sessão foi atualizada por segurança. Clique ao lado para reativar a IA e o Modo Voz.'
            );
          }
        } catch {
          /* ignore */
        }
      });
      return () => {
        adminCancelled = true;
      };
    }

    let cancelled = false;
    void (async () => {
      try {
        const sessionOk = await refreshAiSessionIfNeeded(activeEmail);
        const res = await fetch('/api/check-access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: activeEmail, mode: 'session' }),
        });
        if (!cancelled && res.ok) {
          const json = await res.json().catch(() => null);
          if (json && json.authorized === false) {
            handleLogout();
          } else if (json && json.authorized === true && !sessionOk) {
            setAuthRequiredMsg(
              'Sua sessão foi atualizada por segurança. Clique ao lado para reativar a IA e o Modo Voz.'
            );
          }
        }
      } catch {
        /* não derruba sessão em falha temporária de rede */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, showingInstructions, userEmail, handleLogout]);

  useEffect(() => {
    const onAuthRequired = (ev: Event) => {
      const detail = (ev as CustomEvent<{ status?: number }>).detail;
      setAuthRequiredMsg(
        detail?.status === 403
          ? 'Seu acesso à IA está suspenso ou não autorizado para esta conta.'
          : 'Sua sessão de IA expirou ou precisa ser reativada. Entre novamente para liberar o Agente e o Modo Voz.'
      );
    };
    const onForceLogout = () => handleLogout();
    let idleTimer: number | null = null;
    const onVoiceIdleClosed = (ev: Event) => {
      const msg =
        (ev as CustomEvent<{ message?: string }>).detail?.message ||
        'Modo Voz fechado após 1m45s de silêncio total para economizar créditos.';
      setVoiceIdleToast(msg);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => setVoiceIdleToast(null), 8000);
    };
    window.addEventListener(AI_AUTH_REQUIRED_EVENT, onAuthRequired);
    window.addEventListener('orbiex:force-logout', onForceLogout);
    window.addEventListener('orbiex:voice-idle-closed', onVoiceIdleClosed);
    return () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      window.removeEventListener(AI_AUTH_REQUIRED_EVENT, onAuthRequired);
      window.removeEventListener('orbiex:force-logout', onForceLogout);
      window.removeEventListener('orbiex:voice-idle-closed', onVoiceIdleClosed);
    };
  }, [handleLogout]);

  const handleLogin = useCallback(
    (email: string, name?: string) => {
      const normalized = email.trim().toLowerCase();
      try {
        localStorage.setItem('orbiex_auth', 'true');
        localStorage.setItem('orbix_auth', 'true');
        if (normalized) {
          localStorage.setItem('orbiex_user_email', normalized);
          localStorage.setItem('orbix_user_email', normalized);
        }
        localStorage.removeItem('orbiex_logged_out');
      } catch {}
      setAuthRequiredMsg(null);
      setUserEmail(normalized);
      setIsAuthenticated(true);
      if (name) {
        // Recupera a foto já salva para este e-mail (não apaga a foto no login)
        let savedAvatar: string | null = null;
        try {
          savedAvatar =
            (normalized && localStorage.getItem(`orbiex_avatar_${normalized}`)) ||
            getStoredProfile().avatarUrl ||
            null;
        } catch {}
        handleSaveProfile({ name, avatarUrl: savedAvatar });
      }
      navigate(isAdminEmail(normalized) ? 'adm' : 'members');
    },
    [handleSaveProfile, navigate]
  );

  useEffect(() => {
    const h = () => {
      const p = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();
      if (hash.includes('login') || hash.includes('entrar')) {
        setShowingInstructions(false);
        setIsAuthenticated(false);
        return;
      }
      if (
        p.includes('acesso') ||
        p.includes('instrucoes') ||
        p.includes('boas-vindas') ||
        hash.includes('acesso') ||
        hash.includes('instrucoes') ||
        hash.includes('boas-vindas')
      ) {
        setShowingInstructions(true);
      } else {
        setShowingInstructions(false);
        setView(fromHash());
        if (hash.includes('cupons') && isCouponsOwnerEmail(getLoggedUserEmail())) {
          setCouponsOpen(true);
        } else if (!isCouponsOwnerEmail(getLoggedUserEmail())) {
          setCouponsOpen(false);
        }
      }
    };
    window.addEventListener('hashchange', h);
    window.addEventListener('popstate', h);
    return () => {
      window.removeEventListener('hashchange', h);
      window.removeEventListener('popstate', h);
    };
  }, []);

  const useInAgent = useCallback(
    (text: string) => {
      setSeed(text);
      navigate('agent');
    },
    [navigate],
  );

  const clearSeed = useCallback(() => setSeed(undefined), []);

  const newChat = () => {
    setStartNew(true);
    navigate('agent');
  };
  const clearStartNew = useCallback(() => setStartNew(false), []);

  if (showingInstructions) {
    return (
      <AccessInstructionsView
        onGoToLogin={() => {
          setShowingInstructions(false);
          setIsAuthenticated(false);
        }}
      />
    );
  }

  if (!isAuthenticated) {
    return <LoginView onLogin={handleLogin} />;
  }


  return (
    <div className="mvz flex h-screen overflow-hidden">
      <Sidebar
        view={view}
        onNavigate={navigate}
        onPrefetch={prefetchView}
        open={menu}
        onClose={() => setMenu(false)}
        profile={profile}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenCoupons={canAccessCoupons ? () => setCouponsOpen(true) : undefined}
        onLogout={handleLogout}
        isAdmin={isAdmin}
        isCouponsOwner={canAccessCoupons}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          view={view}
          onMenu={() => setMenu(true)}
          onSearch={() => setPalette(true)}
          onNewChat={newChat}
          profile={profile}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        {authRequiredMsg && (
          <div
            role="alert"
            data-orbiex-reauth-banner="1"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-400/30 bg-amber-500/12 px-4 py-2.5 text-[12.5px] text-amber-100"
          >
            <span className="font-medium leading-snug">{authRequiredMsg}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleLogout}
                className="mvz-btn-grad rounded-lg px-3 py-1 text-[11.5px] font-extrabold text-black"
              >
                Reativar / Entrar novamente
              </button>
              <button
                type="button"
                onClick={() => setAuthRequiredMsg(null)}
                aria-label="Fechar aviso de sessão"
                className="rounded-lg px-2 py-1 text-[11px] text-amber-200/70 hover:bg-white/10 hover:text-white"
              >
                Fechar
              </button>
            </div>
          </div>
        )}

        <main id="mvz-main" className="mvz-scroll flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1280px] p-4 md:p-6">
            <ViewErrorBoundary viewKey={view} onGoHome={() => navigate('home')}>
              {view === 'home' && <HomeView go={navigate} />}
              {view === 'members' && <MembersView onNavigate={navigate} />}
              {view === 'agent' && <AgentView seed={seed} onSeedUsed={clearSeed} startNew={startNew} onStarted={clearStartNew} onNavigate={navigate} />}
              {view === 'journey' && <JourneyView onUse={useInAgent} onNavigate={navigate} />}
              {keepProductsAlive && (
                <div className={view === 'products' ? 'contents' : 'hidden'}>
                  <WinningProductsView
                    onUseInAgent={useInAgent}
                    onNavigate={navigate}
                    isActive={view === 'products'}
                  />
                </div>
              )}
              {view === 'product' && <ProductScoreView onUseInAgent={useInAgent} />}
              {view === 'store' && <StoreScoreView onUseInAgent={useInAgent} />}
              {view === 'scanner' && <ScannerView onUseInAgent={useInAgent} />}
              {keepPromptsAlive && (
                <div className={view === 'prompts' ? 'contents' : 'hidden'}>
                  <PromptsView onUse={useInAgent} isActive={view === 'prompts'} />
                </div>
              )}
              {view === 'prompt-gen' && <PromptGeneratorView onUseInAgent={useInAgent} onNavigate={navigate} />}
              {view === 'antirestriction' && <AntiRestrictionView />}
              {view === 'headlines' && <HeadlinesView onUse={useInAgent} />}
              {view === 'hooks' && <HooksView onUse={useInAgent} />}
              {view === 'motion' && <MotionExtractorView onUse={useInAgent} />}
              {view === 'turbo' && <TurboView onUse={useInAgent} />}
              {view === 'automations' && <AutomationsView />}
              {view === 'credits' && <CreditsView />}
              {view === 'community' && <CommunityView />}
              {view === 'support' && <SupportChatView onNavigate={navigate} onUseInAgent={useInAgent} />}
              {view === 'help' && <HelpView mode="help" />}
              {view === 'adm' && isAdmin && <AdmView onNavigate={navigate} />}
            </ViewErrorBoundary>
          </div>
        </main>
      </div>

      <CommandPalette open={palette} onClose={() => setPalette(false)} onNavigate={navigate} onPrompt={useInAgent} isAdmin={isAdmin} />

      <PermissionsOnboardingModal />

      <VoiceMode
        open={voiceOpen}
        onClose={closeVoice}
        history={voiceHistory}
        onTurn={emitVoiceTurn}
        onNavigate={navigate}
        userName={profile?.name?.split(' ')[0]}
        currentView={VIEW_LABEL[view] || view}
      />

      {voiceIdleToast && !voiceOpen && (
        <div
          role="status"
          data-orbiex-voice-idle-toast="1"
          className="mvz-fade-up fixed bottom-4 right-4 z-[195] flex max-w-[calc(100vw-2rem)] items-center gap-2.5 rounded-2xl border border-[var(--mvz-gold)]/40 bg-[#0d0c09]/95 px-3.5 py-2.5 text-[12px] text-[var(--mvz-gold-light)] shadow-[0_12px_32px_rgba(0,0,0,0.8)] backdrop-blur-xl"
        >
          <span className="max-w-[260px] leading-snug">{voiceIdleToast}</span>
          <button
            type="button"
            onClick={openVoice}
            className="mvz-btn-grad shrink-0 rounded-xl px-2.5 py-1 text-[11px] font-black uppercase text-black"
          >
            Reabrir Voz
          </button>
          <button
            type="button"
            onClick={() => setVoiceIdleToast(null)}
            aria-label="Fechar aviso"
            className="shrink-0 rounded-lg px-1.5 py-1 text-[11px] text-white/60 hover:bg-white/10 hover:text-white"
          >
            Fechar
          </button>
        </div>
      )}

      <ProfileSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        profile={profile}
        onSave={handleSaveProfile}
        onLogout={handleLogout}
      />

      {canAccessCoupons && (
        <CouponsModal
          open={couponsOpen}
          onClose={() => setCouponsOpen(false)}
          profile={profile}
          userEmail={userEmail}
        />
      )}
    </div>
  );
}
