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

// Use a named English voice instead of the OS default. Browsers expose no
// gender metadata, so only known female voices are selected automatically.
const preferredVoices = [
  /\b(ava|jenny|aria|emma|michelle|sara|jane|nancy|elizabeth|emma multilingual)\b/i,
  /\b(samantha|allison|susan|joelle|nicky|zoe|karen|tessa|moira|serena)\b/i,
  /^google us english\b/i,
  /\b(female|sonia|libby|maisie|hazel|catherine|siri female)\b/i,
  /\b(zira|victoria)\b/i
];
export function luciVoices(list) {
  const ranking = v => {
    const group = preferredVoices.findIndex(rule => rule.test(v.name));
    if (group < 0 || !/^en[-_]/i.test(v.lang) || /\bmale\b/i.test(v.name)) return 999;
    const localAccent = /^en[-_]us/i.test(v.lang);
    const premium = /\b(natural|neural|premium|enhanced)\b/i.test(v.name);
    return (localAccent ? 0 : 60) + (premium ? 0 : 12) + 3 * group;
  };
  return [...list].filter(v => ranking(v) < 999).sort((a,b) => ranking(a) - ranking(b));
}

const voiceList = () => luciVoices(globalThis.speechSynthesis?.getVoices?.() || []);
let preference = '';
function selectVoice(){
  const list = voiceList();
  return list.find(v => v.voiceURI === preference) || list[0];
}
function lineFor(text, voice){
  const line = new SpeechSynthesisUtterance(text.replace(/\bLuci\b/g, 'Lucy'));
  line.voice = voice;
  line.lang = voice.lang;
  line.rate = .98;
  line.pitch = 1;
  line.volume = .9;
  return line;
}

const unavailableVoice = 'A female English voice is unavailable on this device. Luci’s replies will appear here in text.';
export function installVoiceSelector({select, play, message, greeting}) {
  const synth = globalThis.speechSynthesis;
  let preview;
  const done = () => { preview = undefined; play.textContent = 'Hear Luci'; };
  const cancel = () => { if (preview) { done(); synth.cancel(); } };
  const update = () => {
    const voices = voiceList();
    select.replaceChildren();
    for(const v of voices){
      const name = v.name.replace(/^Microsoft /,'').replace(/\s+Online.*$/i,'').replace(/\s+- English.*$/i,'');
      select.add(new Option(name, v.voiceURI));
    }
    const current = selectVoice();
    if(current) select.value = current.voiceURI;
    select.hidden = voices.length < 2;
    play.disabled = !current;
    message.textContent = current ? '' : unavailableVoice;
  };
  select.onchange = () => { cancel(); preference = select.value; message.textContent = ''; };
  play.onclick = () => {
    if(preview){cancel();return}
    const voice = selectVoice();
    if(!voice || !globalThis.SpeechSynthesisUtterance){message.textContent=unavailableVoice;return}
    const line = lineFor(greeting(),voice);
    preview = line; play.textContent = 'Stop sample';
    line.onend = () => { if(preview===line) done(); };
    line.onerror = () => { if(preview===line) { done(); message.textContent='Try another voice or continue by typing.'; } };
    try { synth.speak(line); } catch { line.onerror(); }
  };
  update();
  synth?.addEventListener?.('voiceschanged',update);
  return cancel;
}

export function createDemo(handlers) {
  const Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition;
  const synth = globalThis.speechSynthesis;
  let active = false, ready = false, muted = false, audible = true;
  let recognition, speech, resolveStart, rejectStart;
  let retry, timeout, flush, pending = '', shortEnds = 0;
  let lastSpeech = '', echoUntil = 0, voiceWait, pendingVoice;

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
    clearTimeout(voiceWait);
    if (pendingVoice) synth?.removeEventListener?.('voiceschanged',pendingVoice);
    pendingVoice = null;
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
    const voice = selectVoice();
    if(!voice) {
      pendingVoice = () => { if(active && !muted && selectVoice()) say(text); };
      synth.addEventListener?.('voiceschanged',pendingVoice);
      voiceWait = setTimeout(() => {
        stopSpeaking();
        handlers.onVoiceError?.(unavailableVoice);
      },1600);
      return;
    }
    const line = lineFor(text, voice);
    lastSpeech = ' ' + words(text) + ' ';
    speech = line;
    line.onerror = () => {
      if(speech === line){
        stopSpeaking(false);
        handlers.onVoiceError?.('I couldn’t play that voice. You can still read my replies here.');
      }
    };
    line.onend = () => {
      if (speech === line) stopSpeaking(false);
    };
    handlers.onSpeaking?.(true);
    try { synth.speak(line); } catch { line.onerror(); }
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
      if (muted) { stopListening(); stopSpeaking(); }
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
