const { guardAiRequest } = require('./_ai-guard.js');

const TTS_MODELS = ['gemini-2.5-flash-preview-tts', 'gemini-3.1-flash-tts-preview'];

function pcmToWav(pcm, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(numChannels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(byteRate, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bitsPerSample, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const VOICE_DIRECTION =
  'Leia em português do Brasil com voz masculina grave, calma, elegante e muito confiante, ' +
  'mantendo exatamente o mesmo sotaque brasileiro neutro e dicção impecável do início ao fim. Texto: ';

module.exports = async function handler(req, res) {
  const guard = await guardAiRequest(req, res, { kind: 'tts' });
  if (!guard.ok) return;

  try {
    const { text = '', voice = 'Charon' } = req.body || {};
    const clean = String(text).trim().slice(0, 400);
    if (!clean) return res.status(400).json({ error: 'Texto vazio' });

    const key = guard.geminiKey;
    if (!key) {
      return res.status(503).json({ error: 'Chave Gemini não configurada.' });
    }

    for (const model of TTS_MODELS) {
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: VOICE_DIRECTION + clean }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
              },
            }),
          }
        );

        if (!r.ok) {
          console.warn(`TTS ${model} status ${r.status}`);
          continue;
        }

        const data = await r.json();
        const inline = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData;
        if (!inline?.data) continue;

        const raw = Buffer.from(inline.data, 'base64');
        const mime = (inline.mimeType || '').toLowerCase();
        let wav = raw;
        if (!mime.includes('wav')) {
          const rateMatch = mime.match(/rate=(\d+)/);
          wav = pcmToWav(raw, rateMatch ? parseInt(rateMatch[1], 10) : 24000);
        }

        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Orbiex-Voice-Model', model);
        return res.status(200).send(wav);
      } catch (err) {
        console.warn(`TTS ${model} error:`, err.message);
      }
    }

    return res.status(503).json({ error: 'TTS indisponível' });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
};
