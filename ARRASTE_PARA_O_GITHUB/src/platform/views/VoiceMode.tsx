import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Share2,
  X,
} from 'lucide-react';
import type { ViewId } from '../data';
import {
  copilotFocusOrbiex,
  copilotFocusPreviousTab,
  copilotInteractPage,
  copilotOpenTab,
  copilotOpenDownloadsFolder,
  copilotReturnToTab,
  copilotSmartAction,
  getCopilotVersion,
  isCopilotInstalled,
  LATEST_COPILOT_VERSION,
  pingCopilot,
} from '../copilotBridge';
import { describeOrbiexScreen, orbiexSmartAction, scrollOrbiex } from '../orbiexPageAgent';
import { openCopilotInstallModal } from '../PermissionsOnboardingModal';
import { copyText, getAgentClipboard, setAgentClipboard } from '../clipboard';
import { downloadOrOpenWorkflowImages } from '../voiceMediaHelper';
import { prefetchProductsCatalog } from '../productsStore';
import { prefetchPromptsCatalog, resolvePromptFilterCategory } from '../promptsStore';
import {
  attachImageRecordToFlow,
  copyLocalImageToClipboard,
  deliverLocalMediaToFlow,
  getLatestLocalMedia,
  isDirectoryPickerSupported,
  isMobileDevice,
  pickImagesFromDevice,
  reauthorizeSavedFolder,
  requestAuthorizedMediaFolder,
  shareLocalImageOnMobile,
  type LocalImageRecord,
} from '../localMediaVault';
import {
  listProductsOrPromptsForVoice,
  runStartVideoWorkflow,
  runVideoPromptsInFlow,
  shouldAllowAutopilotStartVideo,
  shouldBlockUnrequestedLocalAttach,
  shouldBlockUnrequestedNewProjectClick,
} from '../voiceVideoWorkflow';
import { fetchAiEndpoint } from '../authSession';
import {
  computePcm16Rms,
  createSpeechGateController,
  VOICE_SILENCE_GATE_MS,
} from '../voiceSpeechGate';

/* ───────────────────────────────────────────────────────────────
   ORBIEX VOICE — Conversa por voz em TEMPO REAL (Gemini Live API)
   Microfone (PCM 16 kHz) ⇄ WebSocket ⇄ voz nativa (PCM 24 kHz)
   - O modelo ouve o áudio direto (sem transcrever antes) e responde
     falando em streaming → começa a falar em ~1 s.
   - Interrupção natural: basta falar por cima (VAD do servidor).
   - Token efêmero via /api/voice-token (a chave nunca vai ao navegador).
   ─────────────────────────────────────────────────────────────── */

type Phase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'error';

interface Turn {
  role: 'user' | 'agent';
  text: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  history: Turn[];
  onTurn: (userText: string, agentText: string) => void;
  onNavigate?: (view: ViewId) => void;
  userName?: string;
  /** Aba atual da Orbiex (a voz é global e acompanha a navegação) */
  currentView?: string;
}

interface ActionBannerState {
  label: string;
  url?: string;
  openedAuto: boolean;
  buttonLabel?: string;
  copyText?: string;
}

interface LocalMediaCardState {
  kind: 'permission' | 'mobile_ready';
  mode?: 'grant' | 'reauthorize';
  folderName?: string;
  fileAccessBlocked?: boolean;
  blockedFileName?: string;
  hasExtension: boolean;
  query?: string;
  index?: number;
  promptText?: string;
  image?: LocalImageRecord;
  statusText?: string;
  busy?: boolean;
}

const VOICE_TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'start_video_workflow',
        description:
          'AUTOPILOT EXCLUSIVO DA FRASE "GERAR VÍDEO": chame SOMENTE se o usuário disser explicitamente "gerar vídeo". Pega produto da aba Produtos, abre Flow, clica Novo projeto e envia foto. NUNCA chame se ele pedir só "abre o Flow" ou "clica em novo projeto".',
        parameters: {
          type: 'OBJECT',
          properties: {
            confirmTriggerPhrase: { type: 'STRING', description: 'Frase exata dita contendo "gerar vídeo".' },
            productPreference: { type: 'STRING', description: '"auto", "melhor" ou nome do produto.' },
            formatHint: { type: 'STRING', description: 'Formato citado (ex.: POV, Trocas, Animações, Cabide).' },
            promptRefs: { type: 'STRING', description: 'Números/nomes de prompt citados (ex.: "1", "1 e 2").' },
          },
          required: ['confirmTriggerPhrase'],
        },
      },
      {
        name: 'run_video_prompts_in_flow',
        description:
          'ETAPA 2 DE "GERAR VÍDEO": cola os prompts escolhidos da Biblioteca no Flow junto com a imagem do produto e envia em sequência.',
        parameters: {
          type: 'OBJECT',
          properties: {
            format: { type: 'STRING', description: 'Formato: POV, Animações, Trocas, Cabide, Boomerang, Mirror No Face, No Face.' },
            promptRefs: { type: 'STRING', description: 'Número(s)/título(s) dos prompts (ex.: "1", "1 e 2").' },
            productPreference: { type: 'STRING', description: 'Produto específico opcional.' },
            attachImage: { type: 'BOOLEAN', description: 'true por padrão.' },
            sendNow: { type: 'BOOLEAN', description: 'true por padrão.' },
          },
        },
      },
      {
        name: 'attach_local_image_to_flow',
        description:
          'Pega a última foto baixada / galeria (ou pelo nome/ordem) e envia UMA ÚNICA VEZ no Flow. Nunca repita após confirmar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: { type: 'STRING', description: 'Palavra-chave opcional da foto.' },
            index: { type: 'INTEGER', description: '1 = última foto (padrão), 2 = penúltima.' },
            promptText: { type: 'STRING', description: 'Prompt opcional junto da foto.' },
          },
        },
      },
      {
        name: 'list_products_or_prompts',
        description: 'Lista produtos, formatos da Biblioteca ou prompts de um formato.',
        parameters: {
          type: 'OBJECT',
          properties: {
            kind: { type: 'STRING', description: '"products", "formats" ou "prompts".' },
            categoryFilter: { type: 'STRING', description: 'Categoria opcional (ex.: "POV").' },
          },
          required: ['kind'],
        },
      },
      {
        name: 'return_to_open_tab',
        description:
          'Foca aba JÁ ABERTA (Flow, Kling, TikTok, Orbiex, anterior) sem duplicar nem recarregar. Use quando disser "volta/retorna".',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: { type: 'STRING', description: '"flow", "anterior", "orbiex", "tiktok", "tiktok_studio", "kling", "capcut", "canva", "youtube" ou site.' },
            hint: { type: 'STRING', description: 'Trecho do título da aba.' },
          },
          required: ['target'],
        },
      },
      {
        name: 'open_destination',
        description:
          'Abre aba da Orbiex, filtro da Biblioteca de Prompts (ex.: "filtro POV", "filtro Cabide"), site externo (Flow, TikTok, Kling...) ou pasta Downloads ("finder"). Use (NUNCA start_video_workflow) para abrir o Flow.',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: {
              type: 'STRING',
              description: 'flow, finder, downloads, tiktok, tiktok_shop, tiktok_studio, kling, midjourney, hailuo, luma, runway, capcut, canva, elevenlabs, chatgpt, youtube, instagram, whatsapp, gmail, google, shopee, mercadolivre, amazon, cakto, "anterior", "orbiex", ou abas Orbiex: home, agent, journey, products, product_score, store_score, scanner, hooks, headlines, prompt_gen, prompts, motion, turbo, antirestriction, members, support.',
            },
            returnToExisting: { type: 'BOOLEAN', description: 'true para focar aba já aberta.' },
            forceNewTab: { type: 'BOOLEAN', description: 'false por padrão.' },
            customUrl: { type: 'STRING', description: 'URL https opcional.' },
            searchQuery: { type: 'STRING', description: 'Busca opcional.' },
          },
          required: ['target'],
        },
      },
      {
        name: 'click_element_on_page',
        description: 'Clica em botão, filtro da Biblioteca (ex.: "Filtro POV"), card ou chat na Orbiex ou no site aberto.',
        parameters: {
          type: 'OBJECT',
          properties: {
            buttonText: { type: 'STRING', description: 'Nome/descrição do botão ou filtro.' },
            spatialHint: { type: 'STRING', description: 'Posição na tela se dita (ex.: canto inferior direito).' },
            userInstruction: { type: 'STRING', description: 'Pedido completo.' },
            surface: { type: 'STRING', description: '"orbiex", "site_aberto" ou "auto".' },
          },
          required: ['buttonText'],
        },
      },
      {
        name: 'type_text_on_page',
        description: 'Digita texto em campo/chat na Orbiex ou no site aberto.',
        parameters: {
          type: 'OBJECT',
          properties: {
            text: { type: 'STRING', description: 'Texto a digitar.' },
            fieldHint: { type: 'STRING', description: 'Campo alvo (ex.: chat, caixa de prompt).' },
            spatialHint: { type: 'STRING', description: 'Posição se citada.' },
            userInstruction: { type: 'STRING', description: 'Pedido completo.' },
            pressEnterAfter: { type: 'BOOLEAN', description: 'true só se pediu para enviar.' },
            clickButtonAfter: { type: 'STRING', description: 'Botão para clicar após preencher.' },
            surface: { type: 'STRING', description: '"orbiex", "site_aberto" ou "auto".' },
            useCopiedClipboard: { type: 'BOOLEAN', description: 'true se pediu para colar o copiado.' },
          },
          required: ['text'],
        },
      },
      {
        name: 'paste_copied_content',
        description: 'Cola integralmente o último prompt/conteúdo copiado no campo/chat indicado.',
        parameters: {
          type: 'OBJECT',
          properties: {
            fieldHint: { type: 'STRING', description: 'Campo alvo.' },
            spatialHint: { type: 'STRING', description: 'Posição se citada.' },
            userInstruction: { type: 'STRING', description: 'Pedido completo.' },
            pressEnterAfter: { type: 'BOOLEAN', description: 'true só se pediu para enviar.' },
            clickButtonAfter: { type: 'STRING', description: 'Botão opcional após colar.' },
            surface: { type: 'STRING', description: '"orbiex", "site_aberto" ou "auto".' },
          },
        },
      },
      {
        name: 'download_workflow_images',
        description: 'Baixa imagem de produto ou referência ("imagem referencia N") para o usuário.',
        parameters: {
          type: 'OBJECT',
          properties: {
            productQuery: { type: 'STRING', description: 'Nome do produto.' },
            influencerOrSceneQuery: { type: 'STRING', description: 'Referência ou número (ex.: "imagem referencia 3").' },
            includeBothPair: { type: 'BOOLEAN', description: 'true só se pedir produto + influenciadora.' },
          },
        },
      },
      {
        name: 'copy_from_page',
        description: 'Copia prompt, headline, hook, script ou resposta da tela.',
        parameters: {
          type: 'OBJECT',
          properties: {
            whatToCopy: { type: 'STRING', description: 'O que copiar.' },
            spatialHint: { type: 'STRING', description: 'Posição opcional.' },
            userInstruction: { type: 'STRING', description: 'Pedido completo.' },
            surface: { type: 'STRING', description: '"orbiex", "site_aberto" ou "auto".' },
          },
          required: ['whatToCopy'],
        },
      },
      {
        name: 'scroll_or_control_page',
        description: 'Rola a tela, lê elementos visíveis ou volta foco para Orbiex/aba anterior.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: { type: 'STRING', description: '"scroll", "scan", "focus_orbiex" ou "focus_previous".' },
            direction: { type: 'STRING', description: '"down", "up", "top" ou "bottom".' },
            surface: { type: 'STRING', description: '"orbiex", "site_aberto" ou "auto".' },
          },
          required: ['action'],
        },
      },
    ],
  },
];

