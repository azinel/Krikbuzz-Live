import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSpeechRecognitionSession,
  extractTranscriptFromEvent,
  getSpeechErrorMessage,
  getSpeechRecognitionCtor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  speakText,
  stopSpeaking,
} from '../src/services/voiceService.js';

test('speech recognition support detection handles standard, webkit, and unsupported browsers', () => {
  class FakeRec {}
  assert.equal(getSpeechRecognitionCtor(null), null);
  assert.equal(isSpeechRecognitionSupported({}), false);
  assert.equal(isSpeechRecognitionSupported({ SpeechRecognition: FakeRec }), true);
  assert.equal(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeRec }), FakeRec);
  assert.equal(isSpeechRecognitionSupported({ webkitSpeechRecognition: FakeRec }), true);
});

test('extractTranscriptFromEvent combines segments, trims whitespace, and caps length', () => {
  const event = {
    results: [
      Object.assign([{ transcript: '  What is the ' }], { isFinal: true }),
      Object.assign([{ transcript: 'current score?  ' }], { isFinal: false }),
    ],
  };
  assert.deepEqual(extractTranscriptFromEvent(event, 300), {
    transcript: 'What is the current score?',
    isFinal: true,
  });

  const long = extractTranscriptFromEvent(event, 10);
  assert.equal(long.transcript, 'What is th');
  assert.deepEqual(extractTranscriptFromEvent(null), {
    transcript: '',
    isFinal: false,
  });
});

test('getSpeechErrorMessage maps known Web Speech error codes cleanly', () => {
  assert.match(getSpeechErrorMessage('not-allowed'), /permission/i);
  assert.match(getSpeechErrorMessage('service-not-allowed'), /permission/i);
  assert.match(getSpeechErrorMessage('no-speech'), /no speech/i);
  assert.match(getSpeechErrorMessage('audio-capture'), /microphone/i);
  assert.match(getSpeechErrorMessage('network'), /network/i);
  assert.equal(getSpeechErrorMessage('aborted'), '');
  assert.match(getSpeechErrorMessage('unknown-error'), /type your question/i);
});

test('createSpeechRecognitionSession forwards results, errors, and cleans up safely on stop', () => {
  let lastInstance = null;
  class FakeRecognition {
    constructor() {
      lastInstance = this;
      this.started = false;
      this.aborted = false;
    }
    start() { this.started = true; }
    abort() { this.aborted = true; }
  }

  let gotTranscript = '';
  let gotError = '';
  let ended = false;

  const session = createSpeechRecognitionSession({
    win: { SpeechRecognition: FakeRecognition },
    onResult: (t) => { gotTranscript = t; },
    onError: (_code, msg) => { gotError = msg; },
    onEnd: () => { ended = true; },
  });

  assert.ok(session);
  session.start();
  assert.equal(lastInstance.started, true);

  lastInstance.onresult({
    results: [Object.assign([{ transcript: 'How many wickets fell?' }], { isFinal: true })],
  });
  assert.equal(gotTranscript, 'How many wickets fell?');

  lastInstance.onerror({ error: 'no-speech' });
  assert.match(gotError, /no speech/i);

  lastInstance.onend();
  assert.equal(ended, true);

  // Stop/cleanup aborts safely and ignores subsequent callbacks.
  gotTranscript = '';
  session.stop();
  assert.equal(lastInstance.aborted, true);
  lastInstance.onresult({
    results: [Object.assign([{ transcript: 'Should be ignored' }], { isFinal: true })],
  });
  assert.equal(gotTranscript, '');
  // Double stop must not throw.
  assert.doesNotThrow(() => session.stop());
});

test('speech synthesis support, speakText cancel-before-speak, and stopSpeaking behave safely', () => {
  assert.equal(isSpeechSynthesisSupported(null), false);
  assert.equal(isSpeechSynthesisSupported({}), false);
  assert.deepEqual(speakText({ text: 'Hello', win: {} }), {
    started: false,
    reason: 'unsupported',
  });
  assert.equal(stopSpeaking({}), false);

  const calls = [];
  class FakeUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const fakeWin = {
    SpeechSynthesisUtterance: FakeUtterance,
    speechSynthesis: {
      cancel: () => calls.push('cancel'),
      speak: (u) => calls.push(`speak:${u.text}`),
    },
  };

  assert.equal(isSpeechSynthesisSupported(fakeWin), true);
  const res = speakText({ text: '  IND is 42/2.  ', win: fakeWin });
  assert.equal(res.started, true);
  assert.deepEqual(calls, ['cancel', 'speak:IND is 42/2.']);

  assert.equal(stopSpeaking(fakeWin), true);
  assert.deepEqual(calls, ['cancel', 'speak:IND is 42/2.', 'cancel']);
});
