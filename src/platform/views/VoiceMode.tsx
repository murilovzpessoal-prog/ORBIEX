import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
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
          'GATILHO AUTOPILOTO EXCLUSIVO PARA A FRASE "GERAR VÍDEO": chame SOMENTE quando o usuário falar explicitamente a frase gatilho "gerar vídeo" ("Orbiex, gerar vídeo", "gera um vídeo", "quero gerar um vídeo"). Pega o primeiro/principal produto da aba Produtos, abre o Flow, clica em Novo projeto e envia a foto do produto automaticamente. PROIBIDO chamar esta função quando o usuário disser apenas "abre o Google Flow", "abre o Flow", "clica em novo projeto" ou der comandos manuais passo a passo!',
        parameters: {
          type: 'OBJECT',
          properties: {
            confirmTriggerPhrase: {
              type: 'STRING',
              description:
                'Frase exata dita pelo usuário contendo "gerar vídeo" (obrigatório para liberar o autopilot).',
            },
            productPreference: {
              type: 'STRING',
              description:
                'Opcional: "auto" (1º/mais recente), "melhor" (maior score) ou o nome do produto caso o usuário tenha especificado.',
            },
            formatHint: {
              type: 'STRING',
              description: 'Formato citado na mesma frase, se houver (ex.: "POV", "Trocas", "Animações", "Cabide").',
            },
            promptRefs: {
              type: 'STRING',
              description: 'Números ou nomes de prompt citados na mesma frase, se houver (ex.: "1", "1 e 2").',
            },
          },
          required: ['confirmTriggerPhrase'],
        },
      },
      {
        name: 'run_video_prompts_in_flow',
        description:
          'SEGUNDA ETAPA DO "GERAR VÍDEO": executa automaticamente os prompts escolhidos pelo usuário no Google Flow (cola o prompt completo da Biblioteca no formato escolhido, anexa/mantém a imagem do produto junto e já envia/gera em sequência para 1 ou vários prompts). Use SEMPRE que o usuário responder o formato/prompt (ex.: "formato POV, usa o prompt 1", "manda os prompts 1 e 2 com a imagem").',
        parameters: {
          type: 'OBJECT',
          properties: {
            format: {
              type: 'STRING',
              description:
                'Formato/categoria da Biblioteca escolhido (ex.: "POV", "Animações", "Trocas", "Cabide", "Boomerang", "Mirror No Face", "No Face").',
            },
            promptRefs: {
              type: 'STRING',
              description:
                'Número(s) ou título(s) dos prompts da Biblioteca para usar e enviar em sequência (ex.: "1", "prompt 1", "1 e 2", "primeiro").',
            },
            productPreference: {
              type: 'STRING',
              description: 'Opcional: troque para outro produto específico se o usuário pediu.',
            },
            attachImage: {
              type: 'BOOLEAN',
              description: 'true por padrão para enviar junto com a imagem do produto no Flow.',
            },
            sendNow: {
              type: 'BOOLEAN',
              description: 'true por padrão para já enviar/gerar automaticamente após colar cada prompt.',
            },
          },
        },
      },
      {
        name: 'attach_local_image_to_flow',
        description:
          'Pega a última foto/imagem baixada no notebook ou da galeria do celular/pasta autorizada (ou uma foto específica pelo nome/ordem, ex: "segunda foto", "print do vestido") e envia/joga UMA ÚNICA VEZ dentro do Google Flow. Se precisar de permissão na 1ª vez, abre o botão de autorização rápida na tela. IMPORTANTE: após chamar 1 vez e receber confirmação, PARE e aguarde o próximo comando do usuário — NUNCA chame esta função repetidamente!',
        parameters: {
          type: 'OBJECT',
          properties: {
            query: {
              type: 'STRING',
              description: 'Nome ou palavra-chave opcional da foto baixada (ex.: "vestido", "print", "tenis").',
            },
            index: {
              type: 'INTEGER',
              description: 'Posição a partir da mais recente: 1 = última foto baixada (padrão), 2 = penúltima, etc.',
            },
            promptText: {
              type: 'STRING',
              description: 'Prompt opcional para já digitar e enviar junto com a imagem no Google Flow.',
            },
          },
        },
      },
      {
        name: 'list_products_or_prompts',
        description:
          'Lista rapidamente os produtos disponíveis, os formatos da Biblioteca de Prompts ou os prompts de um formato específico quando o usuário quiser escolher ou trocar.',
        parameters: {
          type: 'OBJECT',
          properties: {
            kind: {
              type: 'STRING',
              description: '"products", "formats" ou "prompts".',
            },
            categoryFilter: {
              type: 'STRING',
              description: 'Categoria opcional para filtrar prompts (ex.: "POV").',
            },
          },
          required: ['kind'],
        },
      },
      {
        name: 'return_to_open_tab',
        description:
          'VOLTA e FOCA exatamente uma aba que JÁ ESTÁ ABERTA no computador do usuário (Google Flow, Kling, TikTok, TikTok Studio, CapCut, YouTube ou a última aba externa onde estávamos), SEM NUNCA abrir nova aba nem recarregar a página. Use ESTA função com prioridade máxima SEMPRE que o usuário falar "volta", "volte", "retorna", "retorne", "volta lá", "onde a gente parou", "na mesma aba", "no Flow que está aberto" ou "volta pro Google Flow"!',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: {
              type: 'STRING',
              description:
                'Destino já aberto para focar: "flow" (Google Flow), "anterior" (última aba onde estava), "orbiex", "tiktok", "tiktok_studio", "kling", "capcut", "canva", "youtube" ou o nome do site citado.',
            },
            hint: {
              type: 'STRING',
              description: 'Palavra-chave opcional do título/aba (ex.: "Google Flow", "Labs", "projeto").',
            },
          },
          required: ['target'],
        },
      },
      {
        name: 'open_destination',
        description:
          'Abre uma aba interna da plataforma Orbiex, aplica um filtro de categoria dentro da Biblioteca de Prompts (ex.: target="filtro POV", target="filtro Cabide") OU abre ferramentas externas (Google Flow, TikTok, TikTok Shop, Seller Center, TikTok Studio, Kling AI, Midjourney, Hailuo, CapCut, Canva, YouTube, etc.) OU abre o Finder / pasta Downloads no computador (target="finder"). Use ESTA função (e NUNCA start_video_workflow) quando o usuário pedir apenas para abrir ou ir ao Google Flow ("abre o Google Flow", "vai no Flow"). Se o site externo já estiver aberto no navegador, ele também reutiliza a aba existente sem recarregar. IMPORTANTE: se o usuário pedir 2 ou mais páginas seguidas (ex.: "abre o Flow, abre o TikTok"), chame open_destination para CADA uma na sequência imediata sem pausar para falar entre elas! (Quando o usuário pedir explicitamente para VOLTAR/RETORNAR a uma aba já aberta, prefira return_to_open_tab.)',
        parameters: {
          type: 'OBJECT',
          properties: {
            target: {
              type: 'STRING',
              description:
                'Identificador do destino pedido: flow, finder, downloads, tiktok, tiktok_shop, tiktok_studio, kling, midjourney, hailuo, luma, runway, capcut, canva, elevenlabs, chatgpt, youtube, instagram, whatsapp, gmail, google, shopee, mercadolivre, amazon, cakto, "anterior" (para voltar à última aba externa onde estava sem dizer o nome), "orbiex" (para focar a aba da Orbiex sem mudar de ferramenta), ou abas internas da Orbiex: home, agent, journey, products, product_score, store_score, scanner, hooks, headlines, prompt_gen, prompts, motion, turbo, antirestriction, members, support.',
            },
            returnToExisting: {
              type: 'BOOLEAN',
              description:
                'true SEMPRE que o usuário disser "volta", "volte", "retorne", "volta lá" ou pedir para abrir de novo uma aba que já está aberta (ex: "volta para o Google Flow", "retorne no Flow", "volta pro Flow"). Foca a aba exata sem criar outra!',
            },
            forceNewTab: {
              type: 'BOOLEAN',
              description:
                'true SOMENTE se o usuário pedir explicitamente para abrir uma OUTRA aba nova do zero; deixe false por padrão para reaproveitar a aba já aberta!',
            },
            customUrl: {
              type: 'STRING',
              description:
                'URL https completa caso o usuário peça um site que não esteja listado nos identificadores padrão (ex: https://sitepedido.com).',
            },
            searchQuery: {
              type: 'STRING',
              description:
                'Termo de pesquisa opcional caso o usuário peça para abrir pesquisando algo (ex: abrir o TikTok pesquisando vestido midi).',
            },
          },
          required: ['target'],
        },
      },
      {
        name: 'click_element_on_page',
        description:
          'Enxerga a tela e clica em qualquer botão, ícone, filtro de categoria (ex.: "Filtro POV", "Filtro Cabide", "Animações" na Biblioteca de Prompts), card, aba, chat ou link — TANTO dentro da própria plataforma Orbiex (ex.: "Gerar Headlines", "Analisar Produto", botão de um produto, aba do menu lateral, filtro da biblioteca de prompts) QUANTO no site externo aberto (Google Flow, Kling, TikTok). O usuário pode descrever pelo nome, pela função ("o botão de gerar", "o primeiro produto") ou pela posição ("o chat do canto inferior direito").',
        parameters: {
          type: 'OBJECT',
          properties: {
            buttonText: {
              type: 'STRING',
              description:
                'Nome, texto ou descrição visual/funcional do que clicar (ex.: "Gerar Headlines", "chat", "primeiro produto", "botão de enviar", "Criar novo projeto").',
            },
            spatialHint: {
              type: 'STRING',
              description:
                'Posição citada pelo usuário, se houver (ex.: "canto inferior direito", "topo direito", "menu lateral esquerdo", "centro", "embaixo").',
            },
            userInstruction: {
              type: 'STRING',
              description: 'Pedido completo do usuário com contexto (ex.: "Clicar no chat do canto inferior direito").',
            },
            surface: {
              type: 'STRING',
              description:
                '"orbiex" se o elemento está na própria plataforma Orbiex; "site_aberto" se está no site externo aberto (Flow, TikTok...); "auto" se não tiver certeza (o sistema detecta pela aba que o usuário está olhando).',
            },
          },
          required: ['buttonText'],
        },
      },
      {
        name: 'type_text_on_page',
        description:
          'Enxerga a tela, localiza o campo ou chat indicado (inclusive pela posição, ex.: "o chat da direita embaixo") e digita o texto pedido — na própria Orbiex (campo de produto, headline, chat do Agente, suporte) ou no site externo aberto. Pode enviar em seguida.',
        parameters: {
          type: 'OBJECT',
          properties: {
            text: {
              type: 'STRING',
              description: 'Texto exato a digitar.',
            },
            fieldHint: {
              type: 'STRING',
              description: 'Qual campo (ex.: "chat", "nome do produto", "link da loja", "caixa de prompt", "pesquisa").',
            },
            spatialHint: {
              type: 'STRING',
              description: 'Posição citada pelo usuário (ex.: "canto inferior direito", "centro", "topo"). Preencha SEMPRE que ele citar posição.',
            },
            userInstruction: {
              type: 'STRING',
              description: 'Pedido completo do usuário com contexto e posição.',
            },
            pressEnterAfter: {
              type: 'BOOLEAN',
              description: 'true SOMENTE se o usuário pediu para enviar / dar enter após escrever.',
            },
            clickButtonAfter: {
              type: 'STRING',
              description: 'Botão para clicar logo após preencher, se o usuário pediu (ex.: "Gerar", "Analisar").',
            },
            surface: {
              type: 'STRING',
              description: '"orbiex", "site_aberto" ou "auto".',
            },
            useCopiedClipboard: {
              type: 'BOOLEAN',
              description: 'true se o usuário pediu para colar o prompt/conteúdo que já foi copiado anteriormente.',
            },
          },
          required: ['text'],
        },
      },
      {
        name: 'paste_copied_content',
        description:
          'COLA integralmente o último prompt, hook, headline ou comando que foi copiado/guardado na memória do Agente dentro de qualquer campo ou chat (ex.: "vai no chat no canto inferior direito e cola o prompt", "cola o prompt lá no Flow", "cola o que você copiou"). SEMPRE use esta função quando o usuário pedir para COLAR algo copiado!',
        parameters: {
          type: 'OBJECT',
          properties: {
            fieldHint: {
              type: 'STRING',
              description: 'Onde colar (ex.: "chat", "caixa de prompt", "campo de texto").',
            },
            spatialHint: {
              type: 'STRING',
              description: 'Posição na tela citada pelo usuário (ex.: "canto inferior direito", "centro inferior", "topo"). SEMPRE preencha se ele citar posição!',
            },
            userInstruction: {
              type: 'STRING',
              description: 'Pedido completo do usuário (ex.: "Colar o prompt no chat do canto inferior direito").',
            },
            pressEnterAfter: {
              type: 'BOOLEAN',
              description: 'true SOMENTE se o usuário pediu explicitamente para enviar / apertar Enter após colar.',
            },
            clickButtonAfter: {
              type: 'STRING',
              description: 'Botão opcional para clicar após colar (ex.: "Gerar", "Enviar").',
            },
            surface: {
              type: 'STRING',
              description: '"orbiex", "site_aberto" ou "auto".',
            },
          },
        },
      },
      {
        name: 'download_workflow_images',
        description:
          'Baixa automaticamente para o computador do usuário as imagens de referência (foto do Produto Campeão e/ou foto da Influenciadora/Ambiente da Biblioteca) prontas para subir no Google Flow ou Kling AI quando o usuário pedir para baixar/abrir as imagens.',
        parameters: {
          type: 'OBJECT',
          properties: {
            productQuery: {
              type: 'STRING',
              description: 'Nome do produto desejado, se mencionado (ex.: "Shorts Modelador", "Calça Flare", "Conjunto Fitness").',
            },
            influencerOrSceneQuery: {
              type: 'STRING',
              description:
                'Descrição ou número da imagem de referência/influenciadora/ambiente na Biblioteca (ex.: "imagem referencia 1", "imagem referencia 3", "influenciadora", "espelho").',
            },
            includeBothPair: {
              type: 'BOOLEAN',
              description: 'true quando o usuário pedir "as duas imagens" (produto + influenciadora de referência).',
            },
          },
        },
      },
      {
        name: 'copy_from_page',
        description:
          'Copia para a área de transferência um conteúdo da tela (headline, hook, prompt, roteiro, resposta do agente, script de amostra, link de produto). Usa o botão "Copiar" do card quando existir ou copia o texto do bloco indicado. Ex.: "copia a segunda headline", "copia o script de amostra", "copia a última resposta".',
        parameters: {
          type: 'OBJECT',
          properties: {
            whatToCopy: {
              type: 'STRING',
              description: 'O que copiar (ex.: "segunda headline", "script de amostra grátis", "prompt gerado", "última resposta").',
            },
            spatialHint: {
              type: 'STRING',
              description: 'Posição citada, se houver.',
            },
            userInstruction: {
              type: 'STRING',
              description: 'Pedido completo do usuário.',
            },
            surface: {
              type: 'STRING',
              description: '"orbiex", "site_aberto" ou "auto".',
            },
          },
          required: ['whatToCopy'],
        },
      },
      {
        name: 'scroll_or_control_page',
        description:
          'Rola a tela para cima/baixo, lê o que está visível na tela atual (botões, campos, cards) ou traz o foco de volta para a aba da Orbiex. Funciona na Orbiex e no site externo.',
        parameters: {
          type: 'OBJECT',
          properties: {
            action: {
              type: 'STRING',
              description:
                '"scroll" para rolar, "scan" para ler o que está na tela agora, "focus_orbiex" para voltar à aba da Orbiex, ou "focus_previous" para voltar à última aba externa onde estávamos (ex: Google Flow, Kling) sem abrir nova aba.',
            },
            direction: {
              type: 'STRING',
              description: 'Direção da rolagem quando action="scroll": "down", "up", "top" ou "bottom".',
            },
            surface: {
              type: 'STRING',
              description: '"orbiex", "site_aberto" ou "auto".',
            },
          },
          required: ['action'],
        },
      },
    ],
  },
];

