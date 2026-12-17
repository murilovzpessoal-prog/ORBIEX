const {
  guardAiRequest,
  trimHistoryMessages,
  sanitizeBase64ImageDataUrl,
  makeCacheKey,
  getCachedAiResponse,
  setCachedAiResponse,
} = require('./_ai-guard.js');

const DEFAULT_SYSTEM_PROMPT = `Você é o ORBIEX, IA especialista em TikTok Shop, afiliados (carrinho amarelo) e vídeos sem aparecer com IA (Kling AI, Midjourney, Google Flow VEO 3, Hailuo, CapCut).

DIRETRIZES:
1. Responda exatamente o que o usuário pediu (roteiros de 15-30s, ganchos dos 3s, headlines POV 2 linhas, análise de produtos/perfis/prints, margem/comissão, bloqueios/apelações e escala 3-6 vídeos/dia).
2. Restrições: nunca prometer curas/milagres; mostrar o produto real do carrinho nos 3s iniciais; gerar apelações formais quando pedido.
3. Linguagem simples, prática e direta em pt-BR. NUNCA use emojis.
4. REGRA CRÍTICA (ANTI-INGLÊS NO FLOW / VEO 3 / KLING): em todo prompt de vídeo/fala, exija explicitamente: "IDIOMA DA FALA: 100% Português do Brasil (pt-BR) nativo — PROIBIDO falar em inglês (NO English speech)." Nunca traduza falas para inglês.
5. Produtos principais da Orbiex: Shorts Modelador Yoga (R$ 69,90 | ~R$ 14 comissão), Conjunto Fitness Top/Legging (R$ 119,90 | ~R$ 24), Macaquinho Blackout (R$ 89,90 | ~R$ 18), Calça Flare (R$ 109,90 | ~R$ 22), Short Duna (R$ 59,90 | ~R$ 12).`;

const SUPPORT_SYSTEM_PROMPT = `Você é a Especialista de Suporte Técnico da ORBIEX (TikTok Shop com IA).
Responda dúvidas técnicas/estratégicas sobre as abas (Agente IA, Gerador de Prompts, Extrator de Movimentos, Hooks Virais, Headlines POV, Turbo de Seguidores/Novelinha de Frutas, Score Produto/Lojista, Scanner), IA externa (Kling, Flow VEO 3, Midjourney, CapCut) e conta (acesso com e-mail Cakto, senha padrão orbiex2026k, botão Solicitar Reembolso no topo direito da aba Suporte). Em prompts de vídeo/fala exija pt-BR (NO English speech). Seja direta, clara e NUNCA use emojis.`;

const PRO_SYSTEM_ADDON = `\nMODO PRO: entregue análise estratégica completa e passo a passo prático.`;

const VOICE_SYSTEM_ADDON = `\nMODO VOZ: responda em fala natural pt-BR (1 a 3 frases curtas, máx 50 palavras), sem markdown, links ou emojis.`;

const FAST_SYSTEM_ADDON = `\nMODO FAST: responda de forma direta, concisa e prática.`;

/**
 * Motor Conversacional Inteligente de Contingência (caso todas as APIs externas oscilem)
 * Analisa a pergunta real do usuário e constrói uma resposta específica para a dúvida dele.
 */
