// Key-free mode uses the browser's voice engine, which may need a network
// connection. SpeechRecognition owns the microphone and requests permission.
const blocked = 'Microphone access is blocked. Allow it in site settings, or type instead.';
const unsupported = 'This browser can’t recognize speech. Try Chrome or type your request.';
const errors = {
  'not-allowed': blocked,
  'service-not-allowed': 'Speech recognition is disabled in this browser. You can still type.',
  'audio-capture': 'No microphone is available. Check your device or type instead.',
  'language-not-supported': 'English voice input is unavailable. You can still type.',
  network: 'The browser’s speech service couldn’t connect. Try again or type instead.'
};
const words = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const approval = /^(?:yes|yeah|yep|sure|confirm|i confirm|book (?:it|that)|go ahead|that s (?:right|correct)|sounds good|looks good)\b/;

export function createDemo(handlers) {
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const synth = globalThis.speechSynthesis;
  let active = false, ready = false, muted = false, audible = true;
  let recognition, speech, resolveStart, rejectStart;
  let retry, timeout, flush, pending = '', shortEnds = 0;
  let lastSpeech = '', echoUntil = 0;

  function clearInput() {
    clearTimeout(flush);
    pending = '';
  }
  function stopListening() {
    clearTimeout(retry);
    clearInput();
    const old = recognition;
    recognition = null;
    try { old?.abort(); } catch { /* The recognition service already stopped. */ }
  }
  function stopSpeaking(cancel = true) {
    if (!speech) return;
    speech = null;
    echoUntil = Date.now() + 300;
    if (cancel) synth.cancel();
    handlers.onSpeaking?.(false);
  }
  function finish(reason = '') {
    if (!active) return;
    active = false;
    clearTimeout(timeout);
    stopListening();
    stopSpeaking();
    if (reason && !ready) rejectStart(new Error(reason));
    else {
      resolveStart();
      handlers.onEnd?.(reason);
    }
  }
  function say(text) {
    if (!active || !ready) return;
    stopSpeaking();
    if (!text || !audible || !synth || !globalThis.SpeechSynthesisUtterance) return;
    clearInput();
    const line = new SpeechSynthesisUtterance(text);
    line.lang = 'en-US';
    lastSpeech = ' ' + words(text) + ' ';
    speech = line;
    line.onend = line.onerror = () => {
      if (speech === line) stopSpeaking(false);
    };
    handlers.onSpeaking?.(true);
    try { synth.speak(line); } catch { stopSpeaking(false); }
  }

  function listen() {
    if (!active || muted || recognition) return;
    let rec;
    try { rec = recognition = new Recognition(); }
    catch { return finish(unsupported); }
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    const overlapped = new Set();
    const began = Date.now();
    let speechOverlap = false, continuing = false;
    rec.onspeechstart = () => { speechOverlap = !!speech || Date.now() < echoUntil; };
    rec.onstart = () => {
      if (rec !== recognition || ready) return;
      clearTimeout(timeout);
      ready = true;
      resolveStart();
      handlers.onReady?.();
    };
    rec.onresult = event => {
      if (rec !== recognition || muted || !ready) return;
      clearTimeout(flush);
      continuing = false;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const item = event.results[i];
        const text = item[0].transcript.trim();
        const normalized = words(text);
        if (!normalized) continue;
        if (speechOverlap || speech || Date.now() < echoUntil) overlapped.add(i);
        // Barge-in is allowed. Never treat the assistant's own prompt, or an
        // overlapping "yes", as user approval. Track interim→final revisions.
        const overlap = overlapped.has(i);
        if (item.isFinal) overlapped.delete(i);
        if (overlap && (lastSpeech.includes(' ' + normalized + ' ') || approval.test(normalized))) continue;
        stopSpeaking();
        if (item.isFinal) pending = (pending + ' ' + text).trim();
        else continuing = true;
      }
      speechOverlap = false;
      // Coalesce adjacent final fragments, e.g. "yes … but later". An
      // unfinished correction must never promote its first word to approval.
      if (pending && !continuing) flush = setTimeout(() => {
        const text = pending;
        clearInput();
        handlers.onText(text);
      }, approval.test(words(pending)) ? 650 : 260);
    };
    rec.onerror = ({ error }) => {
      if (rec !== recognition || error === 'no-speech') return;
      finish(errors[error] || 'Voice input stopped. Please try again or type instead.');
    };
    rec.onend = () => {
      if (rec !== recognition) return;
      recognition = null;
      if (continuing) clearInput();
      // Some browsers finish each utterance or time out during a quiet pause.
      // Bound rapid retries to avoid looping on unsupported devices.
      shortEnds = Date.now() - began < 800 ? shortEnds + 1 : 0;
      if (!ready || shortEnds >= 3) return finish(unsupported);
      retry = setTimeout(listen, 180);
    };
    try { rec.start(); } catch (e) {
      finish(['NotAllowedError', 'SecurityError'].includes(e.name) ? blocked : unsupported);
    }
  }

  return {
    async start() {
      if (active) throw new Error('A voice session is already in progress.');
      if (!Recognition || globalThis.isSecureContext === false) throw new Error(unsupported);
      active = true;
      ready = muted = false;
      shortEnds = echoUntil = 0;
      return new Promise((resolve, reject) => {
        resolveStart = resolve;
        rejectStart = reject;
        timeout = setTimeout(() => finish('Microphone setup timed out. Try again or type instead.'), 30000);
        listen();
      });
    },
    mute(value) {
      muted = !!value;
      if (muted) stopListening();
      else listen();
    },
    sound(value) {
      audible = !!value;
      if (!audible) stopSpeaking();
    },
    say,
    async close() { finish(); }
  };
}
