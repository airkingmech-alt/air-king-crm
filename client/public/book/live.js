// The microphone and remote speech use WebRTC media tracks. Only the app
// server exchanges the SDP offer for a session with OpenAI.
const lost = 'Voice disconnected before the session could finish. Please reconnect.';
const unavailable = 'Couldn’t connect to voice. Try again or type your request.';
const superseded = { status: 'superseded', message: 'Use the caller’s latest request instead.' };

// Responses can be generating a tool request or waiting on the calendar while
// the caller continues speaking. Never block media or the event loop on a tool.
function toolBridge(handlers, send) {
  const seen = new Set(), pending = new Map(), active = new Map();
  let revision = 0, stopped = false, busy = false;
  function progress() {
    const next = !!(pending.size || active.size);
    if (busy !== next) handlers.onBusy?.(busy = next);
  }
  function interrupt() {
    revision++;
    for (const job of pending.values()) {
      // A submitted confirmation can already have committed. Reconcile its
      // result, never report it as a cancelled lookup.
      if (job.name === 'check_availability' || job.name === 'prepare_booking') job.controller.abort();
    }
  }
  async function execute(item, stale) {
    const { call_id, name } = item;
    if (!call_id || seen.has(call_id)) return;
    seen.add(call_id);
    const controller = new AbortController();
    pending.set(call_id, { name, controller });
    progress();
    let result;
    try {
      result = stale ? superseded : await handlers.onTool(name, JSON.parse(item.arguments), controller.signal);
    } catch {
      result = { status: 'error', message: 'Unable to verify this operation. Check the calendar before retrying.' };
    }
    if (stopped) return;
    if (controller.signal.aborted) result = superseded;
    pending.delete(call_id);
    send('response.item.create', {
      item: { type: 'function_call_output', call_id, output: JSON.stringify(result ?? {}) }
    });
    // One continuation after all outstanding results, even if a server sends
    // multiple calls. A later call can trigger another continuation.
    if (!pending.size) send('response.create');
    progress();
  }
  function receive({ delegation_id, event }) {
    if (!event || stopped) return;
    if (event.type === 'response.created') {
      active.set(delegation_id, revision);
    } else if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
      void execute(event.item, active.has(delegation_id) && active.get(delegation_id) !== revision);
    } else if (['response.completed', 'response.cancelled', 'response.incomplete', 'response.failed'].includes(event.type)) {
      active.delete(delegation_id);
    }
    progress();
  }
  function stop() {
    stopped = true;
    for (const { controller } of pending.values()) controller.abort();
    pending.clear();
    active.clear();
    progress();
  }
  return { receive, interrupt, stop };
}

function waitForIce(peer, signal) {
  return new Promise((resolve, reject) => {
    function check() {
      if (peer.iceGatheringState !== 'complete' && !signal.aborted) return;
      peer.removeEventListener('icegatheringstatechange', check);
      signal.removeEventListener('abort', check);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    }
    peer.addEventListener('icegatheringstatechange', check);
    signal.addEventListener('abort', check);
    check();
  });
}

export function createLive(handlers) {
  let current;
  return {
    async start(context) {
      if (current) throw new Error('A voice session is already in progress.');
      current = call(handlers, () => { current = undefined; });
      return current.start(context);
    },
    async close() { await current?.close(); },
    mute(muted) { current?.mute(muted); }, sound(enabled) { current?.sound(enabled); },
    context(text) { current?.context(text); }
  };
}

