const { guardAiRequest } = require('./_ai-guard.js');

const LIVE_MODELS = ['gemini-3.8-live', 'gemini-2.5-flash-native-audio-latest', 'gemini-3.1-flash-live-preview'];

module.exports = async function handler(req, res) {
  const guard = await guardAiRequest(req, res, { kind: 'voice', allowUserKeyWithoutQuota: false });
  if (!guard.ok) return;

  const key = guard.geminiKey;
  if (!key) {
    return res.status(503).json({
      success: false,
      error: 'Chave Gemini do servidor não configurada na Vercel (GEMINI_API_KEY).',
    });
  }

  try {
    const now = Date.now();
    const r = await fetch(`https://generativelanguage.googleapis.com/v1alpha/auth_tokens?key=${key}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + 20 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(now + 30 * 1000).toISOString(),
      }),
    });

    if (!r.ok) {
      const errText = await r.text();
      return res.status(r.status).json({ error: errText.slice(0, 300) });
    }

    const data = await r.json();
    return res.status(200).json({
      token: data.name,
      models: LIVE_MODELS,
      expireTime: data.expireTime,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Erro ao gerar token de voz' });
  }
};