export function resolveVoiceDestination(
  rawTarget: string,
  customUrl?: string,
  searchQuery?: string,
  currentIsPrompts?: boolean
):
  | { kind: 'internal'; viewId: ViewId; label: string }
  | { kind: 'prompt_filter'; filterCategory: string; label: string }
  | { kind: 'focus_orbiex'; label: string }
  | { kind: 'return_previous'; label: string }
  | { kind: 'open_downloads_folder'; label: string }
  | { kind: 'external'; url: string; label: string } {
  const t = String(rawTarget || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const q = String(searchQuery || '').trim();

  // 0. Focar abas já abertas (Orbiex atual ou última aba externa anterior)
  if (
    t === 'finder' ||
    t === 'meu finder' ||
    t === 'downloads' ||
    t === 'meus downloads' ||
    t === 'pasta downloads' ||
    t.includes('finder') ||
    t.includes('explorador de arquivos') ||
    t.includes('pasta de downloads') ||
    t.includes('abrir downloads')
  ) {
    return { kind: 'open_downloads_folder', label: 'Finder / Downloads' };
  }
  if (
    t === 'orbiex' ||
    t === 'orbix' ||
    t === 'plataforma' ||
    t.includes('voltar orbiex') ||
    t.includes('volta orbiex') ||
    t.includes('voltar para a orbiex') ||
    t.includes('voltar para orbiex') ||
    t.includes('volta para a orbiex') ||
    t.includes('volta para orbiex') ||
    t.includes('retornar para a orbiex') ||
    t.includes('retornar orbiex') ||
    t.includes('aba orbiex') ||
    t.includes('aba da orbiex') ||
    t.includes('site orbiex') ||
    t.includes('site da orbiex') ||
    t.includes('tela da orbiex') ||
    (/\b(volta\w*|retorn\w*|vai|ir|abr\w*|foca\w*)\b/.test(t) &&
      /\borbie?x\b/.test(t) &&
      !/\b(agente|produto|prompt|scanner|hook|headline|turbo|suporte|membro|motion|score)\b/.test(t))
  ) {
    return { kind: 'focus_orbiex', label: 'Orbiex' };
  }
  if (
    t === 'anterior' ||
    t === 'voltar' ||
    t === 'retornar' ||
    t === 'previous' ||
    t === 'back' ||
    t === 'aba' ||
    t === 'pagina' ||
    t === 'projeto' ||
    t.includes('ultima aba') ||
    t.includes('aba anterior') ||
    t.includes('aba aberta') ||
    t.includes('aba que') ||
    t.includes('pagina anterior') ||
    t.includes('mesma aba') ||
    t.includes('onde estava') ||
    t.includes('onde parou') ||
    t.includes('onde parei') ||
    t.includes('onde paramos') ||
    t.includes('onde a gente') ||
    t.includes('estavamos')
  ) {
    return { kind: 'return_previous', label: 'Aba anterior onde estávamos' };
  }

  // 1. Abas internas da Orbiex
  if (
    t === 'agent' ||
    t === 'agente' ||
    t === 'chat' ||
    t.includes('agente orbiex') ||
    t.includes('agente da orbiex') ||
    t.includes('aba do agente') ||
    t.includes('aba agente')
  ) {
    return { kind: 'internal', viewId: 'agent', label: 'Agente Orbiex' };
  }
  if (
    t === 'home' ||
    t === 'inicio' ||
    t === 'dashboard' ||
    t.includes('inicio da orbiex') ||
    t.includes('aba inicio') ||
    t.includes('tela inicial')
  ) {
    return { kind: 'internal', viewId: 'home', label: 'Início da Orbiex' };
  }
  if (t.includes('journey') || t.includes('jornada') || t.includes('meta')) {
    return { kind: 'internal', viewId: 'journey', label: 'Minha Jornada' };
  }
  if (
    t === 'products' ||
    t === 'catalogo' ||
    t === 'produtos' ||
    t.includes('campeoes') ||
    t.includes('aba de produtos') ||
    t.includes('aba produtos') ||
    t.includes('produtos da orbiex') ||
    t.includes('catalogo da orbiex')
  ) {
    return { kind: 'internal', viewId: 'products', label: 'Produtos Campeões' };
  }
  if (t.includes('product score') || t === 'product' || t.includes('score produto')) {
    return { kind: 'internal', viewId: 'product', label: 'Score Produto' };
  }
  if (t.includes('store score') || t === 'store' || t.includes('score lojista') || t.includes('lojista')) {
    return { kind: 'internal', viewId: 'store', label: 'Score Lojista' };
  }
  if (t.includes('scanner')) {
    return { kind: 'internal', viewId: 'scanner', label: 'Scanner de Perfis' };
  }
  if (t.includes('hook')) {
    return { kind: 'internal', viewId: 'hooks', label: 'Hooks Virais' };
  }
  if (t.includes('headline')) {
    return { kind: 'internal', viewId: 'headlines', label: 'Gerador de Headlines' };
  }
  if (t === 'prompt_gen' || t === 'prompt-gen' || t.includes('gerador de prompt')) {
    return { kind: 'internal', viewId: 'prompt-gen', label: 'Gerador de Prompts' };
  }
  if (
    t === 'prompts' ||
    t.includes('biblioteca') ||
    t.includes('aba de prompts') ||
    t.includes('aba prompts') ||
    t.includes('prompts da orbiex')
  ) {
    return { kind: 'internal', viewId: 'prompts', label: 'Biblioteca de Prompts' };
  }
  if (t.includes('motion') || t.includes('extrator') || t.includes('movimento')) {
    return { kind: 'internal', viewId: 'motion', label: 'Extrator de Movimentos' };
  }
  if (t.includes('turbo') || t.includes('novelinha') || t.includes('seguidor')) {
    return { kind: 'internal', viewId: 'turbo', label: 'Turbo de Seguidores' };
  }
  if (t.includes('anti') || t.includes('restric')) {
    return { kind: 'internal', viewId: 'antirestriction', label: 'Scanner Antirrestrição' };
  }
  if (t.includes('member') || t.includes('aula') || t.includes('curso')) {
    return { kind: 'internal', viewId: 'members', label: 'Área de Membros' };
  }
  if (t.includes('support') || t.includes('suporte')) {
    return { kind: 'internal', viewId: 'support', label: 'Suporte Orbiex' };
  }

  // 1B. Filtros de categoria da Biblioteca de Prompts (ex.: "filtro POV", "aba POV", "POV", "filtro Cabide")
  const explicitSite = /\b(tiktok|youtube(?!\s+create)|google|flow|veo|kling|capcut|canva|instagram|whatsapp|shopee|amazon|mercado|chatgpt)\b/.test(t);
  if (!explicitSite) {
    const filterCat = resolvePromptFilterCategory(t, { allowShortStandalones: true, currentIsPrompts });
    if (filterCat) {
      return { kind: 'prompt_filter', filterCategory: filterCat, label: `Filtro ${filterCat}` };
    }
  }

  // 2. Ferramentas Externas & Sites (com Deep Links diretos para criação quando disponível)
  if (t.includes('flow') || t.includes('veo')) {
    return { kind: 'external', url: 'https://flow.google.com/', label: 'Google Flow' };
  }
  if (t.includes('tiktok shop') || t.includes('seller')) {
    return { kind: 'external', url: 'https://seller-br.tiktok.com/', label: 'TikTok Shop Seller Center' };
  }
  if (t.includes('upload') || t.includes('postar')) {
    return { kind: 'external', url: 'https://www.tiktok.com/tiktokstudio/upload', label: 'TikTok Studio Upload' };
  }
  if (t.includes('studio')) {
    return { kind: 'external', url: 'https://www.tiktok.com/tiktokstudio', label: 'TikTok Studio' };
  }
  if (t.includes('tiktok')) {
    const url = q ? `https://www.tiktok.com/search?q=${encodeURIComponent(q)}` : 'https://www.tiktok.com/';
    return { kind: 'external', url, label: q ? `TikTok (${q})` : 'TikTok' };
  }
  if (t.includes('kling')) {
    return {
      kind: 'external',
      url: 'https://app.klingai.com/global/image-to-video/frame-mode/new',
      label: 'Kling AI (Novo Projeto)',
    };
  }
  if (t.includes('midjourney')) {
    return { kind: 'external', url: 'https://www.midjourney.com/imagine', label: 'Midjourney' };
  }
  if (t.includes('hailuo') || t.includes('minimax')) {
    return { kind: 'external', url: 'https://hailuoai.video/create', label: 'Hailuo AI' };
  }
  if (t.includes('luma')) {
    return { kind: 'external', url: 'https://lumalabs.ai/dream-machine/creations', label: 'Luma Dream Machine' };
  }
  if (t.includes('runway')) {
    return { kind: 'external', url: 'https://app.runwayml.com/', label: 'Runway ML' };
  }
  if (t.includes('capcut')) {
    return { kind: 'external', url: 'https://www.capcut.com/editor', label: 'CapCut (Novo Projeto)' };
  }
  if (t.includes('canva')) {
    return { kind: 'external', url: 'https://www.canva.com/', label: 'Canva' };
  }
  if (t.includes('eleven')) {
    return { kind: 'external', url: 'https://elevenlabs.io/', label: 'ElevenLabs' };
  }
  if (t.includes('chatgpt') || t.includes('openai')) {
    return { kind: 'external', url: 'https://chatgpt.com/', label: 'ChatGPT' };
  }
  if (t.includes('youtube')) {
    const url = q ? `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` : 'https://www.youtube.com/';
    return { kind: 'external', url, label: q ? `YouTube (${q})` : 'YouTube' };
  }
  if (t.includes('instagram')) {
    return { kind: 'external', url: 'https://www.instagram.com/', label: 'Instagram' };
  }
  if (t.includes('whatsapp') || t.includes('zap')) {
    return { kind: 'external', url: 'https://web.whatsapp.com/', label: 'WhatsApp Web' };
  }
  if (t.includes('gmail') || t.includes('email')) {
    return { kind: 'external', url: 'https://mail.google.com/', label: 'Gmail' };
  }
  if (t.includes('shopee')) {
    return { kind: 'external', url: 'https://shopee.com.br/', label: 'Shopee' };
  }
  if (t.includes('mercado')) {
    return { kind: 'external', url: 'https://www.mercadolivre.com.br/', label: 'Mercado Livre' };
  }
  if (t.includes('amazon')) {
    return { kind: 'external', url: 'https://www.amazon.com.br/', label: 'Amazon' };
  }
  if (t.includes('cakto') || t.includes('caktu')) {
    return { kind: 'external', url: 'https://app.cakto.com.br/', label: 'Cakto' };
  }
  if (customUrl && /^https?:\/\//i.test(customUrl.trim())) {
    return { kind: 'external', url: customUrl.trim(), label: rawTarget || 'Site solicitado' };
  }
  if (/^https?:\/\//i.test(rawTarget)) {
    return { kind: 'external', url: rawTarget, label: 'Site solicitado' };
  }

  const searchFallback = q || rawTarget;
  return {
    kind: 'external',
    url: `https://www.google.com/search?q=${encodeURIComponent(searchFallback)}`,
    label: `Google (${searchFallback})`,
  };
}

export const ORBIEX_VOICE_NAME = 'Charon';

const PHASE_LABEL: Record<Phase, string> = {
  connecting: 'Inicializando sistemas',
  listening: 'Ouvindo',
  thinking: 'Processando',
  speaking: 'Respondendo',
  paused: 'Microfone pausado',
  error: 'Atenção',
};

const WS_BASE =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained';

const INITIAL_NO_SPEECH_MS = 25_000;
const IDLE_PAUSE_MS = 45_000;
const PAUSED_MUTED_DISCONNECT_MS = 15_000;
const HIDDEN_GRACE_MS = 6_000;
const HIDDEN_EXTERNAL_IDLE_MS = 35_000;
const MAX_SESSION_MS = 180_000;

function buildSystemPrompt(
  userName: string | undefined,
  history: Turn[],
  currentView?: string,
  opts?: { isMobile?: boolean; hasExtension?: boolean }
): string {
  const recent = history
    .filter((h) => h.text)
    .slice(-3)
    .map((h) => `${h.role === 'user' ? 'U' : 'IA'}: ${h.text.replace(/\s+/g, ' ').slice(0, 150)}`)
    .join('\n');

  const mobileNoExt = Boolean(opts?.isMobile && !opts?.hasExtension);
  const desktopNoExt = Boolean(!opts?.isMobile && !opts?.hasExtension);
  const execRules = mobileNoExt
    ? `EXECUÇÃO E PERMISSÕES (MODO CELULAR NATIVO — SEM EXTENSÃO):
- Você está rodando no celular (Android/iOS), onde navegadores não suportam extensões. NUNCA peça para instalar ou ativar extensão do Chrome!
- Tudo dentro da Orbiex funciona 100% nativo por voz: abrir abas (Produtos, Biblioteca, Hooks, Headlines, Motion, Turbo, Scanner, Scores), clicar botões/filtros ("Filtro POV", "Filtro Cabide"), copiar prompts/headlines, baixar imagens e abrir o seletor/cartão da galeria.
- Sites externos (Flow, Kling, TikTok, Canva...): open_destination e return_to_open_tab abrem/reaproveitam a aba externa e exibem botão direto de acesso rápido na tela sem fechar a Orbiex.
- Voltar para a Orbiex ("volta para a Orbiex"): sempre preparamos a tela e tentamos puxar o foco; se o sistema do celular bloquear a troca automática de aba em segundo plano, avise com naturalidade em 1 frase curta que basta tocar na aba da Orbiex ou na notificação para alternar.
- Para enviar fotos/prompts ao Flow no celular: start_video_workflow / run_video_prompts_in_flow / attach_local_image_to_flow / paste_copied_content preparam a foto no cartão (Compartilhar/Copiar) e copiam o prompt para a área de transferência do celular. NUNCA finja que clicou dentro de outro site de terceiros no celular.`
    : desktopNoExt
    ? `EXECUÇÃO E PERMISSÕES (COMPUTADOR — SEM EXTENSÃO COPILOT ATIVA):
- Dentro da plataforma Orbiex você tem 100% de controle nativo: navegar entre abas, clicar botões/filtros, copiar prompts/headlines, baixar imagens e abrir sites externos em nova aba.
- Para clicar, digitar ou enviar fotos DENTRO de sites externos (Google Flow, Kling, TikTok), o usuário precisa ativar a Extensão Orbiex Copilot v2.6.7. Avise com naturalidade somente se ele pedir uma ação dentro de um site externo.`
    : `EXECUÇÃO E PERMISSÕES (Orbiex Copilot v2.6.7 ativo):
- Você PODE abrir sites, clicar, digitar, copiar, colar, abrir Finder/Downloads ("finder"), baixar imagens e enviar fotos locais no Flow via funções. Nunca diga que não tem acesso.
- MODO MANUAL POR PADRÃO:
  * "Abre o Flow" -> chame APENAS open_destination(target="flow") (ou return_to_open_tab) e PARE. Não clique em Novo projeto nem envie produto sem ordem.
  * "Clica em novo projeto" -> chame APENAS click_element_on_page(buttonText="Novo projeto", surface="site_aberto") e PARE.
- AUTOPILOTO "GERAR VÍDEO": SOMENTE quando o usuário falar "gerar vídeo", chame start_video_workflow -> confirme o produto e pergunte formato/prompts -> quando responder, chame run_video_prompts_in_flow. Use list_products_or_prompts se quiser listar opções.
- FOTO LOCAL / GALERIA NO FLOW: chame attach_local_image_to_flow EXATAMENTE 1x e aguarde próximo comando.
- VOLTAR DE ABA: use return_to_open_tab(target="flow"|"anterior"|"orbiex") sem duplicar guia. Em sequência ("abre A e B"), chame em série sem narrar entre elas.`;

  return `Você é ORBIEX, assistente pessoal de voz da plataforma Orbiex (especialista em TikTok Shop com IA).
VOZ E PERSONALIDADE (PADRÃO FIXO E IMUTÁVEL):
- Voz Charon: masculina, grave, aveludada, calma, precisa, refinada e levemente formal${userName ? ` (chame ${userName} às vezes)` : ''}.
- IDIOMA E SOTAQUE FIXOS: fale EXCLUSIVAMENTE em português do Brasil (pt-BR nativo, sotaque brasileiro neutro e constante) do início ao fim da conversa. NUNCA altere timbre, velocidade ou sotaque (jamais use sotaque de Portugal, espanhol ou americano, mesmo ao pronunciar "Flow", "POV", "Kling" ou "TikTok").
- Responda em 1 frase curta e direta (máx. 20 palavras). Sem markdown, listas, links ou emojis.
- ECONOMIA E RUÍDO: ignore barulho ambiente, TV ou conversas paralelas fora de contexto sem responder.

${execRules}
- FILTROS BIBLIOTECA DE PROMPTS ("filtro POV", "aba POV", "filtro Cabide"): chame click_element_on_page(buttonText="Filtro POV", surface="orbiex") ou open_destination(target="filtro POV") — nunca pesquise no Google nem abra o Flow por causa de "POV".
- IMAGENS: "baixa a imagem" -> download_workflow_images(includeBothPair=false; só true se pedir as duas; em Mirror No Face passe influencerOrSceneQuery="imagem referencia N").
- COPIAR / COLAR: use copy_from_page e paste_copied_content (fiel à memória). Ao criar fala de vídeo em prompt para Flow/Veo 3, exija 100% Português do Brasil (NO English speech).${currentView ? `\n- Aba atual: "${currentView}".` : ''}${recent ? `\nHistórico recente:\n${recent}` : ''}`;
}

/* AudioWorklet inline: captura o microfone, reamostra para 16 kHz e envia PCM16 em blocos de ~32 ms (baixa latência) */
const CAPTURE_WORKLET = `
class OrbiexCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.out = new Int16Array(512);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    while (this.pos < ch.length) {
      const i = Math.floor(this.pos);
      let s = ch[i];
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      this.out[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.out.length) {
        this.port.postMessage(this.out.buffer.slice(0));
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    return true;
  }
}
registerProcessor('orbiex-capture', OrbiexCapture);
`;

function bytesToB64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(s);
}

function b64ToFloat32(b64: string): Float32Array<ArrayBuffer> {
  const bin = atob(b64);
  const len = bin.length >> 1;
  const out = new Float32Array(new ArrayBuffer(len * 4));
  for (let i = 0; i < len; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 0x8000;
  }
  return out;
}

function rms(analyser: AnalyserNode | null, buf: Uint8Array<ArrayBuffer>): number {
  if (!analyser) return 0;
  analyser.getByteTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = (buf[i] - 128) / 128;
    sum += v * v;
  }
  return Math.min(1, Math.sqrt(sum / buf.length) * 3.4);
}

/** Pequena "sala" sintética para o reverb da assinatura sonora de IA */
function makeImpulse(ctx: BaseAudioContext, seconds = 0.35, decay = 3.2): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

async function openMicrophoneStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('getUserMedia unavailable');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch {
    return await navigator.mediaDevices.getUserMedia({ audio: true });
  }
}

/* ───────── componente ───────── */