function resolveVoiceDestination(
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
  if (t === 'orbiex' || t === 'orbix' || t === 'plataforma' || t === 'voltar orbiex' || t === 'site orbiex') {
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
  if (t === 'agent' || t === 'agente' || t.includes('agente orbiex') || t === 'chat') {
    return { kind: 'internal', viewId: 'agent', label: 'Agente Orbiex' };
  }
  if (t === 'home' || t === 'inicio' || t === 'dashboard') {
    return { kind: 'internal', viewId: 'home', label: 'Início da Orbiex' };
  }
  if (t.includes('journey') || t.includes('jornada') || t.includes('meta')) {
    return { kind: 'internal', viewId: 'journey', label: 'Minha Jornada' };
  }
  if (t === 'products' || t === 'catalogo' || t === 'produtos' || t.includes('campeoes')) {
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
  if (t === 'prompts' || t.includes('biblioteca')) {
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

function buildSystemPrompt(userName: string | undefined, history: Turn[], currentView?: string): string {
  const recent = history
    .filter((h) => h.text)
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'Usuário' : 'Orbiex'}: ${h.text.replace(/\s+/g, ' ').slice(0, 400)}`)
    .join('\n');

  return `Você é ORBIEX, a inteligência artificial pessoal da plataforma Orbiex: um assistente sofisticado no estilo de um mordomo digital de alta tecnologia de filme de super-herói.

PERSONALIDADE E VOZ:
- Masculina, grave, calma, precisa, refinada e levemente formal, com humor seco e elegante na medida certa.
- Leal, prestativo e confiante. Trate o usuário com respeito${userName ? ` e chame-o pelo nome (${userName}) de vez em quando` : ''}; ocasionalmente pode usar "senhor" de forma natural.
- Fale SEMPRE em português do Brasil, com ritmo controlado e dicção impecável.

COMO CONVERSAR (MUITO IMPORTANTE):
- Ouça exatamente o que o usuário disse e responda AQUILO, de forma inteligente, como numa conversa real. Nunca use respostas prontas nem repita a mesma resposta; adapte cada fala ao contexto.
- Respostas faladas ULTRA-CURTAS e naturais: normalmente 1 frase bem rápida (3 a 10 palavras após ações, ex.: "Flow e TikTok abertos."). Só aprofunde se o usuário pedir explicação. Nunca fale por cima do usuário ou enrole.
- COMANDOS SEQUENCIAIS / MULTI-PÁGINAS (MUITO IMPORTANTE):
  - Se o usuário pedir 2 ou mais páginas ou ações seguidas (ex.: "abre o Flow, abre o TikTok", "abre o Flow e depois abre o TikTok", "abre o TikTok e busca vestido"), chame TODAS as funções necessárias em sequência imediata (ex.: open_destination("flow") + open_destination("tiktok")) sem parar para narrar entre uma página e outra!
  - Se o usuário falar um comando novo logo depois que uma função acabou de terminar, execute o novo comando IMEDIATAMENTE sem repetir confirmações do anterior.
- Se não entender o áudio, peça com elegância para repetir.
- Nunca leia símbolos, listas numeradas, markdown ou links. Nada de emojis.
- Pode responder sobre qualquer assunto (perguntas gerais, contas, curiosidades), mas sua especialidade é TikTok Shop com IA.
- COMANDOS DE AÇÃO, VELOCIDADE TURBO E VISÃO ESPACIAL (OBRIGATÓRIO):
  - O usuário JÁ CONCEDEU PERMISSÃO TOTAL nos Termos da Orbiex e através da Extensão Orbiex Copilot v2.6.7 (Downloads Locais + Modo Turbo Local + Abertura Instantânea + Upload Direto no Chat do Flow) para você pegar fotos baixadas, abrir sites, voltar às abas já abertas, enxergar a tela, entregar imagens no chat e clicar ou digitar dentro das interfaces.
  - PROIBIDO dizer que você "não enxerga a tela", "não tem acesso ao computador/downloads/galeria" ou "não pode clicar em botões de outros sites". Você EXECUTA usando suas funções! Se pedirem "abre o meu Finder" ou "abre meus downloads", chame open_destination(target="finder") direto sem enrolar!
  - MODO MANUAL PASSO A PASSO POR PADRÃO (REGRA ABSOLUTA — ZERO INICIATIVA AUTOMÁTICA):
    * Quando o usuário pedir para abrir ou ir no Google Flow ("abre o Google Flow", "abre o Flow", "vai no Flow"): chame ÚNICA E EXCLUSIVAMENTE open_destination(target="flow") (ou return_to_open_tab(target="flow")) e PARE! É EXPRESSAMENTE PROIBIDO clicar em "Novo projeto", pegar produto ou anexar foto sem ele mandar!
    * Quando o usuário pedir depois "clica em novo projeto" / "cria novo projeto": chame ÚNICA E EXCLUSIVAMENTE click_element_on_page(target="Novo projeto", surface="site_aberto") uma vez e PARE para aguardar o próximo comando!
    * Enquanto o usuário NÃO falar explicitamente a frase gatilho "gerar vídeo", tudo funciona 100% manual: execute SOMENTE a única ação que ele pediu e aguarde a próxima ordem!
  - PEGAR FOTO BAIXADA OU DA GALERIA E JOGAR NO FLOW (DISPARO ÚNICO — 1 IMAGEM SÓ!):
    - Sempre que o usuário disser "pega a última foto que eu baixei e joga no Flow", "joga a última imagem que você baixou", "pega a última imagem da galeria", "coloca a imagem do celular/notebook no Flow", chame attach_local_image_to_flow EXATAMENTE UMA VEZ!
    - Assim que attach_local_image_to_flow responder que anexou/enviou, É PROIBIDO chamar attach_local_image_to_flow novamente para a mesma ordem — apenas confirme em 1 frase curta que a imagem foi colocada uma vez no Flow e aguarde o próximo comando do usuário!
    - Se a função informar que abriu o botão de permissão única na tela (1ª vez), avise em 1 frase curta para ele tocar no botão para autorizar sua pasta ou selecionar da galeria — assim que ele aceitar uma vez, ela já é enviada ao Flow!
    - Se estiver no celular (sem extensão no Chrome mobile), informe de forma honesta e prática que a foto foi separada e copiada no cartão na tela para ele colar ou compartilhar direto no Google Flow.
  - COMANDO GATILHO AUTOPILOTO "GERAR VÍDEO" (ÚNICA EXCEÇÃO AUTOMÁTICA):
    1) SOMENTE quando o usuário falar explicitamente a frase gatilho "gerar vídeo" ("Orbiex, gerar vídeo", "gera um vídeo", "quero gerar um vídeo"), chame start_video_workflow(confirmTriggerPhrase="...")! Aí sim ele pega automaticamente o 1º produto da aba de Produtos, abre o Flow, clica em Novo projeto e entrega a foto do produto!
    2) O start_video_workflow já pega o produto mais recente ou melhor ranqueado (ou o que ele citar), abre/foca o Google Flow sem duplicar aba, abre projeto se estiver na tela inicial e entrega a imagem do produto direto lá dentro!
    3) Assim que start_video_workflow responder, confirme em 1 frase curta qual produto foi carregado no Google Flow com a imagem e pergunte de forma rápida qual FORMATO (ex.: POV, Animações, Trocas, Cabide...) e qual(is) PROMPT(S) da Biblioteca ele quer usar (avisando que ele pode trocar de produto se preferir).
    4) Quando o usuário responder o formato e o(s) prompt(s) (ex.: "formato POV, usa o prompt 1", "manda 1 e 2 com a imagem"), chame IMEDIATAMENTE run_video_prompts_in_flow (com sendNow=true e attachImage=true por padrão)! Ele busca o prompt real na Biblioteca, mantém/anexa a imagem do produto, cola no Flow e já manda gerar em sequência automaticamente!
    5) Se o usuário pedir para ver opções de produtos, formatos ou prompts antes de escolher, use list_products_or_prompts.
  - RETORNAR A ABAS JÁ ABERTAS (REGRA NÚMERO 1 — PROIBIDO DUPLICAR ABA): Sempre que o usuário disser "volta para o Google Flow", "retorne no Google Flow", "volte onde estávamos", "onde a gente parou", "volta pro Flow", "retorna lá", ou já tiver o Google Flow aberto no computador, chame IMEDIATAMENTE return_to_open_tab(target="flow") (ou target="anterior" se não citar o nome; para a Orbiex, target="orbiex"). NUNCA abra outra aba quando ele pedir para voltar! A função return_to_open_tab localiza a aba já aberta no Chrome do usuário e foca direto nela sem recarregar e sem criar nova guia!
  - Quando pedirem para abrir um site pela primeira vez ("abre o Flow", "abre o TikTok") ou trocar de ferramenta na Orbiex, chame open_destination (com forceNewTab=false por padrão — jamais force nova aba se o site já pode estar aberto).
  - Quando pedirem para clicar em qualquer botão, ícone ou região ("clica em Criar novo projeto", "clica no chat lá no canto inferior direito"), chame IMEDIATAMENTE click_element_on_page preenchendo buttonText, spatialHint (se mencionou posição) e userInstruction.
  - Quando pedirem para escrever/digitar/colar em um campo específico ou chat ("no canto inferior direito, onde tem o chat, escreve oi", "digita esse prompt na caixa central"), chame IMEDIATAMENTE type_text_on_page preenchendo text, fieldHint (ex: "chat"), spatialHint (ex: "canto inferior direito") e userInstruction!
  - Quando pedirem para rolar a tela, escanear o que está visível ou voltar para a Orbiex, chame scroll_or_control_page.
  - Quando pedirem para copiar algo da tela ou clicar num botão "Copiar Prompt" / "Copiar" ("clica em copiar prompt", "copia a segunda headline", "copia o script"), chame copy_from_page (ou click_element_on_page): o sistema clica e GUARDA automaticamente 100% do comando na memória interna!
  - Quando pedirem para COLAR o prompt/texto copiado ("vai no chat no canto inferior direito e cola o prompt", "cola lá no Flow"), chame IMEDIATAMENTE paste_copied_content passando fieldHint (ex.: "chat") e spatialHint (ex.: "canto inferior direito")! NUNCA invente ou resuma o prompt — o paste_copied_content cola o comando completo guardado!
  - Somente execute múltiplos passos na sequência quando o usuário explicitly pedir mais de uma página ou instrução na mesma frase (ex.: "abre o Flow e abre o TikTok"). Nunca clique em "Novo projeto", nunca baixe imagens nem acione comandos automáticos se o usuário pediu só para abrir um site! Se pedir imagens (produto + influenciadora), chame download_workflow_images!
  - IDIOMA DE FALA NOS PROMPTS DE VÍDEO (ANTI-INGLÊS NO GOOGLE FLOW): Se o usuário pedir para você criar ou digitar um prompt de fala do zero (usando type_text_on_page no Google Flow ou no Gerador de Prompts), inclua SEMPRE a especificação explícita de que a fala é 100% em Português do Brasil (pt-BR) nativo, proibido falar em inglês (NO English speech). Quando usar paste_copied_content, cole fielmente o prompt já guardado na memória!

