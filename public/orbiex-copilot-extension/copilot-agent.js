/**
 * Orbiex Copilot Agent v2.5 — Modo Turbo Local + Set-of-Marks Vision + Anexo Direto no Flow
 * Executa ações locais óbvias em milissegundos, injeta imagens direto no Google Flow
 * e usa Visão IA apenas quando há ambiguidade ou coordenadas complexas.
 */
(function () {
  if (window.__ORBIEX_COPILOT_AGENT_V266__) return;
  window.__ORBIEX_COPILOT_AGENT_V266__ = true;
  window.__ORBIEX_COPILOT_AGENT_V265__ = true;
  window.__ORBIEX_COPILOT_AGENT_V264__ = true;
  window.__ORBIEX_COPILOT_AGENT_V263__ = true;
  window.__ORBIEX_COPILOT_AGENT_V262__ = true;
  window.__ORBIEX_COPILOT_AGENT_V261__ = true;
  window.__ORBIEX_COPILOT_AGENT_V26__ = true;
  window.__ORBIEX_COPILOT_AGENT_V251__ = true;
  window.__ORBIEX_COPILOT_AGENT_V25__ = true;
  window.__ORBIEX_COPILOT_AGENT_V2__ = true;

  const uidMap = new Map();

  const SYNONYM_GROUPS = [
    [
      'novo projeto',
      'criar novo projeto',
      'criar projeto',
      'new project',
      'create project',
      'create new',
      '+ novo projeto',
      '+ new project',
      '+ novo',
      '+ new',
      'start project',
      'criar com o flow',
      'create with flow',
      'novo',
      'new',
    ],
    [
      'chat',
      'chat_bubble',
      'forum',
      'sms',
      'comment',
      'smart_toy',
      'assistant',
      'spark',
      'auto_awesome',
      'conversa',
      'assistente',
      'mensagem',
      'perguntar',
      'ask',
      'message',
      'help',
      'ajuda',
      'prompt',
    ],
    ['gerar', 'criar', 'criar video', 'gerar video', 'generate', 'create', 'run', 'submit', 'enviar', 'send', 'arrow_upward', 'arrow_forward'],
    ['comecar', 'iniciar', 'entrar no flow', 'abrir flow', 'get started', 'start', 'launch', 'try now', 'open', 'explore'],
    ['baixar', 'download', 'exportar', 'export', 'salvar', 'save'],
    [
      'subir',
      'enviar arquivo',
      'upload',
      'adicionar imagem',
      'add image',
      'add_photo_alternate',
      'add_circle',
      'primeiro quadro',
      'first frame',
      'frames',
      'quadros',
      'importar',
      'import',
      'postar',
      'publicar',
      'post',
      'publish',
      'selecionar video',
    ],
    ['entrar', 'login', 'fazer login', 'sign in', 'log in', 'continuar', 'continue'],
    ['fechar', 'cancelar', 'close', 'cancel', 'dispensar', 'dismiss', 'got it', 'entendi', 'aceitar', 'accept'],
    ['configuracoes', 'ajustes', 'settings', 'preferences', 'options', 'opcoes', 'tune'],
    ['imagem para video', 'image to video', 'frames to video', 'texto para video', 'text to video', 'ingredients', 'ingredientes'],
  ];

  function norm(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}\s+_]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function expandSynonyms(rawQuery) {
    const q = norm(rawQuery);
    const terms = new Set([q]);
    const stripped = q
      .replace(/^(clica|clique|aperte|aperta|pressione|seleciona|selecione|vai|va|abrir|abra|escreve|escreva|digita|digite)\s+(em|no|na|nos|nas|o|a|botao|link|aba|campo)?\s*/i, '')
      .replace(/\b(canto|parte|lado)\s+(inferior|superior|topo|baixo|esquerdo|direito|esquerda|direita|meio|centro)(\s+(esquerdo|direito|esquerda|direita))?\b/gi, '')
      .trim();
    if (stripped) terms.add(stripped);

    for (const group of SYNONYM_GROUPS) {
      const normalizedGroup = group.map(norm);
      if (normalizedGroup.some((g) => q.includes(g) || (stripped && stripped.includes(g)) || g === stripped)) {
        normalizedGroup.forEach((g) => terms.add(g));
      }
    }
    return Array.from(terms).filter((t) => t.length >= 2);
  }

  /* ───── Coleta Profunda (DOM + Shadow DOMs do Google Flow / Lit / Material Web) ───── */
  function collectElements(root, out = []) {
    if (!root) return out;
    const children = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.id === 'orbiex-copilot-hud-host' || el.id === 'orbiex-som-overlay') continue;
      out.push(el);
      if (el.shadowRoot) {
        collectElements(el.shadowRoot, out);
      }
    }
    return out;
  }

  function deepActiveElement() {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) {
      a = a.shadowRoot.activeElement;
    }
    return a;
  }

  function deepElementFromPoint(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function') {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function isVisible(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') < 0.05) {
      return false;
    }
    return true;
  }

  function isEditableElement(el) {
    if (!el) return false;
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea') return !el.disabled && !el.readOnly;
    if (tag === 'input') {
      const tp = (el.getAttribute('type') || 'text').toLowerCase();
      return ['text', 'search', 'url', 'email', 'tel', ''].includes(tp) && !el.disabled && !el.readOnly;
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === 'plaintext-only') {
      return true;
    }
    if ((el.getAttribute('role') || '').toLowerCase() === 'textbox') return true;
    return false;
  }

  function isClickable(el) {
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'a' || tag === 'summary' || tag === 'select') return true;
    if (tag === 'input') {
      const tp = (el.getAttribute('type') || '').toLowerCase();
      if (['button', 'submit', 'reset', 'checkbox', 'radio'].includes(tp)) return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (['button', 'link', 'tab', 'menuitem', 'option', 'switch', 'combobox'].includes(role)) {
      return true;
    }
    if (el.hasAttribute('onclick') || el.hasAttribute('jsaction')) return true;
    const style = window.getComputedStyle(el);
    if (style.cursor === 'pointer' && el.children.length <= 5) {
      return true;
    }
    return false;
  }

  function computeRegion(xPct, yPct) {
    const v = yPct < 30 ? 'topo' : yPct > 66 ? 'inferior' : 'meio';
    const h = xPct < 33 ? 'esquerdo' : xPct > 67 ? 'direito' : 'centro';
    if (v === 'meio' && h === 'centro') return 'centro';
    return `${v}-${h}`;
  }

  /** Extrai texto limpo separando ícones Material Symbols (comuns no Google Flow) */
  function extractRichLabel(el) {
    const aria = el.getAttribute('aria-label') || '';
    const placeholder = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '';
    const title = el.getAttribute('title') || el.getAttribute('data-tooltip') || '';

    // Verifica texto de placeholder ou label no elemento pai imediato (ex: caixa de chat/prompt customizada)
    let parentHint = '';
    const parent = el.parentElement;
    if (parent) {
      const pAria = parent.getAttribute('aria-label') || parent.getAttribute('placeholder') || '';
      const pText = (parent.innerText || '').replace(/\s+/g, ' ').trim();
      if (pAria) parentHint = pAria;
      else if (pText && pText.length <= 80) parentHint = pText;
    }

    const ownText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const primary = [aria, placeholder, title, ownText].filter(Boolean).join(' | ').slice(0, 110);
    return {
      label: primary || parentHint || (el.tagName || '').toLowerCase(),
      context: parentHint && parentHint !== ownText ? parentHint.slice(0, 80) : '',
    };
  }

  /* ───── Set-of-Marks (SoM): Indexa todos os elementos visíveis + etiquetas numéricas p/ Visão IA ───── */
  function scanScreenForVision(showBadges) {
    clearSomOverlay();
    uidMap.clear();

    const all = collectElements(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const items = [];
    const seenRects = [];

    for (const el of all) {
      const editable = isEditableElement(el);
      const clickable = !editable && isClickable(el);
      if (!editable && !clickable) continue;
      if (!isVisible(el)) continue;

      const rect = el.getBoundingClientRect();
      if (rect.width > vw * 0.92 && rect.height > vh * 0.85) continue;

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;

      // Evita duplicar pai e filho exatamente na mesma coordenada (mantém o mais específico ou editável)
      const dupIdx = seenRects.findIndex(
        (r) => Math.abs(r.cx - cx) < 12 && Math.abs(r.cy - cy) < 12 && r.editable === editable
      );
      if (dupIdx !== -1) {
        if (rect.width * rect.height < seenRects[dupIdx].area) {
          // Filho mais específico substitui o container externo
          seenRects[dupIdx] = { cx, cy, area: rect.width * rect.height, editable, el, rect };
        }
        continue;
      }

      seenRects.push({ cx, cy, area: rect.width * rect.height, editable, el, rect });
    }

    let overlay = null;
    if (showBadges && document.body) {
      overlay = document.createElement('div');
      overlay.id = 'orbiex-som-overlay';
      overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483645;';
      document.body.appendChild(overlay);
    }

    // Garante que todos os campos editáveis venham primeiro e preserva elementos do rodapé/canto inferior direito
    seenRects.sort((a, b) => (a.editable === b.editable ? 0 : a.editable ? -1 : 1));

    let nextUid = 1;
    for (const item of seenRects.slice(0, 130)) {
      const uid = nextUid++;
      uidMap.set(uid, item.el);

      const xPct = Math.round((item.cx / vw) * 100);
      const yPct = Math.round((item.cy / vh) * 100);
      const region = computeRegion(xPct, yPct);
      const { label, context } = extractRichLabel(item.el);

      items.push({
        uid,
        kind: item.editable ? 'input' : 'button',
        label,
        context: context || undefined,
        region,
        xPct,
        yPct,
        w: Math.round(item.rect.width),
        h: Math.round(item.rect.height),
      });

      if (overlay) {
        const tag = document.createElement('div');
        const bx = Math.max(0, Math.min(vw - 26, Math.round(item.rect.left)));
        const by = Math.max(0, Math.min(vh - 18, Math.round(item.rect.top - 8)));
        tag.textContent = String(uid);
        tag.style.cssText = [
          `position:fixed;left:${bx}px;top:${by}px;`,
          `background:${item.editable ? '#0ea5e9' : '#d4af37'};color:#000;`,
          'font:900 10px/1.1 monospace;padding:2px 4px;border-radius:4px;',
          'border:1px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.8);',
        ].join('');
        overlay.appendChild(tag);
      }
    }

    return {
      elements: items,
      viewport: { width: vw, height: vh },
    };
  }

  function clearSomOverlay() {
    const old = document.getElementById('orbiex-som-overlay');
    if (old) old.remove();
  }

  /* ───── Bônus Espacial para Referências de Posição ("canto inferior direito", "topo", etc.) ───── */
  function scoreSpatialHint(spatialText, xPct, yPct) {
    if (!spatialText) return 0;
    const s = norm(spatialText);
    let bonus = 0;

    if (s.includes('inferior') || s.includes('baixo') || s.includes('embaixo') || s.includes('rodape') || s.includes('bottom')) {
      bonus += yPct >= 62 ? 35 : yPct >= 48 ? 10 : -25;
    }
    if (s.includes('superior') || s.includes('topo') || s.includes('cima') || s.includes('cabecalho') || s.includes('top')) {
      bonus += yPct <= 32 ? 35 : yPct <= 48 ? 10 : -25;
    }
    if (s.includes('direit') || s.includes('right')) {
      bonus += xPct >= 62 ? 35 : xPct >= 48 ? 10 : -25;
    }
    if (s.includes('esquerd') || s.includes('left')) {
      bonus += xPct <= 38 ? 35 : xPct <= 52 ? 10 : -25;
    }
    if ((s.includes('centro') || s.includes('meio')) && !s.includes('direit') && !s.includes('esquerd')) {
      bonus += xPct >= 30 && xPct <= 70 ? 22 : -10;
    }
    return bonus;
  }

  /* ───── HUD & Destaque Dourado ───── */
  let hudBadgeTextEl = null;

  function ensureHud() {
    if (document.getElementById('orbiex-copilot-hud-host')) return;
    if (!document.body) return;

    const host = document.createElement('div');
    host.id = 'orbiex-copilot-hud-host';
    host.style.cssText = 'position:fixed;left:18px;bottom:18px;z-index:2147483646;pointer-events:auto;';
    const shadow = host.attachShadow({ mode: 'open' });

    const wrap = document.createElement('button');
    wrap.type = 'button';
    wrap.title = 'Voltar para o Agente de Voz Orbiex';
    wrap.style.cssText = [
      'display:flex;align-items:center;gap:8px;padding:7px 13px;border-radius:999px;',
      'background:rgba(10,9,7,0.92);border:1px solid rgba(212,175,55,0.55);',
      'box-shadow:0 8px 28px rgba(0,0,0,0.65),0 0 18px rgba(212,175,55,0.22);',
      'color:#f4d77a;font:700 11px/1.2 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;',
      'cursor:pointer;backdrop-filter:blur(10px);transition:transform 0.2s ease;',
    ].join('');

    const dot = document.createElement('span');
    dot.style.cssText =
      'width:7px;height:7px;border-radius:50%;background:radial-gradient(circle,#fff3c4 0%,#d4af37 70%);box-shadow:0 0 10px #d4af37;flex-shrink:0;';

    const label = document.createElement('span');
    label.textContent = 'Orbiex Copilot v2.6.7';
    hudBadgeTextEl = label;

    wrap.appendChild(dot);
    wrap.appendChild(label);
    wrap.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'FOCUS_ORBIEX' });
      } catch {
        window.open('https://www.orbiex.io/', '_blank');
      }
    });

    shadow.appendChild(wrap);
    document.body.appendChild(host);
  }

  function flashHudStatus(text) {
    ensureHud();
    if (!hudBadgeTextEl) return;
    hudBadgeTextEl.textContent = text;
    setTimeout(() => {
      if (hudBadgeTextEl) hudBadgeTextEl.textContent = 'Orbiex Copilot v2.6.7';
    }, 3200);
  }

  function highlightElement(el, actionText) {
    try {
      const rect = el.getBoundingClientRect();
      const ring = document.createElement('div');
      ring.style.cssText = [
        `position:fixed;left:${Math.max(2, rect.left - 6)}px;top:${Math.max(2, rect.top - 6)}px;`,
        `width:${Math.max(20, rect.width + 12)}px;height:${Math.max(20, rect.height + 12)}px;border-radius:14px;`,
        'border:2.5px solid #f4d77a;box-shadow:0 0 24px rgba(212,175,55,0.85),inset 0 0 14px rgba(212,175,55,0.35);',
        'pointer-events:none;z-index:2147483647;transition:opacity 0.4s ease,transform 0.3s ease;',
      ].join('');
      document.body.appendChild(ring);
      flashHudStatus(actionText);
      setTimeout(() => {
        ring.style.opacity = '0';
        ring.style.transform = 'scale(1.06)';
        setTimeout(() => ring.remove(), 420);
      }, 1400);
    } catch {
      /* noop */
    }
  }

  function simulateRealClick(el, customX, customY) {
    if (!el) return;
    el.scrollIntoView({ behavior: 'instant', block: 'nearest', inline: 'nearest' });
    const rect = el.getBoundingClientRect();
    const cx = typeof customX === 'number' ? customX : rect.left + rect.width / 2;
    const cy = typeof customY === 'number' ? customY : rect.top + rect.height / 2;
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy };

    el.dispatchEvent(new PointerEvent('pointerover', opts));
    el.dispatchEvent(new MouseEvent('mouseover', opts));
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.dispatchEvent(new MouseEvent('click', opts));
    if (typeof el.click === 'function') {
      try {
        el.click();
      } catch {
        /* noop */
      }
    }
  }

  function setInputValueReal(el, text) {
    if (!el) return;
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });

    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      const proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return;
    }

    // Contenteditable / Rich Chat Editors (Lexical, ProseMirror, Lit, Wiz no Google Flow)
    try {
      el.focus();
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      const ok = document.execCommand('insertText', false, text);
      if (!ok) {
        el.textContent = text;
      }
    } catch {
      el.textContent = text;
    }
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function simulateEnterKey(el) {
    if (!el) return;
    const keyOpts = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    el.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
    el.dispatchEvent(new KeyboardEvent('keypress', keyOpts));
    el.dispatchEvent(new KeyboardEvent('keyup', keyOpts));
  }

  function findNearestEditable(targetX, targetY) {
    const all = collectElements(document);
    let best = null;
    let bestDist = Infinity;
    for (const el of all) {
      if (!isEditableElement(el) || !isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dist = Math.hypot(cx - targetX, cy - targetY);
      if (dist < bestDist) {
        bestDist = dist;
        best = el;
      }
    }
    return bestDist <= Math.max(window.innerWidth, window.innerHeight) * 0.42 ? best : null;
  }

  /* ───── Execução Cirúrgica Guiada pela Visão IA (Set-of-Marks UID + Coordenadas) ───── */
  async function executeGroundedAction(payload) {
    const {
      actionType = 'click',
      uid,
      xPct,
      yPct,
      textToType = '',
      pressEnter = false,
      submitUid,
    } = payload || {};

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const px = typeof xPct === 'number' ? Math.round((xPct / 100) * vw) : Math.round(vw / 2);
    const py = typeof yPct === 'number' ? Math.round((yPct / 100) * vh) : Math.round(vh / 2);

    let targetEl = uid ? uidMap.get(Number(uid)) : null;
    if (!targetEl || !isVisible(targetEl)) {
      targetEl = deepElementFromPoint(px, py);
    }

    if (!targetEl) {
      return { ok: false, error: 'Elemento não encontrado nessa coordenada da tela.' };
    }

    if (actionType === 'click') {
      const { label } = extractRichLabel(targetEl);
      highlightElement(targetEl, `Clicou: ${label.slice(0, 26)}`);
      await new Promise((r) => setTimeout(r, 10));
      simulateRealClick(targetEl, px, py);
      return { ok: true, clickedLabel: label, message: `Clicado em "${label}" com sucesso.` };
    }

    if (actionType === 'type') {
      // Snapshot dos campos editáveis que já estavam abertos antes do clique
      const beforeEditables = new Set(
        collectElements(document).filter((el) => isEditableElement(el) && isVisible(el))
      );

      // Se o alvo for um iframe de mesmo domínio (ex: widget de chat), resolve dentro dele
      if (targetEl.tagName === 'IFRAME') {
        try {
          if (targetEl.contentDocument) {
            const ir = targetEl.getBoundingClientRect();
            const innerHit = targetEl.contentDocument.elementFromPoint(px - ir.left, py - ir.top);
            if (innerHit) targetEl = innerHit;
          }
        } catch {
          /* cross-origin iframe */
        }
      }

      // 1. Clica no alvo primeiro (se for um botão/container de chat retrátil no canto inferior direito, ele abre!)
      simulateRealClick(targetEl, px, py);
      await new Promise((r) => setTimeout(r, 75));

      const resolveNewlyOpenedOrFocused = () => {
        if (isEditableElement(targetEl) && isVisible(targetEl)) return targetEl;
        const currentEditables = collectElements(document).filter(
          (el) => isEditableElement(el) && isVisible(el)
        );
        const newlyOpened = currentEditables.find((el) => !beforeEditables.has(el));
        if (newlyOpened) return newlyOpened;
        return null;
      };

      let editableEl = resolveNewlyOpenedOrFocused();
      if (!editableEl) {
        // Aguarda mais 90ms caso o painel/gaveta do chat tenha animação de abertura
        await new Promise((r) => setTimeout(r, 90));
        editableEl = resolveNewlyOpenedOrFocused();
      }

      if (!editableEl) {
        const active = deepActiveElement();
        if (active && isEditableElement(active) && isVisible(active)) {
          editableEl = active;
        } else {
          const inner = collectElements(targetEl).find((c) => isEditableElement(c) && isVisible(c));
          if (inner) editableEl = inner;
          else editableEl = findNearestEditable(px, py);
        }
      }

      if (!editableEl) {
        return { ok: false, error: 'Cliquei no local indicado, mas nenhum campo de digitação abriu ali.' };
      }

      highlightElement(editableEl, `Digitando: "${String(textToType).slice(0, 22)}"`);
      await new Promise((r) => setTimeout(r, 15));
      setInputValueReal(editableEl, String(textToType));

      if (submitUid && uidMap.get(Number(submitUid)) && isVisible(uidMap.get(Number(submitUid)))) {
        await new Promise((r) => setTimeout(r, 40));
        const subEl = uidMap.get(Number(submitUid));
        highlightElement(subEl, 'Enviando...');
        simulateRealClick(subEl);
        return { ok: true, message: `Texto "${textToType}" digitado e enviado com sucesso.` };
      }

      if (pressEnter) {
        await new Promise((r) => setTimeout(r, 30));
        simulateEnterKey(editableEl);
        return { ok: true, message: `Texto "${textToType}" digitado e Enter pressionado.` };
      }

      return { ok: true, message: `Texto "${textToType}" digitado exatamente no campo solicitado.` };
    }

    return { ok: false, error: 'Tipo de ação desconhecido.' };
  }

  /* ───── Busca Local com Inteligência Espacial (Fallback rápido) ───── */
  function findBestClickableLocal(query, spatialHint) {
    const candidates = expandSynonyms(query);
    const all = collectElements(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    let best = null;
    let bestScore = 0;

    for (const el of all) {
      if (!isClickable(el) || !isVisible(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;

      const rawText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (rawText.length > 140) continue;

      const labelParts = [
        rawText,
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        el.getAttribute('data-tooltip') || '',
        el.getAttribute('placeholder') || '',
      ]
        .map(norm)
        .filter(Boolean);

      if (!labelParts.length) continue;

      let localScore = 0;
      for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const cand = candidates[cIdx];
        const priorityBonus = cIdx < 2 ? 18 : 0;
        for (const part of labelParts) {
          if (part === cand) localScore = Math.max(localScore, 100 + priorityBonus);
          else if (part.includes(cand)) localScore = Math.max(localScore, 74 + priorityBonus);
        }
      }

      if (localScore > 0) {
        const r = el.getBoundingClientRect();
        const xPct = ((r.left + r.width / 2) / vw) * 100;
        const yPct = ((r.top + r.height / 2) / vh) * 100;
        localScore += scoreSpatialHint(spatialHint || query, xPct, yPct);
      }

      if (localScore > bestScore) {
        bestScore = localScore;
        best = { el, label: rawText || el.getAttribute('aria-label') || query, score: localScore };
      }
    }

    return bestScore >= 42 ? best : null;
  }

  function findBestInputLocalScored(targetHint, spatialHint) {
    const all = collectElements(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const hintNorm = norm(targetHint || 'prompt');
    const hints = expandSynonyms(targetHint || 'prompt');
    const wantsPromptOrChat = !spatialHint && /\b(prompt|flow|chat|video|mensagem|imagem)\b/.test(hintNorm);
    const wantsSearchOrTitle = /\b(pesquis|search|busca|filtr|titulo|title|nome do projeto)\b/.test(hintNorm);

    const inputs = all.filter((el) => isEditableElement(el) && isVisible(el));
    if (!inputs.length) return null;

    let best = null;
    let bestScore = -999;

    for (const el of inputs) {
      const { label, context } = extractRichLabel(el);
      const meta = norm(`${label} ${context} ${el.getAttribute('type') || ''}`);
      if (wantsPromptOrChat && !wantsSearchOrTitle) {
        const tp = (el.getAttribute('type') || '').toLowerCase();
        if (tp === 'search' || /\b(pesquisar|search|buscar|filtrar|filter|nome do projeto|project title)\b/.test(meta)) {
          continue;
        }
      }
      const r = el.getBoundingClientRect();
      const xPct = ((r.left + r.width / 2) / vw) * 100;
      const yPct = ((r.top + r.height / 2) / vh) * 100;
      const spatialBonus = spatialHint ? scoreSpatialHint(spatialHint, xPct, yPct) : 0;

      let sc = spatialBonus + scoreSpatialHint(targetHint || '', xPct, yPct);
      for (const h of hints) {
        if (meta.includes(h)) sc += 32;
      }
      if (/prompt|descrev|escrev|create|generat|imagine|digite|message|ask|chat/.test(meta)) {
        sc += 28;
      }
      if (wantsPromptOrChat && yPct >= 48) {
        sc += 48;
      }
      if ((el.tagName || '').toLowerCase() === 'textarea' || el.isContentEditable) {
        sc += 14;
      }
      sc += Math.min(18, (r.width * r.height) / 5500);

      if (sc > bestScore) {
        bestScore = sc;
        best = { el, score: sc, label, xPct, yPct, spatialBonus, totalInputs: inputs.length };
      }
    }
    return best;
  }

  function findBestInputLocal(targetHint, spatialHint) {
    return findBestInputLocalScored(targetHint, spatialHint)?.el || null;
  }

  function findSubmitButtonNearEditable(editableEl, clickAfterHint, spatialHint) {
    const terms = expandSynonyms(clickAfterHint || 'gerar enviar');
    let container = editableEl?.parentElement;
    for (let depth = 0; depth < 6 && container; depth++) {
      const btns = collectElements(container).filter(
        (el) => isClickable(el) && isVisible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true'
      );
      let best = null;
      let bestScore = 0;
      for (const btn of btns) {
        const { label } = extractRichLabel(btn);
        const m = norm(label);
        let sc = 0;
        for (const t of terms) {
          if (m === t) sc = Math.max(sc, 100);
          else if (m.includes(t)) sc = Math.max(sc, 78);
        }
        if (/\b(arrow_forward|arrow_upward|send|gerar|criar|create|generate|submit|enviar)\b/.test(m)) {
          sc = Math.max(sc, 85);
        }
        if (sc > bestScore) {
          bestScore = sc;
          best = { el: btn, label: label || 'Enviar', score: sc };
        }
      }
      if (best && bestScore >= 70) return best;
      container = container.parentElement;
    }

    const globalBtn = findBestClickableLocal(clickAfterHint, spatialHint);
    return globalBtn && globalBtn.score >= 75 ? globalBtn : null;
  }

  /**
   * Execução Turbo Local (v2.5): age direto em <80ms quando o alvo é claro no DOM/Shadow DOM,
   * sem gastar screenshot nem chamada ao Gemini Vision. Se houver dúvida ou canto fechado, retorna tryVision: true.
   */
  async function executeFastLocalAction(payload) {
    const {
      actionType = 'click',
      target = '',
      spatialHint = '',
      textToType = '',
      pressEnter = false,
      clickAfter = '',
    } = payload || {};

    if (actionType === 'inspect_flow') {
      const all = collectElements(document);
      const editables = all.filter((el) => isEditableElement(el) && isVisible(el));
      const fileInputs = all.filter(
        (el) =>
          (el.tagName || '').toLowerCase() === 'input' &&
          (el.getAttribute('type') || '').toLowerCase() === 'file' &&
          !el.disabled
      );
      const newProjectBtn = findBestClickableLocal('novo projeto', '');
      const hasPromptBox = editables.some((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 160;
      });
      return {
        ok: true,
        fastLocal: true,
        url: window.location.href,
        title: document.title,
        hasPromptBox,
        hasFileInput: fileInputs.length > 0,
        hasNewProjectButton: Boolean(newProjectBtn && newProjectBtn.score >= 82),
        newProjectLabel: newProjectBtn?.label || '',
      };
    }

    if (actionType === 'click') {
      const match = findBestClickableLocal(target, spatialHint);
      const minScore = spatialHint ? 105 : 82;
      if (!match || match.score < minScore) {
        return { ok: false, tryVision: true, reason: match ? 'low_confidence' : 'not_found' };
      }
      highlightElement(match.el, `Rápido: ${match.label.slice(0, 24)}`);
      await new Promise((r) => setTimeout(r, 10));
      simulateRealClick(match.el);
      return {
        ok: true,
        fastLocal: true,
        clickedLabel: match.label,
        message: `Clicado em "${match.label}" com sucesso.`,
      };
    }

    if (actionType === 'type') {
      const match = findBestInputLocalScored(target || 'prompt', spatialHint);
      if (!match) {
        return { ok: false, tryVision: true, reason: 'no_visible_input' };
      }
      if (spatialHint && match.spatialBonus < 28) {
        return { ok: false, tryVision: true, reason: 'input_outside_spatial_hint' };
      }
      if (!spatialHint && match.score < 24 && match.totalInputs > 1) {
        return { ok: false, tryVision: true, reason: 'ambiguous_multiple_inputs' };
      }

      highlightElement(match.el, `Colando rápido...`);
      simulateRealClick(match.el);
      await new Promise((r) => setTimeout(r, 15));
      setInputValueReal(match.el, String(textToType));

      let submitted = false;
      let clickedLabel = '';
      if (clickAfter) {
        await new Promise((r) => setTimeout(r, 20));
        const sub = findSubmitButtonNearEditable(match.el, clickAfter, spatialHint);
        if (sub) {
          highlightElement(sub.el, 'Enviando...');
          simulateRealClick(sub.el);
          submitted = true;
          clickedLabel = sub.label;
        }
      } else if (pressEnter) {
        await new Promise((r) => setTimeout(r, 15));
        simulateEnterKey(match.el);
        submitted = true;
      }

      return {
        ok: true,
        fastLocal: true,
        submitted,
        submitMissed: Boolean(clickAfter && !submitted),
        clickedLabel,
        message: submitted
          ? `Texto inserido e enviado (${clickedLabel || 'Enter'}).`
          : `Texto inserido no campo com sucesso.`,
      };
    }

    return { ok: false, tryVision: true, reason: 'unsupported_action' };
  }

  function base64ToUint8Array(base64) {
    const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  function getDeepAncestors(el, maxDepth = 7) {
    const out = [];
    let cur = el;
    for (let i = 0; i < maxDepth && cur; i++) {
      let next = cur.parentElement;
      if (!next && typeof cur.getRootNode === 'function') {
        const root = cur.getRootNode();
        if (root && root.host) next = root.host;
      }
      if (!next || next === cur) break;
      out.push(next);
      cur = next;
    }
    return out;
  }

  function countAttachmentSignals(composerRoot) {
    const all = collectElements(document);
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    let count = 0;
    for (const el of all) {
      const inComposer = composerRoot ? composerRoot === el || Boolean(composerRoot.contains?.(el)) : false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'img' && isVisible(el)) {
        const src = el.getAttribute('src') || '';
        const r = el.getBoundingClientRect();
        const isTopRightAvatar = r.top < 90 && r.right > vw - 140 && r.width <= 52;
        if (
          !isTopRightAvatar &&
          r.width >= 20 &&
          r.height >= 20 &&
          (src.startsWith('blob:') ||
            src.startsWith('data:') ||
            /storage\.googleapis|googleusercontent/i.test(src) ||
            (inComposer && r.top >= vh * 0.22))
        ) {
          count++;
        }
      } else if (tag === 'canvas' && isVisible(el)) {
        const r = el.getBoundingClientRect();
        if (r.width >= 28 && r.height >= 28 && r.top >= vh * 0.25) {
          count++;
        }
      } else if (tag === 'button' && isVisible(el)) {
        const meta = norm(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`);
        const txt = norm(el.innerText || el.textContent || '');
        const isRemoveBtn =
          /\b(remover|remove|excluir|delete|clear|descartar)\b/.test(meta) &&
          (/image|imagem|frame|quadro|asset|anexo|ingredient|media|midia/.test(meta) || inComposer);
        const isComposerCloseIcon = inComposer && /^(close|cancel|x)$/.test(txt);
        if (isRemoveBtn || isComposerCloseIcon) {
          count++;
        }
      } else if (
        inComposer &&
        isVisible(el) &&
        ((el.getAttribute('role') || '').toLowerCase() === 'progressbar' ||
          el.getAttribute('aria-busy') === 'true' ||
          /url\(['"]?(blob:|data:|https:\/\/[^)]*(googleusercontent|storage\.googleapis))/i.test(
            String(el.style?.backgroundImage || window.getComputedStyle(el)?.backgroundImage || '')
          ))
      ) {
        count++;
      }
    }
    return count;
  }

  function hasUploadErrorToast(baseline = null) {
    const snap = collectErrorSnapshot();
    const list = Array.from(snap.messages);
    if (!baseline) return list[0] || '';
    const newMsg = list.find((m) => !baseline.messages.has(m));
    if (newMsg) return newMsg;
    if (snap.count > baseline.count) {
      return list[list.length - 1] || 'Image upload failed.';
    }
    return '';
  }

  function collectErrorSnapshot() {
    const messages = [];
    const all = collectElements(document);
    for (const el of all) {
      if (!isVisible(el)) continue;
      const role = (el.getAttribute?.('role') || '').toLowerCase();
      const cls = String(el.className || '');
      if (
        role !== 'alert' &&
        role !== 'status' &&
        !/snack|toast|error|failed/i.test(cls) &&
        (el.querySelectorAll ? el.querySelectorAll('*').length > 3 : el.childElementCount > 4)
      ) {
        continue;
      }
      const rawTxt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      const txt = norm(rawTxt);
      if (!txt || txt.length > 220) continue;
      if (
        /image upload failed|falha no upload|upload failed|failed to upload|violate our policies|not supported|too small|too large|unusual activity/i.test(
          txt
        )
      ) {
        messages.push(rawTxt);
      }
    }
    return { count: messages.length, messages: new Set(messages) };
  }

  async function waitForAttachmentIncrease(beforeCount, composerRoot, maxWaitMs = 2000, baseline = null) {
    const step = 120;
    const tries = Math.max(1, Math.ceil(maxWaitMs / step));
    for (let i = 0; i < tries; i++) {
      await new Promise((r) => setTimeout(r, step));
      const errMsg = hasUploadErrorToast(baseline);
      if (errMsg) return `error_toast:${errMsg}`;
      if (countAttachmentSignals(composerRoot) > beforeCount) {
        await new Promise((r) => setTimeout(r, 150));
        const lateErr = hasUploadErrorToast(baseline);
        if (lateErr) return `error_toast:${lateErr}`;
        return true;
      }
    }
    return false;
  }

  function detectMagicBytesMime(bytes) {
    if (!bytes || bytes.length < 4) return 'invalid';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      return 'image/heif';
    }
    let head = '';
    for (let i = 0; i < Math.min(24, bytes.length); i++) head += String.fromCharCode(bytes[i]);
    if (/^\s*(<!doctype|<html|<svg|<xml|\{)/i.test(head)) return 'invalid';
    return '';
  }

  function sanitizeFlowFileName(name, outMime) {
    const ext = outMime === 'image/png' ? '.png' : '.jpg';
    const stem = String(name || 'orbiex-imagem')
      .replace(/\.[^.]+$/, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 44);
    return `${stem || 'orbiex-imagem'}${ext}`;
  }

  async function normalizeBlobToFlowCompatible(blob, fileName, mimeType) {
    const safeType = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
    const hasDecoder = typeof createImageBitmap === 'function' || typeof Image !== 'undefined';
    if (hasDecoder && typeof document.createElement === 'function') {
      let bmp = null;
      if (typeof createImageBitmap === 'function') {
        try {
          bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        } catch {
          try {
            bmp = await createImageBitmap(blob);
          } catch {
            bmp = null;
          }
        }
      }
      let drawSource = bmp;
      let imgW = bmp?.width || 0;
      let imgH = bmp?.height || 0;
      if (!drawSource && typeof Image !== 'undefined' && typeof URL?.createObjectURL === 'function') {
        const objUrl = URL.createObjectURL(blob);
        try {
          drawSource = await new Promise((resolve, reject) => {
            const im = new Image();
            im.onload = () => resolve(im);
            im.onerror = () => reject(new Error('decode_failed'));
            im.src = objUrl;
          });
          imgW = drawSource.naturalWidth || drawSource.width || 0;
          imgH = drawSource.naturalHeight || drawSource.height || 0;
        } catch {
          drawSource = null;
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      }

      if (drawSource && imgW >= 16 && imgH >= 16) {
        let targetW = imgW;
        let targetH = imgH;
        const maxEdge = Math.max(imgW, imgH);
        const minEdge = Math.min(imgW, imgH);
        if (maxEdge > 1600) {
          const s = 1600 / maxEdge;
          targetW = Math.round(imgW * s);
          targetH = Math.round(imgH * s);
        } else if (minEdge < 256) {
          const s = Math.min(8, 256 / minEdge);
          targetW = Math.round(imgW * s);
          targetH = Math.round(imgH * s);
        }

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, targetW);
        canvas.height = Math.max(1, targetH);
        const ctx2d = canvas.getContext('2d');
        if (ctx2d) {
          if (safeType !== 'image/png') {
            ctx2d.fillStyle = '#ffffff';
            ctx2d.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx2d.drawImage(drawSource, 0, 0, canvas.width, canvas.height);
          if (bmp && typeof bmp.close === 'function') bmp.close();

          let outType = safeType === 'image/png' ? 'image/png' : 'image/jpeg';
          let outBlob = await new Promise((res) =>
            canvas.toBlob(res, outType, outType === 'image/jpeg' ? 0.92 : undefined)
          );
          if (!outBlob || (outType === 'image/png' && outBlob.size > 2.4 * 1024 * 1024)) {
            outType = 'image/jpeg';
            outBlob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
          }
          if (outBlob && outBlob.size > 0) {
            return { blob: outBlob, safeType: outType, safeName: sanitizeFlowFileName(fileName, outType) };
          }
        }
      } else if (typeof createImageBitmap === 'function' && !drawSource) {
        throw new Error('O arquivo baixado está corrompido ou não é uma imagem válida.');
      }
    }
    return { blob, safeType, safeName: sanitizeFlowFileName(fileName, safeType) };
  }

  function assignFilesToInput(inputEl, file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    const setter =
      window.HTMLInputElement?.prototype &&
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'files')?.set;
    if (setter) {
      setter.call(inputEl, dt.files);
    } else {
      inputEl.files = dt.files;
    }
    inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function getRefBox(el) {
    const r = el?.getBoundingClientRect?.();
    if (r && (r.width > 0 || r.height > 0 || r.top > 0 || r.left > 0)) return r;
    return el?.parentElement?.getBoundingClientRect?.() || null;
  }

  function findBestSingleFileInput(fileInputs, editable) {
    if (!fileInputs.length) return { primary: null, hiddenPortal: null };
    if (!editable) return { primary: fileInputs.length === 1 ? fileInputs[0] : null, hiddenPortal: null };
    // Procura até depth <= 6 no compositor (Angular/Material wrapper)
    const editableAncestors = getDeepAncestors(editable, 6);
    const depthMap = new Map(editableAncestors.map((p, idx) => [p, idx]));
    let best = null;
    let bestDepth = 999;
    for (const inputEl of fileInputs) {
      const inpAncs = getDeepAncestors(inputEl, 6);
      for (const p of inpAncs) {
        if (depthMap.has(p)) {
          const d = depthMap.get(p);
          if (d < bestDepth) {
            bestDepth = d;
            best = inputEl;
          }
          break;
        }
      }
    }
    if (best) return { primary: best, hiddenPortal: null };

    const vh = Math.max(1, window.innerHeight);
    const edBox = getRefBox(editable);
    const lower = fileInputs.find((fi) => {
      const box = getRefBox(fi);
      if (!box) return false;
      if (box.top >= vh * 0.4) return true;
      return Boolean(edBox && Math.abs(box.top - edBox.top) <= 180 && box.top >= vh * 0.28);
    });
    if (lower) return { primary: lower, hiddenPortal: null };

    // Nunca pega input visível do topo/menu lateral (ex: avatar/busca); só portal oculto 0x0 no body/overlay
    const hiddenPortal =
      fileInputs.length <= 2
        ? fileInputs.find((fi) => {
            const box = getRefBox(fi);
            return !box || (box.width <= 2 && box.height <= 2 && box.top <= 2);
          }) || null
        : null;
    return { primary: null, hiddenPortal };
  }

  /**
   * Entrega e anexa UMA ÚNICA imagem diretamente no editor ativo (Google Flow / IA).
   * Trava cross-extension + disparo estritamente único garante zero duplicações.
   */
  async function attachImageToPage(payload) {
    const {
      base64Data,
      mimeType = 'image/jpeg',
      fileName = 'orbiex-produto.jpg',
      promptFieldHint = 'prompt',
      allowDuplicate = false,
    } = payload || {};
    if (!base64Data) {
      return { ok: false, error: 'Dados da imagem ausentes.' };
    }

    const rootEl = document.documentElement || document.body;
    const nowTs = Date.now();
    const inflightAt = Number(rootEl?.getAttribute?.('data-orbiex-attach-inflight') || '0');
    if (inflightAt && nowTs - inflightAt < 10000) {
      return {
        ok: true,
        attached: true,
        deduped: true,
        method: 'deduped_inflight',
        fileName,
        message: 'Imagem já está sendo anexada no Google Flow (protegida contra duplicação).',
      };
    }

    const attachSig = `${fileName}|${String(base64Data).length}|${String(base64Data).slice(0, 24)}`;
    const lastRaw = rootEl?.getAttribute?.('data-orbiex-last-attach') || '';
    if (!allowDuplicate && lastRaw) {
      const sep = lastRaw.indexOf('::');
      const lastTs = Number(sep >= 0 ? lastRaw.slice(0, sep) : '0');
      const lastSig = sep >= 0 ? lastRaw.slice(sep + 2) : '';
      if (lastSig === attachSig && nowTs - lastTs < 6500) {
        return {
          ok: true,
          attached: true,
          deduped: true,
          method: 'deduped_recent',
          fileName,
          message: `Imagem "${fileName}" já foi entregue uma única vez no Google Flow.`,
        };
      }
    }

    rootEl?.setAttribute?.('data-orbiex-attach-inflight', String(nowTs));

    try {
      let file;
      try {
        const bytes = base64ToUint8Array(base64Data);
        const magic = detectMagicBytesMime(bytes);
        if (magic === 'invalid') {
          return {
            ok: false,
            invalidImage: true,
            fileName,
            error: 'O arquivo baixado retornou HTML/texto em vez de uma imagem válida.',
          };
        }
        const rawType = magic || (mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg');
        const rawBlob = new Blob([bytes], { type: rawType });
        if ((magic === 'image/jpeg' || magic === 'image/png') && bytes.length >= 512 && bytes.length <= 4 * 1024 * 1024) {
          file = new File([rawBlob], sanitizeFlowFileName(fileName, magic), {
            type: magic,
            lastModified: Date.now(),
          });
        } else {
          const normImg = await normalizeBlobToFlowCompatible(rawBlob, fileName, rawType);
          file = new File([normImg.blob], normImg.safeName, {
            type: normImg.safeType,
            lastModified: Date.now(),
          });
        }
      } catch (err) {
        return {
          ok: false,
          invalidImage: true,
          fileName,
          error: `Falha ao validar imagem: ${err?.message || err}`,
        };
      }

      const all = collectElements(document);
      const editableMatch = findBestInputLocalScored(promptFieldHint || 'prompt', '');
      const editable = editableMatch?.el || null;
      const editableAncs = editable ? getDeepAncestors(editable, 4) : [];
      const composerRoot = editableAncs[Math.min(2, editableAncs.length - 1)] || editable?.parentElement || null;
      const beforeCount = countAttachmentSignals(composerRoot);
      const errSnap = collectErrorSnapshot();
      const baselineErrorMsgs = { count: errSnap.count, messages: errSnap.messages };

      const fileInputs = all.filter((el) => {
        if ((el.tagName || '').toLowerCase() !== 'input') return false;
        if ((el.getAttribute('type') || '').toLowerCase() !== 'file') return false;
        if (el.disabled) return false;
        const accept = (el.getAttribute('accept') || '').toLowerCase();
        return !accept || accept.includes('image') || accept.includes('*');
      });

      const { primary: bestInput, hiddenPortal: hiddenPortalInput } = findBestSingleFileInput(fileInputs, editable);

      // Caminho 1 (input[type="file"] dentro do próprio chat): só encerra aqui se a UI do chat realmente confirmar subida!
      if (bestInput) {
        try {
          assignFilesToInput(bestInput, file);
          const outcome = await waitForAttachmentIncrease(beforeCount, composerRoot, 1400, baselineErrorMsgs);
          if (typeof outcome === 'string' && outcome.startsWith('error_toast:')) {
            return {
              ok: false,
              uploadRejectedByFlow: true,
              fileName: file.name,
              error: `Google Flow recusou "${file.name}": ${outcome.slice(12)}`,
            };
          }
          if (outcome === true) {
            rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
            if (editable) highlightElement(editable, '1 imagem anexada no chat do Flow!');
            else flashHudStatus('1 imagem anexada no Flow!');
            return {
              ok: true,
              attached: true,
              previewDetected: true,
              method: 'file_input',
              fileName: file.name,
              message: 'Imagem anexada 1 única vez no chat do Google Flow.',
            };
          }
          try {
            bestInput.value = '';
          } catch {
            /* ignore */
          }
        } catch {
          /* segue para Drop no chat */
        }
      }

      // Caminho 2 (Paste direto no campo editável do chat — canal isolado PROMPT_BOX_PASTE, zero duplo drop)
      let didPaste = false;
      if (editable) {
        try {
          simulateRealClick(editable);
          if (typeof editable.focus === 'function') editable.focus();
          await new Promise((r) => setTimeout(r, 25));
          const dtPaste = new DataTransfer();
          dtPaste.items.add(file);
          editable.dispatchEvent(
            new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              composed: true,
              clipboardData: dtPaste,
            })
          );
          didPaste = true;
          const outcome = await waitForAttachmentIncrease(beforeCount, composerRoot, 2600, baselineErrorMsgs);
          if (typeof outcome === 'string' && outcome.startsWith('error_toast:')) {
            return {
              ok: false,
              uploadRejectedByFlow: true,
              fileName: file.name,
              error: `Google Flow recusou "${file.name}": ${outcome.slice(12)}`,
            };
          }
          if (outcome === true) {
            rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
            highlightElement(editable, '1 imagem colada no chat do Flow!');
            return {
              ok: true,
              attached: true,
              previewDetected: true,
              method: 'paste',
              fileName: file.name,
              message: 'Imagem colada 1 única vez no chat do Google Flow.',
            };
          }
        } catch {
          /* segue para Drop */
        }
      }

      // Caminho 3 (Drag & Drop direto NO CHAT do Google Flow — somente se paste não confirmou sinal)
      const scopedList = composerRoot ? collectElements(composerRoot) : all;
      const explicitDropZone = scopedList.find((el) => {
        const tag = (el.tagName || '').toLowerCase();
        if (tag === 'button' || isClickable(el)) return false;
        const meta = `${el.getAttribute?.('data-testid') || ''} ${el.className || ''}`;
        if (/dropdown|backdrop/i.test(meta)) return false;
        return /\b(drop[-_]?zone|drop[-_]?area|drop[-_]?target|file[-_]?drop|dropzone|droparea)\b/i.test(meta);
      });
      const outerComposer =
        editableAncs[Math.min(3, editableAncs.length - 1)] || composerRoot || document.querySelector('main');
      const dropTargets = [explicitDropZone, editable, outerComposer !== editable ? outerComposer : null].filter(Boolean);

      let didDrop = false;
      let bubbledToOuter = false;
      for (const dropTarget of dropTargets) {
        if (dropTarget === outerComposer && bubbledToOuter) break;
        let seenOnOuter = false;
        const watchOuterDrop = () => {
          seenOnOuter = true;
        };
        if (dropTarget === editable && outerComposer && outerComposer !== editable && typeof outerComposer.addEventListener === 'function') {
          outerComposer.addEventListener('drop', watchOuterDrop, { once: true });
        }
        try {
          if (editable) {
            simulateRealClick(editable);
            if (typeof editable.focus === 'function') editable.focus();
            await new Promise((r) => setTimeout(r, 25));
          }
          const r = dropTarget.getBoundingClientRect?.() || { left: 200, top: 500, width: 400, height: 80 };
          const clientX = Math.round(r.left + Math.max(8, (r.width || 40) / 2));
          const clientY = Math.round(r.top + Math.max(8, (r.height || 40) / 2));
          const dtDrop = new DataTransfer();
          dtDrop.items.add(file);
          for (const evType of ['dragenter', 'dragover', 'drop']) {
            dropTarget.dispatchEvent(
              new DragEvent(evType, {
                bubbles: true,
                cancelable: true,
                composed: true,
                clientX,
                clientY,
                dataTransfer: dtDrop,
              })
            );
          }
          didDrop = true;
          if (seenOnOuter) bubbledToOuter = true;
          const outcome = await waitForAttachmentIncrease(
            beforeCount,
            composerRoot,
            seenOnOuter ? 2600 : 1200,
            baselineErrorMsgs
          );
          if (typeof outcome === 'string' && outcome.startsWith('error_toast:')) {
            return {
              ok: false,
              uploadRejectedByFlow: true,
              fileName: file.name,
              error: `Google Flow recusou "${file.name}": ${outcome.slice(12)}`,
            };
          }
          if (outcome === true) {
            rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
            highlightElement(editable || dropTarget, '1 imagem solta no chat do Flow!');
            return {
              ok: true,
              attached: true,
              previewDetected: true,
              method: 'drop',
              fileName: file.name,
              message: 'Imagem enviada 1 única vez dentro do chat do Google Flow.',
            };
          }
        } catch {
          /* segue para o próximo alvo se o anterior não confirmou sinal */
        } finally {
          if (dropTarget === editable && outerComposer && outerComposer !== editable && typeof outerComposer.removeEventListener === 'function') {
            outerComposer.removeEventListener('drop', watchOuterDrop);
          }
        }
      }

      // Caminho 4: se Flow estiver em "Texto para vídeo", solta no slot de frame visível ou troca para "Frames"/"Ingredientes" 1 vez
      const vhNow = Math.max(1, window.innerHeight);
      const frameSlot = all.find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top < vhNow * 0.4) return false;
        const lbl = norm(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`);
        return /\b(primeiro quadro|start frame|add start frame|adicionar imagem|add image|add frame|add_photo_alternate)\b/.test(
          lbl
        );
      });
      if (frameSlot) {
        try {
          const dtSlot = new DataTransfer();
          dtSlot.items.add(file);
          for (const evType of ['dragenter', 'dragover', 'drop']) {
            frameSlot.dispatchEvent(
              new DragEvent(evType, { bubbles: true, cancelable: true, composed: true, dataTransfer: dtSlot })
            );
          }
          if ((await waitForAttachmentIncrease(beforeCount, composerRoot, 1000)) === true) {
            rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
            return {
              ok: true,
              attached: true,
              previewDetected: true,
              method: 'frame_slot_drop',
              fileName: file.name,
              message: 'Imagem enviada 1 única vez no slot de frame do Google Flow.',
            };
          }
        } catch {
          /* segue */
        }
      }

      const modeSwitchBtn = all.find((el) => {
        const tag = (el.tagName || '').toLowerCase();
        const role = (el.getAttribute('role') || '').toLowerCase();
        if (tag !== 'button' && role !== 'tab' && role !== 'combobox') return false;
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top < vhNow * 0.4) return false;
        const txt = norm(`${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''}`);
        return /\b(frames|frames para video|frames to video|imagem para video|image to video|ingredientes|ingredients)\b/.test(
          txt
        );
      });
      if (modeSwitchBtn) {
        try {
          simulateRealClick(modeSwitchBtn);
          await new Promise((r) => setTimeout(r, 380));
          const allAfter = collectElements(document);
          const afterInputs = allAfter.filter((el) => {
            if ((el.tagName || '').toLowerCase() !== 'input') return false;
            if ((el.getAttribute('type') || '').toLowerCase() !== 'file' || el.disabled) return false;
            const ac = (el.getAttribute('accept') || '').toLowerCase();
            return !ac || ac.includes('image') || ac.includes('*');
          });
          const afterPick = findBestSingleFileInput(afterInputs, editable);
          const newInput = afterPick.primary || afterPick.hiddenPortal;
          if (newInput) {
            assignFilesToInput(newInput, file);
            if ((await waitForAttachmentIncrease(beforeCount, composerRoot, 1000)) === true) {
              rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
              return {
                ok: true,
                attached: true,
                previewDetected: true,
                method: 'frames_file_input',
                fileName: file.name,
                message: 'Modo Frames aberto e imagem anexada 1 única vez no Google Flow.',
              };
            }
          }
        } catch {
          /* segue */
        }
      }

      if (hiddenPortalInput) {
        try {
          assignFilesToInput(hiddenPortalInput, file);
          const outcome = await waitForAttachmentIncrease(beforeCount, composerRoot, 1200, baselineErrorMsgs);
          if (typeof outcome === 'string' && outcome.startsWith('error_toast:')) {
            return {
              ok: false,
              uploadRejectedByFlow: true,
              fileName: file.name,
              error: `Google Flow recusou "${file.name}": ${outcome.slice(12)}`,
            };
          }
          if (outcome === true) {
            rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
            return {
              ok: true,
              attached: true,
              previewDetected: true,
              method: 'portal_file_input',
              fileName: file.name,
              message: 'Imagem anexada 1 única vez no Google Flow.',
            };
          }
        } catch {
          /* segue */
        }
      }

      let copiedToClipboard = false;
      try {
        if (document.hasFocus?.() && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
          const pngPrep = await normalizeBlobToFlowCompatible(file, file.name, file.type);
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPrep.blob })]);
          copiedToClipboard = true;
        }
      } catch {
        copiedToClipboard = false;
      }

      if (didDrop || didPaste) {
        rootEl?.setAttribute?.('data-orbiex-last-attach', `${Date.now()}::${attachSig}`);
      }

      return {
        ok: Boolean(editable || bestInput),
        attached: false,
        previewDetected: false,
        copiedToClipboard,
        method: didPaste ? 'paste_unconfirmed' : didDrop ? 'drop_unconfirmed' : 'none',
        fileName: file.name,
        message: !editable
          ? 'Abra o Novo projeto no Google Flow para ativar o chat antes de enviar a imagem.'
          : copiedToClipboard
          ? 'Tentei soltar no chat do Flow e deixei a imagem copiada — se a miniatura não aparecer no chat, clique no campo e aperte Cmd+V / Ctrl+V (ou selecione Frames/Ingredientes no Flow).'
          : 'Tentei enviar a imagem para o chat do Flow, mas o editor não confirmou a miniatura na tela. Confira se o Flow está em Frames/Ingredientes.',
      };
    } finally {
      rootEl?.removeAttribute?.('data-orbiex-attach-inflight');
    }
  }

  async function executeLegacyDomAction(payload) {
    const cmd = String(payload?.command || 'click').toLowerCase();

    if (cmd === 'scan') {
      const scan = scanScreenForVision(false);
      const availableButtons = (scan.elements || [])
        .slice(0, 30)
        .map((e) => `[${e.region}] ${e.kind === 'input' ? '(Campo) ' : ''}${e.label}`);
      return {
        ok: true,
        availableButtons,
        message: availableButtons.length
          ? `Elementos visíveis na tela: ${availableButtons.join('; ')}`
          : 'Nenhum elemento interativo visível no momento.',
      };
    }

    if (cmd === 'scroll') {
      const dir = String(payload?.direction || 'down').toLowerCase();
      const delta = Math.round(window.innerHeight * 0.72);
      if (dir === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
      else if (dir === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
      else window.scrollBy({ top: dir === 'up' ? -delta : delta, behavior: 'smooth' });
      flashHudStatus(`Rolando página (${dir === 'up' ? 'acima' : 'abaixo'})`);
      return { ok: true, message: `Página rolada para ${dir === 'up' ? 'cima' : 'baixo'}.` };
    }

    if (cmd === 'type') {
      const text = String(payload?.text || '').trim();
      const target = payload?.target || '';
      const spatial = payload?.spatialHint || '';

      // Se o usuário pediu um canto específico onde há um botão de chat fechado, abre primeiro
      if (spatial) {
        const before = new Set(collectElements(document).filter((el) => isEditableElement(el) && isVisible(el)));
        const existingInRegion = Array.from(before).find((el) => {
          const r = el.getBoundingClientRect();
          const xPct = ((r.left + r.width / 2) / Math.max(1, window.innerWidth)) * 100;
          const yPct = ((r.top + r.height / 2) / Math.max(1, window.innerHeight)) * 100;
          return scoreSpatialHint(spatial, xPct, yPct) >= 45;
        });
        if (!existingInRegion) {
          const triggerBtn = findBestClickableLocal(target || 'chat', spatial);
          if (triggerBtn) {
            simulateRealClick(triggerBtn.el);
            await new Promise((r) => setTimeout(r, 380));
          }
        }
      }

      const inputEl = findBestInputLocal(target, spatial);
      if (!inputEl) return { ok: false, error: 'Campo de texto não encontrado.' };
      highlightElement(inputEl, 'Digitando...');
      simulateRealClick(inputEl);
      await new Promise((r) => setTimeout(r, 120));
      setInputValueReal(inputEl, text);
      if (payload?.clickAfter) {
        await new Promise((r) => setTimeout(r, 220));
        const afterBtn = findBestClickableLocal(payload.clickAfter, spatial);
        if (afterBtn) simulateRealClick(afterBtn.el);
      } else if (payload?.pressEnter) {
        await new Promise((r) => setTimeout(r, 150));
        simulateEnterKey(inputEl);
      }
      return { ok: true, message: 'Texto digitado com sucesso.' };
    }

    const match = findBestClickableLocal(payload?.target || '', payload?.spatialHint || '');
    if (!match) return { ok: false, error: `Botão "${payload?.target}" não localizado.` };
    highlightElement(match.el, `Clicou: ${match.label.slice(0, 24)}`);
    simulateRealClick(match.el);
    return { ok: true, clickedLabel: match.label, message: `Botão "${match.label}" clicado.` };
  }

  ensureHud();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureHud);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'ORBIEX_SCAN_SOM') {
      try {
        sendResponse(scanScreenForVision(Boolean(msg.payload?.showBadges)));
      } catch (err) {
        sendResponse({ elements: [], error: String(err) });
      }
      return false;
    }

    if (msg?.type === 'ORBIEX_CLEAR_SOM') {
      clearSomOverlay();
      sendResponse({ ok: true });
      return false;
    }

    if (msg?.type === 'ORBIEX_EXECUTE_GROUNDED') {
      executeGroundedAction(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    if (msg?.type === 'ORBIEX_FAST_ACTION') {
      executeFastLocalAction(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, tryVision: true, error: err?.message || String(err) }));
      return true;
    }

    if (msg?.type === 'ORBIEX_ATTACH_IMAGE') {
      attachImageToPage(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    if (msg?.type === 'ORBIEX_DOM_ACTION') {
      executeLegacyDomAction(msg.payload)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
      return true;
    }

    return false;
  });
})();
