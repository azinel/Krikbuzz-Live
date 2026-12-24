export const DEFAULT_MAX_QUESTION_LENGTH = 300;

export function getSpeechRecognitionCtor(
  win = typeof window !== 'undefined' ? window : null
) {
  if (!win) return null;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(
  win = typeof window !== 'undefined' ? window : null
) {
  return typeof getSpeechRecognitionCtor(win) === 'function';
}

export function isSpeechSynthesisSupported(
  win = typeof window !== 'undefined' ? window : null
) {
  return Boolean(
    win &&
      'speechSynthesis' in win &&
      win.speechSynthesis &&
      typeof win.SpeechSynthesisUtterance === 'function'
  );
}

export function extractTranscriptFromEvent(
  event,
  maxLength = DEFAULT_MAX_QUESTION_LENGTH
) {
  const results = event?.results;
  if (!results || typeof results.length !== 'number') {
    return { transcript: '', isFinal: false };
  }

  const parts = [];
  let isFinal = false;

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const alt = result?.[0];
    if (alt && typeof alt.transcript === 'string' && alt.transcript.trim()) {
      parts.push(alt.transcript.trim());
    }
    if (result?.isFinal) {
      isFinal = true;
    }
  }

  const combined = parts.join(' ').replace(/\s+/g, ' ').trim();
  const transcript =
    maxLength > 0 && combined.length > maxLength
      ? combined.slice(0, maxLength)
      : combined;

  return { transcript, isFinal };
}

export function getSpeechErrorMessage(errorCode) {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow microphone access in browser settings or type your question.';
    case 'no-speech':
      return 'No speech was detected. Please try speaking clearly again.';
    case 'audio-capture':
      return 'No working microphone was detected on this device.';
    case 'network':
      return 'Speech recognition failed due to a network error. Please try again or type your question.';
    case 'aborted':
      return '';
    default:
      return 'Voice input encountered an error. You can type your question instead.';
  }
}

export function createSpeechRecognitionSession({
  onResult,
  onError,
  onEnd,
  lang = 'en-US',
  maxLength = DEFAULT_MAX_QUESTION_LENGTH,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  const Ctor = getSpeechRecognitionCtor(win);
  if (typeof Ctor !== 'function') {
    return null;
  }

  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let active = true;

  recognition.onresult = (event) => {
    if (!active) return;
    const { transcript, isFinal } = extractTranscriptFromEvent(event, maxLength);
    if (transcript) {
      onResult?.(transcript, isFinal);
    }
  };

  recognition.onerror = (event) => {
    if (!active) return;
    const code = event?.error || 'unknown';
    const message = getSpeechErrorMessage(code);
    onError?.(code, message);
  };

  recognition.onend = () => {
    if (!active) return;
    onEnd?.();
  };

  return {
    start() {
      recognition.start();
    },
    stop() {
      if (!active) return;
      active = false;
      try {
        if (typeof recognition.abort === 'function') {
          recognition.abort();
        } else if (typeof recognition.stop === 'function') {
          recognition.stop();
        }
      } catch {
        // Ignore already-stopped recognition errors safely.
      }
    },
    finish() {
      try {
        recognition.stop();
      } catch {
        // Ignore already-stopped recognition errors safely.
      }
    },
  };
}

export function stopSpeaking(
  win = typeof window !== 'undefined' ? window : null
) {
  if (!win || !('speechSynthesis' in win) || !win.speechSynthesis) {
    return false;
  }
  try {
    win.speechSynthesis.cancel();
    return true;
  } catch {
    return false;
  }
}

export function speakText({
  text,
  onStart,
  onEnd,
  onError,
  lang = 'en-US',
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!isSpeechSynthesisSupported(win)) {
    return { started: false, reason: 'unsupported' };
  }
  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText) {
    return { started: false, reason: 'empty' };
  }

  // Stop any prior utterance so overlapping audio never plays.
  stopSpeaking(win);

  const utterance = new win.SpeechSynthesisUtterance(cleanText);
  utterance.lang = lang;
  utterance.onstart = () => onStart?.();
  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onError?.();

  try {
    win.speechSynthesis.speak(utterance);
    return { started: true, reason: 'ok', utterance };
  } catch {
    return { started: false, reason: 'failed' };
  }
}
