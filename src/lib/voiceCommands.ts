/**
 * voiceCommands — Browser speech recognition & intent parser
 * for Senior Mode voice-assisted medication actions.
 */

export type VoiceCommandIntent =
  | 'read_next'
  | 'list_today'
  | 'list_period'
  | 'mark_taken'
  | 'snooze'
  | 'add_medication'
  | 'call_caregiver'
  | 'stop_alarm'
  | 'stop_speaking'
  | 'confirm_yes'
  | 'confirm_no'
  | 'unknown';

export type VoicePeriod = 'morning' | 'afternoon' | 'evening' | 'night';

export function parseVoicePeriod(rawTranscript: string): VoicePeriod | null {
  const text = rawTranscript.trim().toLowerCase();
  if (!text) return null;
  if (text.includes('morning') || text.includes('breakfast')) return 'morning';
  if (text.includes('afternoon') || text.includes('lunch') || text.includes('noon')) {
    return 'afternoon';
  }
  if (text.includes('evening') || text.includes('dinner')) return 'evening';
  if (text.includes('night') || text.includes('bedtime') || text.includes('sleep')) {
    return 'night';
  }
  return null;
}

export function parseVoiceCommand(
  rawTranscript: string,
  options?: { awaitingConfirmation?: boolean }
): VoiceCommandIntent {
  const text = rawTranscript.trim().toLowerCase();
  if (!text) return 'unknown';

  if (options?.awaitingConfirmation) {
    if (
      /\b(yes|yeah|yep|confirm|ok|okay|sure|correct|do it|go ahead)\b/.test(text)
    ) {
      return 'confirm_yes';
    }
    if (/\b(no|nope|cancel|stop|wait|never mind|wrong|dont|don't)\b/.test(text)) {
      return 'confirm_no';
    }
  }

  if (
    text.includes('stop alarm') ||
    text.includes('stop ringing') ||
    text.includes('silence') ||
    text.includes('turn off alarm')
  ) {
    return 'stop_alarm';
  }
  if (
    text === 'stop' ||
    text.includes('stop speaking') ||
    text.includes('stop talking') ||
    text.includes('be quiet') ||
    text === 'quiet' ||
    text === 'mute'
  ) {
    return 'stop_speaking';
  }
  if (
    text.includes('add medicine') ||
    text.includes('add medication') ||
    text.includes('new medicine') ||
    text.includes('add pill') ||
    text.includes('add tablet') ||
    text.includes('add drops')
  ) {
    return 'add_medication';
  }
  if (
    text.includes('mark') ||
    text.includes('took') ||
    text.includes('taken') ||
    text.includes('had my') ||
    text.includes('finished') ||
    text.includes('confirm')
  ) {
    return 'mark_taken';
  }
  if (
    text.includes('snooze') ||
    text.includes('later') ||
    text.includes('remind me') ||
    text.includes('delay') ||
    text.includes('not now')
  ) {
    return 'snooze';
  }
  if (
    text.includes('call') ||
    text.includes('caregiver') ||
    text.includes('help') ||
    text.includes('family') ||
    text.includes('emergency')
  ) {
    return 'call_caregiver';
  }
  if (parseVoicePeriod(text) !== null) {
    return 'list_period';
  }
  if (
    text.includes('schedule') ||
    text.includes('all medicine') ||
    text.includes('remaining') ||
    text.includes('list') ||
    (text.includes('today') &&
      /\b(medicine|medicines|meds|dose|doses|pill|pills|tablet|tablets|take)\b/.test(text))
  ) {
    return 'list_today';
  }
  if (
    text.includes('next') ||
    text.includes('repeat') ||
    text.includes('instruction') ||
    text.includes('which medicine') ||
    text.includes('what medicine') ||
    text.includes('what dose') ||
    text.includes('what pill') ||
    text.includes('what tablet') ||
    text.includes('what should i take') ||
    text.includes('dosage') ||
    text.includes('due')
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
  isFinal?: boolean;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous?: boolean;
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
  awaitingConfirmation?: boolean;
  onInterim?: (transcript: string) => void;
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
  const browserLang =
    typeof navigator !== 'undefined' && navigator.language
      ? navigator.language
      : 'en-IN';
  recognition.lang = browserLang.startsWith('en') ? browserLang : 'en-IN';
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  recognition.continuous = false;

  let settled = false;
  let manuallyStopped = false;

  recognition.onresult = (event) => {
    const lastIdx = (event.results?.length ?? 1) - 1;
    const result = event.results?.[lastIdx];
    const transcript = result?.[0]?.transcript ?? '';
    if (!transcript.trim()) return;

    if (result?.isFinal === false) {
      callbacks.onInterim?.(transcript);
      return;
    }

    settled = true;
    callbacks.onTranscript(
      transcript,
      parseVoiceCommand(transcript, {
        awaitingConfirmation: Boolean(callbacks.awaitingConfirmation),
      })
    );
  };

  recognition.onerror = (event) => {
    settled = true;
    const code = event?.error ?? '';
    if (code === 'aborted' && manuallyStopped) {
      return;
    }
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      callbacks.onError(
        'Microphone permission was denied. Please allow microphone access in your browser settings.'
      );
      return;
    }
    if (code === 'no-speech') {
      callbacks.onError('No speech detected. Tap Voice Assist and speak clearly, or tap a quick action below.');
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
    callbacks.onError('Could not hear a clear voice command. Please try again or tap a quick action below.');
  };

  recognition.onend = () => {
    if (!settled && !manuallyStopped) {
      callbacks.onError('No speech detected. Tap Voice Assist and speak clearly, or tap a quick action below.');
    }
    callbacks.onEnd?.();
  };

  try {
    recognition.start();
    return () => {
      manuallyStopped = true;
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