function call(handlers, released) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const tools = toolBridge(handlers, send);
  let peer, events, audio, stream, startupTimer, disconnectTimer, closeTimer;
  let ready = false, closing = false, muted = false, message = '';
  let resolveStart, rejectStart, resolveClose;
  const started = new Promise((resolve, reject) => { resolveStart = resolve; rejectStart = reject; });
  const closed = new Promise(resolve => { resolveClose = resolve; });

  function finish(error = '') {
    if (signal.aborted) return;
    clearTimeout(startupTimer);
    clearTimeout(disconnectTimer);
    clearTimeout(closeTimer);
    lifetime.abort();
    tools.stop();
    stream?.getTracks().forEach(t => t.stop());
    if (audio) {
      audio.pause();
      audio.srcObject?.getTracks().forEach(t => t.stop());
      audio.srcObject = null;
    }
    events?.close();
    peer?.close();
    released();
    resolveClose();
    if (!ready && error) rejectStart(new Error(error));
    else {
      resolveStart();
      handlers.onEnd?.(error);
    }
  }
  function send(type, data = {}) {
    if (signal.aborted || closing || !ready) return;
    try {
      if (events.readyState !== 'open') return finish(lost);
      events.send(JSON.stringify({ type, event_id: crypto.randomUUID(), ...data }));
    } catch { finish(lost); }
  }
  function mute(value) {
    muted = !!value;
    stream?.getAudioTracks().forEach(t => { t.enabled = !muted && !closing; });
  }
  function close(error = '') {
    if (signal.aborted || closing) return closed;
    closing = true;
    message = error;
    mute(true);
    tools.stop();
    if (audio) audio.muted = true;
    if (!ready || events?.readyState !== 'open') {
      finish(error || (ready ? lost : ''));
    } else {
      // Keep receiving until the final event. The mic is already silent.
      closeTimer = setTimeout(() => finish(message || lost), 5000);
      try { events.send(JSON.stringify({ type: 'session.close', event_id: crypto.randomUUID() })); }
      catch { finish(message || lost); }
    }
    return closed;
  }
  function context(text) {
    if (closing || signal.aborted || !ready) return;
    tools.interrupt();
    send('session.thinking.append', { delegation_id: null, content: text });
  }
  function receive({ data }) {
    let packet;
    try { packet = JSON.parse(data); } catch { return; }
    if (packet?.type === 'session.closed') {
      const reason = { connection_lost: 'Voice disconnected.', content: 'Voice stopped for safety.', expired: 'The voice session expired.' };
      return finish(message || reason[packet.reason] || (ready ? '' : unavailable));
    }
    if (!packet || closing || signal.aborted) return;
    if (packet.type === 'session.started' && !ready) {
      clearTimeout(startupTimer);
      ready = true;
      resolveStart();
      handlers.onReady?.();
    } else if (packet.type === 'error' || packet.event?.type === 'response.failed') {
      void close('The voice assistant couldn’t continue. You can still book by typing.');
    } else if (packet.type === 'response.event') {
      tools.receive(packet);
    } else if (packet.type === 'session.input_transcript.delta' || packet.type === 'session.output_transcript.delta') {
      const input = packet.type === 'session.input_transcript.delta';
      if (input && /[\p{L}\p{N}]/u.test(packet.delta)) tools.interrupt();
      handlers.onTranscript?.(input ? 'user' : 'assistant', packet.delta);
    }
  }
  async function connect(context) {
    if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
      return finish('Voice needs a supported browser and a secure connection. You can still type.');
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: true, noiseSuppression: true, autoGainControl: true
      } });
    } catch (error) {
      return finish(error.name === 'NotAllowedError' || error.name === 'SecurityError'
        ? 'Microphone access is blocked. Allow it in your browser’s site settings, or type instead.'
        : 'No microphone is available. Check your device and try again, or type instead.');
    }
    // The permission dialog can outlive a cancelled call.
    if (signal.aborted) return stream.getTracks().forEach(t => t.stop());
    startupTimer = setTimeout(() => finish('Voice connection timed out. Please try again.'), 30000);
    mute(muted);
    audio = new Audio();
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    peer = new RTCPeerConnection();
    peer.addEventListener('track', ({ track }) => {
      if (track.kind !== 'audio') return;
      audio.srcObject = new MediaStream([track]);
      audio.play().catch(() => close('Audio playback was blocked. Allow sound in your browser and try again.'));
    }, { signal });
    peer.addEventListener('connectionstatechange', () => {
      clearTimeout(disconnectTimer);
      if (['failed', 'closed'].includes(peer.connectionState)) finish(lost);
      else if (peer.connectionState === 'disconnected') disconnectTimer = setTimeout(() => finish(lost), 5000);
    }, { signal });
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => close('The microphone disconnected.'), { signal });
      peer.addTrack(track, stream);
    }
    events = peer.createDataChannel('oai-events');
    events.addEventListener('message', receive, { signal });
    events.addEventListener('close', () => finish(message || lost), { signal });
    events.addEventListener('error', () => finish(lost), { signal });
    await peer.setLocalDescription(await peer.createOffer());
    await waitForIce(peer, signal);
    const sdp = peer.localDescription?.sdp;
    if (!sdp) return finish(unavailable);
    const response = await fetch('/api/public/front-desk/live', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sdp, context }), signal
    });
    const result = await response.json();
    if (signal.aborted) return;
    if (!response.ok || !result?.sdp) return finish(typeof result?.error === 'string' ? result.error : unavailable);
    await peer.setRemoteDescription({ type: 'answer', sdp: result.sdp });
    // HTTP session creation starts the call. Wait for session.started.
  }
  return {
    start(context) {
      void connect(context).catch(() => finish(unavailable));
      return started;
    },
    close, mute, context, sound(enabled){ if(audio && !closing)audio.muted=!enabled; }
  };
}