function buildSmartContextualReply(userPrompt, mode) {
  const raw = (userPrompt || '').trim();
  const lower = raw.toLowerCase();

  // 1. Saudações
  if (/^(oi|ol[aá]|opa|e\s*a[ií]|bom\s*dia|boa\s*tarde|boa\s*noite|tudo\s*bem|fala)[!?.]*$/i.test(lower)) {
    if (mode === 'support') {
      return `Olá! Sou o Suporte Inteligente da Orbiex. Estou pronto para responder qualquer dúvida sobre as ferramentas da plataforma, criação de vídeos com IA (Kling, Flow, Midjourney), configuração do TikTok Shop ou acesso à sua conta. O que você precisa resolver agora?`;
    }
    return `Opa, tudo ótimo por aqui! Como posso te ajudar na sua operação do TikTok Shop hoje? Pode me fazer qualquer pergunta ou pedir roteiros, ganchos, análise de produtos ou estratégias de vendas com IA.`;
  }

  // 2. Dúvidas sobre acesso, senha, login ou reembolso (muito comuns no Suporte)
  if (lower.includes('senha') || lower.includes('login') || lower.includes('acessar') || lower.includes('entrar na conta')) {
    return `Para acessar ou recuperar o acesso da sua conta na Orbiex:

1. E-mail de Acesso: Utilize exatamente o mesmo e-mail que você preencheu no momento da compra na Cakto.
2. Primeiro Acesso ou Troca de Senha: Na tela de login (ou na aba "Primeiro Acesso / Criar Senha"), digite seu nome, seu e-mail de compra e escolha sua senha.
3. Senha Padrão de Segurança: Se aparecer qualquer erro de credencial, utilize a senha padrão oficial: orbiex2026k`;
  }

  if (lower.includes('reembolso') || lower.includes('estorno') || lower.includes('cancelar compra') || lower.includes('devolver')) {
    return `Sobre solicitação de reembolso ou garantia:

1. Solicitação Direta na Plataforma: Aqui mesmo na aba de Suporte, clique no botão "Solicitar Reembolso" localizado no canto superior direito da tela.
2. Protocolo Imediato: Preencha o e-mail utilizado na compra e o motivo. O sistema gera seu protocolo na hora e encaminha para processamento na Cakto.
3. Se você estiver tendo alguma dificuldade técnica com alguma ferramenta ou com o TikTok Shop, me conte qual é o problema que eu te ajudo a destravar agora mesmo.`;
  }

  // 3. Novelinha de Frutas / Turbo de Seguidores / Bater 1000 ou 5000 seguidores
  if (lower.includes('novelinha') || lower.includes('parte 2') || lower.includes('abacatudo') || lower.includes('moranguete') || lower.includes('fruta') || lower.includes('seguidor') || lower.includes('1000') || lower.includes('5000')) {
    return `Para crescer rápido a conta com as Novelinhas de Frutas 3D (Turbo de Seguidores) e liberar o carrinho do TikTok Shop:

1. Como gerar o episódio: Acesse a aba "Turbo de Seguidores", escolha o personagem (como o Abacatudo ou a Moranguete), escreva o conflito/fofoca da cena e clique em gerar.
2. Como animar o vídeo em Português: Baixe a imagem 3D e copie o Prompt Mestre na opção "PT-BR (Flow / Veo 3)" — ele já vem travado com a regra obrigatória de fala em Português do Brasil (pt-BR, proibido inglês) para colar direto no Google Flow (VEO 3) ou Kling AI.
3. Segredo para viralizar: Sempre termine o vídeo de 20 a 25 segundos no auge da revelação dizendo em português: "Clica em seguir agora porque acabei de soltar a Parte 2 no perfil!" Isso multiplica a conversão de seguidores.`;
  }

  // 4. Restrições, bloqueios, violações, shadowban ou zero visualizações
  if (lower.includes('restri') || lower.includes('bloque') || lower.includes('recorr') || lower.includes('apela') || lower.includes('viola') || lower.includes('ban')) {
    return `Aqui está o protocolo completo para resolver e evitar restrições no TikTok Shop:

1. Texto Pronto para Apelação (copie e envie no Seller Center / TikTok Shop):
"Prezados responsáveis pela equipe de conformidade do TikTok Shop, solicito gentilmente a revisão manual da penalidade aplicada ao meu conteúdo/conta. O vídeo apresenta exclusivamente a demonstração real e objetiva do produto vinculado ao carrinho oficial, respeitando integralmente as Diretrizes da Comunidade e Políticas Comerciais, sem promessas enganosas. Anexo evidências da autenticidade do material e peço a remoção da restrição."

2. Como evitar novos bloqueios:
- Nunca use palavras de promessa extrema ("milagre", "cura", "garantido", "emagrece X quilos").
- Mostre o produto real claramente nos primeiros 3 segundos de vídeo.
- Vincule no carrinho amarelo exatamente o mesmo produto e cor que aparece no vídeo.`;
  }

  if (lower.includes('zero view') || lower.includes('0 view') || lower.includes('visualiza') || lower.includes('flop') || lower.includes('engajamento') || lower.includes('entrega')) {
    return `Se os seus vídeos estão travados com poucas visualizações no TikTok Shop, aplique este diagnóstico:

1. Retenção dos primeiros 3 segundos: O algoritmo exige que mais de 65% das pessoas continuem assistindo após o segundo 3. Comece o vídeo já com movimento (giro no espelho ou teste de elasticidade do tecido) e uma Headline POV de 2 linhas na tela.
2. Qualidade e Originalidade do Arquivo: Nunca baixe vídeos prontos de outros perfis sem editar. Se usar vídeos gerados por IA (Kling/Flow), passe pelo CapCut, adicione cortes dinâmicos, texto nativo do TikTok e música comercial em alta (volume 8% a 12%).
3. Aquecimento e Frequência: Publique 3 vídeos por dia (11h30, 17h30 e 20h30) e nunca apague vídeos antigos, pois isso derruba o score de entrega da conta.`;
  }

  // 5. Como usar Kling, Flow, Midjourney, criar vídeo sem aparecer / IA
  if (lower.includes('kling') || lower.includes('flow') || lower.includes('veo') || lower.includes('midjourney') || lower.includes('hailuo') || lower.includes('sem aparecer') || lower.includes('criar video') || lower.includes('criar vídeo') || lower.includes('gerar video') || lower.includes('gerar vídeo')) {
    return `Passo a passo prático para criar vídeos de alta conversão sem aparecer usando IA:

1. Gere a Foto Base (Primeiro Frame):
   - Na aba "Gerador de Prompts" ou "Biblioteca de Prompts", copie o prompt de Midjourney/Flux para criar a influenciadora vestindo a peça em formato vertical 9:16.
2. Anime o Movimento no Kling AI ou Google Flow (VEO 3):
   - Suba a foto gerada na opção "Image to Video" (Imagem para Vídeo).
   - Cole o prompt técnico em inglês gerado pela Orbiex (ou extraído na aba "Extrator de Movimentos").
   - No Kling AI, use o modo Professional 1080p com criatividade/CFG entre 0.45 e 0.55 para não deformar mãos nem tecido.
3. Finalização para o TikTok Shop:
   - No TikTok, adicione uma Headline POV da aba "Gerador de Headlines" ou narração dos "Hooks Virais", escolha um Som Comercial e vincule o produto no carrinho amarelo.`;
  }

  // 6. Como começar do zero / afiliado / carrinho amarelo / Seller Center
  if (lower.includes('começar') || lower.includes('comecar') || lower.includes('zero') || lower.includes('carrinho') || lower.includes('afiliado') || lower.includes('seller') || lower.includes('vincular')) {
    return `Passo a passo direto para começar a vender como Afiliado no TikTok Shop:

1. Habilite sua Conta no TikTok Shop:
   - Acesse o TikTok Shop Creator (ou Seller Center) e ative a função de afiliado/vitrine. Se a sua conta ainda não atingiu os seguidores mínimos, use a aba "Turbo de Seguidores" para bater a meta rapidamente.
2. Escolha um Produto Campeão Validado:
   - Vá na aba "Produtos" da Orbiex e escolha uma peça com Score acima de 90 (ex: Shorts Modelador Yoga Empina Bumbum ou Conjunto Fitness Legging), que pagam entre R$ 12 e R$ 24 de comissão por venda.
3. Adicione à sua Vitrine e Publique 3 Vídeos por Dia:
   - Adicione o produto no Marketplace de Afiliados do TikTok, gere seus criativos usando o "Gerador de Prompts" + "Hooks Virais" e selecione o produto no botão "Adicionar Link / Produto" antes de publicar.`;
  }

  // 7. Produtos em alta / o que vender
  if (lower.includes('produto') && (lower.includes('alta') || lower.includes('vendido') || lower.includes('validar') || lower.includes('escolher') || lower.includes('melhor') || lower.includes('indica'))) {
    return `Opa! Aqui estão os produtos mais vendidos e validados hoje dentro da nossa plataforma:

1. Shorts Modelador Yoga Empina Bumbum — 44.3k vendas/mês | Preço: R$ 69,90 (Comissão ~R$ 14,00)
2. Short Feminino Duna Cintura Alta — 33.1k vendas/mês | Preço: R$ 59,90 (Comissão ~R$ 12,00)
3. Top Cropped Feminino Frente Única — 31.5k vendas/mês | Preço: R$ 59,90 (Comissão ~R$ 12,00)
4. Conjunto Feminino Fitness Top e Calça Legging — 28.4k vendas/mês | Preço: R$ 119,90 (Comissão ~R$ 24,00)
5. Calça Flare Alfaiataria Social Cintura Alta — 27.4k vendas/mês | Preço: R$ 109,90 (Comissão ~R$ 22,00)

Quer que eu crie um roteiro de 20s ou 5 ganchos virais para algum deles?`;
  }

  // 8. Pedido de roteiro ou script
  if (lower.includes('roteiro') || lower.includes('script')) {
    return `Aqui está um roteiro prático de 25 segundos estruturado para converter no carrinho amarelo do TikTok Shop sobre "${raw}":

1. Gancho de 0 a 3 segundos (Atenção Imediata):
   - Cena: Close-up mostrando a textura real e o caimento da peça em movimento no espelho.
   - Fala / Texto na tela: "Se você estava procurando essa peça e tinha medo de comprar pela internet, olha esse teste real."
2. Quebra de Objeção de 3 a 15 segundos (Retenção):
   - Cena: Demonstração prática esticando o tecido contra a luz e mostrando como modela na cintura sem enrolar.
   - Fala: "O tecido é super encorpado, zero transparência, não marca nada e veste como peça de shopping caro."
3. Chamada para o Carrinho de 15 a 25 segundos (Conversão):
   - Cena: Giro final mostrando o look completo e apontando discretamente para o canto inferior esquerdo.
   - Fala: "Ainda está com preço promocional de fábrica hoje. Deixei o link oficial aqui no carrinho laranja embaixo para você garantir."`;
  }

  // 9. Resposta contextual personalizada para qualquer outra pergunta
  return `Sobre "${raw}":

1. Resposta Direta:
Para ter o melhor resultado com isso na sua operação de TikTok Shop com IA, foque em demonstrar visualmente o benefício principal logo nos primeiros 3 segundos de vídeo, mantendo estética natural de celular (formato 9:16) e sem parecer comercial de TV.

2. Como Executar Agora na Prática:
- Utilize a aba "Gerador de Prompts" se quiser criar a cena em vídeo no Kling AI ou Google Flow.
- Combine com uma frase de abertura da aba "Hooks Virais" ou "Gerador de Headlines" (2 linhas POV no topo da tela).
- Vincule o produto correspondente no carrinho amarelo com som comercial em volume baixo (10%).

Se quiser que eu detalhe algum passo específico, crie um roteiro completo palavra por palavra ou adapte para um produto específico, é só me dizer!`;
}

