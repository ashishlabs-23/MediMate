/**
 * voiceCommands — Lightweight browser speech recognition & intent parser
 * for Senior Mode voice-assisted medication actions.
 */

export type VoiceCommandIntent =
  | 'read_next'
  | 'list_today'
  | 'mark_taken'
  | 'snooze'
  | 'call_caregiver'
  | 'stop_alarm'
  | 'unknown';

export function parseVoiceCommand(rawTranscript: string): VoiceCommandIntent {
  const text = rawTranscript.trim().toLowerCase();
  if (!text) return 'unknown';

  if (
    text.includes('stop alarm') ||
    text.includes('stop ringing') ||
    text.includes('silence')
  ) {
    return 'stop_alarm';
  }
  if (
    text.includes('mark') ||
    text.includes('took') ||
    text.includes('taken') ||
    text.includes('confirm')
  ) {
    return 'mark_taken';
  }
  if (text.includes('snooze') || text.includes('later') || text.includes('remind me')) {
    return 'snooze';
  }
  if (text.includes('call') || text.includes('caregiver') || text.includes('help')) {
    return 'call_caregiver';
  }
  if (text.includes('today') || text.includes('schedule') || text.includes('all medicine')) {
    return 'list_today';
  }
  if (
    text.includes('what') ||
    text.includes('next') ||
    text.includes('repeat') ||
    text.includes('instruction')
  ) {
    return 'read_next';
  }
  return 'unknown';
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function listenForVoiceCommand(callbacks: {
  onTranscript: (transcript: string, intent: VoiceCommandIntent) => void;
  onError: (message: string) => void;
  onEnd?: () => void;
}): (() => void) | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    callbacks.onError('Voice input is not supported in this browser. Reading your next dose instead.');
    return null;
  }

  const recognition = new Ctor();
  recognition.lang = 'en-US';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript ?? '';
    callbacks.onTranscript(transcript, parseVoiceCommand(transcript));
  };
  recognition.onerror = (event) => {
    const code = event?.error ?? '';
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      callbacks.onError(
        'Microphone permission was denied. Please allow microphone access in your browser settings.'
      );
      return;
    }
    if (code === 'no-speech') {
      callbacks.onError('No speech detected. Tap Voice Assist and speak clearly.');
      return;
    }
    if (code === 'audio-capture') {
      callbacks.onError('No microphone was found on this device.');
      return;
    }
    if (code === 'network') {
      callbacks.onError('Voice recognition needs an active internet connection.');
      return;
    }
    callbacks.onError('Could not hear a clear voice command. Please try again or tap a button.');
  };
  recognition.onend = () => {
    callbacks.onEnd?.();
  };

  try {
    recognition.start();
    return () => {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors
      }
    };
  } catch {
    callbacks.onError('Unable to start microphone. Please check browser permissions.');
    return null;
  }
}
