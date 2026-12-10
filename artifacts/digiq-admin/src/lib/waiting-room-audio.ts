export interface WaitingRoomAudioPrefs {
  soundEnabled: boolean;
  voiceEnabled: boolean;
}

export interface TokenAnnouncementItem {
  tokenCode: string;
  roomLabel: string;
}

export const WAITING_ROOM_AUDIO_STORAGE_KEY = 'digiq.waitingRoomDisplay.audioPrefs.v1';

export const DEFAULT_WAITING_ROOM_AUDIO_PREFS: WaitingRoomAudioPrefs = {
  soundEnabled: false,
  voiceEnabled: true,
};

export function loadWaitingRoomAudioPrefs(): WaitingRoomAudioPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_WAITING_ROOM_AUDIO_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(WAITING_ROOM_AUDIO_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WAITING_ROOM_AUDIO_PREFS };
    const parsed = JSON.parse(raw) as Partial<WaitingRoomAudioPrefs> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_WAITING_ROOM_AUDIO_PREFS };
    }
    return {
      soundEnabled: parsed.soundEnabled === true,
      voiceEnabled: parsed.voiceEnabled !== false,
    };
  } catch {
    return { ...DEFAULT_WAITING_ROOM_AUDIO_PREFS };
  }
}

export function saveWaitingRoomAudioPrefs(prefs: WaitingRoomAudioPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      WAITING_ROOM_AUDIO_STORAGE_KEY,
      JSON.stringify({
        soundEnabled: Boolean(prefs.soundEnabled),
        voiceEnabled: Boolean(prefs.voiceEnabled),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * Formats clinic token codes for clear speech synthesis.
 * Examples:
 * - "A1" -> "A 1"
 * - "B12" -> "B 12"
 * - "R1-1" -> "R 1, 1"
 * - "T4" -> "T 4"
 * - "OPD-012" -> "O P D 12"
 */
export function formatTokenCodeForSpeech(tokenCode: string): string {
  const parts = tokenCode
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((segment) => {
      if (/^\d+$/.test(segment)) {
        return String(Number(segment));
      }
      if (/^[A-Za-z]{1,3}$/.test(segment)) {
        return segment.toUpperCase().split('').join(' ');
      }
      return segment.replace(/([A-Za-z]+)(\d+)/g, (_, letters: string, digits: string) => {
        const spokenLetters =
          letters.length <= 3 ? letters.toUpperCase().split('').join(' ') : letters;
        return `${spokenLetters} ${Number(digits)}`;
      });
    });

  return parts.join(', ');
}

export function buildTokenAnnouncementText(tokenCode: string, roomLabel: string): string {
  const spokenCode = formatTokenCodeForSpeech(tokenCode);
  const cleanRoom = roomLabel.trim() || 'your consultation room';
  return `Token ${spokenCode}, please proceed to ${cleanRoom}`;
}

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & { webkitAudioContext?: AudioContextConstructor };
  return window.AudioContext || win.webkitAudioContext || null;
}

function selectPreferredVoice(): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;

  const preferredLangs = ['en-IN', 'en-GB', 'en-US'];
  for (const lang of preferredLangs) {
    const exact = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
    if (exact) return exact;
  }
  const anyEnglish = voices.find((v) => v.lang.toLowerCase().startsWith('en'));
  return anyEnglish ?? voices[0] ?? null;
}

export interface WaitingRoomAudioEngine {
  unlock: () => Promise<boolean>;
  playChime: () => Promise<boolean>;
  announceTokens: (
    items: TokenAnnouncementItem[],
    opts: { voiceEnabled: boolean; onSpeakingChange?: (speaking: boolean) => void },
  ) => void;
  stopSpeech: () => void;
  stopAll: () => void;
  dispose: () => void;
}

export function createWaitingRoomAudioEngine(): WaitingRoomAudioEngine {
  let audioCtx: AudioContext | null = null;
  let speechQueue: TokenAnnouncementItem[] = [];
  let isSpeakingQueue = false;
  let speechDelayTimer: number | null = null;
  let chimeIndicatorTimer: number | null = null;
  let activeSpeakingCallback: ((speaking: boolean) => void) | null = null;

  const ensureContext = (): AudioContext | null => {
    if (audioCtx && audioCtx.state !== 'closed') {
      return audioCtx;
    }
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    try {
      audioCtx = new Ctor();
      return audioCtx;
    } catch {
      return null;
    }
  };

  const unlock = async (): Promise<boolean> => {
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    return ctx.state === 'running';
  };

  const playChime = async (): Promise<boolean> => {
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    if (ctx.state !== 'running') return false;

    try {
      const now = ctx.currentTime;
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.22, now);
      masterGain.connect(ctx.destination);

      // Gentle two-note ascending clinic chime (C5 -> G5 with soft octave shimmer)
      const notes = [
        { freq: 523.25, harmonic: 1046.5, start: 0, duration: 0.55 },
        { freq: 783.99, harmonic: 1567.98, start: 0.2, duration: 0.85 },
      ];

      for (const note of notes) {
        const startTime = now + note.start;
        const stopTime = startTime + note.duration;

        const fundamental = ctx.createOscillator();
        const fundamentalGain = ctx.createGain();
        fundamental.type = 'sine';
        fundamental.frequency.setValueAtTime(note.freq, startTime);
        fundamentalGain.gain.setValueAtTime(0.0001, startTime);
        fundamentalGain.gain.linearRampToValueAtTime(0.85, startTime + 0.018);
        fundamentalGain.gain.exponentialRampToValueAtTime(0.0001, stopTime);
        fundamental.connect(fundamentalGain);
        fundamentalGain.connect(masterGain);
        fundamental.start(startTime);
        fundamental.stop(stopTime + 0.02);

        const shimmer = ctx.createOscillator();
        const shimmerGain = ctx.createGain();
        shimmer.type = 'triangle';
        shimmer.frequency.setValueAtTime(note.harmonic, startTime);
        shimmerGain.gain.setValueAtTime(0.0001, startTime);
        shimmerGain.gain.linearRampToValueAtTime(0.16, startTime + 0.015);
        shimmerGain.gain.exponentialRampToValueAtTime(0.0001, startTime + note.duration * 0.65);
        shimmer.connect(shimmerGain);
        shimmerGain.connect(masterGain);
        shimmer.start(startTime);
        shimmer.stop(stopTime + 0.02);
      }

      return true;
    } catch {
      return false;
    }
  };

  const clearTimers = () => {
    if (speechDelayTimer !== null) {
      window.clearTimeout(speechDelayTimer);
      speechDelayTimer = null;
    }
    if (chimeIndicatorTimer !== null) {
      window.clearTimeout(chimeIndicatorTimer);
      chimeIndicatorTimer = null;
    }
  };

  const notifySpeaking = (speaking: boolean) => {
    activeSpeakingCallback?.(speaking);
  };

  const speakNextInQueue = () => {
    if (!isSpeechSynthesisSupported() || speechQueue.length === 0) {
      isSpeakingQueue = false;
      notifySpeaking(false);
      return;
    }

    const nextItem = speechQueue.shift()!;
    isSpeakingQueue = true;
    notifySpeaking(true);

    try {
      const utterance = new window.SpeechSynthesisUtterance(
        buildTokenAnnouncementText(nextItem.tokenCode, nextItem.roomLabel),
      );
      const voice = selectPreferredVoice();
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = 'en-IN';
      }
      utterance.rate = 0.94;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      const handleFinish = () => {
        if (speechQueue.length > 0) {
          speakNextInQueue();
        } else {
          isSpeakingQueue = false;
          notifySpeaking(false);
        }
      };

      utterance.onend = handleFinish;
      utterance.onerror = handleFinish;

      window.speechSynthesis.speak(utterance);
    } catch {
      isSpeakingQueue = false;
      speechQueue = [];
      notifySpeaking(false);
    }
  };

  const stopSpeech = () => {
    if (speechDelayTimer !== null) {
      window.clearTimeout(speechDelayTimer);
      speechDelayTimer = null;
    }
    speechQueue = [];
    isSpeakingQueue = false;
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speechSynthesis cancel errors
      }
    }
    notifySpeaking(false);
  };

  const stopAll = () => {
    clearTimers();
    stopSpeech();
  };

  const announceTokens: WaitingRoomAudioEngine['announceTokens'] = (items, opts) => {
    if (items.length === 0) return;

    activeSpeakingCallback = opts.onSpeakingChange ?? null;
    notifySpeaking(true);
    void playChime();

    if (opts.voiceEnabled && isSpeechSynthesisSupported()) {
      speechQueue.push(...items);
      if (!isSpeakingQueue && speechDelayTimer === null) {
        // Let the gentle two-tone chime ring cleanly before the voice begins
        speechDelayTimer = window.setTimeout(() => {
          speechDelayTimer = null;
          speakNextInQueue();
        }, 480);
      }
    } else {
      if (chimeIndicatorTimer !== null) {
        window.clearTimeout(chimeIndicatorTimer);
      }
      chimeIndicatorTimer = window.setTimeout(() => {
        chimeIndicatorTimer = null;
        if (!isSpeakingQueue) {
          notifySpeaking(false);
        }
      }, 1100);
    }
  };

  const dispose = () => {
    stopAll();
    activeSpeakingCallback = null;
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {});
    }
    audioCtx = null;
  };

  return {
    unlock,
    playChime,
    announceTokens,
    stopSpeech,
    stopAll,
    dispose,
  };
}