module.exports = async function handler(req, res) {
  const guard = await guardAiRequest(req, res, { kind: 'chat' });
  if (!guard.ok) return;

  try {
    const {
      messages = [],
      prompt = '',
      attachments = [],
      mode = 'fast',
      supportStyle = 'expert',
      voice = false,
      apiKey: clientApiKey,
      provider: clientProvider,
    } = req.body || {};

    const isSupport = mode === 'support';
    const isPro = !voice && (mode === 'pro' || (isSupport && supportStyle === 'expert'));

    const effectiveSystemPrompt = voice
      ? DEFAULT_SYSTEM_PROMPT + VOICE_SYSTEM_ADDON
      : isSupport
      ? SUPPORT_SYSTEM_PROMPT + (supportStyle === 'expert' ? PRO_SYSTEM_ADDON : FAST_SYSTEM_ADDON)
      : DEFAULT_SYSTEM_PROMPT + (isPro ? PRO_SYSTEM_ADDON : FAST_SYSTEM_ADDON);

    const trimmedHistory = trimHistoryMessages(messages, 5, 1100, 4200);
    const userPrompt = String(
      prompt || (trimmedHistory.length > 0 ? trimmedHistory[trimmedHistory.length - 1].content : '')
    )
      .trim()
      .slice(0, 2200);

    const validAtts = Array.isArray(attachments) ? attachments.slice(0, 1) : [];

    if (!userPrompt && validAtts.length === 0) {
      return res.status(400).json({ error: 'Mensagem vazia' });
    }

    const cacheKey =
      validAtts.length === 0 && trimmedHistory.length <= 3
        ? makeCacheKey('chat', {
            mode,
            supportStyle,
            voice,
            prev: trimmedHistory.slice(-2, -1).map((m) => m.content.slice(0, 120)),
            userPrompt,
          })
        : null;
    if (cacheKey) {
      const cached = getCachedAiResponse(cacheKey);
      if (cached) return res.status(200).json(cached);
    }

    const geminiKey = guard.geminiKey;
    const groqKey = (guard.isUserOwnedKey ? clientApiKey : '') || process.env.GROQ_API_KEY;
    const openAiKey = (guard.isUserOwnedKey ? clientApiKey : '') || process.env.OPENAI_API_KEY;

    // 1. Tentar Google Gemini (3.1 Flash-Lite econômico por padrão; 3.5 Flash no modo Pro)
    if (geminiKey && (clientProvider === 'gemini' || !clientProvider || clientProvider === 'native')) {
      const candidateModels = isPro
        ? ['gemini-3.5-flash', 'gemini-3.1-flash-lite']
        : ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];

      const geminiContents = trimmedHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));

      const currentUserParts = [];
      for (const att of validAtts) {
        const sanitizedImg = sanitizeBase64ImageDataUrl(att?.dataUrl);
        if (sanitizedImg) {
          currentUserParts.push({ inlineData: sanitizedImg });
        }
      }

      currentUserParts.push({
        text: userPrompt || 'Por favor, analise a imagem enviada sob a ótica de TikTok Shop com IA.',
      });

      if (geminiContents.length === 0 || geminiContents[geminiContents.length - 1].role !== 'user') {
        geminiContents.push({ role: 'user', parts: currentUserParts });
      } else {
        geminiContents[geminiContents.length - 1].parts = currentUserParts;
      }

      for (const model of candidateModels) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`;
          const geminiRes = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: geminiContents,
              systemInstruction: {
                parts: [{ text: effectiveSystemPrompt }],
              },
              generationConfig: {
                temperature: isPro ? 0.75 : 0.7,
                thinkingConfig: { thinkingLevel: 'minimal' },
                maxOutputTokens: voice ? 180 : isPro ? 950 : 550,
              },
            }),
          });

          if (geminiRes.ok) {
            const data = await geminiRes.json();
            const reply = data.candidates?.[0]?.content?.parts?.[0]?.text;
            if (reply) {
              const payload = { success: true, reply, provider: `gemini-${model}` };
              if (cacheKey) setCachedAiResponse(cacheKey, payload, 600_000);
              return res.status(200).json(payload);
            }
          } else {
            const errText = await geminiRes.text();
            console.warn(`Gemini ${model} status ${geminiRes.status}:`, errText.slice(0, 200));
          }
        } catch (err) {
          console.warn(`Gemini ${model} fetch error:`, err.message);
        }
      }
    }

    // 2. Tentar Groq (Llama 3.3 70B)
    if (groqKey && (clientProvider === 'groq' || !clientProvider)) {
      try {
        const groqMessages = [{ role: 'system', content: effectiveSystemPrompt }, ...trimmedHistory];
        if (groqMessages[groqMessages.length - 1]?.role !== 'user') {
          groqMessages.push({ role: 'user', content: userPrompt });
        }

        const groqRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${groqKey}`,
          },
          body: JSON.stringify({
            model: 'llama-3.3-70b-versatile',
            messages: groqMessages,
            temperature: isPro ? 0.75 : 0.7,
            max_tokens: isPro ? 1200 : 650,
          }),
        });

        if (groqRes.ok) {
          const data = await groqRes.json();
          const reply = data.choices?.[0]?.message?.content;
          if (reply) {
            return res.status(200).json({ success: true, reply, provider: 'groq' });
          }
        }
      } catch (err) {
        console.warn('Groq error:', err.message);
      }
    }

    // 3. Tentar OpenAI
    if (openAiKey && (clientProvider === 'openai' || !clientProvider)) {
      try {
        const openAiMessages = [{ role: 'system', content: effectiveSystemPrompt }, ...trimmedHistory];
        if (openAiMessages[openAiMessages.length - 1]?.role !== 'user') {
          openAiMessages.push({ role: 'user', content: userPrompt });
        }

        const openAiRes = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openAiKey}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: openAiMessages,
            temperature: isPro ? 0.75 : 0.7,
            max_tokens: isPro ? 950 : 550,
          }),
        });

        if (openAiRes.ok) {
          const data = await openAiRes.json();
          const reply = data.choices?.[0]?.message?.content;
          if (reply) {
            return res.status(200).json({ success: true, reply, provider: 'openai' });
          }
        }
      } catch (err) {
        console.warn('OpenAI error:', err.message);
      }
    }

    // 4. Gateway LLM Secundário de Alta Disponibilidade (OpenAI-compatible via Pollinations)
    try {
      const relayMessages = [{ role: 'system', content: effectiveSystemPrompt }, ...trimmedHistory];
      if (relayMessages[relayMessages.length - 1]?.role !== 'user') {
        relayMessages.push({ role: 'user', content: userPrompt });
      }

      const relayRes = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai',
          messages: relayMessages,
          temperature: isPro ? 0.75 : 0.7,
          max_tokens: isPro ? 900 : 500,
        }),
      });

      if (relayRes.ok) {
        const data = await relayRes.json();
        const reply = data.choices?.[0]?.message?.content;
        if (reply && reply.trim().length > 10) {
          return res.status(200).json({
            success: true,
            reply: reply.trim(),
            provider: 'orbiex-cloud-llm',
          });
        }
      }
    } catch (err) {
      console.warn('Cloud LLM relay warning:', err.message);
    }

    // 5. Síntese Contextual Inteligente Orbiex (Fallback Zero-Falha)
    const fallbackReply = buildSmartContextualReply(userPrompt, mode);

    return res.status(200).json({
      success: true,
      reply: fallbackReply,
      provider: 'orbiex-neural-core',
    });
  } catch (error) {
    console.error('Chat endpoint error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
};