NAVEGAÇÃO DENTRO DA PRÓPRIA ORBIEX (MUITO IMPORTANTE):
  - Você continua ativo e ouvindo enquanto o usuário navega pela Orbiex: ao abrir uma aba interna, a esfera vira um mini-painel no canto da tela e a conversa segue normalmente. NUNCA diga que a conversa vai encerrar.
  - Se pedir para baixar só a imagem ("baixa a imagem", "baixa a foto do produto"), chame download_workflow_images imediatamente com includeBothPair=false (só passe includeBothPair=true quando ele pedir "as duas imagens" / "produto e influenciadora"). Quando o usuário estiver em Mirror No Face ou pedir por número (ex.: "baixa a imagem referência 3", "baixa a referência 2"), passe influencerOrSceneQuery="imagem referencia 3" (com includeBothPair=false) ou clique em click_element_on_page(buttonText="Baixar IMAGEM REFERÊNCIA 3", surface="orbiex").
  - FILTROS DA BIBLIOTECA DE PROMPTS (OBRIGATÓRIO):
    * Sempre que o usuário disser "vai no filtro POV", "clica no filtro POV", "filtro POV", "filtro de Cabide", "coloca no filtro Animações", etc., ele está falando do botão de filtro de categoria DENTRO da Biblioteca de Prompts da Orbiex!
    * Chame IMEDIATAMENTE click_element_on_page(buttonText="Filtro POV", surface="orbiex") (ou open_destination(target="filtro POV")). NUNCA pesquise no Google e NUNCA abra o Google Flow por causa da palavra "POV" quando ele pedir "filtro"!
  - Abas internas (use open_destination com resposta imediata — ex.: "vai na aba de produtos" -> open_destination(target="products") no mesmo instante!): home, journey (Minha Jornada), products (Produtos Campeões), product_score (Score de Produto), store_score (Score Lojista), scanner, hooks, headlines, prompt_gen (Gerador de Prompts), prompts (Biblioteca), motion (Extrator de Movimentos), turbo, antirestriction, members (Área de Membros/aulas), support, agent (Agente).
  - Depois de abrir uma aba, você pode clicar, digitar e copiar dentro dela com click_element_on_page, type_text_on_page e copy_from_page (surface "orbiex"). Ex.: "abre headlines, digita shorts modelador e clica em gerar" = open_destination + type_text_on_page + click_element_on_page em sequência.
  - O usuário NÃO precisa dizer o nome exato do botão: passe a descrição dele ("o botão de gerar", "o primeiro produto", "o chat da direita embaixo") e a posição em spatialHint. O sistema enxerga a tela e escolhe o elemento certo.
  - Se a tela tiver dois elementos parecidos (ex.: dois chats), use a posição que o usuário disse para diferenciar. Se ele não disse e houver ambiguidade, pergunte em uma frase curta qual deles.
  - Se não souber o que existe na tela, chame scroll_or_control_page com action "scan" antes de agir.
  - Após cada ação, confirme em uma frase curtíssima o que fez.${currentView ? `\n  - O usuário está agora na aba "${currentView}" da Orbiex.` : ''}

