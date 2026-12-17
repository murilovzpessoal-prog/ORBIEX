import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeCatalogImage } from '../imageMemory';
import {
  Check,
  Copy,
  Crown,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Film,
  Globe,
  ImagePlus,
  Link2,
  Loader2,
  Mail,
  Package,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  User,
  UserPlus,
  Users,
  Video,
  Lock,
  X,
} from 'lucide-react';
import type { ViewId } from '../data';
import {
  ADMIN_EMAIL,
  buildAdminHeaders,
  isCurrentUserAdmin,
} from '../adminConfig';
import {
  getProductMarketMeta,
  normalizeProductLink,
  PRODUCT_MARKETS,
  useProducts,
  type ProductCountry,
} from '../productsStore';
import {
  isImgurPageUrl,
  normalizePromptMediaUrl,
  resolveRemoteVideoUrl,
  usePrompts,
} from '../promptsStore';
import { PromptVideo } from '../PromptVideo';
import { supabase } from '../../lib/supabaseClient';
import { copyText } from '../clipboard';
import { compressImageFile } from '../imageMemory';

interface AdminUserItem {
  email: string;
  name: string;
  status: string;
  platform: string;
  updated_at: string;
}

async function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Arquivo inválido ou formato de imagem não suportado.'));
      img.onload = () => {
        const maxSide = 820;
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function AdmView({ onNavigate }: { onNavigate: (v: ViewId) => void }) {
  const isAdmin = isCurrentUserAdmin();
  const {
    products,
    globalProducts,
    hiddenBaseIds,
    categories: productCategories,
    hiddenFilters: hiddenProductFilters,
    loadingGlobal,
    refreshGlobal,
    publishGlobalProduct,
    removeGlobalProduct,
    restoreHiddenBaseProducts,
    createGlobalProductFilter,
    removeGlobalProductFilter,
    restoreHiddenProductFilters,
  } = useProducts();

  const {
    prompts,
    globalPrompts,
    hiddenBaseIds: hiddenBasePromptIds,
    categories: promptCategories,
    hiddenFilters: hiddenPromptFilters,
    loadingGlobal: loadingGlobalPrompts,
    refreshGlobal: refreshGlobalPrompts,
    publishGlobalPrompt,
    removeGlobalPrompt,
    restoreHiddenBasePrompts,
    uploadGlobalMediaFile,
    createGlobalPromptFilter,
    removeGlobalPromptFilter,
    restoreHiddenPromptFilters,
  } = usePrompts();

  // ── Aba Produto Global ─────────────────────────────────────────────
  const [prodName, setProdName] = useState('');
  const [prodCountry, setProdCountry] = useState<ProductCountry>('Brasil');
  const [prodPrice, setProdPrice] = useState('');
  const [prodLink, setProdLink] = useState('');
  const [prodImage, setProdImage] = useState('');
  const [prodCategory, setProdCategory] = useState<string>('Fitness');
  const [prodCustomCatInput, setProdCustomCatInput] = useState('');
  const [showInlineNewProdFilter, setShowInlineNewProdFilter] = useState(false);
  const [prodFilterInput, setProdFilterInput] = useState('');
  const [prodFilterBusy, setProdFilterBusy] = useState(false);
  const [prodListScope, setProdListScope] = useState<'admin' | 'all'>('admin');
  const [prodListSearch, setProdListSearch] = useState('');
  const [prodCommission, setProdCommission] = useState('20%');
  const [imageMode, setImageMode] = useState<'upload' | 'url'>('upload');
  const [isDragging, setIsDragging] = useState(false);
  const [prodBusy, setProdBusy] = useState(false);
  const [prodNotice, setProdNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [deletingProdId, setDeletingProdId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Aba Prompt Global (Vídeo OU Imagem de Referência + Filtros) ────
  const [promptItemKind, setPromptItemKind] = useState<'video' | 'image'>('video');
  const [promptVideoInputMode, setPromptVideoInputMode] = useState<'url' | 'upload'>('url');
  const [promptRefImageMode, setPromptRefImageMode] = useState<'upload' | 'url'>('upload');
  const [promptVideoUrl, setPromptVideoUrl] = useState('');
  const [promptRefImageUrl, setPromptRefImageUrl] = useState('');
  const [promptAsReference, setPromptAsReference] = useState(true);
  const [promptMediaUploading, setPromptMediaUploading] = useState(false);
  const [resolvedPreviewUrl, setResolvedPreviewUrl] = useState('');
  const [promptVideoStatus, setPromptVideoStatus] = useState<'idle' | 'resolving' | 'ready' | 'error'>('idle');
  const [promptTitle, setPromptTitle] = useState('');
  const [promptText, setPromptText] = useState('');
  const [promptCategory, setPromptCategory] = useState<string>('Animações');
  const [showInlineNewPromptFilter, setShowInlineNewPromptFilter] = useState(false);
  const [promptCustomCatInput, setPromptCustomCatInput] = useState('');
  const [promptFilterInput, setPromptFilterInput] = useState('');
  const [promptFilterBusy, setPromptFilterBusy] = useState(false);
  const [promptListScope, setPromptListScope] = useState<'admin' | 'all'>('admin');
  const [promptListSearch, setPromptListSearch] = useState('');
  const [promptDescription, setPromptDescription] = useState('');
  const [promptBusy, setPromptBusy] = useState(false);
  const [promptNotice, setPromptNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [deletingPromptId, setDeletingPromptId] = useState<string | null>(null);
  const promptVideoFileInputRef = useRef<HTMLInputElement>(null);
  const promptRefImageInputRef = useRef<HTMLInputElement>(null);

  // ── Aba Usuário Manual ─────────────────────────────────────────────
  const [userName, setUserName] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [userPassword, setUserPassword] = useState('');
  const [showUserPwd, setShowUserPwd] = useState(false);
  const [userBusy, setUserBusy] = useState(false);
  const [userNotice, setUserNotice] = useState<{
    ok: boolean;
    text: string;
    creds?: { email: string; password: string };
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const [usersList, setUsersList] = useState<AdminUserItem[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [revokingEmail, setRevokingEmail] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    setUsersLoading(true);
    try {
      try {
        const headers = await buildAdminHeaders();
        const res = await fetch('/api/admin?action=list_users&t=' + Date.now(), {
          headers,
          cache: 'no-store',
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success && Array.isArray(json.users)) {
          setUsersList(json.users);
          return;
        }
      } catch {
        /* fallback Supabase direto */
      }

      const merged = new Map<string, AdminUserItem>();
      const { data: manualRows } = await supabase
        .from('profiles')
        .select('user_email, name, avatar_url, updated_at')
        .like('user_email', 'orbiex_manual_user::%')
        .order('updated_at', { ascending: false })
        .limit(100);

      for (const r of manualRows || []) {
        if (!r?.avatar_url) continue;
        try {
          const parsed = JSON.parse(r.avatar_url);
          if (parsed?.email) {
            const em = String(parsed.email).toLowerCase();
            merged.set(em, {
              email: em,
              name: parsed.name || r.name || em.split('@')[0],
              status: parsed.status || 'approved',
              platform: parsed.platform || 'admin_manual',
              updated_at: r.updated_at || new Date().toISOString(),
            });
          }
        } catch {
          /* ignore */
        }
      }

      const { data: buyers } = await supabase
        .from('authorized_buyers')
        .select('email, name, status, platform, updated_at')
        .order('updated_at', { ascending: false })
        .limit(100);

      for (const b of buyers || []) {
        const em = String(b.email || '').trim().toLowerCase();
        if (!em) continue;
        merged.set(em, {
          email: em,
          name: b.name || merged.get(em)?.name || em.split('@')[0],
          status: b.status || 'approved',
          platform: b.platform || 'cakto',
          updated_at: b.updated_at || new Date().toISOString(),
        });
      }

      setUsersList(Array.from(merged.values()));
    } finally {
      setUsersLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadUsers();
    void refreshGlobal(true);
    void refreshGlobalPrompts(true);
  }, [loadUsers, refreshGlobal, refreshGlobalPrompts]);

  const handleImageFile = async (file?: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setProdNotice({ ok: false, text: 'Selecione apenas arquivos de imagem (JPG, PNG ou WebP).' });
      return;
    }
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      setProdImage(dataUrl);
      setProdNotice(null);
    } catch (err) {
      setProdNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Erro ao processar a imagem.',
      });
    }
  };

  const selectedMarket = getProductMarketMeta(prodCountry);
  const hideProdPrice = selectedMarket.hidePrice;

  const handlePublishProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setProdNotice(null);
    if (!prodImage.trim()) {
      setProdNotice({ ok: false, text: 'Adicione ou cole a imagem do produto antes de publicar.' });
      return;
    }
    if (!prodName.trim() || (!hideProdPrice && !prodPrice.trim()) || !prodLink.trim()) {
      setProdNotice({
        ok: false,
        text: hideProdPrice
          ? 'Preencha nome e link do produto.'
          : 'Preencha nome, valor e link do produto.',
      });
      return;
    }

    const effectiveProdCategory =
      showInlineNewProdFilter && prodCustomCatInput.trim()
        ? prodCustomCatInput.trim()
        : prodCategory;

    setProdBusy(true);
    try {
      const result = await publishGlobalProduct({
        name: prodName,
        image: prodImage,
        price: hideProdPrice ? '' : prodPrice,
        link: prodLink,
        category: effectiveProdCategory,
        country: selectedMarket.country,
        language: selectedMarket.language,
        commissionRate: prodCommission,
      });

      if (!result.ok) {
        setProdNotice({ ok: false, text: result.error || 'Não foi possível publicar o produto.' });
        return;
      }

      if (showInlineNewProdFilter && prodCustomCatInput.trim()) {
        setProdCategory(effectiveProdCategory);
        setProdCustomCatInput('');
        setShowInlineNewProdFilter(false);
      }

      setProdNotice({
        ok: true,
        text: `Produto "${result.product?.name}" (${effectiveProdCategory} • ${selectedMarket.flag} ${selectedMarket.badgeText}) publicado! Ele já aparece para todos na aba Produtos.`,
      });
      setProdName('');
      setProdPrice('');
      setProdLink('');
      setProdImage('');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } finally {
      setProdBusy(false);
    }
  };

  const handleDeleteGlobalProduct = async (id: string) => {
    setDeletingProdId(id);
    try {
      const res = await removeGlobalProduct(id);
      if (!res.ok) {
        setProdNotice({ ok: false, text: res.error || 'Falha ao remover produto.' });
      }
    } finally {
      setDeletingProdId(null);
    }
  };

  const handleCreateProductFilter = async () => {
    const clean = prodFilterInput.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    setProdFilterBusy(true);
    try {
      const res = await createGlobalProductFilter(clean);
      if (!res.ok) {
        setProdNotice({ ok: false, text: res.error || 'Não foi possível criar o filtro.' });
        return;
      }
      setProdCategory(res.name || clean);
      setProdFilterInput('');
      setProdNotice({ ok: true, text: `Filtro "${res.name || clean}" criado e liberado para todos em Produtos!` });
    } finally {
      setProdFilterBusy(false);
    }
  };

  const handleRemoveProductFilter = async (name: string) => {
    setProdFilterBusy(true);
    try {
      const res = await removeGlobalProductFilter(name);
      if (!res.ok) {
        setProdNotice({ ok: false, text: res.error || 'Não foi possível remover o filtro.' });
        return;
      }
      if (prodCategory.toLowerCase() === name.toLowerCase()) {
        const nextCat = productCategories.find((c) => c.toLowerCase() !== name.toLowerCase()) || 'Fitness';
        setProdCategory(nextCat);
      }
    } finally {
      setProdFilterBusy(false);
    }
  };

  const handlePromptVideoFile = async (file?: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('video/') && !/\.(mp4|webm|mov|m4v)$/i.test(file.name)) {
      setPromptNotice({ ok: false, text: 'Selecione um arquivo de vídeo (MP4, WebM ou MOV).' });
      return;
    }
    setPromptNotice(null);
    setPromptMediaUploading(true);
    setPromptVideoStatus('resolving');
    try {
      const res = await uploadGlobalMediaFile(file);
      if (!res.ok || !res.mediaUrl) {
        setPromptVideoStatus('error');
        setPromptNotice({ ok: false, text: res.error || 'Erro ao enviar o vídeo.' });
        return;
      }
      setPromptVideoUrl(res.mediaUrl);
      setResolvedPreviewUrl(res.mediaUrl);
      setPromptVideoStatus('idle');
    } finally {
      setPromptMediaUploading(false);
    }
  };

  const handlePromptRefImageFile = async (file?: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setPromptNotice({ ok: false, text: 'Selecione uma imagem (JPG, PNG ou WebP).' });
      return;
    }
    setPromptNotice(null);
    setPromptMediaUploading(true);
    try {
      const res = await uploadGlobalMediaFile(file);
      if (res.ok && res.mediaUrl) {
        setPromptRefImageUrl(res.mediaUrl);
      } else {
        const fallback = await compressImageFile(file, 960, 0.85);
        setPromptRefImageUrl(fallback);
      }
    } catch (err) {
      setPromptNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Erro ao processar a imagem de referência.',
      });
    } finally {
      setPromptMediaUploading(false);
    }
  };

  const handleCreatePromptFilter = async () => {
    const clean = promptFilterInput.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    setPromptFilterBusy(true);
    try {
      const res = await createGlobalPromptFilter(clean);
      if (!res.ok) {
        setPromptNotice({ ok: false, text: res.error || 'Não foi possível criar o filtro.' });
        return;
      }
      setPromptCategory(res.name || clean);
      setPromptFilterInput('');
      setPromptNotice({ ok: true, text: `Filtro "${res.name || clean}" criado na Biblioteca de Prompts para todos os usuários!` });
    } finally {
      setPromptFilterBusy(false);
    }
  };

  const handleRemovePromptFilter = async (name: string) => {
    setPromptFilterBusy(true);
    try {
      const res = await removeGlobalPromptFilter(name);
      if (!res.ok) {
        setPromptNotice({ ok: false, text: res.error || 'Não foi possível remover o filtro.' });
        return;
      }
      if (promptCategory.toLowerCase() === name.toLowerCase()) {
        const nextCat = promptCategories.find((c) => c.toLowerCase() !== name.toLowerCase()) || 'Animações';
        setPromptCategory(nextCat);
      }
    } finally {
      setPromptFilterBusy(false);
    }
  };

  useEffect(() => {
    const raw = promptVideoUrl.trim();
    if (!raw || raw.startsWith('/api/prompts?') || raw.startsWith('data:video/')) {
      setResolvedPreviewUrl(raw);
      setPromptVideoStatus('idle');
      return;
    }

    let cancelled = false;
    const quick = normalizePromptMediaUrl(raw);
    if (!isImgurPageUrl(raw) && !isImgurPageUrl(quick) && !/\.gifv(\?|$)/i.test(raw)) {
      setResolvedPreviewUrl(quick);
      setPromptVideoStatus('idle');
      return;
    }

    setPromptVideoStatus('resolving');
    const timer = setTimeout(() => {
      void resolveRemoteVideoUrl(raw).then((res) => {
        if (cancelled) return;
        if (res.ok && res.mediaUrl && !isImgurPageUrl(res.mediaUrl)) {
          setResolvedPreviewUrl(res.mediaUrl);
          setPromptVideoStatus('idle');
        } else {
          setResolvedPreviewUrl('');
          setPromptVideoStatus('error');
        }
      });
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [promptVideoUrl]);

  const handlePublishPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    setPromptNotice(null);
    const effectiveFilterCategory =
      showInlineNewPromptFilter && promptCustomCatInput.trim()
        ? promptCustomCatInput.trim()
        : promptCategory;

    if (!effectiveFilterCategory) {
      setPromptNotice({ ok: false, text: 'Escolha ou crie um filtro/categoria.' });
      return;
    }

    const activeMediaUrl =
      promptItemKind === 'image' ? promptRefImageUrl.trim() : (resolvedPreviewUrl || promptVideoUrl).trim();

    if (!activeMediaUrl) {
      setPromptNotice({
        ok: false,
        text:
          promptItemKind === 'image'
            ? 'Suba ou cole a URL da imagem de referência.'
            : 'Envie o vídeo ou cole a URL do vídeo hospedado para o card.',
      });
      return;
    }
    if (!promptTitle.trim()) {
      setPromptNotice({ ok: false, text: 'Preencha o nome do card.' });
      return;
    }
    if (promptItemKind === 'video' && !promptText.trim()) {
      setPromptNotice({ ok: false, text: 'Cole o texto do prompt.' });
      return;
    }

    setPromptBusy(true);
    try {
      const res = await publishGlobalPrompt({
        title: promptTitle,
        mediaUrl: activeMediaUrl,
        prompt: promptText,
        filterCategory: effectiveFilterCategory,
        description: promptDescription,
        mediaType: promptItemKind,
        isReference: promptItemKind === 'image' ? promptAsReference : false,
      });
      if (!res.ok) {
        setPromptNotice({ ok: false, text: res.error || 'Não foi possível publicar.' });
        return;
      }
      if (showInlineNewPromptFilter && promptCustomCatInput.trim()) {
        setPromptCategory(effectiveFilterCategory);
        setPromptCustomCatInput('');
        setShowInlineNewPromptFilter(false);
      }
      setPromptNotice({
        ok: true,
        text:
          promptItemKind === 'image'
            ? `Imagem de referência "${res.promptCard?.title}" publicada no filtro "${effectiveFilterCategory}" para todos os usuários!`
            : `Prompt "${res.promptCard?.title}" publicado no filtro "${effectiveFilterCategory}" para todos na Biblioteca de Prompts!`,
      });
      setPromptVideoUrl('');
      setPromptRefImageUrl('');
      setResolvedPreviewUrl('');
      setPromptTitle('');
      setPromptText('');
      setPromptDescription('');
      setPromptVideoStatus('idle');
      if (promptVideoFileInputRef.current) promptVideoFileInputRef.current.value = '';
      if (promptRefImageInputRef.current) promptRefImageInputRef.current.value = '';
    } finally {
      setPromptBusy(false);
    }
  };

  const handleDeleteGlobalPrompt = async (id: string) => {
    setDeletingPromptId(id);
    try {
      const res = await removeGlobalPrompt(id);
      if (!res.ok) {
        setPromptNotice({ ok: false, text: res.error || 'Falha ao remover prompt.' });
      }
    } finally {
      setDeletingPromptId(null);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setUserNotice(null);
    setCopiedCreds(false);

    const cleanEmail = userEmail.trim().toLowerCase();
    const cleanPass = userPassword.trim();
    const cleanName = userName.trim();

    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      setUserNotice({ ok: false, text: 'Digite um e-mail válido para cadastrar.' });
      return;
    }
    if (cleanPass.length < 3) {
      setUserNotice({ ok: false, text: 'A senha deve ter pelo menos 3 caracteres.' });
      return;
    }

    setUserBusy(true);
    try {
      const headers = await buildAdminHeaders();
      let created = false;
      let createdUser: AdminUserItem | null = null;
      let serverErr = '';

      try {
        const res = await fetch('/api/admin', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'create_user',
            email: cleanEmail,
            password: cleanPass,
            name: cleanName,
            adminEmail: headers['x-orbiex-admin-email'],
            adminSecret: headers['x-orbiex-admin-secret'],
          }),
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success && json.user) {
          created = true;
          createdUser = json.user;
        } else if (json?.error) {
          serverErr = json.error;
        }
      } catch {
        /* fallback Supabase direto */
      }

      if (!created) {
        const displayName =
          cleanName.length >= 2
            ? cleanName
            : cleanEmail.split('@')[0].replace(/[._-]/g, ' ').trim();
        const nowIso = new Date().toISOString();

        await supabase.from('authorized_buyers').upsert(
          {
            email: cleanEmail,
            name: displayName,
            status: 'approved',
            platform: 'admin_manual',
            updated_at: nowIso,
          },
          { onConflict: 'email' }
        );

        await supabase.from('profiles').upsert(
          {
            user_email: `orbiex_claimed::${cleanEmail}`,
            name: 'claimed',
            avatar_url: JSON.stringify({ claimed: true, at: Date.now() }),
            updated_at: nowIso,
          },
          { onConflict: 'user_email' }
        );

        const { data: rpcData, error: rpcErr } = await supabase.rpc('orbiex_sync_user_account', {
          p_email: cleanEmail,
          p_password: cleanPass,
          p_name: displayName,
        });

        if (rpcErr && serverErr) {
          setUserNotice({ ok: false, text: serverErr || rpcErr.message });
          return;
        }

        if (rpcData?.refunded) {
          setUserNotice({ ok: false, text: 'Este e-mail possui estorno bloqueado no sistema.' });
          return;
        }

        await supabase.from('profiles').upsert(
          {
            user_email: `orbiex_manual_user::${cleanEmail}`,
            name: displayName,
            avatar_url: JSON.stringify({
              email: cleanEmail,
              name: displayName,
              status: 'approved',
              platform: 'admin_manual',
              createdAt: Date.now(),
            }),
            updated_at: nowIso,
          },
          { onConflict: 'user_email' }
        );

        createdUser = {
          email: cleanEmail,
          name: displayName,
          status: 'approved',
          platform: 'admin_manual',
          updated_at: nowIso,
        };
      }

      if (createdUser) {
        setUsersList((prev) => [
          createdUser!,
          ...prev.filter((u) => u.email.toLowerCase() !== createdUser!.email.toLowerCase()),
        ]);
      }

      setUserNotice({
        ok: true,
        text: `Cadastro criado para ${cleanEmail}! O usuário já pode entrar na Orbiex com esse e-mail e senha.`,
        creds: { email: cleanEmail, password: cleanPass },
      });
      setUserName('');
      setUserEmail('');
      setUserPassword('');
    } catch (err) {
      setUserNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Erro inesperado ao criar usuário.',
      });
    } finally {
      setUserBusy(false);
    }
  };

  const handleRevokeUser = async (targetEmail: string) => {
    const clean = targetEmail.trim().toLowerCase();
    if (!clean || clean === ADMIN_EMAIL) return;
    setRevokingEmail(clean);
    try {
      const headers = await buildAdminHeaders();
      let done = false;
      try {
        const res = await fetch(`/api/admin?email=${encodeURIComponent(clean)}`, {
          method: 'DELETE',
          headers,
        });
        if (res.ok) done = true;
      } catch {
        /* fallback Supabase direto */
      }
      if (!done) {
        const { error: delErr } = await supabase.from('authorized_buyers').delete().ilike('email', clean);
        if (delErr) {
          await supabase
            .from('authorized_buyers')
            .update({ status: 'revoked', updated_at: new Date().toISOString() })
            .ilike('email', clean);
        }
        await supabase.from('profiles').delete().eq('user_email', `orbiex_manual_user::${clean}`);
        await supabase.from('profiles').delete().eq('user_email', `orbiex_claimed::${clean}`);
      }
      setUsersList((prev) => prev.filter((u) => u.email.toLowerCase() !== clean));
      setUserNotice({ ok: true, text: `Acesso de ${clean} revogado/removido.` });
    } finally {
      setRevokingEmail(null);
    }
  };

  if (!isAdmin) {
    return (
      <div className="mvz-fade-up mx-auto max-w-lg rounded-3xl border border-red-500/25 bg-[#0e0c0a] p-8 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-red-500/15 text-red-400">
          <ShieldCheck size={22} />
        </div>
        <h2 className="mt-4 text-lg font-extrabold text-white">Acesso Exclusivo do Administrador</h2>
        <p className="mt-2 text-sm text-[var(--mvz-muted)]">
          Esta área é liberada apenas para a conta administrativa ({ADMIN_EMAIL}).
        </p>
        <button
          onClick={() => onNavigate('home')}
          className="mvz-btn-grad mt-6 inline-flex h-10 items-center gap-2 px-5 text-xs font-bold"
        >
          Voltar ao Início
        </button>
      </div>
    );
  }

  const filteredUsers = usersList.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return u.email.toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q);
  });

  return (
    <div className="mvz-fade-up pb-12 space-y-7">
      {/* Header do Painel ADM */}
      <div className="flex flex-col justify-between gap-4 rounded-3xl border border-[var(--mvz-gold)]/25 bg-gradient-to-br from-[#161108] via-[#0d0c0a] to-[#090807] p-6 sm:flex-row sm:items-center shadow-[0_18px_50px_rgba(0,0,0,0.6)]">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/15 px-3 py-1">
            <Crown size={12} className="text-[var(--mvz-gold)]" />
            <span className="text-[10px] font-black uppercase tracking-[0.2em] text-[var(--mvz-gold-light)]">
              Painel ADM • {ADMIN_EMAIL}
            </span>
          </div>
          <h1 className="mt-3 text-[26px] font-extrabold tracking-tight text-white sm:text-[32px]">
            Central do <span className="mvz-grad-text">Administrador</span>
          </h1>
          <p className="mt-1 max-w-2xl text-[13px] text-[var(--mvz-muted)]">
            Publique produtos e prompts em vídeo para todos os membros e cadastre usuários manualmente com liberação imediata.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="rounded-2xl border border-white/10 bg-black/40 px-4 py-2.5 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">Usuários</div>
            <div className="text-lg font-black text-white">{usersList.length}</div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-black/40 px-4 py-2.5 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">Produtos ADM</div>
            <div className="text-lg font-black text-[var(--mvz-gold)]">{globalProducts.length}</div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-black/40 px-4 py-2.5 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[var(--mvz-dim)]">Prompts ADM</div>
            <div className="text-lg font-black text-[var(--mvz-gold)]">{globalPrompts.length}</div>
          </div>
          <button
            onClick={() => onNavigate('products')}
            className="flex h-11 items-center gap-2 rounded-xl border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/10 px-4 text-xs font-bold text-[var(--mvz-gold-light)] transition hover:bg-[var(--mvz-gold)]/20"
          >
            <Package size={14} />
            <span>Ver Produtos ({products.length})</span>
          </button>
          <button
            onClick={() => onNavigate('prompts')}
            className="flex h-11 items-center gap-2 rounded-xl border border-[var(--mvz-gold)]/45 bg-[var(--mvz-gold)]/10 px-4 text-xs font-bold text-[var(--mvz-gold-light)] transition hover:bg-[var(--mvz-gold)]/20"
          >
            <Film size={14} />
            <span>Ver Prompts ({prompts.length})</span>
          </button>
        </div>
      </div>

      {/* Linha 1: Adicionar Produto Global + Adicionar Prompt Global */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* ── 1. ADICIONAR PRODUTO GLOBAL ───────────────────────────── */}
        <section className="flex flex-col rounded-3xl border border-[var(--mvz-line-strong)] bg-[#0d0c0a] p-6 shadow-[0_14px_40px_rgba(0,0,0,0.55)]">
          <div className="flex items-center justify-between border-b border-white/10 pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                <Package size={19} />
              </div>
              <div>
                <h2 className="text-[16px] font-extrabold text-white">Adicionar Produto (Para Todos)</h2>
                <p className="text-[11.5px] text-[var(--mvz-muted)]">
                  Ao publicar, aparece imediatamente na aba Produtos de todos os usuários
                </p>
              </div>
            </div>
          </div>

          {prodNotice && (
            <div
              className={`mt-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                prodNotice.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/35 bg-red-500/10 text-red-300'
              }`}
            >
              <span>{prodNotice.text}</span>
              {prodNotice.ok && (
                <button
                  type="button"
                  onClick={() => onNavigate('products')}
                  className="shrink-0 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                >
                  Abrir Produtos
                </button>
              )}
            </div>
          )}

          <form onSubmit={handlePublishProduct} className="mt-5 space-y-4">
            {/* Upload / Dropzone ou Link da Imagem */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                  Imagem do Produto *
                </label>
                <div className="flex rounded-lg border border-white/10 bg-black/50 p-0.5 text-[10.5px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setImageMode('upload')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      imageMode === 'upload' ? 'bg-[var(--mvz-gold)] text-black font-bold' : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Subir Imagem
                  </button>
                  <button
                    type="button"
                    onClick={() => setImageMode('url')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      imageMode === 'url' ? 'bg-[var(--mvz-gold)] text-black font-bold' : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Colar Link URL
                  </button>
                </div>
              </div>

              {imageMode === 'upload' ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) void handleImageFile(f);
                  }}
                  onPaste={(e) => {
                    const item = Array.from(e.clipboardData.items).find((it) => it.type.startsWith('image/'));
                    const file = item?.getAsFile();
                    if (file) void handleImageFile(file);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`relative flex cursor-pointer items-center gap-4 rounded-2xl border-2 border-dashed p-4 transition ${
                    isDragging
                      ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)]/10'
                      : 'border-white/15 bg-black/45 hover:border-[var(--mvz-gold)]/60 hover:bg-black/60'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleImageFile(f);
                    }}
                  />
                  {prodImage ? (
                    <img
                      src={prodImage}
                      alt="Prévia do produto"
                      referrerPolicy="no-referrer"
                      className="h-20 w-16 shrink-0 rounded-xl border border-white/15 object-cover"
                    />
                  ) : (
                    <div className="flex h-20 w-16 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-[var(--mvz-gold)]">
                      <ImagePlus size={22} />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[13px] font-bold text-white">
                      <Upload size={14} className="text-[var(--mvz-gold)]" />
                      <span>{prodImage ? 'Trocar imagem selecionada' : 'Clique ou arraste a foto aqui'}</span>
                    </div>
                    <p className="mt-1 text-[11.5px] text-[var(--mvz-muted)]">
                      JPG, PNG ou WebP direto do computador (também aceita Ctrl+V / Cmd+V).
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-3">
                  <input
                    type="url"
                    value={prodImage}
                    onChange={(e) => setProdImage(e.target.value)}
                    placeholder="https://exemplo.com/foto-produto.jpg"
                    className="mvz-input h-11 flex-1 px-3.5 text-sm text-white"
                  />
                  {prodImage && (
                    <img
                      src={prodImage}
                      alt="Prévia"
                      referrerPolicy="no-referrer"
                      className="h-11 w-11 shrink-0 rounded-xl border border-white/15 object-cover"
                    />
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                Nome do Produto *
              </label>
              <input
                type="text"
                required
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                placeholder="Ex: Conjuntinho Canelado Modelador"
                className="mvz-input h-11 w-full px-3.5 text-sm text-white"
              />
            </div>

            {/* Pergunta de Idioma / País do Produto */}
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-white/75">
                <Globe size={13} className="text-[var(--mvz-gold)]" />
                <span>Qual idioma / país é este produto? *</span>
              </label>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PRODUCT_MARKETS.map((m) => {
                  const active = prodCountry === m.country;
                  return (
                    <button
                      key={m.country}
                      type="button"
                      onClick={() => {
                        setProdCountry(m.country);
                        if (m.hidePrice) setProdPrice('');
                      }}
                      className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                        active
                          ? 'border-[var(--mvz-gold)] bg-[var(--mvz-gold)]/15 text-white shadow-[0_0_16px_rgba(212,175,55,0.18)]'
                          : 'border-white/10 bg-black/45 text-white/70 hover:border-white/25 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-[12px] font-bold">
                        <span>{m.flag}</span>
                        <span>{m.country}</span>
                      </span>
                      <span className="mt-0.5 text-[10px] text-white/55">
                        Idioma: {m.language}
                      </span>
                    </button>
                  );
                })}
              </div>
              {hideProdPrice && (
                <p className="mt-1.5 text-[11px] font-medium text-[var(--mvz-gold-light)]/90">
                  {selectedMarket.flag} {selectedMarket.country} selecionado ({selectedMarket.language}) — campo de preço ocultado automaticamente e filtro/selo exibido no card.
                </p>
              )}
            </div>

            <div className={`grid grid-cols-1 gap-3 ${hideProdPrice ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
              {!hideProdPrice && (
                <div>
                  <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                    Valor *
                  </label>
                  <input
                    type="text"
                    required
                    value={prodPrice}
                    onChange={(e) => setProdPrice(e.target.value)}
                    placeholder="R$ 89,90"
                    className="mvz-input h-11 w-full px-3.5 text-sm text-white"
                  />
                </div>
              )}

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                    Categoria / Filtro
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowInlineNewProdFilter((v) => !v)}
                    className="text-[10.5px] font-bold text-[var(--mvz-gold-light)] hover:underline"
                  >
                    {showInlineNewProdFilter ? 'Usar existente' : '+ Novo filtro'}
                  </button>
                </div>
                {showInlineNewProdFilter ? (
                  <input
                    type="text"
                    value={prodCustomCatInput}
                    onChange={(e) => setProdCustomCatInput(e.target.value)}
                    placeholder="Ex: Calçados, Skincare..."
                    className="mvz-input h-11 w-full px-3 text-sm text-white"
                  />
                ) : (
                  <select
                    value={prodCategory}
                    onChange={(e) => setProdCategory(e.target.value)}
                    className="mvz-input h-11 w-full px-3 text-sm text-white"
                  >
                    {productCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                  Comissão
                </label>
                <input
                  type="text"
                  value={prodCommission}
                  onChange={(e) => setProdCommission(e.target.value)}
                  placeholder="20%"
                  className="mvz-input h-11 w-full px-3.5 text-sm text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                Link de Redirecionamento do Produto *
              </label>
              <div className="relative flex items-center">
                <Link2 size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                <input
                  type="text"
                  required
                  value={prodLink}
                  onChange={(e) => setProdLink(e.target.value)}
                  placeholder="https://vt.tiktok.com/... ou link do produto"
                  className="mvz-input h-11 w-full pl-10 pr-3.5 text-sm text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={prodBusy}
              className="mvz-btn-grad flex h-12 w-full items-center justify-center gap-2 text-xs font-black uppercase tracking-wider shadow-[0_0_25px_rgba(212,175,55,0.28)] disabled:opacity-60"
            >
              {prodBusy ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Publicando no Catálogo Global...</span>
                </>
              ) : (
                <>
                  <Plus size={16} />
                  <span>Publicar Produto para Todos</span>
                </>
              )}
            </button>
          </form>

          {/* Gerenciador de Filtros Globais de Produtos */}
          <div className="mt-6 border-t border-white/10 pt-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[var(--mvz-gold-light)]">
                <Tag size={12} />
                Filtros de Produtos ({productCategories.length})
              </span>
              {hiddenProductFilters.length > 0 && (
                <button
                  type="button"
                  onClick={() => void restoreHiddenProductFilters()}
                  className="text-[11px] font-semibold text-amber-300/80 underline hover:text-amber-200"
                >
                  Restaurar {hiddenProductFilters.length} filtro(s) padrão
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={prodFilterInput}
                onChange={(e) => setProdFilterInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreateProductFilter();
                  }
                }}
                placeholder="Criar novo filtro de produto (ex: Calçados)"
                className="mvz-input h-9 flex-1 px-3 text-xs text-white"
              />
              <button
                type="button"
                disabled={prodFilterBusy || !prodFilterInput.trim()}
                onClick={() => void handleCreateProductFilter()}
                className="shrink-0 rounded-xl border border-[var(--mvz-gold)]/50 bg-[var(--mvz-gold)]/15 px-3 text-[11px] font-extrabold text-[var(--mvz-gold-light)] hover:bg-[var(--mvz-gold)] hover:text-black disabled:opacity-45"
              >
                + Criar Filtro
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {productCategories.map((cat) => (
                <span
                  key={cat}
                  className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white/85"
                >
                  <span>{cat}</span>
                  <button
                    type="button"
                    disabled={prodFilterBusy}
                    onClick={() => void handleRemoveProductFilter(cat)}
                    title={`Remover filtro ${cat}`}
                    className="rounded-full p-0.5 text-white/45 hover:bg-red-500/20 hover:text-red-300"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Lista de Produtos Globais Publicados / Todos */}
          <div className="mt-6 border-t border-white/10 pt-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setProdListScope('admin')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition ${
                    prodListScope === 'admin'
                      ? 'bg-[var(--mvz-gold)] text-black'
                      : 'bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  ADM ({globalProducts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setProdListScope('all')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition ${
                    prodListScope === 'all'
                      ? 'bg-[var(--mvz-gold)] text-black'
                      : 'bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  Todos ({products.length})
                </button>
              </div>
              <div className="flex items-center gap-3">
                {hiddenBaseIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void restoreHiddenBaseProducts()}
                    className="text-[11px] font-semibold text-amber-300/80 hover:text-amber-200 underline"
                  >
                    Restaurar {hiddenBaseIds.length} padrão excluído(s)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshGlobal(true)}
                  className="flex items-center gap-1 text-[11px] font-semibold text-white/55 hover:text-white"
                >
                  <RefreshCw size={12} className={loadingGlobal ? 'animate-spin' : ''} />
                  <span>Atualizar</span>
                </button>
              </div>
            </div>

            {prodListScope === 'all' && (
              <div className="relative mb-2.5">
                <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
                <input
                  type="text"
                  value={prodListSearch}
                  onChange={(e) => setProdListSearch(e.target.value)}
                  placeholder="Filtrar produtos do catálogo para remover..."
                  className="mvz-input h-9 w-full pl-8 pr-3 text-xs text-white"
                />
              </div>
            )}

            {(() => {
              const sourceList = prodListScope === 'admin' ? globalProducts : products;
              const q = prodListSearch.trim().toLowerCase();
              const visibleList =
                prodListScope === 'all' && q
                  ? sourceList.filter((p) => p.name.toLowerCase().includes(q) || String(p.category || '').toLowerCase().includes(q))
                  : sourceList.slice(0, 50);

              if (visibleList.length === 0) {
                return (
                  <div className="rounded-2xl border border-white/5 bg-black/30 px-4 py-5 text-center text-xs text-[var(--mvz-dim)]">
                    Nenhum produto encontrado nesta lista.
                  </div>
                );
              }
              return (
              <div className="mvz-scroll max-h-[260px] space-y-2.5 overflow-y-auto pr-1">
                {visibleList.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center gap-3 rounded-2xl border border-white/10 bg-black/45 p-2.5"
                  >
                    <SafeCatalogImage
                      src={p.image}
                      alt={p.name}
                      maxSide={180}
                      className="h-12 w-10 shrink-0 rounded-xl border border-white/10 object-cover"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-white">{p.name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--mvz-muted)]">
                        {(() => {
                          const market = getProductMarketMeta(p.country);
                          if (!market.hidePrice) return null;
                          return (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--mvz-gold)]/35 bg-[var(--mvz-gold)]/10 px-2 py-0.5 text-[10px] font-bold text-[var(--mvz-gold-light)]">
                              <span>{market.flag}</span>
                              <span>{market.country}</span>
                            </span>
                          );
                        })()}
                        {p.suggestedPrice && !p.hidePrice && (
                          <>
                            <span className="font-bold text-[var(--mvz-gold-light)]">{p.suggestedPrice}</span>
                            <span>•</span>
                          </>
                        )}
                        <span>{p.category}</span>
                        <span>•</span>
                        <a
                          href={normalizeProductLink(p.link)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-white/70 hover:text-[var(--mvz-gold)]"
                        >
                          Link <ExternalLink size={10} />
                        </a>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={deletingProdId === p.id}
                      onClick={() => void handleDeleteGlobalProduct(p.id)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-red-500/20 bg-red-500/10 text-red-400 transition hover:bg-red-500/25 hover:text-white disabled:opacity-50"
                      title="Remover produto para todos os usuários"
                    >
                      {deletingProdId === p.id ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Trash2 size={13} />
                      )}
                    </button>
                  </div>
                ))}
              </div>
              );
            })()}
          </div>
        </section>

        {/* ── 2. ADICIONAR PROMPT, IMAGEM DE REFERÊNCIA & FILTROS ────────── */}
        <section className="flex flex-col rounded-3xl border border-[var(--mvz-line-strong)] bg-[#0d0c0a] p-6 shadow-[0_14px_40px_rgba(0,0,0,0.55)]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
                {promptItemKind === 'image' ? <ImagePlus size={19} /> : <Film size={19} />}
              </div>
              <div>
                <h2 className="text-[16px] font-extrabold text-white">
                  {promptItemKind === 'image'
                    ? 'Adicionar Imagem de Referência (Para Todos)'
                    : 'Adicionar Prompt + Vídeo (Para Todos)'}
                </h2>
                <p className="text-[11.5px] text-[var(--mvz-muted)]">
                  Crie novos filtros, envie vídeos ou imagens de referência para todos os usuários
                </p>
              </div>
            </div>

            <div className="flex rounded-xl border border-white/10 bg-black/50 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setPromptItemKind('video');
                  if (promptCategory === 'Imagens') setPromptCategory('Animações');
                }}
                className={`rounded-lg px-2.5 py-1.5 font-bold transition ${
                  promptItemKind === 'video' ? 'bg-[var(--mvz-gold)] text-black' : 'text-white/65 hover:text-white'
                }`}
              >
                Prompt + Vídeo
              </button>
              <button
                type="button"
                onClick={() => {
                  setPromptItemKind('image');
                  if (promptCategory === 'Animações') setPromptCategory('Imagens');
                }}
                className={`rounded-lg px-2.5 py-1.5 font-bold transition ${
                  promptItemKind === 'image' ? 'bg-[var(--mvz-gold)] text-black' : 'text-white/65 hover:text-white'
                }`}
              >
                Imagem Referência
              </button>
            </div>
          </div>

          {promptNotice && (
            <div
              className={`mt-4 flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                promptNotice.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/35 bg-red-500/10 text-red-300'
              }`}
            >
              <span>{promptNotice.text}</span>
              {promptNotice.ok && (
                <button
                  type="button"
                  onClick={() => onNavigate('prompts')}
                  className="shrink-0 rounded-lg bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/30"
                >
                  Abrir Prompts
                </button>
              )}
            </div>
          )}

          <form onSubmit={handlePublishPrompt} className="mt-5 space-y-4">
            {promptItemKind === 'video' ? (
            /* URL ou Upload do Vídeo + Prévia ao vivo */
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                  Vídeo do Card (Link ou Upload) *
                </label>
                <div className="flex rounded-lg border border-white/10 bg-black/50 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPromptVideoInputMode('url')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      promptVideoInputMode === 'url'
                        ? 'bg-[var(--mvz-gold)] text-black font-bold'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Colar Link
                  </button>
                  <button
                    type="button"
                    onClick={() => setPromptVideoInputMode('upload')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      promptVideoInputMode === 'upload'
                        ? 'bg-[var(--mvz-gold)] text-black font-bold'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Subir Vídeo
                  </button>
                </div>
              </div>

              {promptVideoInputMode === 'url' ? (
                <>
                  <div className="relative flex items-center">
                    <Video size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                    <input
                      type="text"
                      value={promptVideoUrl}
                      onChange={(e) => {
                        setPromptVideoUrl(e.target.value);
                      }}
                      placeholder="https://imgur.com/... ou https://i.imgur.com/seuvideo.mp4"
                      className="mvz-input h-11 w-full pl-10 pr-3.5 text-sm text-white"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--mvz-dim)]">
                    Pode colar link direto (.mp4/.webm) ou link do Imgur, Dropbox ou Google Drive.
                  </p>
                </>
              ) : (
                <div
                  onClick={() => promptVideoFileInputRef.current?.click()}
                  className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-white/15 bg-black/40 p-4 text-center transition hover:border-[var(--mvz-gold)]/55"
                >
                  <input
                    ref={promptVideoFileInputRef}
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime,video/x-m4v"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handlePromptVideoFile(f);
                    }}
                  />
                  {promptMediaUploading ? (
                    <div className="flex items-center gap-2 text-xs font-bold text-[var(--mvz-gold-light)]">
                      <Loader2 size={16} className="animate-spin" />
                      <span>Enviando vídeo para a plataforma...</span>
                    </div>
                  ) : (
                    <>
                      <Upload size={20} className="text-[var(--mvz-gold)]" />
                      <span className="mt-1.5 text-xs font-bold text-white">
                        {promptVideoUrl ? 'Vídeo pronto! Clique para trocar' : 'Clique para enviar um vídeo MP4 / WebM'}
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[var(--mvz-dim)]">
                        Clipes curtos (até 3,5 MB direto ou 9 MB via Storage) para loop automático no card
                      </span>
                    </>
                  )}
                </div>
              )}

              {promptVideoUrl.trim() && (
                <div className="mt-2.5 flex items-center gap-3 rounded-2xl border border-white/10 bg-black/50 p-3">
                  <div className="relative h-24 w-16 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black">
                    {promptVideoStatus === 'resolving' ? (
                      <div className="flex h-full w-full items-center justify-center text-[var(--mvz-gold)]">
                        <Loader2 size={18} className="animate-spin" />
                      </div>
                    ) : promptVideoStatus === 'error' ? (
                      <div className="flex h-full w-full items-center justify-center p-1 text-center text-[10px] text-amber-300/80">
                        Sem prévia
                      </div>
                    ) : (
                      <PromptVideo
                        src={resolvedPreviewUrl || promptVideoUrl}
                        onReady={(finalSrc) => {
                          setPromptVideoStatus('ready');
                          if (finalSrc && finalSrc !== resolvedPreviewUrl) {
                            setResolvedPreviewUrl(finalSrc);
                          }
                        }}
                        onFail={() => setPromptVideoStatus('error')}
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 text-[11.5px]">
                    <div
                      className={`font-bold ${
                        promptVideoStatus === 'ready'
                          ? 'text-emerald-300'
                          : promptVideoStatus === 'error'
                          ? 'text-amber-300'
                          : 'text-white'
                      }`}
                    >
                      {promptVideoStatus === 'resolving'
                        ? 'Preparando vídeo...'
                        : promptVideoStatus === 'ready'
                        ? 'Vídeo carregado e rodando em loop!'
                        : promptVideoStatus === 'error'
                        ? 'Não foi possível reproduzir este link'
                        : 'Carregando prévia do vídeo...'}
                    </div>
                    <div className="mt-0.5 truncate text-[var(--mvz-muted)]">
                      {promptVideoStatus === 'error'
                        ? 'Verifique se o link aponta para um vídeo público (.mp4).'
                        : 'É exatamente assim que o vídeo ficará rodando dentro do card para todos os usuários.'}
                    </div>
                  </div>
                </div>
              )}
            </div>
            ) : (
            /* Upload ou URL da Imagem de Referência */
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                  Imagem de Referência *
                </label>
                <div className="flex rounded-lg border border-white/10 bg-black/50 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPromptRefImageMode('upload')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      promptRefImageMode === 'upload'
                        ? 'bg-[var(--mvz-gold)] text-black font-bold'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Subir Imagem
                  </button>
                  <button
                    type="button"
                    onClick={() => setPromptRefImageMode('url')}
                    className={`rounded-md px-2.5 py-1 transition ${
                      promptRefImageMode === 'url'
                        ? 'bg-[var(--mvz-gold)] text-black font-bold'
                        : 'text-white/60 hover:text-white'
                    }`}
                  >
                    Colar URL
                  </button>
                </div>
              </div>

              {promptRefImageMode === 'upload' ? (
                <div
                  onClick={() => promptRefImageInputRef.current?.click()}
                  className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-white/15 bg-black/40 p-4 text-center transition hover:border-[var(--mvz-gold)]/55"
                >
                  <input
                    ref={promptRefImageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handlePromptRefImageFile(f);
                    }}
                  />
                  {promptMediaUploading ? (
                    <div className="flex items-center gap-2 text-xs font-bold text-[var(--mvz-gold-light)]">
                      <Loader2 size={16} className="animate-spin" />
                      <span>Enviando imagem de referência...</span>
                    </div>
                  ) : promptRefImageUrl ? (
                    <div className="flex items-center gap-3">
                      <SafeCatalogImage
                        src={promptRefImageUrl}
                        alt="Prévia referência"
                        maxSide={240}
                        eager
                        className="h-20 w-16 rounded-xl border border-white/15 object-cover"
                      />
                      <div className="text-left">
                        <div className="text-xs font-bold text-emerald-300">Imagem carregada!</div>
                        <div className="text-[11px] text-white/60">Clique para trocar a foto</div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <Upload size={22} className="text-[var(--mvz-gold)]" />
                      <span className="mt-1.5 text-xs font-bold text-white">
                        Clique para selecionar foto/referência do dispositivo
                      </span>
                      <span className="mt-0.5 text-[10.5px] text-[var(--mvz-dim)]">
                        JPG, PNG ou WebP • Fica disponível na Biblioteca para todos baixarem
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="relative flex items-center">
                    <Link2 size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                    <input
                      type="text"
                      value={promptRefImageUrl}
                      onChange={(e) => setPromptRefImageUrl(e.target.value)}
                      placeholder="https://i.imgur.com/... ou link direto da imagem"
                      className="mvz-input h-11 w-full pl-10 pr-3.5 text-sm text-white"
                    />
                  </div>
                  {promptRefImageUrl.trim() && (
                    <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/50 p-2.5">
                      <SafeCatalogImage
                        src={promptRefImageUrl.trim()}
                        alt="Prévia referência"
                        maxSide={220}
                        eager
                        className="h-14 w-12 rounded-lg object-cover"
                      />
                      <span className="text-xs text-white/75">Prévia da imagem de referência</span>
                    </div>
                  )}
                </div>
              )}

              <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-white/80">
                <input
                  type="checkbox"
                  checked={promptAsReference}
                  onChange={(e) => setPromptAsReference(e.target.checked)}
                  className="h-4 w-4 accent-[var(--mvz-gold)]"
                />
                <span>Liberar botão de <strong>Baixar Imagem de Referência</strong> no card</span>
              </label>
            </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                  {promptItemKind === 'image' ? 'Nome da Referência *' : 'Nome do Prompt *'}
                </label>
                <input
                  type="text"
                  required
                  value={promptTitle}
                  onChange={(e) => setPromptTitle(e.target.value)}
                  placeholder={promptItemKind === 'image' ? 'Ex: Influenciadora Espelho Clean #04' : 'Ex: Transição Mão na Câmera Look Viral'}
                  className="mvz-input h-11 w-full px-3.5 text-sm text-white"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                    Filtro / Categoria
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowInlineNewPromptFilter((v) => !v)}
                    className="text-[10.5px] font-bold text-[var(--mvz-gold-light)] hover:underline"
                  >
                    {showInlineNewPromptFilter ? 'Usar existente' : '+ Novo filtro'}
                  </button>
                </div>
                {showInlineNewPromptFilter ? (
                  <input
                    type="text"
                    value={promptCustomCatInput}
                    onChange={(e) => setPromptCustomCatInput(e.target.value)}
                    placeholder="Ex: POV 1.0"
                    className="mvz-input h-11 w-full px-3 text-sm text-white"
                  />
                ) : (
                  <select
                    value={promptCategory}
                    onChange={(e) => setPromptCategory(e.target.value)}
                    className="mvz-input h-11 w-full px-3 text-sm text-white"
                  >
                    {promptCategories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                {promptItemKind === 'image' ? (
                  <>
                    Prompt / Instrução <span className="font-normal text-white/40">(opcional para imagem de referência)</span>
                  </>
                ) : (
                  'Prompt (para o usuário copiar) *'
                )}
              </label>
              <div className="relative">
                <FileText size={15} className="pointer-events-none absolute left-3.5 top-3.5 text-white/40" />
                <textarea
                  rows={promptItemKind === 'image' ? 2 : 4}
                  required={promptItemKind === 'video'}
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder={
                    promptItemKind === 'image'
                      ? 'Opcional: descreva ou cole um prompt associado a esta imagem...'
                      : 'Cole aqui o prompt completo que ficará no card...'
                  }
                  className="mvz-input mvz-scroll w-full resize-y py-3 pl-10 pr-3.5 font-mono text-xs leading-relaxed text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                Descrição curta <span className="font-normal text-white/40">(opcional)</span>
              </label>
              <input
                type="text"
                value={promptDescription}
                onChange={(e) => setPromptDescription(e.target.value)}
                placeholder="Se deixar em branco, o card mostra o início do próprio prompt"
                className="mvz-input h-10 w-full px-3.5 text-xs text-white"
              />
            </div>

            <button
              type="submit"
              disabled={promptBusy || promptMediaUploading}
              className="mvz-btn-grad flex h-12 w-full items-center justify-center gap-2 text-xs font-black uppercase tracking-wider shadow-[0_0_25px_rgba(212,175,55,0.28)] disabled:opacity-60"
            >
              {promptBusy ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Publicando para Todos...</span>
                </>
              ) : (
                <>
                  <Sparkles size={16} />
                  <span>
                    {promptItemKind === 'image'
                      ? 'Publicar Imagem de Referência para Todos'
                      : 'Publicar Prompt para Todos'}
                  </span>
                </>
              )}
            </button>
          </form>

          {/* Gerenciador de Filtros Globais da Biblioteca de Prompts */}
          <div className="mt-6 border-t border-white/10 pt-5">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[var(--mvz-gold-light)]">
                <Tag size={12} />
                Filtros da Biblioteca ({promptCategories.length})
              </span>
              {hiddenPromptFilters.length > 0 && (
                <button
                  type="button"
                  onClick={() => void restoreHiddenPromptFilters()}
                  className="text-[11px] font-semibold text-amber-300/80 underline hover:text-amber-200"
                >
                  Restaurar {hiddenPromptFilters.length} filtro(s) padrão
                </button>
              )}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={promptFilterInput}
                onChange={(e) => setPromptFilterInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreatePromptFilter();
                  }
                }}
                placeholder="Criar novo filtro de prompt (ex: POV 1.0)"
                className="mvz-input h-9 flex-1 px-3 text-xs text-white"
              />
              <button
                type="button"
                disabled={promptFilterBusy || !promptFilterInput.trim()}
                onClick={() => void handleCreatePromptFilter()}
                className="shrink-0 rounded-xl border border-[var(--mvz-gold)]/50 bg-[var(--mvz-gold)]/15 px-3 text-[11px] font-extrabold text-[var(--mvz-gold-light)] hover:bg-[var(--mvz-gold)] hover:text-black disabled:opacity-45"
              >
                + Criar Filtro
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {promptCategories.map((cat) => (
                <span
                  key={cat}
                  className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white/85"
                >
                  <span>{cat}</span>
                  <button
                    type="button"
                    disabled={promptFilterBusy}
                    onClick={() => void handleRemovePromptFilter(cat)}
                    title={`Remover filtro ${cat}`}
                    className="rounded-full p-0.5 text-white/45 hover:bg-red-500/20 hover:text-red-300"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Lista de Prompts & Referências Publicados / Todos */}
          <div className="mt-6 border-t border-white/10 pt-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPromptListScope('admin')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition ${
                    promptListScope === 'admin'
                      ? 'bg-[var(--mvz-gold)] text-black'
                      : 'bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  ADM ({globalPrompts.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPromptListScope('all')}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-extrabold transition ${
                    promptListScope === 'all'
                      ? 'bg-[var(--mvz-gold)] text-black'
                      : 'bg-white/5 text-white/65 hover:text-white'
                  }`}
                >
                  Todos ({prompts.length})
                </button>
              </div>
              <div className="flex items-center gap-3">
                {hiddenBasePromptIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void restoreHiddenBasePrompts()}
                    className="text-[11px] font-semibold text-amber-300/80 underline hover:text-amber-200"
                  >
                    Restaurar {hiddenBasePromptIds.length} padrão excluído(s)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshGlobalPrompts(true)}
                  className="flex items-center gap-1 text-[11px] font-semibold text-white/55 hover:text-white"
                >
                  <RefreshCw size={12} className={loadingGlobalPrompts ? 'animate-spin' : ''} />
                  <span>Atualizar</span>
                </button>
              </div>
            </div>

            {promptListScope === 'all' && (
              <div className="relative mb-2.5">
                <Search size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
                <input
                  type="text"
                  value={promptListSearch}
                  onChange={(e) => setPromptListSearch(e.target.value)}
                  placeholder="Filtrar prompts/referências para remover..."
                  className="mvz-input h-9 w-full pl-8 pr-3 text-xs text-white"
                />
              </div>
            )}

            {(() => {
              const sourceList = promptListScope === 'admin' ? globalPrompts : prompts;
              const q = promptListSearch.trim().toLowerCase();
              const visibleList =
                promptListScope === 'all' && q
                  ? sourceList.filter(
                      (item) =>
                        item.title.toLowerCase().includes(q) ||
                        item.filterCategory.toLowerCase().includes(q) ||
                        item.prompt.toLowerCase().includes(q)
                    )
                  : sourceList.slice(0, 50);

              if (visibleList.length === 0) {
                return (
                  <div className="rounded-2xl border border-white/5 bg-black/30 px-4 py-5 text-center text-xs text-[var(--mvz-dim)]">
                    Nenhum item encontrado nesta lista.
                  </div>
                );
              }
              return (
              <div className="mvz-scroll max-h-[240px] space-y-2.5 overflow-y-auto pr-1">
                {visibleList.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center gap-3 rounded-2xl border border-white/10 bg-black/45 p-2.5"
                  >
                    <div className="h-14 w-11 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-black">
                      {item.mediaType === 'image' ? (
                        <SafeCatalogImage
                          src={item.mediaUrl}
                          alt={item.title}
                          maxSide={180}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <PromptVideo
                          src={item.mediaUrl}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-white">{item.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[10.5px] text-[var(--mvz-gold-light)]">
                        <span>{item.filterCategory}</span>
                        {item.isReference && (
                          <span className="rounded bg-white/10 px-1.5 py-0.2 text-[9px] text-white/80">Ref</span>
                        )}
                        <span>•</span>
                        <span className="truncate text-[var(--mvz-muted)]">{item.prompt}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={deletingPromptId === item.id}
                      onClick={() => void handleDeleteGlobalPrompt(item.id)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-red-500/20 bg-red-500/10 text-red-400 transition hover:bg-red-500/25 hover:text-white disabled:opacity-50"
                      title="Remover para todos os usuários"
                    >
                      {deletingPromptId === item.id ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Trash2 size={13} />
                      )}
                    </button>
                  </div>
                ))}
              </div>
              );
            })()}
          </div>
        </section>
      </div>

      {/* ── LINHA 2: CADASTRAR USUÁRIO MANUALMENTE + LISTA DE USUÁRIOS ─ */}
      <section className="rounded-3xl border border-[var(--mvz-line-strong)] bg-[#0d0c0a] p-6 shadow-[0_14px_40px_rgba(0,0,0,0.55)]">
        <div className="flex items-center justify-between border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold)]">
              <UserPlus size={19} />
            </div>
            <div>
              <h2 className="text-[16px] font-extrabold text-white">Cadastrar Usuário Manualmente</h2>
              <p className="text-[11.5px] text-[var(--mvz-muted)]">
                Cria o cadastro completo e libera o login imediato com e-mail e senha
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div>

          {userNotice && (
            <div
              className={`mt-4 rounded-xl border px-3.5 py-3 text-xs font-medium ${
                userNotice.ok
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                  : 'border-red-500/35 bg-red-500/10 text-red-300'
              }`}
            >
              <div>{userNotice.text}</div>
              {userNotice.ok && userNotice.creds && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-black/45 px-3 py-2 text-[11px] text-white/85">
                  <span className="truncate font-mono">
                    {userNotice.creds.email} | {userNotice.creds.password}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      copyText(
                        `Acesso liberado na Orbiex!\nLink: https://www.orbiex.io/\nE-mail: ${userNotice.creds!.email}\nSenha: ${userNotice.creds!.password}`
                      );
                      setCopiedCreds(true);
                      setTimeout(() => setCopiedCreds(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2.5 py-1 font-bold text-emerald-200 hover:bg-emerald-500/30"
                  >
                    {copiedCreds ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedCreds ? 'Copiado!' : 'Copiar Acesso'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleCreateUser} className="mt-5 space-y-4">
            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                E-mail do Usuário *
              </label>
              <div className="relative flex items-center">
                <Mail size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                <input
                  type="email"
                  required
                  value={userEmail}
                  onChange={(e) => setUserEmail(e.target.value)}
                  placeholder="cliente@gmail.com"
                  className="mvz-input h-11 w-full pl-10 pr-3.5 text-sm text-white"
                />
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-[11px] font-bold uppercase tracking-wider text-white/75">
                  Senha de Acesso *
                </label>
                <button
                  type="button"
                  onClick={() => setUserPassword('orbiex2026k')}
                  className="text-[10.5px] font-semibold text-[var(--mvz-gold-light)] hover:underline"
                >
                  Usar padrão (orbiex2026k)
                </button>
              </div>
              <div className="relative flex items-center">
                <Lock size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                <input
                  type={showUserPwd ? 'text' : 'password'}
                  required
                  value={userPassword}
                  onChange={(e) => setUserPassword(e.target.value)}
                  placeholder="Digite a senha do usuário"
                  className="mvz-input h-11 w-full pl-10 pr-10 text-sm text-white"
                />
                <button
                  type="button"
                  onClick={() => setShowUserPwd((s) => !s)}
                  className="absolute right-3 text-white/45 hover:text-white"
                  tabIndex={-1}
                >
                  {showUserPwd ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] font-bold uppercase tracking-wider text-white/75">
                Nome Completo <span className="font-normal text-white/40">(opcional)</span>
              </label>
              <div className="relative flex items-center">
                <User size={15} className="pointer-events-none absolute left-3.5 text-white/40" />
                <input
                  type="text"
                  value={userName}
                  onChange={(e) => setUserName(e.target.value)}
                  placeholder="Ex: Maria Silva"
                  className="mvz-input h-11 w-full pl-10 pr-3.5 text-sm text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={userBusy}
              className="mvz-btn-grad flex h-12 w-full items-center justify-center gap-2 text-xs font-black uppercase tracking-wider shadow-[0_0_25px_rgba(212,175,55,0.28)] disabled:opacity-60"
            >
              {userBusy ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Criando Cadastro...</span>
                </>
              ) : (
                <>
                  <UserPlus size={16} />
                  <span>Criar Cadastro do Usuário</span>
                </>
              )}
            </button>
          </form>

          </div>

          {/* Lista de Usuários */}
          <div className="flex flex-col border-t border-white/10 pt-5 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[var(--mvz-gold-light)]">
                <Users size={13} />
                <span>Usuários Cadastrados ({filteredUsers.length})</span>
              </span>
              <button
                type="button"
                onClick={() => void loadUsers()}
                className="flex items-center gap-1 text-[11px] font-semibold text-white/55 hover:text-white"
              >
                <RefreshCw size={12} className={usersLoading ? 'animate-spin' : ''} />
                <span>Atualizar</span>
              </button>
            </div>

            <div className="relative mb-3 flex items-center">
              <Search size={13} className="pointer-events-none absolute left-3 text-white/40" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Buscar usuário por nome ou e-mail..."
                className="mvz-input h-9 w-full pl-9 pr-3 text-xs text-white"
              />
            </div>

            {filteredUsers.length === 0 ? (
              <div className="rounded-2xl border border-white/5 bg-black/30 px-4 py-5 text-center text-xs text-[var(--mvz-dim)]">
                {usersLoading ? 'Carregando usuários...' : 'Nenhum usuário encontrado.'}
              </div>
            ) : (
              <div className="mvz-scroll max-h-[245px] space-y-2 overflow-y-auto pr-1">
                {filteredUsers.map((u) => (
                  <div
                    key={u.email}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-black/45 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-white">{u.name || u.email}</div>
                      <div className="truncate text-[11px] text-[var(--mvz-muted)]">{u.email}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase ${
                          u.platform === 'admin_manual'
                            ? 'border-[var(--mvz-gold)]/40 bg-[var(--mvz-gold)]/15 text-[var(--mvz-gold-light)]'
                            : 'border-white/10 bg-white/5 text-white/60'
                        }`}
                      >
                        {u.platform === 'admin_manual' ? 'ADM' : u.platform || 'Cakto'}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[9.5px] font-bold uppercase ${
                          u.status === 'approved'
                            ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                            : 'border-red-500/30 bg-red-500/15 text-red-300'
                        }`}
                      >
                        {u.status === 'approved' ? 'Ativo' : u.status}
                      </span>
                      {u.email.toLowerCase() !== ADMIN_EMAIL && (
                        <button
                          type="button"
                          disabled={revokingEmail === u.email.toLowerCase()}
                          onClick={() => void handleRevokeUser(u.email)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-red-500/20 bg-red-500/10 text-red-400 transition hover:bg-red-500/25 hover:text-white disabled:opacity-50"
                          title="Remover / bloquear acesso deste e-mail"
                        >
                          {revokingEmail === u.email.toLowerCase() ? (
                            <Loader2 size={11} className="animate-spin" />
                          ) : (
                            <Trash2 size={11} />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
