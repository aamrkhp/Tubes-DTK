/* ==========================================================================
   websocket.js — WebSocket transport with auto-reconnect, ACK tracking and a
   receive watchdog. No application state lives here: the dashboard only ever
   shows data that arrived from the ESP32 over this socket.
   ========================================================================== */
(function () {
  'use strict';

  const S = (window.Stepper = window.Stepper || {});

  const MIN_BACKOFF_MS = 1000;
  const MAX_BACKOFF_MS = 8000;
  const ACK_TIMEOUT_MS = 3000;
  // The firmware streams telemetry at 10 Hz while a client is connected. If
  // nothing at all arrives for this long the link is treated as dead even if
  // the browser has not noticed the TCP drop yet.
  const RX_STALE_MS = 5000;

  const listeners = new Map(); // event name -> Set<fn>
  const pending = new Map();   // request id -> {resolve, timer}

  let socket = null;
  let state = 'disconnected'; // 'disconnected' | 'connecting' | 'connected'
  let manualClose = false;
  let attempt = 0;
  let nextId = 1;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let staleTimer = null;
  let lastRx = 0;

  function on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event).delete(fn);
  }

  function emit(event, payload) {
    const set = listeners.get(event);
    if (!set) return;
    set.forEach((fn) => {
      try {
        fn(payload);
      } catch (err) {
        console.error('[ws] listener error for "' + event + '"', err);
      }
    });
  }

  function resolveUrl() {
    if (typeof window.STEPPER_WS_URL === 'string' && window.STEPPER_WS_URL.trim()) {
      return window.STEPPER_WS_URL.trim();
    }
    try {
      const override = new URLSearchParams(window.location.search).get('ws');
      if (override) return override;
    } catch (_) {
      /* ignore malformed query strings */
    }
    const { protocol, hostname } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      if (hostname) {
        const scheme = protocol === 'https:' ? 'wss:' : 'ws:';
        return scheme + '//' + hostname + ':81/';
      }
    }
    // Opened straight from disk (file://): fall back to the ESP32 soft AP.
    return 'ws://192.168.4.1:81/';
  }

  function setState(next, detail) {
    if (state === next && next !== 'disconnected') return;
    state = next;
    emit('status', { state: next, detail: detail || '' });
  }

  function clearTimers() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (watchdogTimer) { clearInterval(watchdogTimer); watchdogTimer = null; }
    if (staleTimer) { clearTimeout(staleTimer); staleTimer = null; }
  }

  function rejectPending(reason) {
    pending.forEach((entry) => {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    });
    pending.clear();
  }

  function scheduleReconnect() {
    if (manualClose) return;
    const delay = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * Math.pow(2, attempt));
    attempt += 1;
    setState('connecting', 'Retrying in ' + (delay / 1000).toFixed(0) + ' s');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      open();
    }, delay);
  }

  function touchRx() {
    lastRx = Date.now();
    if (staleTimer) clearTimeout(staleTimer);
    if (manualClose) return;
    staleTimer = setTimeout(() => {
      if (state === 'connected' && Date.now() - lastRx >= RX_STALE_MS - 50) {
        emit('stale', {});
        teardownAndReconnect('No data from ESP32');
      }
    }, RX_STALE_MS);
  }

  function teardownAndReconnect(detail) {
    const old = socket;
    socket = null;
    if (old) {
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      try { old.close(); } catch (_) { /* ignore */ }
    }
    clearTimers();
    rejectPending('Connection lost');
    emit('disconnected', { reason: detail || 'Connection lost' });
    setState('disconnected', detail || '');
    scheduleReconnect();
  }

  function open() {
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
    manualClose = false;
    const url = resolveUrl();
    emit('url', url);
    setState('connecting', 'Connecting to ' + url);

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      attempt = 0;
      setState('connected', url);
      emit('connected', { url });
      touchRx();
      if (!watchdogTimer) {
        watchdogTimer = setInterval(() => {
          if (state === 'connected' && Date.now() - lastRx > RX_STALE_MS) {
            teardownAndReconnect('No data from ESP32');
          }
        }, 1000);
      }
    };

    ws.onmessage = (evt) => {
      if (socket !== ws) return;
      touchRx();
      let msg;
      try {
        msg = JSON.parse(evt.data);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ack' && msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
      emit('message', msg);
      if (typeof msg.type === 'string') emit(msg.type, msg);
    };

    ws.onerror = () => {
      /* onclose always follows; nothing to do here */
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      clearTimers();
      rejectPending('Connection closed');
      const wasConnected = state === 'connected';
      if (wasConnected) emit('disconnected', { reason: 'Connection closed' });
      setState('disconnected', 'Connection closed');
      scheduleReconnect();
    };
  }

  function connect() {
    manualClose = false;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    attempt = 0;
    open();
  }

  function close() {
    manualClose = true;
    clearTimers();
    if (socket) {
      const old = socket;
      socket = null;
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      try { old.close(); } catch (_) { /* ignore */ }
    }
    rejectPending('Disconnected');
    setState('disconnected', 'closed');
  }

  /**
   * Send a JSON message. If the message carries no "id" one is assigned and
   * the returned promise resolves with the matching ACK object. If the socket
   * is not open the promise rejects immediately.
   */
  function send(message) {
    return new Promise((resolve, reject) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error('Not connected to ESP32'));
        return;
      }
      const msg = Object.assign({}, message);
      const hasId = msg.id != null;
      if (!hasId) {
        msg.id = nextId++;
      }
      let text;
      try {
        text = JSON.stringify(msg);
      } catch (err) {
        reject(err);
        return;
      }
      const entry = {
        resolve,
        reject,
        timer: setTimeout(() => {
          pending.delete(msg.id);
          reject(new Error('No acknowledgement from ESP32'));
        }, ACK_TIMEOUT_MS),
      };
      pending.set(msg.id, entry);
      try {
        socket.send(text);
      } catch (err) {
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        reject(err);
      }
    });
  }

  S.ws = {
    on,
    connect,
    close,
    send,
    resolveUrl,
    getState: () => state,
  };
})();
