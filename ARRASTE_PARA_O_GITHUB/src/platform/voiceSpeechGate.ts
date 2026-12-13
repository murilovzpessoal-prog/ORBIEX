export const VOICE_SILENCE_GATE_MS = 3000;

export function computePcm16Rms(buffer: ArrayBuffer): number {
  const samples = new Int16Array(buffer);
  const len = samples.length;
  if (!len) return 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const s = samples[i] / 32768;
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / len);
}

export interface SpeechGateMicResult {
  speechDetected: boolean;
  shouldInterruptPlayback: boolean;
  shouldDiscardQueued: boolean;
}

export interface SpeechGateDrainResult {
  playNow: string[];
  remainingWaitMs: number;
  held: boolean;
}

/**
 * Controla a reprodução de voz do agente para NUNCA falar em cima do usuário:
 * - Durante silêncio ativo (< 3s após o usuário falar), segura os chunks em buffer sem interromper as ações.
 * - Se o usuário voltar a falar dentro dos 3s (ex.: comando emendado), descarta o áudio pendente antigo.
 * - Se o usuário falar enquanto a IA já está reproduzindo, corta imediatamente (0ms) e reinicia os 3s.
 */
export function createSpeechGateController(
  silenceGateMs = VOICE_SILENCE_GATE_MS,
  opts?: { mobile?: boolean }
) {
  const mobile = Boolean(opts?.mobile);
  const initialNoiseFloor = mobile ? 0.0045 : 0.014;
  const minFloor = mobile ? 0.003 : 0.008;
  const maxFloor = mobile ? 0.025 : 0.045;
  const idleMinThreshold = mobile ? 0.0075 : 0.022;
  const idleFloorMult = mobile ? 1.8 : 2.6;
  const speakMinThreshold = mobile ? 0.032 : 0.06;
  const speakFloorMult = mobile ? 3.0 : 3.8;
  const idleNeededFrames = mobile ? 2 : 3;

  let noiseFloor = initialNoiseFloor;
  let consecutiveVoiceFrames = 0;
  let hasUserSpoken = false;
  let lastSpeechAt = 0;
  let queuedAudio: string[] = [];
  let queuedSinceAt = 0;
  let isCurrentlySpeaking = false;
  let dropRestOfTurn = false;

  function reset(): void {
    noiseFloor = initialNoiseFloor;
    consecutiveVoiceFrames = 0;
    hasUserSpoken = false;
    lastSpeechAt = 0;
    queuedAudio = [];
    queuedSinceAt = 0;
    isCurrentlySpeaking = false;
    dropRestOfTurn = false;
  }

  function markAudioPlaybackActive(active: boolean): void {
    if (active && !isCurrentlySpeaking) {
      consecutiveVoiceFrames = 0;
    }
    isCurrentlySpeaking = active;
  }

  function registerSpeechActivity(now: number): SpeechGateMicResult {
    const prevSpeechAt = lastSpeechAt;
    hasUserSpoken = true;
    lastSpeechAt = now;

    if (isCurrentlySpeaking) {
      dropRestOfTurn = true;
      queuedAudio = [];
      queuedSinceAt = 0;
      return { speechDetected: true, shouldInterruptPlayback: true, shouldDiscardQueued: true };
    }

    const pausedBeforeNewSpeech = prevSpeechAt > 0 && now - prevSpeechAt >= 260;
    const shouldDiscardQueued = queuedAudio.length > 0 && queuedSinceAt > 0 && pausedBeforeNewSpeech;

    if (shouldDiscardQueued) {
      queuedAudio = [];
      queuedSinceAt = 0;
    }

    return { speechDetected: true, shouldInterruptPlayback: false, shouldDiscardQueued };
  }

  function onMicFrame(rmsValue: number, now: number): SpeechGateMicResult {
    if (!isCurrentlySpeaking && rmsValue < noiseFloor * 1.5) {
      noiseFloor = Math.min(maxFloor, Math.max(minFloor, noiseFloor * 0.96 + rmsValue * 0.04));
    }

    const threshold = isCurrentlySpeaking
      ? Math.max(speakMinThreshold, noiseFloor * speakFloorMult)
      : Math.max(idleMinThreshold, noiseFloor * idleFloorMult);
    const neededFrames = isCurrentlySpeaking ? 3 : idleNeededFrames;

    if (rmsValue >= threshold) {
      consecutiveVoiceFrames++;
      if (consecutiveVoiceFrames >= neededFrames) {
        return registerSpeechActivity(now);
      }
      return { speechDetected: false, shouldInterruptPlayback: false, shouldDiscardQueued: false };
    }

    consecutiveVoiceFrames = 0;
    return { speechDetected: false, shouldInterruptPlayback: false, shouldDiscardQueued: false };
  }

  function onServerInputTranscription(now: number): SpeechGateMicResult {
    return registerSpeechActivity(now);
  }

  function onServerInterrupted(): void {
    queuedAudio = [];
    queuedSinceAt = 0;
    dropRestOfTurn = false;
  }

  function onServerTurnComplete(): void {
    dropRestOfTurn = false;
  }

  function onNewToolTurn(): void {
    dropRestOfTurn = false;
  }

  function clearQueue(): void {
    queuedAudio = [];
    queuedSinceAt = 0;
  }

  function drainReady(now: number): SpeechGateDrainResult {
    if (queuedAudio.length === 0) {
      return { playNow: [], remainingWaitMs: 0, held: false };
    }

    const elapsed = hasUserSpoken && lastSpeechAt > 0 ? now - lastSpeechAt : silenceGateMs;
    const canPlay = !hasUserSpoken || isCurrentlySpeaking || elapsed >= silenceGateMs;

    if (!canPlay) {
      return {
        playNow: [],
        remainingWaitMs: Math.max(20, silenceGateMs - elapsed),
        held: true,
      };
    }

    const out = queuedAudio;
    queuedAudio = [];
    queuedSinceAt = 0;
    return { playNow: out, remainingWaitMs: 0, held: false };
  }

  function enqueueOrTakeReady(b64: string, now: number): SpeechGateDrainResult {
    if (dropRestOfTurn) {
      return { playNow: [], remainingWaitMs: 0, held: false };
    }
    if (queuedSinceAt === 0) queuedSinceAt = now;
    queuedAudio.push(b64);
    return drainReady(now);
  }

  function getStatus(now: number): {
    waitingForSilence: boolean;
    remainingWaitMs: number;
    queuedChunks: number;
    hasUserSpoken: boolean;
  } {
    const waitingForSilence = queuedAudio.length > 0 && hasUserSpoken && !isCurrentlySpeaking;
    const remainingWaitMs = waitingForSilence
      ? Math.max(0, silenceGateMs - (now - lastSpeechAt))
      : 0;
    return {
      waitingForSilence,
      remainingWaitMs,
      queuedChunks: queuedAudio.length,
      hasUserSpoken,
    };
  }

  return {
    reset,
    markAudioPlaybackActive,
    onMicFrame,
    onServerInputTranscription,
    onServerInterrupted,
    onServerTurnComplete,
    onNewToolTurn,
    clearQueue,
    drainReady,
    enqueueOrTakeReady,
    getStatus,
  };
}