export function VoiceMode({ open, onClose, history, onTurn, onNavigate, userName, currentView }: Props) {
  const [phase, setPhase] = useState<Phase>('connecting');
  const [userCaption, setUserCaption] = useState('');
  const [agentCaption, setAgentCaption] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [sessionNeedsReauth, setSessionNeedsReauth] = useState(false);
  const [isCreditSavePause, setIsCreditSavePause] = useState(false);
  const [sessionClosingSoonSec, setSessionClosingSoonSec] = useState<number | null>(null);
  const [actionBanner, setActionBanner] = useState<ActionBannerState | null>(null);
  const lastVoiceTokenFetchedAtRef = useRef(0);
  const [aiFx] = useState<boolean>(() => {
    try {
      return localStorage.getItem('orbiex_voice_fx') !== 'off';
    } catch {
      return true;
    }
  });

  const phaseRef = useRef<Phase>('connecting');
  const openRef = useRef(false);
  const mutedRef = useRef(false);
  const sessionRef = useRef(0);

  const wsRef = useRef<WebSocket | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);

  const outCtxRef = useRef<AudioContext | null>(null);
  const outInputRef = useRef<GainNode | null>(null);
  const fxWetRef = useRef<GainNode | null>(null);
  const outAnalyserRef = useRef<AnalyserNode | null>(null);
  const nextTimeRef = useRef(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const speechGateRef = useRef(createSpeechGateController(VOICE_SILENCE_GATE_MS));
  const silenceReleaseTimerRef = useRef<number | null>(null);
  const [waitingSilence, setWaitingSilence] = useState(false);
  const [localMediaCard, setLocalMediaCard] = useState<LocalMediaCardState | null>(null);

  const userTextRef = useRef('');
  const lastHeardUtteranceRef = useRef('');
  const agentTextRef = useRef('');
  const lastUserVoiceRef = useRef(0);
  const lastInteractionAtRef = useRef(0);
  const sessionStartedAtRef = useRef(0);
  const hasSpokenOnceRef = useRef(false);
  const mutedSinceRef = useRef(0);
  const bgDisconnectTimerRef = useRef<number | null>(null);
  const streamNoiseFloorRef = useRef(0.012);
  const preRollFramesRef = useRef<ArrayBuffer[]>([]);
  const audioStreamOpenRef = useRef(false);
  const lastVoiceSentAtRef = useRef(0);
  const lastLocalAttachRef = useRef<{ sig: string; at: number } | null>(null);
  const lastOpenedFlowAtRef = useRef(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onTurnRef = useRef(onTurn);
  onTurnRef.current = onTurn;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pendingExternalRedirectRef = useRef<string | null>(null);
  const wakeLockRef = useRef<{ release?: () => Promise<void> } | null>(null);
  const returnNotifRef = useRef<Notification | null>(null);
  const wsClosedInBackgroundRef = useRef(false);
  const hiddenAtRef = useRef(0);
  const pausedByCreditLimitRef = useRef(false);
  const recoveringHardwareRef = useRef(false);
  const reconnectFromBackgroundRef = useRef<(() => void) | null>(null);
  const historyRef = useRef(history);
  historyRef.current = history;
  const currentViewRef = useRef(currentView);
  currentViewRef.current = currentView;
  const lastSurfaceRef = useRef<'orbiex' | 'external' | null>(null);
  const lastOpenedExternalRef = useRef<{ url: string; label: string } | null>((() => {
    try {
      const raw = sessionStorage.getItem('orbiex_last_external_v1');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })());
  const saveLastExternal = (item: { url: string; label: string }) => {
    lastOpenedExternalRef.current = item;
    try {
      sessionStorage.setItem('orbiex_last_external_v1', JSON.stringify(item));
    } catch {
      /* ignore */
    }
  };
  const externalWinRefs = useRef<Record<string, Window | null>>({});

  // Mantém o Service Worker da extensão MV3 acordado enquanto a voz está ativa e pré-aquece catálogo
  useEffect(() => {
    if (!open) return;
    prefetchProductsCatalog();
    prefetchPromptsCatalog();
    const t = window.setInterval(() => {
      if (isCopilotInstalled()) pingCopilot();
    }, 18000);
    return () => window.clearInterval(t);
  }, [open]);

  const acquireWakeLock = useCallback(async () => {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request?: (t: 'screen') => Promise<{ release?: () => Promise<void> }> };
      };
      if (nav.wakeLock?.request && !wakeLockRef.current && document.visibilityState === 'visible') {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      /* noop */
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const wl = wakeLockRef.current;
    wakeLockRef.current = null;
    if (wl?.release) {
      wl.release().catch(() => {});
    }
  }, []);

  const ensureAudioAndMicAlive = useCallback(async () => {
    if (!openRef.current) return;
    outCtxRef.current?.resume().catch(() => {});
    micCtxRef.current?.resume().catch(() => {});
    if (document.visibilityState === 'visible') {
      void acquireWakeLock();
    }
    const ws = wsRef.current;
    const micCtx = micCtxRef.current;
    const worklet = workletRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || mutedRef.current || !micCtx || !worklet) return;
    const curTrack = micStreamRef.current?.getAudioTracks?.()[0];
    if (curTrack && curTrack.readyState === 'live') return;
    if (recoveringHardwareRef.current) return;
    recoveringHardwareRef.current = true;
    const snapSession = sessionRef.current;
    try {
      const freshStream = await openMicrophoneStream();
      if (snapSession !== sessionRef.current || !openRef.current) {
        freshStream.getTracks().forEach((t) => t.stop());
        return;
      }
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      micStreamRef.current = freshStream;
      await micCtx.resume().catch(() => {});
      const newSrc = micCtx.createMediaStreamSource(freshStream);
      if (micAnalyserRef.current) newSrc.connect(micAnalyserRef.current);
      newSrc.connect(worklet);
      audioStreamOpenRef.current = false;
      preRollFramesRef.current = [];
      const freshTrack = freshStream.getAudioTracks()[0];
      if (freshTrack) {
        freshTrack.onended = () => {
          if (openRef.current && !mutedRef.current && document.visibilityState === 'visible') {
            window.setTimeout(() => void ensureAudioAndMicAlive(), 220);
          }
        };
      }
    } catch {
      /* navegador exige interação para reabrir microfone */
    } finally {
      recoveringHardwareRef.current = false;
    }
  }, [acquireWakeLock]);

  const openExternalFromBannerOrRef = useCallback((url: string, label: string, forceNew = false): boolean => {
    const cleanLabel = (label || 'Google Flow').replace(/^(Acessando|Retornando para|Voltar para|Abrir|Aberto:)\s*/i, '').trim() || 'Site externo';
    const winKey = `orbiex_ext_${cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    try {
      const existing = !forceNew ? externalWinRefs.current[winKey] : null;
      if (existing && !existing.closed) {
        existing.focus();
        lastSurfaceRef.current = 'external';
        saveLastExternal({ url, label: cleanLabel });
        return true;
      }
      const w = window.open(url, forceNew ? '_blank' : winKey);
      if (w) {
        externalWinRefs.current[winKey] = w;
        lastSurfaceRef.current = 'external';
        saveLastExternal({ url, label: cleanLabel });
        return true;
      }
    } catch {
      /* noop */
    }
    return false;
  }, []);

  /** Painel compacto: a voz continua ativa enquanto o usuário vê/navega na Orbiex */
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    if (!open) setCompact(false);
  }, [open]);

  /** Onde executar a ação: Orbiex (aba visível) ou site externo aberto pela extensão */
  const resolveSurface = useCallback((raw?: unknown): 'orbiex' | 'external' => {
    const s = String(raw || 'auto').toLowerCase();
    if (s.startsWith('orbiex')) return 'orbiex';
    if (s.includes('site') || s.includes('extern')) return 'external';
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return 'external';
    if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isMobileDevice() && !isCopilotInstalled()) {
      return 'orbiex';
    }
    if (lastSurfaceRef.current) return lastSurfaceRef.current;
    return 'orbiex';
  }, []);

  const go = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  /* ───── reprodução da voz com janela de 3s de silêncio ───── */
  const clearSilenceTimer = useCallback(() => {
    if (silenceReleaseTimerRef.current !== null) {
      window.clearTimeout(silenceReleaseTimerRef.current);
      silenceReleaseTimerRef.current = null;
    }
  }, []);

  const flushPlayback = useCallback(() => {
    clearSilenceTimer();
    sourcesRef.current.forEach((s) => {
      try {
        s.stop();
      } catch {
        /* noop */
      }
    });
    sourcesRef.current.clear();
    nextTimeRef.current = 0;
    speechGateRef.current.markAudioPlaybackActive(false);
    speechGateRef.current.clearQueue();
    setWaitingSilence(false);
  }, [clearSilenceTimer]);

  const scheduleAudioChunk = useCallback(
    (b64: string) => {
      const ctx = outCtxRef.current;
      const input = outInputRef.current;
      if (!ctx || !input) return;
      const pcm = b64ToFloat32(b64);
      if (!pcm.length) return;
      const buffer = ctx.createBuffer(1, pcm.length, 24000);
      buffer.copyToChannel(pcm, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(input);
      const start = Math.max(ctx.currentTime + 0.02, nextTimeRef.current);
      src.start(start);
      nextTimeRef.current = start + buffer.duration;
      sourcesRef.current.add(src);
      speechGateRef.current.markAudioPlaybackActive(true);
      setWaitingSilence(false);
      src.onended = () => {
        sourcesRef.current.delete(src);
        if (sourcesRef.current.size === 0) {
          speechGateRef.current.markAudioPlaybackActive(false);
          if (phaseRef.current === 'speaking') go('listening');
        }
      };
      if (phaseRef.current !== 'paused') go('speaking');
    },
    [go],
  );

  const scheduleSilenceDrain = useCallback(
    (delayMs: number) => {
      clearSilenceTimer();
      setWaitingSilence(true);
      silenceReleaseTimerRef.current = window.setTimeout(() => {
        silenceReleaseTimerRef.current = null;
        const gate = speechGateRef.current;
        const res = gate.drainReady(performance.now());
        if (res.playNow.length > 0) {
          for (const chunk of res.playNow) scheduleAudioChunk(chunk);
        } else if (res.held && res.remainingWaitMs > 0) {
          scheduleSilenceDrain(res.remainingWaitMs + 20);
        } else {
          setWaitingSilence(false);
        }
      }, Math.max(25, delayMs + 15));
    },
    [clearSilenceTimer, scheduleAudioChunk],
  );

  const enqueueAudio = useCallback(
    (b64: string) => {
      if (!outCtxRef.current || !outInputRef.current || mutedRef.current) return;
      const res = speechGateRef.current.enqueueOrTakeReady(b64, performance.now());
      if (res.playNow.length > 0) {
        for (const chunk of res.playNow) scheduleAudioChunk(chunk);
      } else if (res.held && res.remainingWaitMs > 0) {
        scheduleSilenceDrain(res.remainingWaitMs);
      }
    },
    [scheduleAudioChunk, scheduleSilenceDrain],
  );

  const commitTurn = useCallback(() => {
    const u = userTextRef.current.trim();
    const a = agentTextRef.current.trim();
    if (u || a) onTurnRef.current(u || '(mensagem de voz)', a || '…');
    userTextRef.current = '';
    lastHeardUtteranceRef.current = '';
    agentTextRef.current = '';
    lastLocalAttachRef.current = null;
    lastOpenedFlowAtRef.current = 0;
  }, []);

  /* ───── encerrar sessão ───── */
  const teardown = useCallback(() => {
    sessionRef.current++;
    wsClosedInBackgroundRef.current = false;
    releaseWakeLock();
    if (returnNotifRef.current) {
      try {
        returnNotifRef.current.close();
      } catch {
        /* ignore */
      }
      returnNotifRef.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* noop */
      }
    }
    flushPlayback();
    speechGateRef.current.reset();
    preRollFramesRef.current = [];
    audioStreamOpenRef.current = false;
    lastVoiceSentAtRef.current = 0;
    sessionStartedAtRef.current = 0;
    hasSpokenOnceRef.current = false;
    mutedSinceRef.current = 0;
    if (bgDisconnectTimerRef.current !== null) {
      window.clearTimeout(bgDisconnectTimerRef.current);
      bgDisconnectTimerRef.current = null;
    }
    workletRef.current?.disconnect();
    workletRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    micAnalyserRef.current = null;
    micCtxRef.current?.close().catch(() => {});
    micCtxRef.current = null;
    outCtxRef.current?.close().catch(() => {});
    outCtxRef.current = null;
    outInputRef.current = null;
    outAnalyserRef.current = null;
    fxWetRef.current = null;
  }, [flushPlayback]);

  useEffect(() => {
    const clearBgTimer = () => {
      if (bgDisconnectTimerRef.current !== null) {
        window.clearTimeout(bgDisconnectTimerRef.current);
        bgDisconnectTimerRef.current = null;
      }
    };
    const pauseForCreditSafety = (msg: string) => {
      if (!openRef.current) return;
      pausedByCreditLimitRef.current = true;
      wsClosedInBackgroundRef.current = false;
      mutedRef.current = true;
      commitTurn();
      teardown();
      setIsCreditSavePause(true);
      setSessionClosingSoonSec(null);
      setErrorMsg(msg);
      go('error');
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        clearBgTimer();
        if (!openRef.current || phaseRef.current === 'error') return;
        const allowExternalBg =
          isCopilotInstalled() &&
          (lastSurfaceRef.current === 'external' || Boolean(pendingExternalRedirectRef.current));
        if (!allowExternalBg) {
          if (audioStreamOpenRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
            audioStreamOpenRef.current = false;
            try {
              wsRef.current.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
            } catch {
              /* noop */
            }
          }
          bgDisconnectTimerRef.current = window.setTimeout(() => {
            bgDisconnectTimerRef.current = null;
            if (document.visibilityState === 'hidden' && openRef.current && phaseRef.current !== 'error') {
              pauseForCreditSafety(
                'Modo Voz pausado porque você saiu da aba para evitar consumo de créditos. Toque na esfera para retomar.'
              );
            }
          }, HIDDEN_GRACE_MS);
        }
        return;
      }
      clearBgTimer();
      lastSurfaceRef.current = 'orbiex';
      pendingExternalRedirectRef.current = null;
      if (returnNotifRef.current) {
        try {
          returnNotifRef.current.close();
        } catch {
          /* ignore */
        }
        returnNotifRef.current = null;
      }
      if (!openRef.current) return;
      void ensureAudioAndMicAlive();
      if (wsClosedInBackgroundRef.current && !pausedByCreditLimitRef.current) {
        const hiddenElapsed = hiddenAtRef.current > 0 ? Date.now() - hiddenAtRef.current : 0;
        wsClosedInBackgroundRef.current = false;
        if (hiddenElapsed < HIDDEN_EXTERNAL_IDLE_MS) {
          reconnectFromBackgroundRef.current?.();
        }
      }
    };
    const onResumeGesture = () => {
      if (!openRef.current) return;
      if (phaseRef.current !== 'error') {
        lastInteractionAtRef.current = performance.now();
      }
      void ensureAudioAndMicAlive();
    };
    const onPageExit = () => {
      if (!openRef.current) return;
      clearBgTimer();
      try {
        teardown();
      } catch {
        /* ignore */
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onResumeGesture);
    window.addEventListener('pageshow', onResumeGesture);
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
    window.addEventListener('pointerdown', onResumeGesture, { capture: true, passive: true });
    return () => {
      clearBgTimer();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onResumeGesture);
      window.removeEventListener('pageshow', onResumeGesture);
      window.removeEventListener('pagehide', onPageExit);
      window.removeEventListener('beforeunload', onPageExit);
      window.removeEventListener('pointerdown', onResumeGesture, true);
    };
  }, [commitTurn, ensureAudioAndMicAlive, go, teardown]);

  /* ───── conectar à Live API ───── */
  const connect = useCallback(async () => {
    const mySession = ++sessionRef.current;
    setErrorMsg('');
    setUserCaption('');
    setAgentCaption('');
    setSessionNeedsReauth(false);
    setIsCreditSavePause(false);
    setSessionClosingSoonSec(null);
    userTextRef.current = '';
    lastHeardUtteranceRef.current = '';
    agentTextRef.current = '';
    lastLocalAttachRef.current = null;
    lastOpenedFlowAtRef.current = 0;
    const mobile = isMobileDevice();
    speechGateRef.current = createSpeechGateController(VOICE_SILENCE_GATE_MS, { mobile });
    wsClosedInBackgroundRef.current = false;
    pausedByCreditLimitRef.current = false;
    preRollFramesRef.current = [];
    audioStreamOpenRef.current = false;
    lastVoiceSentAtRef.current = 0;
    hasSpokenOnceRef.current = false;
    mutedRef.current = false;
    mutedSinceRef.current = 0;
    streamNoiseFloorRef.current = mobile ? 0.005 : 0.012;
    lastInteractionAtRef.current = performance.now();
    sessionStartedAtRef.current = 0;
    setWaitingSilence(false);
    go('connecting');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const AC: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) {
      setErrorMsg('Seu navegador não suporta áudio em tempo real. Use Google Chrome, Edge ou Safari atualizado.');
      go('error');
      return;
    }

    // 1) saída de áudio + cadeia de assinatura sonora "IA"
    try {
      let out: AudioContext;
      try {
        out = new AC({ sampleRate: 24000 });
      } catch {
        out = new AC();
      }
      outCtxRef.current = out;
      const input = out.createGain();
      const analyser = out.createAnalyser();
      analyser.fftSize = 1024;

      // timbre: corta graves sujos, encorpa o peito, brilho de presença
      const hp = out.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 85;
      const warm = out.createBiquadFilter();
      warm.type = 'lowshelf';
      warm.frequency.value = 220;
      warm.gain.value = 3;
      const presence = out.createBiquadFilter();
      presence.type = 'peaking';
      presence.frequency.value = 3200;
      presence.Q.value = 0.9;
      presence.gain.value = 2.5;
      const comp = out.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.ratio.value = 3;

      input.connect(hp).connect(warm).connect(presence).connect(comp);
      comp.connect(analyser);

      // camada "IA": dobra sintética (atraso curto) + sala metálica curta
      const wet = out.createGain();
      wet.gain.value = aiFx ? 1 : 0;
      fxWetRef.current = wet;
      const dbl = out.createDelay(0.05);
      dbl.delayTime.value = 0.011;
      const dblGain = out.createGain();
      dblGain.gain.value = 0.22;
      const verb = out.createConvolver();
      verb.buffer = makeImpulse(out);
      const verbGain = out.createGain();
      verbGain.gain.value = 0.14;
      comp.connect(dbl).connect(dblGain).connect(wet);
      comp.connect(verb).connect(verbGain).connect(wet);
      wet.connect(analyser);

      analyser.connect(out.destination);
      outInputRef.current = input;
      outAnalyserRef.current = analyser;
      out.onstatechange = () => {
        if (openRef.current && document.visibilityState === 'visible' && out.state !== 'running') {
          out.resume().catch(() => {});
        }
      };
      await out.resume().catch(() => {});
    } catch {
      setErrorMsg('Seu navegador não suporta áudio em tempo real. Use Google Chrome, Edge ou Safari atualizado.');
      go('error');
      return;
    }

    // 2) microfone
    try {
      const stream = await openMicrophoneStream();
      if (mySession !== sessionRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      micStreamRef.current = stream;
      const mic = new AC();
      micCtxRef.current = mic;
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'application/javascript' }));
      await mic.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const srcNode = mic.createMediaStreamSource(stream);
      const analyser = mic.createAnalyser();
      analyser.fftSize = 1024;
      srcNode.connect(analyser);
      const node = new AudioWorkletNode(mic, 'orbiex-capture');
      srcNode.connect(node);
      // mantém o processador ativo sem tocar o microfone na caixa de som
      const mute = mic.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(mic.destination);
      micAnalyserRef.current = analyser;
      workletRef.current = node;
      mic.onstatechange = () => {
        if (openRef.current && !mutedRef.current && document.visibilityState === 'visible' && mic.state !== 'running') {
          mic.resume().catch(() => {});
        }
      };
      const mainTrack = stream.getAudioTracks()[0];
      if (mainTrack) {
        mainTrack.onended = () => {
          if (openRef.current && !mutedRef.current && document.visibilityState === 'visible') {
            window.setTimeout(() => void ensureAudioAndMicAlive(), 220);
          }
        };
      }
      await mic.resume().catch(() => {});
      void acquireWakeLock();

      node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || mutedRef.current) return;
        const allowBgStream =
          isCopilotInstalled() &&
          (lastSurfaceRef.current === 'external' || Boolean(pendingExternalRedirectRef.current));
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && !allowBgStream) {
          return;
        }

        const now = performance.now();
        const frameRms = computePcm16Rms(ev.data);
        const gateRes = speechGateRef.current.onMicFrame(frameRms, now);
        if (gateRes.speechDetected) {
          lastUserVoiceRef.current = now;
          if (gateRes.shouldInterruptPlayback) {
            flushPlayback();
            if (agentTextRef.current) commitTurn();
            setAgentCaption('');
            if (phaseRef.current !== 'paused') go('listening');
          } else {
            if (gateRes.shouldDiscardQueued) {
              clearSilenceTimer();
              setWaitingSilence(false);
              agentTextRef.current = '';
              setAgentCaption('');
            }
            const status = speechGateRef.current.getStatus(now);
            if (status.waitingForSilence) {
              scheduleSilenceDrain(status.remainingWaitMs);
            }
          }
        }

        // Atualiza ruído ambiente e só envia frames quando há voz real (cortando desperdício com ruído de fundo)
        const floorMin = mobile ? 0.003 : 0.006;
        const floorMax = mobile ? 0.022 : 0.032;
        if (!audioStreamOpenRef.current && frameRms < streamNoiseFloorRef.current * 1.5) {
          streamNoiseFloorRef.current = Math.min(
            floorMax,
            Math.max(floorMin, streamNoiseFloorRef.current * 0.95 + frameRms * 0.05)
          );
        }
        const voiceSendThreshold = mobile
          ? Math.max(0.0085, streamNoiseFloorRef.current * 1.9)
          : Math.max(0.018, streamNoiseFloorRef.current * 2.2);
        const isAudibleFrame = frameRms >= voiceSendThreshold || gateRes.speechDetected;
        const hangoverMs = mobile ? 1100 : 800;
        const maxPreRoll = mobile ? 8 : 6;

        if (isAudibleFrame) {
          lastVoiceSentAtRef.current = now;
          if (!audioStreamOpenRef.current && preRollFramesRef.current.length) {
            for (const preBuf of preRollFramesRef.current) {
              ws.send(
                JSON.stringify({
                  realtimeInput: { audio: { data: bytesToB64(preBuf), mimeType: 'audio/pcm;rate=16000' } },
                })
              );
            }
            preRollFramesRef.current = [];
          }
          audioStreamOpenRef.current = true;
          ws.send(
            JSON.stringify({
              realtimeInput: { audio: { data: bytesToB64(ev.data), mimeType: 'audio/pcm;rate=16000' } },
            })
          );
          return;
        }

        if (audioStreamOpenRef.current && now - lastVoiceSentAtRef.current <= hangoverMs) {
          ws.send(
            JSON.stringify({
              realtimeInput: { audio: { data: bytesToB64(ev.data), mimeType: 'audio/pcm;rate=16000' } },
            })
          );
          return;
        }

        if (audioStreamOpenRef.current) {
          audioStreamOpenRef.current = false;
          ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        }

        const preRoll = preRollFramesRef.current;
        preRoll.push(ev.data);
        if (preRoll.length > maxPreRoll) preRoll.shift();
      };
    } catch {
      if (mySession !== sessionRef.current) return;
      setErrorMsg('Não consegui acessar seu microfone. Clique no cadeado da barra de endereço, permita o microfone e toque na esfera.');
      go('error');
      return;
    }

    // 3) sessão Live (tenta primeiro a voz padrão gemini-3.8-live, depois fallbacks estáveis)
    let models = ['gemini-3.8-live', 'gemini-2.5-flash-native-audio-latest', 'gemini-3.1-flash-live-preview'];
    const system = buildSystemPrompt(userName, historyRef.current, currentViewRef.current, {
      isMobile: mobile,
      hasExtension: isCopilotInstalled(),
    });

    const fetchEphemeralVoiceToken = async (): Promise<{
      token: string;
      models?: string[];
      errorMsg?: string;
      needsReauth?: boolean;
    }> => {
      const elapsed = Date.now() - lastVoiceTokenFetchedAtRef.current;
      if (lastVoiceTokenFetchedAtRef.current > 0 && elapsed < 1350) {
        await new Promise((r) => window.setTimeout(r, 1350 - elapsed));
      }
      if (mySession !== sessionRef.current) return { token: '' };
      lastVoiceTokenFetchedAtRef.current = Date.now();

      const r = await fetchAiEndpoint('/api/voice-token', { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401 || r.status === 403 || r.status === 429 || r.status === 503) {
        return {
          token: '',
          needsReauth: r.status === 401 || r.status === 403,
          errorMsg:
            d?.error ||
            (r.status === 429
              ? 'Muitas solicitações em sequência. Aguarde alguns segundos e toque na esfera para continuar.'
              : 'Sessão expirada ou chave de IA indisponível.'),
        };
      }
      if (!r.ok) {
        return { token: '', errorMsg: d?.error || '' };
      }
      return {
        token: d.token || '',
        models: Array.isArray(d.models) && d.models.length ? d.models : undefined,
      };
    };

    let authErrorMsg = '';
    for (let attempt = 0; attempt < models.length; attempt++) {
      if (mySession !== sessionRef.current) return;
      let token = '';
      try {
        const resTok = await fetchEphemeralVoiceToken();
        if (resTok.errorMsg) {
          authErrorMsg = resTok.errorMsg;
          if (resTok.needsReauth) setSessionNeedsReauth(true);
          break;
        }
        token = resTok.token;
        if (resTok.models && attempt === 0) models = resTok.models;
      } catch {
        /* tenta novamente */
      }
      if (!token) continue;

      const model = models[attempt];
      const sendSetupAndConnect = (useAdvancedConfig: boolean) =>
        new Promise<{ connected: boolean; cleanSetup: boolean }>((resolve) => {
          const ws = new WebSocket(`${WS_BASE}?access_token=${encodeURIComponent(token)}`);
          let ready = false;
          const timer = window.setTimeout(() => {
            if (!ready) {
              try {
                ws.close();
              } catch {
                /* noop */
              }
              resolve({ connected: false, cleanSetup: false });
            }
          }, 4800);

          ws.onopen = () => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const genConfig: Record<string, any> = {
              responseModalities: ['AUDIO'],
              temperature: 0.5,
              speechConfig: {
                ...(useAdvancedConfig ? { languageCode: 'pt-BR' } : {}),
                voiceConfig: { prebuiltVoiceConfig: { voiceName: ORBIEX_VOICE_NAME } },
              },
            };
            if (useAdvancedConfig && model.includes('3.1')) {
              genConfig.thinkingConfig = { thinkingLevel: 'minimal' };
            }
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const setupPayload: Record<string, any> = {
              model: `models/${model}`,
              tools: VOICE_TOOLS,
              generationConfig: genConfig,
              systemInstruction: { parts: [{ text: system }] },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            };
            if (useAdvancedConfig) {
              setupPayload.contextWindowCompression = {
                triggerTokens: 9000,
                slidingWindow: { targetTokens: 3500 },
              };
              setupPayload.realtimeInputConfig = {
                activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
                automaticActivityDetection: {
                  disabled: false,
                  startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
                  endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
                  prefixPaddingMs: 180,
                  silenceDurationMs: 360,
                },
              };
            }
            ws.send(JSON.stringify({ setup: setupPayload }));
          };

          ws.onmessage = async (ev) => {
            if (mySession !== sessionRef.current) return;
            let msg: any; // eslint-disable-line @typescript-eslint/no-explicit-any
            try {
              const raw = typeof ev.data === 'string' ? ev.data : await (ev.data as Blob).text();
              msg = JSON.parse(raw);
            } catch {
              return;
            }

            if (msg.setupComplete && !ready) {
              ready = true;
              window.clearTimeout(timer);
              wsRef.current = ws;
              const nowTs = performance.now();
              lastInteractionAtRef.current = nowTs;
              sessionStartedAtRef.current = nowTs;
              resolve({ connected: true, cleanSetup: true });
              go(mutedRef.current ? 'paused' : 'listening');
              return;
            }

            // Execução em tempo real de comandos de voz — na própria Orbiex OU no site externo (extensão)
            if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
              hasSpokenOnceRef.current = true;
              lastInteractionAtRef.current = performance.now();
              speechGateRef.current.onNewToolTurn();
            let extChecked: boolean | null = null;
            const isMobile = isMobileDevice();
            const hasExtension = async () => {
              if (extChecked === null) extChecked = isCopilotInstalled() || (await pingCopilot());
              return extChecked;
            };
            const needExtension = (fnName: string) => {
              if (!isMobile) {
                openCopilotInstallModal();
              }
              return {
                name: fnName,
                response: {
                  result: isMobile
                    ? 'No modo celular (sem extensão), esse botão externo fica fora do controle da página por segurança do navegador; abri ou deixei o atalho na tela para você tocar direto.'
                    : 'Para agir dentro de sites externos é preciso a Extensão Orbiex Copilot ativa. Peça ao usuário para ativá-la (ou atualizar a página da Orbiex com Cmd+R se acabou de instalar). Dentro da própria Orbiex você já consegue agir normalmente.',
                },
              };
            };
            const viewInfo = () => (currentViewRef.current ? ` (aba atual da Orbiex: ${currentViewRef.current})` : '');

            const attemptFocusOrbiexTab = async (opts?: { customBanner?: string }): Promise<{ focusedVisible: boolean }> => {
              lastSurfaceRef.current = 'orbiex';
              setCompact(true);
              void ensureAudioAndMicAlive();
              if (await hasExtension()) {
                await copilotFocusOrbiex();
                return { focusedVisible: true };
              }
              try {
                window.focus();
              } catch {
                /* noop */
              }
              if (document.visibilityState !== 'visible') {
                await new Promise((r) => window.setTimeout(r, 170));
              }
              if (document.visibilityState === 'visible') {
                return { focusedVisible: true };
              }
              // Navegadores mobile não permitem que aba em 2º plano roube o foco sozinha: dispara notificação clicável + prepara barra
              if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
                try {
                  if (returnNotifRef.current) returnNotifRef.current.close();
                  const n = new Notification('Voltar para a Orbiex', {
                    body: `Toque aqui para retornar à Orbiex${viewInfo()}`,
                    tag: 'orbiex-return',
                  });
                  n.onclick = () => {
                    try {
                      window.focus();
                      n.close();
                    } catch {
                      /* noop */
                    }
                  };
                  returnNotifRef.current = n;
                } catch {
                  /* noop */
                }
              }
              setActionBanner({
                label: opts?.customBanner || `Orbiex pronta${viewInfo()} — toque para alternar de volta`,
                openedAuto: true,
              });
              window.setTimeout(() => setActionBanner(null), 5000);
              return { focusedVisible: false };
            };

            const focusOrOpenExternalOnNoExt = (
              url: string,
              label: string,
              opts?: { returnOnly?: boolean; forceNew?: boolean }
            ): { ok: boolean; reused: boolean; popupBlocked: boolean } => {
              const cleanLabel = label || 'Google Flow';
              const winKey = `orbiex_ext_${cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
              const existingWin = !opts?.forceNew ? externalWinRefs.current[winKey] : null;
              if (existingWin && !existingWin.closed) {
                try {
                  existingWin.focus();
                } catch {
                  /* noop */
                }
                lastSurfaceRef.current = 'external';
                if (/flow/i.test(cleanLabel)) lastOpenedFlowAtRef.current = Date.now();
                saveLastExternal({ url, label: cleanLabel });
                setActionBanner({
                  label: `${cleanLabel} em foco`,
                  buttonLabel: `Ir para ${cleanLabel}`,
                  url,
                  openedAuto: true,
                });
                window.setTimeout(() => setActionBanner((curr) => (curr?.url === url ? null : curr)), 4500);
                return { ok: true, reused: true, popupBlocked: false };
              }

              let openedNewTab = false;
              try {
                const w = window.open(url, opts?.forceNew ? '_blank' : winKey);
                if (w) {
                  externalWinRefs.current[winKey] = w;
                  lastSurfaceRef.current = 'external';
                  if (/flow/i.test(cleanLabel)) lastOpenedFlowAtRef.current = Date.now();
                  saveLastExternal({ url, label: cleanLabel });
                  openedNewTab = true;
                }
              } catch {
                openedNewTab = false;
              }

              if (openedNewTab) {
                setActionBanner({
                  label: `${cleanLabel} aberto`,
                  buttonLabel: `Abrir ${cleanLabel}`,
                  url,
                  openedAuto: true,
                });
                window.setTimeout(() => setActionBanner((curr) => (curr?.url === url ? null : curr)), 4500);
                return { ok: true, reused: false, popupBlocked: false };
              }

              // Popup bloqueado no celular/navegador: NUNCA sobrescrever a aba Orbiex com window.location.assign!
              lastSurfaceRef.current = 'external';
              saveLastExternal({ url, label: cleanLabel });
              setActionBanner({
                label: opts?.returnOnly
                  ? `Toque para voltar ao ${cleanLabel}`
                  : `Toque abaixo para abrir o ${cleanLabel}`,
                buttonLabel: opts?.returnOnly ? `Voltar p/ ${cleanLabel}` : `Abrir ${cleanLabel}`,
                url,
                openedAuto: true,
              });
              return { ok: false, reused: false, popupBlocked: true };
            };

            const functionResponses: Array<{ id: string; name: string; response: { result: unknown } }> = [];
            let prevExternalClick = false;
            let attachCalledThisBatch = false;
            const waitTranscriptionIfEmpty = async () => {
              let now = `${userTextRef.current || ''} ${lastHeardUtteranceRef.current || ''}`.trim();
              if (!now) {
                await new Promise((r) => window.setTimeout(r, 90));
                now = `${userTextRef.current || ''} ${lastHeardUtteranceRef.current || ''}`.trim();
              }
              return now;
            };

            const applyPromptFilterOnOrbiex = async (filterCat: string) => {
              lastSurfaceRef.current = 'orbiex';
              if (currentViewRef.current !== 'Biblioteca de Prompts') {
                onNavigateRef.current?.('prompts');
                currentViewRef.current = 'Biblioteca de Prompts';
              }
              prefetchPromptsCatalog();
              setCompact(true);
              if (document.visibilityState !== 'visible') {
                void attemptFocusOrbiexTab();
              }
              window.dispatchEvent(new CustomEvent('orbiex:select-prompt-filter', { detail: { category: filterCat } }));
              await new Promise((r) => window.setTimeout(r, 16));
              const clickRes = await orbiexSmartAction({
                actionType: 'click',
                target: `Filtro ${filterCat}`,
                userInstruction: `Clicar no botão de filtro ${filterCat} dentro da Biblioteca de Prompts`,
                currentViewLabel: 'Biblioteca de Prompts',
              });
              return clickRes;
            };

            // Executa APENAS o(s) comando(s) realmente pedido(s) pelo usuário nesta fala!
            for (const call of msg.toolCall.functionCalls as any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
              const fnName = String(call?.name || '');
              const args = call?.args || {};
              const reply = (result: unknown) => functionResponses.push({ id: call.id, name: fnName, response: { result } });

              try {
                // 0A. Comando Autopilot "Gerar Vídeo" (pega 1º produto + abre Flow + Novo projeto + imagem)
                if (fnName === 'start_video_workflow') {
                  prevExternalClick = false;
                  const spokenNow = await waitTranscriptionIfEmpty();
                  const confirmPhrase = args.confirmTriggerPhrase ? String(args.confirmTriggerPhrase) : '';
                  const extOk = await hasExtension();

                  if (!shouldAllowAutopilotStartVideo(spokenNow, confirmPhrase)) {
                    const flowUrl = 'https://flow.google.com/';
                    setActionBanner({ label: 'Acessando Google Flow...', url: flowUrl, openedAuto: true });
                    window.setTimeout(() => setActionBanner(null), 2600);
                    if (extOk) {
                      const openRes = await copilotOpenTab(flowUrl, {
                        forceNewTab: false,
                        returnOnly: false,
                        hint: 'Google Flow',
                        waitForLoad: false,
                      });
                      if (openRes.ok) {
                        lastSurfaceRef.current = 'external';
                        saveLastExternal({ url: openRes.url || flowUrl, label: 'Google Flow' });
                        reply(
                          '[MODO MANUAL — SEM "GERAR VÍDEO"] Apenas abri o Google Flow sem clicar em Novo projeto nem puxar produto. Confirme que abriu e aguarde a próxima ordem.'
                        );
                      } else {
                        if ((openRes as { needsUpdateToReturn?: boolean }).needsUpdateToReturn) {
                          openCopilotInstallModal();
                        }
                        reply(openRes.error || 'Não consegui abrir o Google Flow sem duplicar a aba.');
                      }
                    } else {
                      const extOpenNoExt = focusOrOpenExternalOnNoExt('https://labs.google/fx/pt/tools/flow', 'Google Flow');
                      reply(
                        extOpenNoExt.popupBlocked
                          ? '[MODO MANUAL — SEM "GERAR VÍDEO"] Deixei o botão direto de abrir o Google Flow na tela — peça para tocar nele. Aguarde a próxima ordem.'
                          : '[MODO MANUAL — SEM "GERAR VÍDEO"] Google Flow aberto. Confirme que abriu e aguarde o próximo comando.'
                      );
                    }
                    continue;
                  }

                  const wfRes = await runStartVideoWorkflow({
                    productPreference: args.productPreference ? String(args.productPreference) : undefined,
                    formatHint: args.formatHint ? String(args.formatHint) : undefined,
                    promptRefs: args.promptRefs ? String(args.promptRefs) : undefined,
                    hasExtension: extOk,
                    isMobile,
                    onStatus: (label) => setActionBanner({ label, openedAuto: true }),
                  });
                  if (wfRes.flowUrl) {
                    lastSurfaceRef.current = 'external';
                    saveLastExternal({ url: wfRes.flowUrl, label: 'Google Flow' });
                  }
                  if (wfRes.mobileMode) {
                    if (wfRes.preparedMedia) {
                      setLocalMediaCard({
                        kind: 'mobile_ready',
                        hasExtension: false,
                        image: wfRes.preparedMedia,
                        promptText: wfRes.copiedPrompt,
                        statusText: wfRes.copiedPrompt
                          ? 'Prompt copiado e foto pronta! Toque em Compartilhar ou Abrir Flow.'
                          : 'Foto do produto pronta! Escolha o formato/prompt ou toque em Abrir Flow.',
                      });
                    }
                    setActionBanner({
                      label: wfRes.copiedPrompt
                        ? 'Prompt copiado! Toque para abrir o Flow'
                        : `Produto pronto${wfRes.product?.name ? `: ${wfRes.product.name}` : ''}`,
                      buttonLabel: 'Abrir Flow',
                      copyText: wfRes.copiedPrompt,
                      url: wfRes.flowUrl || 'https://labs.google/fx/pt/tools/flow',
                      openedAuto: true,
                    });
                  } else {
                    window.setTimeout(() => setActionBanner(null), 3200);
                    if (!extOk || wfRes.needsUpdate) {
                      openCopilotInstallModal();
                    }
                  }
                  reply(wfRes.summary);
                  continue;
                }

                // 0B. Segunda Etapa Autopilot: resolve formato + prompt(s) e executa no Google Flow com imagem
                if (fnName === 'run_video_prompts_in_flow') {
                  prevExternalClick = false;
                  const extOk = await hasExtension();
                  const runRes = await runVideoPromptsInFlow({
                    format: args.format ? String(args.format) : undefined,
                    promptRefs: args.promptRefs ? String(args.promptRefs) : undefined,
                    productPreference: args.productPreference ? String(args.productPreference) : undefined,
                    attachImage: args.attachImage !== undefined ? Boolean(args.attachImage) : true,
                    sendNow: args.sendNow !== undefined ? Boolean(args.sendNow) : true,
                    hasExtension: extOk,
                    isMobile,
                    onStatus: (label) => setActionBanner({ label, openedAuto: true }),
                  });
                  if (runRes.flowUrl) {
                    lastSurfaceRef.current = 'external';
                    saveLastExternal({ url: runRes.flowUrl, label: 'Google Flow' });
                  }
                  if (runRes.mobileMode) {
                    if (runRes.preparedMedia) {
                      setLocalMediaCard({
                        kind: 'mobile_ready',
                        hasExtension: false,
                        image: runRes.preparedMedia,
                        promptText: runRes.copiedPrompt,
                        statusText: 'Prompt copiado! Toque em Compartilhar foto ou Abrir Flow e colar.',
                      });
                    }
                    setActionBanner({
                      label: 'Prompt copiado para o Flow!',
                      buttonLabel: 'Abrir Flow',
                      copyText: runRes.copiedPrompt,
                      url: runRes.flowUrl || 'https://labs.google/fx/pt/tools/flow',
                      openedAuto: true,
                    });
                  } else {
                    window.setTimeout(() => setActionBanner(null), 3200);
                    if (!extOk || runRes.needsUpdate) {
                      openCopilotInstallModal();
                    }
                  }
                  reply(runRes.summary);
                  continue;
                }

                // 0C. Pegar foto baixada no computador / galeria do celular e enviar ao Flow (STRICT 1x!)
                if (fnName === 'attach_local_image_to_flow') {
                  prevExternalClick = false;
                  const spokenForAttach = await waitTranscriptionIfEmpty();
                  if (shouldBlockUnrequestedLocalAttach(spokenForAttach)) {
                    reply(
                      '[BLOQUEADO] O usuário não pediu para enviar imagem ou produto agora. Apenas aguarde a próxima ordem.'
                    );
                    continue;
                  }
                  const attachSig = `${args.query ? String(args.query).trim().toLowerCase() : ''}|${
                    args.index ? Number(args.index) : 1
                  }|${args.promptText ? String(args.promptText).trim() : ''}`;
                  const prevAttach = lastLocalAttachRef.current;
                  if (attachCalledThisBatch || (prevAttach && prevAttach.sig === attachSig && Date.now() - prevAttach.at < 7500)) {
                    reply(
                      '[JÁ ANEXADA 1 ÚNICA VEZ] A imagem já acabou de ser enviada para o Google Flow. NÃO chame attach_local_image_to_flow novamente — confirme em 1 frase curta e aguarde o comando do usuário.'
                    );
                    continue;
                  }
                  attachCalledThisBatch = true;

                  const extOk = await hasExtension();
                  setActionBanner({ label: 'Buscando última imagem baixada...', openedAuto: true });
                  const mediaRes = await deliverLocalMediaToFlow({
                    query: args.query ? String(args.query) : undefined,
                    index: args.index ? Number(args.index) : 1,
                    hasExtension: extOk,
                    promptText: args.promptText ? String(args.promptText) : undefined,
                  });

                  if (mediaRes.needsMediaPermission) {
                    setActionBanner(null);
                    setLocalMediaCard({
                      kind: 'permission',
                      mode: mediaRes.permissionMode || 'grant',
                      folderName: mediaRes.folderName,
                      fileAccessBlocked: mediaRes.fileAccessBlocked,
                      blockedFileName: mediaRes.blockedFileName,
                      hasExtension: extOk,
                      query: args.query ? String(args.query) : undefined,
                      index: args.index ? Number(args.index) : 1,
                      promptText: args.promptText ? String(args.promptText) : undefined,
                    });
                    reply(mediaRes.summary);
                    continue;
                  }

                  if (mediaRes.mobileReady && mediaRes.image) {
                    setActionBanner(null);
                    lastLocalAttachRef.current = { sig: attachSig, at: Date.now() };
                    setLocalMediaCard({
                      kind: 'mobile_ready',
                      hasExtension: extOk,
                      image: mediaRes.image,
                      promptText: args.promptText ? String(args.promptText) : undefined,
                      statusText: mediaRes.copiedToClipboard
                        ? 'Foto copiada! Abra o Flow e cole ou compartilhe.'
                        : 'Foto selecionada e pronta para enviar no Flow.',
                    });
                    reply(mediaRes.summary);
                    continue;
                  }

                  if (mediaRes.attachedInFlow) {
                    setLocalMediaCard(null);
                    lastLocalAttachRef.current = { sig: attachSig, at: Date.now() };
                    lastSurfaceRef.current = 'external';
                    saveLastExternal({
                      url: mediaRes.flowUrl || 'https://labs.google/fx/pt/tools/flow',
                      label: 'Google Flow',
                    });
                    setActionBanner({
                      label: `1 imagem ("${mediaRes.fileName || 'baixada'}") entregue no Google Flow!`,
                      openedAuto: true,
                    });
                    window.setTimeout(() => setActionBanner(null), 3200);
                    reply(
                      `[CONCLUÍDO — EXATAMENTE 1 IMAGEM ANEXADA NO GOOGLE FLOW] ${mediaRes.summary} PROIBIDO chamar attach_local_image_to_flow novamente. Confirme em 1 frase curta e aguarde a próxima ordem do usuário.`
                    );
                    continue;
                  }

                  window.setTimeout(() => setActionBanner(null), 3200);
                  reply(mediaRes.summary);
                  continue;
                }

                // 0D. Consulta rápida de produtos, formatos ou prompts disponíveis
                if (fnName === 'list_products_or_prompts') {
                  const catArg = args.categoryFilter ? String(args.categoryFilter) : '';
                  const spokenFilterNow = `${userTextRef.current || ''} ${lastHeardUtteranceRef.current || ''}`.trim();
                  const inferredCat = resolvePromptFilterCategory(catArg || spokenFilterNow, {
                    allowShortStandalones: false,
                    currentIsPrompts: currentViewRef.current === 'Biblioteca de Prompts',
                  });
                  if (inferredCat && /\b(filtro|filtrar|clica|vai|va|aba|poe|coloca)\b/i.test(spokenFilterNow)) {
                    setActionBanner({ label: `Aplicando filtro ${inferredCat}...`, openedAuto: true });
                    window.setTimeout(() => setActionBanner(null), 1600);
                    await applyPromptFilterOnOrbiex(inferredCat);
                  }
                  const summary = await listProductsOrPromptsForVoice({
                    kind: String(args.kind || 'products'),
                    categoryFilter: catArg || inferredCat || undefined,
                  });
                  reply(summary);
                  continue;
                }

                // 1. Clicar
                if (fnName === 'click_element_on_page') {
                  const btnName = String(args.buttonText || '').trim();
                  const spatialHint = String(args.spatialHint || '').trim();
                  const userInstruction = String(args.userInstruction || '').trim();
                  const targetSurface = resolveSurface(args.surface);
                  if (targetSurface === 'orbiex') {
                    const matchedPromptFilter = resolvePromptFilterCategory(`${btnName} ${userInstruction}`, {
                      allowShortStandalones: currentViewRef.current === 'Biblioteca de Prompts',
                      currentIsPrompts: currentViewRef.current === 'Biblioteca de Prompts',
                    });
                    if (matchedPromptFilter) {
                      setActionBanner({ label: `Filtro ${matchedPromptFilter}...`, openedAuto: true });
                      window.setTimeout(() => setActionBanner(null), 1600);
                      const fRes = await applyPromptFilterOnOrbiex(matchedPromptFilter);
                      reply(
                        fRes.ok
                          ? `Filtro "${matchedPromptFilter}" ativado na Biblioteca de Prompts.`
                          : `Abri a Biblioteca de Prompts e selecionei o filtro "${matchedPromptFilter}".`
                      );
                      continue;
                    }
                  }
                  if (/\b(novo\s*projeto|new\s*project|criar\s*projeto|create\s*project)\b/i.test(btnName)) {
                    const spokenClick = await waitTranscriptionIfEmpty();
                    const openedFlowJustNow = Date.now() - lastOpenedFlowAtRef.current < 4500;
                    if (shouldBlockUnrequestedNewProjectClick(spokenClick, openedFlowJustNow)) {
                      reply(
                        '[BLOQUEADO] O usuário NÃO pediu "Novo projeto" nem "Gerar vídeo" nesta fala — apenas aguarde a ordem dele.'
                      );
                      continue;
                    }
                  }
                  setActionBanner({ label: `Localizando "${btnName}"${spatialHint ? ` (${spatialHint})` : ''}...`, openedAuto: true });

                  if (resolveSurface(args.surface) === 'orbiex') {
                    prevExternalClick = false;
                    setCompact(true);
                    const res = await orbiexSmartAction({
                      actionType: 'click',
                      target: btnName,
                      spatialHint,
                      userInstruction,
                      currentViewLabel: currentViewRef.current,
                    });
                    window.setTimeout(() => setActionBanner(null), 2600);
                    reply(
                      res.ok
                        ? `${res.message} na Orbiex${viewInfo()}.`
                        : `${res.error}${res.availableButtons?.length ? ` Na tela agora: ${res.availableButtons.join('; ')}` : ''}`
                    );
                    continue;
                  }

                  if (!(await hasExtension())) {
                    if (isMobile) {
                      const fullHint = `${btnName} ${userInstruction}`;
                      const extLooksExternal =
                        /(novo projeto|new project|flow|kling|tiktok|capcut|midjourney|runway)/i.test(fullHint) &&
                        !/orbiex|filtro|produto|prompt|gerador/i.test(fullHint);
                      if (document.visibilityState === 'visible' && !extLooksExternal) {
                        const localFallback = await orbiexSmartAction({
                          actionType: 'click',
                          target: btnName,
                          spatialHint,
                          userInstruction,
                          currentViewLabel: currentViewRef.current,
                        });
                        if (localFallback.ok) {
                          setCompact(true);
                          window.setTimeout(() => setActionBanner(null), 2600);
                          reply(`${localFallback.message} na Orbiex${viewInfo()}.`);
                          continue;
                        }
                      }
                      const destFallback = lastOpenedExternalRef.current || {
                        url: 'https://labs.google/fx/pt/tools/flow',
                        label: 'Google Flow',
                      };
                      setActionBanner({
                        label: `Toque direto em "${btnName}" no ${destFallback.label}`,
                        buttonLabel: `Abrir ${destFallback.label}`,
                        url: destFallback.url,
                        openedAuto: true,
                      });
                      reply(
                        `No modo celular o navegador bloqueia cliques automáticos dentro de sites externos — deixei o atalho do ${destFallback.label} pronto para você tocar em "${btnName}".`
                      );
                      continue;
                    }
                    const r = needExtension(fnName);
                    functionResponses.push({ id: call.id, ...r });
                    continue;
                  }
                  if (prevExternalClick) {
                    await new Promise((r) => window.setTimeout(r, 180));
                  }
                  const res = await copilotSmartAction({ actionType: 'click', target: btnName, spatialHint, userInstruction });
                  prevExternalClick = res.ok;
                  window.setTimeout(() => setActionBanner(null), 2600);
                  reply(
                    res.ok
                      ? `Sucesso! "${res.clickedLabel || btnName}" clicado no site aberto.`
                      : `${res.error || 'Elemento não localizado.'}${res.availableButtons?.length ? ` Na tela agora: ${res.availableButtons.join(', ')}` : ''}`
                  );
                  continue;
                }

                // 2. Digitar OU Colar Prompt Guardado (paste_copied_content / type_text_on_page)
                if (fnName === 'type_text_on_page' || fnName === 'paste_copied_content') {
                  const isPasteCall =
                    fnName === 'paste_copied_content' ||
                    Boolean(args.useCopiedClipboard) ||
                    /^(\{\{clipboard\}\}|__clipboard__|colar( o)? prompt|prompt copiado)$/i.test(String(args.text || '').trim());

                  let text = String(args.text || '');
                  if (isPasteCall) {
                    text = getAgentClipboard();
                    if (!text && typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
                      try {
                        const sysClip = await navigator.clipboard.readText();
                        if (sysClip) {
                          text = sysClip;
                          setAgentClipboard(sysClip);
                        }
                      } catch {
                        /* ignore */
                      }
                    }
                    if (!text) {
                      reply('Ainda não há nenhum prompt ou texto copiado na memória. Copie um prompt na Biblioteca ou no Gerador primeiro.');
                      continue;
                    }
                  }

                  const spatialHint = String(args.spatialHint || '').trim();
                  const fieldHint = String(args.fieldHint || (spatialHint ? 'chat' : 'campo de texto')).trim();
                  const userInstruction = String(
                    args.userInstruction || `${isPasteCall ? 'Colar prompt' : 'Digitar'} em ${fieldHint}${spatialHint ? ` (${spatialHint})` : ''}`
                  ).trim();

                  setActionBanner({
                    label: `${isPasteCall ? 'Colando prompt' : 'Escrevendo'} em ${fieldHint}${spatialHint ? ` (${spatialHint})` : ''}...`,
                    openedAuto: true,
                  });

                  if (resolveSurface(args.surface) === 'orbiex') {
                    prevExternalClick = false;
                    setCompact(true);
                    const res = await orbiexSmartAction({
                      actionType: 'type',
                      target: fieldHint,
                      spatialHint,
                      userInstruction,
                      textToType: text,
                      pressEnter: Boolean(args.pressEnterAfter),
                      currentViewLabel: currentViewRef.current,
                    });
                    let extra = '';
                    if (res.ok && args.clickButtonAfter) {
                      await new Promise((r) => window.setTimeout(r, 90));
                      const after = await orbiexSmartAction({
                        actionType: 'click',
                        target: String(args.clickButtonAfter),
                        userInstruction: `Clicar em ${args.clickButtonAfter} depois de preencher ${fieldHint}`,
                        currentViewLabel: currentViewRef.current,
                      });
                      extra = after.ok ? ` E ${after.message?.toLowerCase()}` : ` Mas não achei o botão "${args.clickButtonAfter}".`;
                    }
                    window.setTimeout(() => setActionBanner(null), 2600);
                    reply(res.ok ? `${res.message}${extra}` : res.error || 'Campo não encontrado.');
                    continue;
                  }

                  if (!(await hasExtension())) {
                    if (isMobile) {
                      if (
                        document.visibilityState === 'visible' &&
                        !/flow|kling|tiktok|capcut|canva/i.test(`${fieldHint} ${userInstruction}`)
                      ) {
                        const localType = await orbiexSmartAction({
                          actionType: 'type',
                          target: fieldHint,
                          spatialHint,
                          userInstruction,
                          textToType: text,
                          pressEnter: Boolean(args.pressEnterAfter),
                          currentViewLabel: currentViewRef.current,
                        });
                        if (localType.ok) {
                          setCompact(true);
                          window.setTimeout(() => setActionBanner(null), 2600);
                          reply(`${localType.message}`);
                          continue;
                        }
                      }
                      setAgentClipboard(text);
                      void copyText(text).catch(() => false);
                      const destFallback = lastOpenedExternalRef.current || {
                        url: 'https://labs.google/fx/pt/tools/flow',
                        label: 'Google Flow',
                      };
                      setActionBanner({
                        label: `Texto copiado! Cole no ${destFallback.label}`,
                        buttonLabel: `Abrir ${destFallback.label}`,
                        copyText: text,
                        url: destFallback.url,
                        openedAuto: true,
                      });
                      reply(
                        `No modo celular, copiei o texto completo (${text.length} caracteres) para sua área de transferência — basta tocar para abrir o ${destFallback.label} e colar!`
                      );
                      continue;
                    }
                    const r = needExtension(fnName);
                    functionResponses.push({ id: call.id, ...r });
                    continue;
                  }
                  if (prevExternalClick) {
                    // Aguarda rapidamente o workspace do Google Flow / Kling responder após o clique anterior
                    await new Promise((r) => window.setTimeout(r, 200));
                    prevExternalClick = false;
                  }
                  const res = await copilotSmartAction({
                    actionType: 'type',
                    target: fieldHint,
                    spatialHint,
                    userInstruction,
                    textToType: text,
                    pressEnter: Boolean(args.pressEnterAfter),
                    clickAfter: args.clickButtonAfter ? String(args.clickButtonAfter) : undefined,
                  });
                  window.setTimeout(() => setActionBanner(null), 3000);
                  reply(
                    res.ok
                      ? isPasteCall
                        ? `Prompt completo (${text.length} caracteres) colado com sucesso em ${fieldHint}${spatialHint ? ` (${spatialHint})` : ''}!`
                        : res.message || 'Texto digitado com sucesso.'
                      : res.error || 'Campo não encontrado.'
                  );
                  continue;
                }

                // 3. Copiar e Guardar Comando na Memória do Agente
                if (fnName === 'copy_from_page') {
                  prevExternalClick = false;
                  const what = String(args.whatToCopy || '').trim();
                  const spatialHint = String(args.spatialHint || '').trim();
                  const userInstruction = String(args.userInstruction || '').trim();
                  setActionBanner({ label: `Copiando e guardando ${what}...`, openedAuto: true });

                  if (resolveSurface(args.surface) === 'orbiex') {
                    setCompact(true);
                    const res = await orbiexSmartAction({
                      actionType: 'copy',
                      target: what,
                      spatialHint,
                      userInstruction,
                      currentViewLabel: currentViewRef.current,
                    });
                    window.setTimeout(() => setActionBanner(null), 3000);
                    reply(
                      res.ok
                        ? `${res.message}${res.copiedText ? ` Trecho guardado: "${res.copiedText.slice(0, 140)}..."` : ''}`
                        : `${res.error}${res.availableButtons?.length ? ` Na tela agora: ${res.availableButtons.join('; ')}` : ''}`
                    );
                    continue;
                  }

                  if (!(await hasExtension())) {
                    if (isMobile) {
                      if (document.visibilityState === 'visible') {
                        const localCopy = await orbiexSmartAction({
                          actionType: 'copy',
                          target: what,
                          spatialHint,
                          userInstruction,
                          currentViewLabel: currentViewRef.current,
                        });
                        if (localCopy.ok) {
                          window.setTimeout(() => setActionBanner(null), 3000);
                          reply(
                            `${localCopy.message}${localCopy.copiedText ? ` Trecho guardado: "${localCopy.copiedText.slice(0, 140)}..."` : ''}`
                          );
                          continue;
                        }
                      }
                      window.setTimeout(() => setActionBanner(null), 2200);
                      reply('No celular, copie o texto direto no site e depois peça para eu usar aqui na Orbiex.');
                      continue;
                    }
                    const r = needExtension(fnName);
                    functionResponses.push({ id: call.id, ...r });
                    continue;
                  }
                  const res = await copilotSmartAction({
                    actionType: 'click',
                    target: `botão copiar ${what}`,
                    spatialHint,
                    userInstruction: userInstruction || `Clicar no botão de copiar de ${what}`,
                  });
                  window.setTimeout(() => setActionBanner(null), 3000);
                  reply(res.ok ? `Cliquei em copiar (${res.clickedLabel || what}) no site aberto.` : res.error || 'Não encontrei o botão de copiar.');
                  continue;
                }

                // 4. Baixar / Preparar as 2 Imagens (Produto + Influenciadora/Ambiente)
                if (fnName === 'download_workflow_images') {
                  prevExternalClick = false;
                  setCompact(true);
                  setActionBanner({ label: 'Baixando imagens de referência...', openedAuto: true });
                  const dl = await downloadOrOpenWorkflowImages({
                    productQuery: args.productQuery ? String(args.productQuery) : undefined,
                    influencerOrSceneQuery: args.influencerOrSceneQuery ? String(args.influencerOrSceneQuery) : undefined,
                    includeBothPair: Boolean(args.includeBothPair),
                  });
                  window.setTimeout(() => setActionBanner(null), 3500);
                  reply(dl.summary);
                  continue;
                }

                // 5. Rolar / escanear / voltar para a Orbiex ou para a aba anterior
                if (fnName === 'scroll_or_control_page') {
                  prevExternalClick = false;
                  const act = String(args.action || 'scroll').toLowerCase();
                  if (act === 'focus_orbiex') {
                    const focusRes = await attemptFocusOrbiexTab();
                    reply(
                      focusRes.focusedVisible
                        ? `De volta à aba da Orbiex${viewInfo()}.`
                        : `Já deixei a Orbiex pronta${viewInfo()}; pelo celular o navegador não troca de aba sozinho, toque na aba da Orbiex ou na notificação para alternar a tela.`
                    );
                    continue;
                  }
                  if (act === 'focus_previous' || act === 'return_external' || act === 'focus_external') {
                    if (await hasExtension()) {
                      const prevRes = lastOpenedExternalRef.current
                        ? await copilotReturnToTab(
                            lastOpenedExternalRef.current.url,
                            lastOpenedExternalRef.current.label
                          )
                        : await copilotFocusPreviousTab();
                      if (prevRes.ok) {
                        lastSurfaceRef.current = 'external';
                        reply(`De volta exatamente para a aba anterior onde estávamos (${prevRes.title || lastOpenedExternalRef.current?.label || 'site aberto'}), sem abrir nova aba!`);
                      } else {
                        if ((prevRes as { needsUpdateToReturn?: boolean }).needsUpdateToReturn) {
                          if (!isMobile) openCopilotInstallModal();
                        }
                        reply(prevRes.error || 'Não encontrei uma aba anterior aberta.');
                      }
                    } else if (lastOpenedExternalRef.current || isMobile) {
                      const extTarget = lastOpenedExternalRef.current || {
                        url: 'https://labs.google/fx/pt/tools/flow',
                        label: 'Google Flow',
                      };
                      const noExtRet = focusOrOpenExternalOnNoExt(extTarget.url, extTarget.label, { returnOnly: true });
                      reply(
                        noExtRet.popupBlocked
                          ? `Deixei o botão direto para voltar ao ${extTarget.label} na tela — toque nele para alternar para lá.`
                          : `Focado na aba de ${extTarget.label}.`
                      );
                    } else {
                      const r = needExtension(fnName);
                      functionResponses.push({ id: call.id, ...r });
                    }
                    continue;
                  }
                  if (resolveSurface(args.surface) === 'orbiex' || (isMobile && !(await hasExtension()) && document.visibilityState === 'visible')) {
                    if (act === 'scan') {
                      const items = describeOrbiexScreen();
                      reply(items.length ? `Na tela da Orbiex${viewInfo()} agora: ${items.join('; ')}` : 'Tela da Orbiex sem elementos interativos visíveis.');
                    } else {
                      setCompact(true);
                      reply(scrollOrbiex(String(args.direction || 'down')));
                    }
                    continue;
                  }
                  if (!(await hasExtension())) {
                    const r = needExtension(fnName);
                    functionResponses.push({ id: call.id, ...r });
                    continue;
                  }
                  const res = await copilotInteractPage({ command: act === 'scan' ? 'scan' : 'scroll', direction: args.direction || 'down' });
                  reply(res.ok ? res.availableButtons || res.message || 'Ação executada.' : res.error || 'Não foi possível executar.');
                  continue;
                }

                // 6A. Retorno ESTRITO a uma aba já aberta (NUNCA abre nova aba nem recarrega!)
                if (fnName === 'return_to_open_tab') {
                  prevExternalClick = false;
                  const dest = resolveVoiceDestination(args.target, undefined, undefined);

                  if (dest.kind === 'open_downloads_folder') {
                    if (await hasExtension()) {
                      setActionBanner({ label: 'Abrindo pasta Downloads...', openedAuto: true });
                      window.setTimeout(() => setActionBanner(null), 2200);
                      const dlOpen = await copilotOpenDownloadsFolder();
                      if (dlOpen.ok) {
                        reply(
                          dlOpen.opened === 'os_downloads_folder'
                            ? 'Pasta Downloads aberta no Finder / Gerenciador de Arquivos.'
                            : 'Central de Downloads aberta no navegador.'
                        );
                      } else {
                        reply(dlOpen.error || 'Não consegui abrir a pasta Downloads pela extensão.');
                      }
                    } else {
                      reply(
                        'Sem a extensão Orbiex Copilot no computador, o navegador não permite abrir o Finder diretamente — use o botão de seleção de imagens na tela.'
                      );
                    }
                    continue;
                  }

                  if (dest.kind === 'focus_orbiex') {
                    const focusRes = await attemptFocusOrbiexTab();
                    reply(
                      focusRes.focusedVisible
                        ? `De volta à aba da Orbiex${viewInfo()} exatamente onde estávamos.`
                        : `Já deixei a Orbiex pronta${viewInfo()}; pelo celular o navegador não troca de aba sozinho, toque na aba da Orbiex ou na notificação para alternar.`
                    );
                    continue;
                  }

                  const targetUrl =
                    dest.kind === 'external'
                      ? dest.url
                      : lastOpenedExternalRef.current?.url || '';
                  const targetLabel =
                    dest.kind === 'external'
                      ? dest.label
                      : lastOpenedExternalRef.current?.label || String(args.hint || args.target || 'site anterior');
                  const hintText = String(args.hint || targetLabel || args.target || '').trim();

                  setActionBanner({
                    label: `Localizando aba aberta: ${targetLabel}...`,
                    url: targetUrl || undefined,
                    openedAuto: true,
                  });

                  if (!(await hasExtension())) {
                    const fallbackUrl = targetUrl || 'https://labs.google/fx/pt/tools/flow';
                    if (isMobile) {
                      const retMobile = focusOrOpenExternalOnNoExt(fallbackUrl, targetLabel, { returnOnly: true });
                      reply(
                        retMobile.popupBlocked
                          ? `Deixei o atalho direto de retorno para ${targetLabel} na tela — toque nele para abrir ou alternar.`
                          : `Focado na aba de ${targetLabel}.`
                      );
                      continue;
                    }
                    window.setTimeout(() => setActionBanner(null), 2000);
                    openCopilotInstallModal();
                    reply(
                      `Não abri outra aba de ${targetLabel}. Para localizar e voltar na sua aba já aberta, ative a Extensão Orbiex Copilot ${LATEST_COPILOT_VERSION} (e recarregue a Orbiex).`
                    );
                    continue;
                  }

                  const retRes = targetUrl || hintText
                    ? await copilotReturnToTab(targetUrl, hintText)
                    : await copilotFocusPreviousTab();
                  window.setTimeout(() => setActionBanner(null), 2500);

                  if (retRes.ok) {
                    lastSurfaceRef.current = 'external';
                    if (retRes.url || targetUrl) {
                      saveLastExternal({
                        url: retRes.url || targetUrl,
                        label: targetLabel,
                      });
                    }
                    reply(
                      `Voltei exatamente para a aba aberta (${retRes.title || targetLabel}) onde você estava, sem abrir nova aba! Pronto para comandos com surface "site_aberto".`
                    );
                    continue;
                  }

                  const installedVer = getCopilotVersion();
                  if ((retRes as { needsUpdateToReturn?: boolean }).needsUpdateToReturn) {
                    openCopilotInstallModal();
                  }
                  reply(
                    retRes.error ||
                      `Não abri uma nova aba de ${targetLabel} (${installedVer ? `versão ativa: ${installedVer}` : 'extensão desconectada'}). Verifique se a aba está aberta neste Chrome e deixe apenas a Copilot v${LATEST_COPILOT_VERSION} ativa.`
                  );
                  continue;
                }

                // 6B. Abrir OU Retornar ao Destino (aba interna da Orbiex, filtro de prompts ou site externo sem duplicar!)
                if (fnName === 'open_destination') {
                  prevExternalClick = false;
                  const dest = resolveVoiceDestination(
                    args.target,
                    args.customUrl,
                    args.searchQuery,
                    currentViewRef.current === 'Biblioteca de Prompts'
                  );

                  if (dest.kind === 'prompt_filter') {
                    setActionBanner({ label: `Abrindo filtro ${dest.filterCategory}...`, openedAuto: true });
                    window.setTimeout(() => setActionBanner(null), 1600);
                    const fRes = await applyPromptFilterOnOrbiex(dest.filterCategory);
                    reply(
                      fRes.ok
                        ? `Filtro "${dest.filterCategory}" selecionado dentro da Biblioteca de Prompts.`
                        : `Abri a Biblioteca de Prompts no filtro "${dest.filterCategory}".`
                    );
                    continue;
                  }

                  if (dest.kind === 'open_downloads_folder') {
                    if (await hasExtension()) {
                      setActionBanner({ label: 'Abrindo pasta Downloads...', openedAuto: true });
                      window.setTimeout(() => setActionBanner(null), 2200);
                      const dlOpen = await copilotOpenDownloadsFolder();
                      if (dlOpen.ok) {
                        reply(
                          dlOpen.opened === 'os_downloads_folder'
                            ? 'Pasta Downloads aberta no Finder / Gerenciador de Arquivos.'
                            : 'Central de Downloads aberta no navegador.'
                        );
                      } else {
                        reply(dlOpen.error || 'Não consegui abrir a pasta Downloads pela extensão.');
                      }
                    } else if (isMobile) {
                      setLocalMediaCard({
                        kind: 'permission',
                        mode: 'grant',
                        hasExtension: false,
                      });
                      reply('No celular, abri o botão para selecionar sua foto direto da Galeria.');
                    } else {
                      reply(
                        'Sem a extensão Orbiex Copilot no computador, o navegador não permite abrir o Finder diretamente — use o botão de seleção de imagens na tela.'
                      );
                    }
                    continue;
                  }

                  if (dest.kind === 'focus_orbiex') {
                    const focusRes = await attemptFocusOrbiexTab();
                    reply(
                      focusRes.focusedVisible
                        ? `De volta à aba da Orbiex${viewInfo()} exatamente onde estávamos.`
                        : `Já deixei a Orbiex pronta${viewInfo()}; pelo celular o navegador não troca de aba sozinho, toque na aba da Orbiex ou na notificação para alternar.`
                    );
                    continue;
                  }

                  if (dest.kind === 'return_previous') {
                    if (await hasExtension()) {
                      const prevRes = lastOpenedExternalRef.current
                        ? await copilotReturnToTab(
                            lastOpenedExternalRef.current.url,
                            lastOpenedExternalRef.current.label
                          )
                        : await copilotFocusPreviousTab();
                      if (prevRes.ok) {
                        lastSurfaceRef.current = 'external';
                        reply(
                          `Retornado exatamente para a aba anterior onde estávamos (${prevRes.title || lastOpenedExternalRef.current?.label || 'site aberto'}), sem abrir nova aba!`
                        );
                      } else {
                        if ((prevRes as { needsUpdateToReturn?: boolean }).needsUpdateToReturn) {
                          if (!isMobile) openCopilotInstallModal();
                        }
                        reply(prevRes.error || 'Não encontrei aba anterior para retornar sem duplicar.');
                      }
                    } else if (isMobile || lastOpenedExternalRef.current) {
                      const extTarget = lastOpenedExternalRef.current || {
                        url: 'https://labs.google/fx/pt/tools/flow',
                        label: 'Google Flow',
                      };
                      const retNoExt = focusOrOpenExternalOnNoExt(extTarget.url, extTarget.label, { returnOnly: true });
                      reply(
                        retNoExt.popupBlocked
                          ? `Deixei o botão direto de retorno para ${extTarget.label} na tela — toque nele para alternar.`
                          : `Focado na aba de ${extTarget.label}.`
                      );
                    } else {
                      const r = needExtension(fnName);
                      functionResponses.push({ id: call.id, ...r });
                    }
                    continue;
                  }

                  if (dest.kind === 'internal') {
                    lastSurfaceRef.current = 'orbiex';
                    onNavigateRef.current?.(dest.viewId);
                    currentViewRef.current = dest.label;
                    setCompact(true);
                    if (dest.viewId === 'products') prefetchProductsCatalog();
                    else if (dest.viewId === 'prompts') prefetchPromptsCatalog();
                    if (document.visibilityState !== 'visible') {
                      void attemptFocusOrbiexTab({ customBanner: `Abrindo ${dest.label} na Orbiex — toque para ver` });
                    } else {
                      setActionBanner({ label: `Abrindo ${dest.label}...`, openedAuto: true });
                      window.setTimeout(() => setActionBanner(null), 1600);
                    }
                    reply(
                      `Aba "${dest.label}" aberta na Orbiex. A conversa por voz continua ativa e pronta para clicar, copiar ou digitar (surface "orbiex").`
                    );
                    continue;
                  }

                  const heardNow = `${lastHeardUtteranceRef.current} ${userTextRef.current}`
                    .toLowerCase()
                    .normalize('NFD')
                    .replace(/[\u0300-\u036f]/g, '');
                  const explicitNewTabWords = /\b(outra aba|nova aba|do zero|segunda aba|abre outro|nova guia)\b/i.test(
                    heardNow
                  );
                  const spokeReturnIntent =
                    /\b(volt\w*|retorn\w*|parou|estav\w*|mesma aba|de volta|ja abert\w*|la no flow|pro flow|no flow de novo|continua\w*)\b/i.test(
                      heardNow
                    );
                  const forceNew = Boolean(args.forceNewTab) && explicitNewTabWords && !spokeReturnIntent;
                  const wantReturn = (Boolean(args.returnToExisting) || spokeReturnIntent) && !forceNew;
                  setActionBanner({
                    label: wantReturn ? `Retornando para ${dest.label}...` : `Acessando ${dest.label}...`,
                    url: dest.url,
                    openedAuto: true,
                  });

                  if (await hasExtension()) {
                    const extOpen = await copilotOpenTab(dest.url, {
                      forceNewTab: forceNew,
                      returnOnly: wantReturn,
                      hint: dest.label,
                      waitForLoad: false,
                    });
                    window.setTimeout(() => setActionBanner(null), 3000);
                    if (extOpen.ok) {
                      lastSurfaceRef.current = 'external';
                      if (/flow/i.test(dest.label)) lastOpenedFlowAtRef.current = Date.now();
                      saveLastExternal({ url: extOpen.url || dest.url, label: dest.label });
                      reply(
                        extOpen.reused
                          ? `Retornado exatamente para a aba já aberta de ${dest.label} onde o usuário estava (sem recarregar e sem criar outra aba)! Pronto para comandos com surface "site_aberto".`
                          : `${dest.label} aberto e pronto para comandos na interface (surface "site_aberto").`
                      );
                      continue;
                    }
                    // Proteção crítica anti-duplicação: com extensão presente, JAMAIS cai para window.open('_blank')!
                    if (extOpen.needsUpdateToReturn) openCopilotInstallModal();
                    reply(
                      extOpen.error ||
                        `Não abri uma nova aba de ${dest.label} para proteger seu projeto aberto. Recarregue a aba da Orbiex ou atualize a extensão Copilot para v${LATEST_COPILOT_VERSION}.`
                    );
                    continue;
                  }

                  // Reaproveita referência de janela nomeada ou cria atalho seguro sem matar a aba da Orbiex!
                  const noExtRes = focusOrOpenExternalOnNoExt(dest.url, dest.label, {
                    returnOnly: wantReturn && !isMobile,
                    forceNew,
                  });
                  if (wantReturn && !isMobile && noExtRes.popupBlocked) {
                    openCopilotInstallModal();
                    reply(
                      `Não abri outra aba de ${dest.label}. Ative a Extensão Orbiex Copilot v${LATEST_COPILOT_VERSION} ou toque no botão na tela.`
                    );
                    continue;
                  }
                  reply(
                    noExtRes.popupBlocked
                      ? `O navegador bloqueou a abertura automática no celular — deixei o botão "${dest.label}" bem visível na tela, basta tocar nele para abrir sem fechar a Orbiex.`
                      : noExtRes.reused
                      ? `Focado na aba já aberta de ${dest.label}. Confirme em uma frase curtíssima.`
                      : `${dest.label} aberto para o usuário mantendo a Orbiex ativa nesta aba. Confirme em uma frase curtíssima.`
                  );
                  continue;
                }

                reply('Função desconhecida.');
              } catch (err) {
                reply(`Falha ao executar: ${err instanceof Error ? err.message : String(err)}`);
              }
            }

            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
            }
            if (!userTextRef.current) lastHeardUtteranceRef.current = '';
            return;
          }

          const sc = msg.serverContent;
          if (!sc) return;

          if (sc.interrupted) {
            // usuário falou por cima: corta a fala na hora e reseta a fila
            speechGateRef.current.onServerInterrupted();
            flushPlayback();
            if (agentTextRef.current) commitTurn();
            setAgentCaption('');
            go('listening');
          }

          if (sc.inputTranscription?.text) {
            const nowTs = performance.now();
            if (/[a-zA-ZÀ-ÿ0-9]{2}/.test(sc.inputTranscription.text)) {
              hasSpokenOnceRef.current = true;
              lastInteractionAtRef.current = nowTs;
            }
            const trGate = speechGateRef.current.onServerInputTranscription(nowTs);
            if (trGate.shouldInterruptPlayback) {
              flushPlayback();
              if (agentTextRef.current) commitTurn();
              setAgentCaption('');
              go('listening');
            } else {
              if (trGate.shouldDiscardQueued) {
                clearSilenceTimer();
                setWaitingSilence(false);
                agentTextRef.current = '';
                setAgentCaption('');
              }
              const st = speechGateRef.current.getStatus(nowTs);
              if (st.waitingForSilence) scheduleSilenceDrain(st.remainingWaitMs);
            }
            if (agentTextRef.current && !userTextRef.current) commitTurn();
            userTextRef.current += sc.inputTranscription.text;
            lastHeardUtteranceRef.current = userTextRef.current.trim();
            setUserCaption(lastHeardUtteranceRef.current);
            setAgentCaption('');
            lastUserVoiceRef.current = nowTs;
          }

          const parts = sc.modelTurn?.parts || [];
          for (const p of parts) {
            if (p.inlineData?.data) enqueueAudio(p.inlineData.data);
          }

          if (sc.outputTranscription?.text) {
            agentTextRef.current += sc.outputTranscription.text;
            setAgentCaption(agentTextRef.current.replace(/\s+/g, ' ').trim());
          }

          if (sc.turnComplete) {
            speechGateRef.current.onServerTurnComplete();
            commitTurn();
            const st = speechGateRef.current.getStatus(performance.now());
            if (st.waitingForSilence) {
              scheduleSilenceDrain(st.remainingWaitMs);
            }
            pendingExternalRedirectRef.current = null;
            if (sourcesRef.current.size === 0 && phaseRef.current !== 'paused') go('listening');
          }
        };

          ws.onerror = () => {
            if (!ready) {
              window.clearTimeout(timer);
              resolve({ connected: false, cleanSetup: false });
            }
          };
          ws.onclose = () => {
            window.clearTimeout(timer);
            if (!ready) return resolve({ connected: false, cleanSetup: false });
            if (mySession === sessionRef.current && openRef.current) {
              if (document.visibilityState !== 'visible') {
                wsClosedInBackgroundRef.current = true;
              }
              commitTurn();
              wsRef.current = null;
              setErrorMsg('A sessão de voz foi encerrada. Toque na esfera para reconectar.');
              go('error');
            }
          };
        });

      const firstTry = await sendSetupAndConnect(true);
      if (firstTry.connected) return;
      if (mySession !== sessionRef.current) return;

      // Fallback de compatibilidade se o modelo rejeitar realtimeInputConfig (token é uses: 1, pede outro respeitando cooldown)
      if (attempt === models.length - 1) {
        try {
          const resTok2 = await fetchEphemeralVoiceToken();
          if (resTok2.errorMsg) {
            authErrorMsg = resTok2.errorMsg;
            if (resTok2.needsReauth) setSessionNeedsReauth(true);
          } else if (resTok2.token) {
            token = resTok2.token;
            const retryBare = await sendSetupAndConnect(false);
            if (retryBare.connected) return;
          }
        } catch {
          /* ignore */
        }
      }
    }

    if (mySession === sessionRef.current) {
      setErrorMsg(
        authErrorMsg ||
          'Não foi possível conectar ao núcleo de voz agora. Toque na esfera para tentar novamente.'
      );
      go('error');
    }
  }, [acquireWakeLock, aiFx, clearSilenceTimer, commitTurn, enqueueAudio, ensureAudioAndMicAlive, flushPlayback, go, resolveSurface, scheduleSilenceDrain, userName]);

  useEffect(() => {
    reconnectFromBackgroundRef.current = () => {
      if (!openRef.current) return;
      teardown();
      void connect();
    };
    return () => {
      reconnectFromBackgroundRef.current = null;
    };
  }, [connect, teardown]);

  /* ───── abrir / fechar ───── */
  useEffect(() => {
    if (!open) return;
    openRef.current = true;
    mutedRef.current = false;
    connect();
    return () => {
      openRef.current = false;
      commitTurn();
      teardown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /* liga/desliga a assinatura sonora sem reconectar */
  useEffect(() => {
    try {
      localStorage.setItem('orbiex_voice_fx', aiFx ? 'on' : 'off');
    } catch {
      /* noop */
    }
    const wet = fxWetRef.current;
    const ctx = outCtxRef.current;
    if (wet && ctx) wet.gain.setTargetAtTime(aiFx ? 1 : 0, ctx.currentTime, 0.05);
  }, [aiFx]);

  /* Desconexão automática anti-desperdício: silêncio, aba oculta, microfone mutado ou limite contínuo de sessão */
  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => {
      if (!openRef.current || !wsRef.current) return;
      const p = phaseRef.current;
      if (p === 'connecting' || p === 'error') return;

      const now = performance.now();
      const idleMs = lastInteractionAtRef.current > 0 ? now - lastInteractionAtRef.current : 0;
      const sessionMs = sessionStartedAtRef.current > 0 ? now - sessionStartedAtRef.current : 0;
      const pausedMs = p === 'paused' && mutedSinceRef.current > 0 ? now - mutedSinceRef.current : 0;
      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

      const stopSessionForSavings = (msg: string) => {
        pausedByCreditLimitRef.current = true;
        wsClosedInBackgroundRef.current = false;
        mutedRef.current = true;
        commitTurn();
        teardown();
        setIsCreditSavePause(true);
        setSessionClosingSoonSec(null);
        setErrorMsg(msg);
        go('error');
      };

      if (pausedMs >= PAUSED_MUTED_DISCONNECT_MS) {
        stopSessionForSavings(
          'Conexão encerrada após 15s com o microfone pausado para economizar créditos. Toque na esfera para continuar.'
        );
        return;
      }

      if (isHidden && idleMs >= HIDDEN_EXTERNAL_IDLE_MS) {
        stopSessionForSavings(
          'Modo Voz pausado após 35s em segundo plano para evitar desperdício de créditos. Toque na esfera para retomar.'
        );
        return;
      }

      // Não corta enquanto a IA está concluindo a frase atual (exceto limite absoluto +15s)
      if (p === 'speaking' && sessionMs < MAX_SESSION_MS + 15_000) {
        return;
      }

      if (!hasSpokenOnceRef.current && sessionMs >= INITIAL_NO_SPEECH_MS) {
        stopSessionForSavings(
          'Modo Voz pausado após 25s sem fala para proteger seus créditos. Toque na esfera para começar.'
        );
      } else if (idleMs >= IDLE_PAUSE_MS) {
        stopSessionForSavings(
          'Modo Voz pausado automaticamente após 45s de inatividade para evitar gasto de créditos. Toque na esfera para continuar.'
        );
      } else if (sessionMs >= MAX_SESSION_MS) {
        stopSessionForSavings(
          'Sessão pausada após 3 minutos contínuos para proteger seus créditos. Toque na esfera para continuar.'
        );
      } else if (sessionMs >= MAX_SESSION_MS - 15_000) {
        setSessionClosingSoonSec(Math.max(1, Math.ceil((MAX_SESSION_MS - sessionMs) / 1000)));
      } else {
        setSessionClosingSoonSec(null);
      }
    }, 2000);
    return () => window.clearInterval(t);
  }, [open, commitTurn, teardown, go]);

  /* ESC fecha */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || compact) return;
      setCompact(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, compact]);

  /* ───── animação da esfera + detecção de "processando" ───── */
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const SIZE = 340;
    canvas.width = SIZE * dpr;
    canvas.height = SIZE * dpr;
    g.scale(dpr, dpr);

    const micBuf = new Uint8Array(new ArrayBuffer(1024));
    const outBuf = new Uint8Array(new ArrayBuffer(1024));
    let level = 0;
    let spin = 0;
    let raf = 0;
    const t0 = performance.now();

    const draw = () => {
      const now = performance.now();
      const t = (now - t0) / 1000;
      let p = phaseRef.current;

      const micLv = mutedRef.current ? 0 : rms(micAnalyserRef.current, micBuf);
      const outLv = rms(outAnalyserRef.current, outBuf);
      if (micLv > 0.12) lastUserVoiceRef.current = now;

      // usuário terminou de falar e ainda não há resposta → processando
      if (p === 'listening' && userTextRef.current && now - lastUserVoiceRef.current > 650 && sourcesRef.current.size === 0) {
        phaseRef.current = 'thinking';
        setPhase('thinking');
        p = 'thinking';
      }

      const target = p === 'speaking' ? outLv : p === 'listening' || p === 'thinking' ? micLv : 0;
      level += (target - level) * (target > level ? 0.35 : 0.08);

      const cx = SIZE / 2;
      const cy = SIZE / 2;
      const dim = p === 'paused' || p === 'error';
      g.clearRect(0, 0, SIZE, SIZE);

      const glow = g.createRadialGradient(cx, cy, 20, cx, cy, 150 + level * 30);
      glow.addColorStop(0, `rgba(212,175,55,${dim ? 0.1 : 0.26 + level * 0.35})`);
      glow.addColorStop(1, 'rgba(212,175,55,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, SIZE, SIZE);

      spin += p === 'thinking' || p === 'connecting' ? 0.045 : 0.006 + level * 0.025;
      const ring = (r: number, segs: number, gap: number, w: number, a: number, dir: number) => {
        g.save();
        g.translate(cx, cy);
        g.rotate(spin * dir);
        g.strokeStyle = `rgba(244,215,122,${a})`;
        g.lineWidth = w;
        const step = (Math.PI * 2) / segs;
        for (let i = 0; i < segs; i++) {
          g.beginPath();
          g.arc(0, 0, r, i * step, i * step + step * (1 - gap));
          g.stroke();
        }
        g.restore();
      };
      const hudA = dim ? 0.12 : 0.36;
      ring(152, 3, 0.18, 1.2, hudA * 0.9, 1);
      ring(141, 60, 0.55, 3, hudA * 0.5, -0.6);
      if (p === 'thinking' || p === 'connecting') ring(128, 6, 0.5, 2, 0.75, 2.4);
      if (p === 'speaking') ring(128 + level * 10, 90, 0.7, 1.5, 0.35 + level * 0.4, 0.3);

      const base = dim ? 78 : 88;
      const amp = p === 'thinking' ? 5 : 4 + level * 26;
      g.beginPath();
      for (let i = 0; i <= 140; i++) {
        const a = (i / 140) * Math.PI * 2;
        const n = Math.sin(a * 3 + t * 2.1) * 0.5 + Math.sin(a * 5 - t * 2.7) * 0.3 + Math.sin(a * 2 + t * 1.3) * 0.4;
        const r = base + Math.sin(t * 1.6) * 3 + level * 22 + n * amp;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.closePath();
      const hx = cx - 25 + Math.cos(t * 0.8) * 12;
      const hy = cy - 30 + Math.sin(t * 0.9) * 12;
      const fill = g.createRadialGradient(hx, hy, 8, cx, cy, base + 40);
      if (dim) {
        fill.addColorStop(0, '#8a8a8a');
        fill.addColorStop(0.6, '#3a3a3a');
        fill.addColorStop(1, '#151515');
      } else {
        fill.addColorStop(0, '#fff3c4');
        fill.addColorStop(0.35, '#f4d77a');
        fill.addColorStop(0.7, '#d4af37');
        fill.addColorStop(1, '#6b4d0e');
      }
      g.shadowColor = 'rgba(212,175,55,0.7)';
      g.shadowBlur = 30 + level * 40;
      g.fillStyle = fill;
      g.fill();
      g.shadowBlur = 0;

      g.globalCompositeOperation = 'lighter';
      const sheen = g.createRadialGradient(hx, hy, 0, hx, hy, 60);
      sheen.addColorStop(0, 'rgba(255,255,255,0.35)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = sheen;
      g.beginPath();
      g.arc(hx, hy, 60, 0, Math.PI * 2);
      g.fill();
      g.globalCompositeOperation = 'source-over';

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [open, compact]);

  /* ───── ações ───── */
  const onOrbClick = () => {
    outCtxRef.current?.resume().catch(() => {});
    micCtxRef.current?.resume().catch(() => {});
    const p = phaseRef.current;
    if (p === 'error') {
      if (compact && sessionNeedsReauth) {
        setCompact(false);
        return;
      }
      teardown();
      connect();
    } else if (p === 'speaking') {
      // interrompe a fala atual e descarta o resto desta resposta
      speechGateRef.current.onServerInterrupted();
      flushPlayback();
      commitTurn();
      go('listening');
    } else if (p === 'paused') {
      mutedRef.current = false;
      mutedSinceRef.current = 0;
      go('listening');
    }
  };

  const toggleMute = () => {
    if (phaseRef.current === 'error' || phaseRef.current === 'connecting') return;
    lastInteractionAtRef.current = performance.now();
    if (mutedRef.current) {
      mutedRef.current = false;
      mutedSinceRef.current = 0;
      void ensureAudioAndMicAlive();
      go(sourcesRef.current.size ? 'speaking' : 'listening');
    } else {
      mutedRef.current = true;
      mutedSinceRef.current = performance.now();
      preRollFramesRef.current = [];
      if (audioStreamOpenRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
        audioStreamOpenRef.current = false;
        try {
          wsRef.current.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        } catch {
          /* noop */
        }
      }
      clearSilenceTimer();
      speechGateRef.current.clearQueue();
      setWaitingSilence(false);
      go('paused');
    }
  };

  if (!open) return null;

  const hint =
    waitingSilence
      ? 'Executado — aguardando 3s de silêncio para responder (pode continuar falando)...'
      : phase === 'listening'
      ? 'Proteção ativa: pausa automática em 45s de silêncio ou ao sair da aba.'
      : phase === 'speaking'
      ? 'Fale por cima ou toque na esfera para interromper.'
      : phase === 'thinking'
      ? 'Executando...'
      : phase === 'paused'
      ? 'Microfone pausado (desconecta em 15s se não retomar).'
      : phase === 'connecting'
      ? 'Conectando ao núcleo de voz Orbiex...'
      : '';

  const completeLocalImageAfterUserAction = async (image: LocalImageRecord) => {
    const card = localMediaCard;
    setActionBanner({ label: `Enviando "${image.name}" para o Flow...`, openedAuto: true });
    const res = await attachImageRecordToFlow(image, {
      hasExtension: card?.hasExtension ?? isCopilotInstalled(),
      promptText: card?.promptText,
    });
    if (res.attachedInFlow) {
      setLocalMediaCard(null);
      lastSurfaceRef.current = 'external';
      saveLastExternal({
        url: res.flowUrl || 'https://labs.google/fx/pt/tools/flow',
        label: 'Google Flow',
      });
      setActionBanner({ label: `Foto "${image.name}" entregue no Google Flow!`, openedAuto: true });
      window.setTimeout(() => setActionBanner(null), 3200);
    } else if (res.mobileReady) {
      setActionBanner(null);
      setLocalMediaCard({
        kind: 'mobile_ready',
        hasExtension: false,
        image,
        promptText: card?.promptText,
        statusText: res.copiedToClipboard
          ? 'Foto copiada! Toque em Compartilhar ou abra o Flow.'
          : 'Foto pronta! Toque em Compartilhar ou Copiar.',
      });
    } else {
      setActionBanner(null);
      setLocalMediaCard((prev) => (prev ? { ...prev, busy: false, statusText: res.summary } : null));
    }
  };

  const onGrantFolderClick = async () => {
    if (!localMediaCard || localMediaCard.busy) return;
    setLocalMediaCard((prev) => (prev ? { ...prev, busy: true, statusText: undefined } : null));
    try {
      if (localMediaCard.mode === 'reauthorize') {
        const ok = await reauthorizeSavedFolder();
        if (ok) {
          const found = await getLatestLocalMedia({
            query: localMediaCard.query,
            index: localMediaCard.index || 1,
          });
          if (found.ok && found.image) {
            await completeLocalImageAfterUserAction(found.image);
            return;
          }
        }
      }

      const dirRes = await requestAuthorizedMediaFolder();
      if (dirRes.ok) {
        const found = await getLatestLocalMedia({
          query: localMediaCard.query,
          index: localMediaCard.index || 1,
        });
        if (found.ok && found.image) {
          await completeLocalImageAfterUserAction(found.image);
          return;
        }
        setLocalMediaCard((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                statusText: `Pasta "${dirRes.folderName}" autorizada, mas nenhuma imagem foi achada nela.`,
              }
            : null
        );
        return;
      }

      if (dirRes.fallbackToFilePicker) {
        const picked = await pickImagesFromDevice({ multiple: true });
        if (picked.ok && picked.images[0]) {
          await completeLocalImageAfterUserAction(picked.images[0]);
          return;
        }
      }

      setLocalMediaCard((prev) =>
        prev ? { ...prev, busy: false, statusText: dirRes.error || 'Não foi possível autorizar.' } : null
      );
    } catch {
      setLocalMediaCard((prev) => (prev ? { ...prev, busy: false, statusText: 'Erro ao ler arquivos locais.' } : null));
    }
  };

  const onPickDeviceImagesClick = async () => {
    if (!localMediaCard || localMediaCard.busy) return;
    setLocalMediaCard((prev) => (prev ? { ...prev, busy: true, statusText: undefined } : null));
    const picked = await pickImagesFromDevice({ multiple: true });
    if (picked.ok && picked.images[0]) {
      await completeLocalImageAfterUserAction(picked.images[0]);
    } else {
      setLocalMediaCard((prev) =>
        prev ? { ...prev, busy: false, statusText: picked.error || 'Nenhuma imagem escolhida.' } : null
      );
    }
  };

  const renderLocalMediaCard = () => {
    if (!localMediaCard) return null;
    const mobile = isMobileDevice();
    return (
      <div className="w-full max-w-sm rounded-2xl border border-[var(--mvz-gold)]/45 bg-[#0e0c09]/95 p-4 text-left shadow-[0_18px_50px_rgba(0,0,0,0.85)] backdrop-blur-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-[var(--mvz-gold)]">
              {localMediaCard.kind === 'mobile_ready' ? 'Imagem Pronta para o Flow' : 'Permissão Única de Fotos'}
            </span>
            <h4 className="mt-0.5 text-[13.5px] font-bold text-white">
              {localMediaCard.kind === 'mobile_ready'
                ? localMediaCard.image?.name || 'Imagem selecionada'
                : localMediaCard.mode === 'reauthorize'
                ? `Reativar pasta "${localMediaCard.folderName || 'Downloads'}"`
                : mobile
                ? 'Selecionar fotos da Galeria'
                : 'Autorizar Pasta Downloads / Fotos'}
            </h4>
          </div>
          <button
            type="button"
            onClick={() => setLocalMediaCard(null)}
            className="rounded-lg p-1 text-white/50 hover:bg-white/10 hover:text-white"
            aria-label="Fechar aviso de mídia"
          >
            <X size={14} />
          </button>
        </div>

        {localMediaCard.kind === 'permission' ? (
          <div className="mt-2.5 space-y-2">
            <p className="text-[11.5px] leading-relaxed text-white/70">
              {localMediaCard.blockedFileName
                ? `Achei "${localMediaCard.blockedFileName}". Autorize uma vez para o agente pegar suas fotos baixadas e jogar direto no Google Flow:`
                : mobile
                ? 'Selecione fotos recentes da galeria do celular para deixar prontas para o Google Flow:'
                : 'Autorize uma pasta de imagens ou selecione fotos uma vez e o agente envia direto para o Google Flow:'}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {!mobile && isDirectoryPickerSupported() && (
                <button
                  type="button"
                  disabled={localMediaCard.busy}
                  onClick={onGrantFolderClick}
                  className="mvz-btn-grad flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11.5px] font-black uppercase tracking-wide disabled:opacity-50"
                >
                  <FolderOpen size={14} />
                  <span>
                    {localMediaCard.busy
                      ? 'Abrindo...'
                      : localMediaCard.mode === 'reauthorize'
                      ? 'Reativar Pasta (1x)'
                      : 'Autorizar Pasta (1x)'}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={localMediaCard.busy}
                onClick={onPickDeviceImagesClick}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11.5px] font-bold transition disabled:opacity-50 ${
                  mobile || !isDirectoryPickerSupported()
                    ? 'mvz-btn-grad font-black uppercase tracking-wide'
                    : 'border border-white/15 bg-white/[0.06] text-white hover:bg-white/[0.12]'
                }`}
              >
                <ImageIcon size={14} />
                <span>{mobile ? 'Abrir Galeria' : 'Escolher Foto'}</span>
              </button>
            </div>
            {localMediaCard.fileAccessBlocked && (
              <div className="rounded-xl border border-white/10 bg-black/45 p-2.5 text-[10.5px] text-white/65 space-y-1.5">
                <p>
                  Dica (Notebook): em <code className="text-white">chrome://extensions</code> → <strong className="text-white">Detalhes</strong> do Orbiex Copilot, ative <strong className="text-[#f4d77a]">“Permitir acesso a URLs de arquivo”</strong> para ler sua pasta Downloads automaticamente sem janela.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void copyText('chrome://extensions');
                    setLocalMediaCard((p) => (p ? { ...p, statusText: 'Link chrome://extensions copiado!' } : null));
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/10 px-2 py-1 text-[10.5px] font-bold text-[#f4d77a]"
                >
                  <Copy size={11} />
                  <span>Copiar chrome://extensions</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          localMediaCard.image && (
            <div className="mt-2.5 space-y-2.5">
              <div className="flex items-center gap-3">
                <img
                  src={localMediaCard.image.dataUrl}
                  alt={localMediaCard.image.name}
                  className="h-14 w-14 rounded-xl border border-white/15 object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold text-white">{localMediaCard.image.name}</p>
                  <p className="text-[11px] text-white/55">Pronta para subir no Google Flow</p>
                </div>
              </div>
              {localMediaCard.promptText && (
                <div className="rounded-xl border border-white/10 bg-black/50 p-2.5 space-y-2">
                  <p className="line-clamp-2 text-[10.5px] leading-relaxed text-white/75">
                    {localMediaCard.promptText}
                  </p>
                  <button
                    type="button"
                    onClick={async () => {
                      await copyText(localMediaCard.promptText!);
                      setAgentClipboard(localMediaCard.promptText!);
                      setLocalMediaCard((p) => (p ? { ...p, statusText: 'Prompt copiado! Abra o Flow e cole.' } : null));
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/15 px-2.5 py-1.5 text-[11px] font-bold text-[#f4d77a] hover:bg-[var(--mvz-gold)]/25"
                  >
                    <Copy size={12} />
                    <span>Copiar Prompt p/ Colar</span>
                  </button>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                {typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? (
                  <button
                    type="button"
                    onClick={() => void shareLocalImageOnMobile(localMediaCard.image!)}
                    className="mvz-btn-grad flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-black uppercase"
                  >
                    <Share2 size={13} />
                    <span>Compartilhar</span>
                  </button>
                ) : (
                  <a
                    href={localMediaCard.image.dataUrl}
                    download={localMediaCard.image.name || 'produto-orbiex.jpg'}
                    className="mvz-btn-grad flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-black uppercase"
                  >
                    <Download size={13} />
                    <span>Baixar Foto</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyLocalImageToClipboard(localMediaCard.image!);
                    setLocalMediaCard((p) =>
                      p ? { ...p, statusText: ok ? 'Imagem copiada! Cole no Flow.' : 'Use Compartilhar ou baixar no Flow.' } : null
                    );
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-2.5 py-2 text-[11px] font-bold text-white hover:bg-white/[0.12]"
                >
                  <Copy size={13} />
                  <span>Copiar Foto</span>
                </button>
                <button
                  type="button"
                  onClick={() => openExternalFromBannerOrRef('https://labs.google/fx/pt/tools/flow', 'Google Flow')}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/12 px-2.5 py-2 text-[11px] font-bold text-[#f4d77a]"
                >
                  <ExternalLink size={13} />
                  <span>Abrir Flow</span>
                </button>
                <button
                  type="button"
                  onClick={onPickDeviceImagesClick}
                  className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-2.5 py-2 text-[11px] font-bold text-white/80 hover:bg-white/[0.12]"
                >
                  <ImageIcon size={13} />
                  <span>Trocar Foto</span>
                </button>
              </div>
            </div>
          )
        )}

        {localMediaCard.statusText && (
          <p className="mt-2 text-[11px] font-semibold text-emerald-300">{localMediaCard.statusText}</p>
        )}
      </div>
    );
  };

  const renderInteractiveActionBanner = (isCompactView = false) => {
    if (!actionBanner) return null;
    if (isCompactView && !actionBanner.url && !actionBanner.copyText) return null;
    return (
      <div
        className={`inline-flex max-w-[92vw] flex-wrap items-center justify-center gap-2 rounded-2xl border border-emerald-500/40 bg-[#0b130f]/95 px-3.5 py-2 text-[12px] font-bold text-emerald-300 shadow-[0_12px_30px_rgba(0,0,0,0.75)] backdrop-blur-xl ${
          isCompactView ? '' : 'rounded-full'
        }`}
      >
        <Check size={14} className="shrink-0" />
        <span className="truncate max-w-[230px] sm:max-w-xs">{actionBanner.label}</span>
        {actionBanner.copyText && (
          <button
            type="button"
            onClick={() => {
              void copyText(actionBanner.copyText!).catch(() => false);
              setActionBanner((prev) => (prev ? { ...prev, label: 'Prompt copiado para colar!' } : null));
            }}
            className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-extrabold text-white transition hover:bg-white/20"
          >
            <Copy size={11} />
            <span>Copiar</span>
          </button>
        )}
        {actionBanner.url && (
          <button
            type="button"
            onClick={() => openExternalFromBannerOrRef(actionBanner.url!, actionBanner.buttonLabel || actionBanner.label)}
            className="mvz-btn-grad inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wide"
          >
            <ExternalLink size={11} />
            <span>{actionBanner.buttonLabel || 'Abrir'}</span>
          </button>
        )}
        {(actionBanner.url || actionBanner.copyText) && (
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            aria-label="Fechar atalho"
            className="rounded-full p-0.5 text-white/50 hover:bg-white/10 hover:text-white"
          >
            <X size={12} />
          </button>
        )}
      </div>
    );
  };

  /* ───── Mini-painel compacto: só a esfera + botõezinhos (a voz segue ativa) ───── */
  if (compact) {
    const statusTitle = phase === 'error' ? errorMsg : actionBanner?.label || PHASE_LABEL[phase];
    const btn =
      'flex h-7 w-7 items-center justify-center rounded-full border transition';
    return (
      <>
        {actionBanner && (actionBanner.url || actionBanner.copyText) && (
          <div
            data-orbiex-voice-ui="1"
            className={`mvz-fade-up fixed right-4 z-[209] ${localMediaCard ? 'bottom-[17rem]' : 'bottom-16'}`}
          >
            {renderInteractiveActionBanner(true)}
          </div>
        )}
        {localMediaCard && (
          <div data-orbiex-voice-ui="1" className="mvz-fade-up fixed bottom-16 right-4 z-[210]">
            {renderLocalMediaCard()}
          </div>
        )}
        <div
          data-orbiex-voice-ui="1"
          title={statusTitle}
          className="mvz-fade-up fixed bottom-4 right-4 z-[200] flex max-w-[calc(100vw-2rem)] items-center gap-1.5 rounded-full border border-[var(--mvz-gold)]/35 bg-[#0a0907]/95 py-1 pl-1.5 pr-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.7),0_0_16px_rgba(212,175,55,0.15)] backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={onOrbClick}
            aria-label={`Orbiex Voice · ${PHASE_LABEL[phase]}`}
            className="relative flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full pr-1.5 outline-none"
          >
            <canvas ref={canvasRef} style={{ width: 34, height: 34 }} />
            <span className="max-w-[115px] truncate text-[11px] font-bold tracking-tight text-white/90">
              {phase === 'listening'
                ? 'Ouvindo...'
                : phase === 'thinking'
                ? 'Executando...'
                : phase === 'speaking'
                ? 'Respondendo...'
                : phase === 'paused'
                ? 'Pausado'
                : phase === 'connecting'
                ? 'Conectando...'
                : 'Reconectar'}
            </span>
            {phase === 'error' && <span className="absolute right-0 top-0 h-2 w-2 rounded-full bg-rose-500" />}
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={phase === 'paused' ? 'Ativar microfone' : 'Pausar microfone'}
            title={phase === 'paused' ? 'Ativar microfone' : 'Pausar microfone'}
            className={`${btn} ${phase === 'paused' ? 'border-white/20 bg-white text-black' : 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.12]'}`}
          >
            {phase === 'paused' ? <MicOff size={12} /> : <Mic size={12} />}
          </button>
          <button
            type="button"
            onClick={() => setCompact(false)}
            aria-label="Expandir Orbiex Voice"
            title="Expandir"
            className={`${btn} border-white/10 bg-white/[0.06] text-white/80 hover:bg-white/[0.12] hover:text-white`}
          >
            <Maximize2 size={11} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Encerrar conversa por voz"
            title="Encerrar"
            className={`${btn} border-transparent bg-rose-500/90 text-white hover:bg-rose-500`}
          >
            <X size={12} />
          </button>
        </div>
      </>
    );
  }

  return (
    <div data-orbiex-voice-ui="1" className="mvz-fade-up fixed inset-0 z-[200] flex flex-col items-center justify-between bg-[#050505]/[0.97] px-6 py-8 backdrop-blur-xl">
      <div className="h-2" />

      <div className="flex flex-1 flex-col items-center justify-center w-full max-w-xl">
        <button
          type="button"
          onClick={onOrbClick}
          aria-label="Esfera de voz Orbiex"
          className="relative cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--mvz-gold)]"
        >
          <canvas ref={canvasRef} style={{ width: 340, height: 340 }} className="h-[220px] w-[220px] sm:h-[300px] sm:w-[300px]" />
        </button>

        <div className="mt-4 sm:mt-6 min-h-[92px] w-full max-w-xl text-center">
          {phase === 'error' ? (
            <div className="flex flex-col items-center gap-3">
              <p className={`text-[14px] leading-relaxed ${isCreditSavePause ? 'text-[var(--mvz-gold-light)]' : 'text-rose-300/90'}`}>
                {errorMsg}
              </p>
              {sessionNeedsReauth && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.dispatchEvent(new CustomEvent('orbiex:force-logout'));
                  }}
                  className="mvz-btn-grad rounded-full px-5 py-2 text-[12px] font-black uppercase tracking-wide text-black shadow-lg"
                >
                  Entrar novamente / Reativar Sessão
                </button>
              )}
            </div>
          ) : agentCaption && (phase === 'speaking' || phase === 'listening') ? (
            <p className="mx-auto max-h-[130px] overflow-y-auto text-[15px] sm:text-[16px] leading-relaxed text-white/90">{agentCaption}</p>
          ) : userCaption ? (
            <p className="text-[16px] sm:text-[18px] font-medium leading-relaxed text-white">“{userCaption}”</p>
          ) : phase === 'listening' ? (
            <p className="text-[16px] sm:text-[17px] text-white/70">{userName ? `Olá, ${userName}. ` : 'Olá. '}Pode falar, estou ouvindo.</p>
          ) : null}
          {sessionClosingSoonSec !== null && phase !== 'error' ? (
            <p className="mt-2.5 text-[11.5px] font-bold text-amber-300">
              Pausa automática de economia em {sessionClosingSoonSec}s (toque na esfera se precisar retomar)
            </p>
          ) : (
            <p className="mt-2.5 text-[11px] text-white/35">{hint}</p>
          )}

          {actionBanner && (
            <div className="mt-3.5 flex justify-center">
              {renderInteractiveActionBanner(false)}
            </div>
          )}

          {localMediaCard && <div className="mt-3.5 flex justify-center">{renderLocalMediaCard()}</div>}
        </div>
      </div>

      <div className="flex w-full max-w-md flex-col items-center gap-3.5">
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onNavigateRef.current?.('products');
              currentViewRef.current = 'Produtos Campeões';
              setCompact(true);
            }}
            className="rounded-full border border-white/12 bg-white/[0.05] px-3 py-1.5 text-[11px] font-semibold text-white/85 hover:border-[var(--mvz-gold)]/50 hover:text-white"
          >
            Produtos
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigateRef.current?.('prompts');
              currentViewRef.current = 'Biblioteca de Prompts';
              setCompact(true);
            }}
            className="rounded-full border border-white/12 bg-white/[0.05] px-3 py-1.5 text-[11px] font-semibold text-white/85 hover:border-[var(--mvz-gold)]/50 hover:text-white"
          >
            Prompts
          </button>
          <button
            type="button"
            onClick={() => {
              onNavigateRef.current?.('prompt-gen');
              currentViewRef.current = 'Gerador de Prompts';
              setCompact(true);
            }}
            className="rounded-full border border-white/12 bg-white/[0.05] px-3 py-1.5 text-[11px] font-semibold text-white/85 hover:border-[var(--mvz-gold)]/50 hover:text-white"
          >
            Gerar Prompt
          </button>
          <button
            type="button"
            onClick={() => openExternalFromBannerOrRef('https://labs.google/fx/pt/tools/flow', 'Google Flow')}
            className="rounded-full border border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/12 px-3 py-1.5 text-[11px] font-bold text-[#f4d77a]"
          >
            Google Flow
          </button>
        </div>
        <div className="flex w-full items-center justify-center gap-5">
        <button
          type="button"
          onClick={toggleMute}
          aria-label={phase === 'paused' ? 'Ativar microfone' : 'Pausar microfone'}
          className={`flex h-14 w-14 items-center justify-center rounded-full border transition ${
            phase === 'paused' ? 'border-white/20 bg-white text-black' : 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.12]'
          }`}
        >
          {phase === 'paused' ? <MicOff size={22} /> : <Mic size={22} />}
        </button>
        <button
          type="button"
          onClick={() => setCompact(true)}
          aria-label="Sair da tela cheia"
          title="Sair da tela cheia (a conversa continua)"
          className="flex h-14 w-14 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white transition hover:bg-white/[0.12]"
        >
          <Minimize2 size={20} />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Encerrar conversa por voz"
          className="flex h-14 w-14 items-center justify-center rounded-full bg-rose-500/90 text-white transition hover:bg-rose-500"
        >
          <X size={24} />
        </button>
        </div>
      </div>
    </div>
  );
}

/** Ícone de ondas sonoras (botão de abrir o modo voz) */
export function VoiceWaveIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
      <line x1="4" y1="10" x2="4" y2="14" />
      <line x1="8" y1="6" x2="8" y2="18" />
      <line x1="12" y1="3" x2="12" y2="21" />
      <line x1="16" y1="7" x2="16" y2="17" />
      <line x1="20" y1="10" x2="20" y2="14" />
    </svg>
  );
}