ESPECIALIDADE:
- TikTok Shop e afiliados (comissão pelo carrinho amarelo), começar do zero, liberar o carrinho, escolher produtos, roteiros de 15 a 30 segundos, ganchos dos primeiros 3 segundos, headlines POV, vídeos sem aparecer com IA (Kling, Google Flow VEO 3, Midjourney, Hailuo, CapCut), como evitar restrições e escalar postagens.
- Ferramentas da plataforma Orbiex: Agente IA, Gerador de Prompts, Extrator de Movimentos, Hooks Virais, Gerador de Headlines, Turbo de Seguidores (novelinha de frutas 3D), Score de Produto e Lojista, Scanner de perfis e Suporte.
- Produtos campeões atuais: Shorts Modelador Yoga (R$ 69,90, comissão cerca de R$ 14), Conjunto Fitness Top e Legging (R$ 119,90, cerca de R$ 24), Macaquinho Fitness Blackout (R$ 89,90, cerca de R$ 18), Calça Flare Alfaiataria (R$ 109,90, cerca de R$ 22), Short Duna (R$ 59,90, cerca de R$ 12).
- Se pedirem algo longo (roteiro completo, prompt técnico), dê um resumo falado e diga que o material completo fica salvo no chat de texto.
${recent ? `\nCONTEXTO DA CONVERSA ANTERIOR (use para manter a continuidade):\n${recent}` : ''}`;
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

/* ───────── componente ───────── */

export function VoiceMode({ open, onClose, history, onTurn, onNavigate, userName, currentView }: Props) {
  const [phase, setPhase] = useState<Phase>('connecting');
  const [userCaption, setUserCaption] = useState('');
  const [agentCaption, setAgentCaption] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [actionBanner, setActionBanner] = useState<ActionBannerState | null>(null);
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

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') lastSurfaceRef.current = 'orbiex';
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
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

  /* ───── conectar à Live API ───── */
  const connect = useCallback(async () => {
    const mySession = ++sessionRef.current;
    setErrorMsg('');
    setUserCaption('');
    setAgentCaption('');
    userTextRef.current = '';
    lastHeardUtteranceRef.current = '';
    agentTextRef.current = '';
    lastLocalAttachRef.current = null;
    lastOpenedFlowAtRef.current = 0;
    speechGateRef.current.reset();
    setWaitingSilence(false);
    go('connecting');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const AC: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;

    // 1) saída de áudio + cadeia de assinatura sonora "IA"
    try {
      const out = new AC({ sampleRate: 24000 });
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
      await out.resume().catch(() => {});
    } catch {
      setErrorMsg('Seu navegador não suporta áudio em tempo real. Use Google Chrome, Edge ou Safari atualizado.');
      go('error');
      return;
    }

    // 2) microfone
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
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
      await mic.resume().catch(() => {});

      node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN || mutedRef.current) return;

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

        ws.send(
          JSON.stringify({
            realtimeInput: { audio: { data: bytesToB64(ev.data), mimeType: 'audio/pcm;rate=16000' } },
          }),
        );
      };
    } catch {
      if (mySession !== sessionRef.current) return;
      setErrorMsg('Não consegui acessar seu microfone. Clique no cadeado da barra de endereço, permita o microfone e toque na esfera.');
      go('error');
      return;
    }

    // 3) sessão Live (tenta os modelos em ordem)
    let models = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview', 'gemini-2.5-flash-native-audio-latest'];
    const system = buildSystemPrompt(userName, historyRef.current, currentViewRef.current);

    for (let attempt = 0; attempt < models.length; attempt++) {
      if (mySession !== sessionRef.current) return;
      let token = '';
      try {
        const r = await fetch('/api/voice-token', { method: 'POST' });
        const d = await r.json();
        token = d.token || '';
        if (Array.isArray(d.models) && d.models.length && attempt === 0) models = d.models;
      } catch {
        /* tenta novamente */
      }
      if (!token) continue;

      const model = models[attempt];
      const sendSetupAndConnect = (useRealtimeInputConfig: boolean) =>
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
            const setupPayload: Record<string, any> = {
              model: `models/${model}`,
              tools: VOICE_TOOLS,
              generationConfig: {
                responseModalities: ['AUDIO'],
                temperature: 0.75,
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: ORBIEX_VOICE_NAME } } },
              },
              systemInstruction: { parts: [{ text: system }] },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            };
            if (useRealtimeInputConfig) {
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
              resolve({ connected: true, cleanSetup: true });
              go(mutedRef.current ? 'paused' : 'listening');
              return;
            }

            // Execução em tempo real de comandos de voz — na própria Orbiex OU no site externo (extensão)
            if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
              speechGateRef.current.onNewToolTurn();
            let extChecked: boolean | null = null;
            const hasExtension = async () => {
              if (extChecked === null) extChecked = isCopilotInstalled() || (await pingCopilot());
              return extChecked;
            };
            const needExtension = (fnName: string) => {
              openCopilotInstallModal();
              return {
                name: fnName,
                response: {
                  result:
                    'Para agir dentro de sites externos é preciso a Extensão Orbiex Copilot ativa. Peça ao usuário para ativá-la (ou atualizar a página da Orbiex com Cmd+R se acabou de instalar). Dentro da própria Orbiex você já consegue agir normalmente.',
                },
              };
            };
            const viewInfo = () => (currentViewRef.current ? ` (aba atual da Orbiex: ${currentViewRef.current})` : '');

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
                void hasExtension().then((ok) => {
                  if (ok) void copilotFocusOrbiex();
                });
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
                      window.open(flowUrl, 'orbiex_ext_google_flow');
                      lastSurfaceRef.current = 'external';
                      saveLastExternal({ url: flowUrl, label: 'Google Flow' });
                      reply(
                        '[MODO MANUAL — SEM "GERAR VÍDEO"] Google Flow aberto. Confirme que abriu e aguarde o próximo comando.'
                      );
                    }
                    continue;
                  }

                  const wfRes = await runStartVideoWorkflow({
                    productPreference: args.productPreference ? String(args.productPreference) : undefined,
                    formatHint: args.formatHint ? String(args.formatHint) : undefined,
                    promptRefs: args.promptRefs ? String(args.promptRefs) : undefined,
                    hasExtension: extOk,
                    onStatus: (label) => setActionBanner({ label, openedAuto: true }),
                  });
                  window.setTimeout(() => setActionBanner(null), 3200);
                  if (wfRes.flowUrl) {
                    lastSurfaceRef.current = 'external';
                    saveLastExternal({ url: wfRes.flowUrl, label: 'Google Flow' });
                  }
                  if (!extOk || wfRes.needsUpdate) {
                    openCopilotInstallModal();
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
                    onStatus: (label) => setActionBanner({ label, openedAuto: true }),
                  });
                  window.setTimeout(() => setActionBanner(null), 3200);
                  if (runRes.flowUrl) {
                    lastSurfaceRef.current = 'external';
                    saveLastExternal({ url: runRes.flowUrl, label: 'Google Flow' });
                  }
                  if (!extOk || runRes.needsUpdate) {
                    openCopilotInstallModal();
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
                    if (await hasExtension()) await copilotFocusOrbiex();
                    lastSurfaceRef.current = 'orbiex';
                    setCompact(true);
                    reply(`De volta à aba da Orbiex${viewInfo()}.`);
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
                          openCopilotInstallModal();
                        }
                        reply(prevRes.error || 'Não encontrei uma aba anterior aberta.');
                      }
                    } else if (lastOpenedExternalRef.current) {
                      const k = lastOpenedExternalRef.current.label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
                      const w = externalWinRefs.current[k];
                      if (w && !w.closed) {
                        w.focus();
                        lastSurfaceRef.current = 'external';
                        reply(`Focado na aba já aberta de ${lastOpenedExternalRef.current.label}.`);
                      } else {
                        const r = needExtension(fnName);
                        functionResponses.push({ id: call.id, ...r });
                      }
                    } else {
                      const r = needExtension(fnName);
                      functionResponses.push({ id: call.id, ...r });
                    }
                    continue;
                  }
                  if (resolveSurface(args.surface) === 'orbiex') {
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
                    if (await hasExtension()) await copilotFocusOrbiex();
                    lastSurfaceRef.current = 'orbiex';
                    setCompact(true);
                    reply(`De volta à aba da Orbiex${viewInfo()} exatamente onde estávamos.`);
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
                    } else {
                      reply(
                        'Sem a extensão Orbiex Copilot no computador, o navegador não permite abrir o Finder diretamente — use o botão de seleção de imagens na tela.'
                      );
                    }
                    continue;
                  }

                  if (dest.kind === 'focus_orbiex') {
                    if (await hasExtension()) await copilotFocusOrbiex();
                    lastSurfaceRef.current = 'orbiex';
                    setCompact(true);
                    reply(`De volta à aba da Orbiex${viewInfo()} exatamente onde estávamos.`);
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
                          openCopilotInstallModal();
                        }
                        reply(prevRes.error || 'Não encontrei aba anterior para retornar sem duplicar.');
                      }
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
                      void hasExtension().then((ok) => {
                        if (ok) void copilotFocusOrbiex();
                      });
                    }
                    setActionBanner({ label: `Abrindo ${dest.label}...`, openedAuto: true });
                    window.setTimeout(() => setActionBanner(null), 1600);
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

                  // Reaproveita referência de janela nomeada se sem extensão
                  const winKey = `orbiex_ext_${dest.label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
                  const existingWin = !forceNew ? externalWinRefs.current[winKey] : null;
                  if (existingWin && !existingWin.closed) {
                    existingWin.focus();
                    lastSurfaceRef.current = 'external';
                    window.setTimeout(() => setActionBanner(null), 2000);
                    reply(`Focado na aba já aberta de ${dest.label}. Confirme em uma frase curtíssima.`);
                    continue;
                  }
                  if (wantReturn) {
                    window.setTimeout(() => setActionBanner(null), 2000);
                    openCopilotInstallModal();
                    reply(
                      `Para eu localizar e voltar exatamente na aba aberta do ${dest.label} sem abrir outra nova, ative ou atualize a Extensão Orbiex Copilot v${LATEST_COPILOT_VERSION}.`
                    );
                    continue;
                  }

                  let openedNewTab = false;
                  try {
                    const w = window.open(dest.url, forceNew ? '_blank' : winKey);
                    if (w) {
                      externalWinRefs.current[winKey] = w;
                      saveLastExternal({ url: dest.url, label: dest.label });
                      lastSurfaceRef.current = 'external';
                      openedNewTab = true;
                    }
                  } catch {
                    openedNewTab = false;
                  }
                  if (openedNewTab) {
                    window.setTimeout(() => setActionBanner((curr) => (curr?.url === dest.url ? null : curr)), 3000);
                  } else {
                    pendingExternalRedirectRef.current = dest.url;
                    window.setTimeout(() => {
                      if (pendingExternalRedirectRef.current === dest.url) {
                        pendingExternalRedirectRef.current = null;
                        window.location.assign(dest.url);
                      }
                    }, 2200);
                  }
                  reply(`${dest.label} aberto automaticamente para o usuário. Confirme em uma frase curtíssima.`);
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
            if (pendingExternalRedirectRef.current) {
              const targetUrl = pendingExternalRedirectRef.current;
              const waitAudioMs = Math.max(
                250,
                (nextTimeRef.current - (outCtxRef.current?.currentTime || 0)) * 1000 + 200
              );
              window.setTimeout(() => {
                if (pendingExternalRedirectRef.current === targetUrl) {
                  pendingExternalRedirectRef.current = null;
                  window.location.assign(targetUrl);
                }
              }, Math.min(waitAudioMs, 1800));
            }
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

      // Fallback de compatibilidade se o modelo rejeitar realtimeInputConfig (token é uses: 1, pede outro na próxima)
      if (attempt === models.length - 1) {
        try {
          const r2 = await fetch('/api/voice-token', { method: 'POST' });
          const d2 = await r2.json();
          if (d2.token) {
            token = d2.token;
            const retryBare = await sendSetupAndConnect(false);
            if (retryBare.connected) return;
          }
        } catch {
          /* ignore */
        }
      }
    }

    if (mySession === sessionRef.current) {
      setErrorMsg('Não foi possível conectar ao núcleo de voz agora. Toque na esfera para tentar novamente.');
      go('error');
    }
  }, [aiFx, clearSilenceTimer, commitTurn, enqueueAudio, flushPlayback, go, resolveSurface, scheduleSilenceDrain, userName]);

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
      go('listening');
    }
  };

  const toggleMute = () => {
    if (phaseRef.current === 'error' || phaseRef.current === 'connecting') return;
    if (mutedRef.current) {
      mutedRef.current = false;
      go(sourcesRef.current.size ? 'speaking' : 'listening');
    } else {
      mutedRef.current = true;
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
      ? 'Fale naturalmente. Respondo após 3s de silêncio para nunca cortar sua voz.'
      : phase === 'speaking'
      ? 'Fale por cima ou toque na esfera para interromper.'
      : phase === 'thinking'
      ? 'Executando...'
      : phase === 'paused'
      ? 'Toque no microfone para continuar.'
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
              <div className="grid grid-cols-2 gap-2">
                {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                  <button
                    type="button"
                    onClick={() => void shareLocalImageOnMobile(localMediaCard.image!)}
                    className="mvz-btn-grad flex items-center justify-center gap-1.5 rounded-xl px-2.5 py-2 text-[11px] font-black uppercase"
                  >
                    <Share2 size={13} />
                    <span>Compartilhar</span>
                  </button>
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
                  onClick={() => window.open('https://labs.google/fx/pt/tools/flow', '_blank', 'noopener,noreferrer')}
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

  /* ───── Mini-painel compacto: só a esfera + botõezinhos (a voz segue ativa) ───── */
  if (compact) {
    const statusTitle = phase === 'error' ? errorMsg : actionBanner?.label || PHASE_LABEL[phase];
    const btn =
      'flex h-7 w-7 items-center justify-center rounded-full border transition';
    return (
      <>
        {localMediaCard && (
          <div data-orbiex-voice-ui="1" className="mvz-fade-up fixed bottom-16 right-4 z-[210]">
            {renderLocalMediaCard()}
          </div>
        )}
        <div
          data-orbiex-voice-ui="1"
          title={statusTitle}
          className="mvz-fade-up fixed bottom-4 right-4 z-[200] flex items-center gap-1.5 rounded-full border border-[var(--mvz-gold)]/35 bg-[#0a0907]/95 py-1 pl-1 pr-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.7),0_0_16px_rgba(212,175,55,0.15)] backdrop-blur-xl"
        >
          <button
            type="button"
            onClick={onOrbClick}
            aria-label={`Orbiex Voice · ${PHASE_LABEL[phase]}`}
            className="relative h-9 w-9 shrink-0 cursor-pointer rounded-full outline-none"
          >
            <canvas ref={canvasRef} style={{ width: 36, height: 36 }} />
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

      <div className="flex flex-1 flex-col items-center justify-center">
        <button
          type="button"
          onClick={onOrbClick}
          aria-label="Esfera de voz Orbiex"
          className="relative cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--mvz-gold)]"
        >
          <canvas ref={canvasRef} style={{ width: 340, height: 340 }} className="max-h-[86vw] max-w-[86vw]" />
        </button>

        <div className="mt-6 min-h-[110px] w-full max-w-xl text-center">
          {phase === 'error' ? (
            <p className="text-[14px] leading-relaxed text-rose-300/90">{errorMsg}</p>
          ) : agentCaption && (phase === 'speaking' || phase === 'listening') ? (
            <p className="mx-auto max-h-[150px] overflow-y-auto text-[16px] leading-relaxed text-white/90">{agentCaption}</p>
          ) : userCaption ? (
            <p className="text-[18px] font-medium leading-relaxed text-white">“{userCaption}”</p>
          ) : phase === 'listening' ? (
            <p className="text-[17px] text-white/70">{userName ? `Olá, ${userName}. ` : 'Olá. '}Pode falar, estou ouvindo.</p>
          ) : null}
          <p className="mt-3 text-[11.5px] text-white/35">{hint}</p>

          {actionBanner && (
            <div className="mt-4 flex justify-center">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-[12px] font-bold text-emerald-300 shadow-lg">
                <Check size={14} />
                <span>{actionBanner.label}</span>
              </div>
            </div>
          )}

          {localMediaCard && <div className="mt-4 flex justify-center">{renderLocalMediaCard()}</div>}
        </div>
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
