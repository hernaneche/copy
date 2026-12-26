"use strict";

window.CopyConnection = (() => {
  // Un solo QR por sentido, con la descripción WebRTC y todos los candidatos locales.
  async function signalCode(description) {
    const encoded = new Blob([description.sdp]).stream().pipeThrough(new CompressionStream("deflate"));
    const bytes = new Uint8Array(await new Response(encoded).arrayBuffer());
    const base = location.protocol === "https:" ? location.origin + location.pathname : "";
    return base + "#lm1" + description.type[0] + "." + btoa(String.fromCharCode(...bytes));
  }

  async function decodeCode(code, type) {
    const payload = code.trim().split("#lm1" + type[0] + ".")[1];
    if (!payload || payload.length > 12000) throw Error("Código incorrecto.");
    const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
    const sdp = await new Response(stream).text();
    return { type, sdp };
  }

  function requireDirect(sdp) {
    if (!sdp.startsWith("v=0") || !sdp.includes("m=application") || /m=(audio|video)/.test(sdp)) {
      throw Error("Código incorrecto.");
    }
    const candidates = sdp.split(/[\r\n]+/).filter(line => /^\s*a=candidate:/i.test(line));
    if (!candidates.length) throw Error("No se encontró una dirección local. Revisá la red.");
    for (const line of candidates) {
      const fields = line.trim().split(/\s+/);
      if (fields[6] !== "typ" || !["host", "srflx", "prflx"].includes(fields[7])) {
        throw Error("Solo se permiten conexiones directas entre equipos. Generá otro QR.");
      }
    }
  }

  async function prepareDescription(peer) {
    await peer.setLocalDescription(peer.remoteDescription ? await peer.createAnswer() : await peer.createOffer());
    if (peer.iceGatheringState !== "complete") {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 5000);
        peer.onicegatheringstatechange = () => {
          if (peer.iceGatheringState === "complete") {
            clearTimeout(timer);
            resolve();
          }
        };
      });
    }
    requireDirect(peer.localDescription.sdp);
  }

  function createPeer(fail, stun = []) {
    if (!window.RTCPeerConnection || !window.CompressionStream) throw Error("Usá un navegador actualizado o la terminal.");
    const peer = new RTCPeerConnection({ iceServers: stun.map(urls => ({ urls })) });
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === "failed") fail(Error("La red impide una conexión directa. Probá conectar los dos equipos a la misma WiFi."));
    };
    return peer;
  }

  // El enlace lleva la clave fuera de la URL que recibe el servidor HTTP.
  function newSecret() {
    return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  }

  const secretPattern = /^[A-Za-z0-9+/]{43}=$/;
  const codePattern = /^\d{6}$/;

  function invitationURL(base, { room, code, secret }, parameter) {
    const url = new URL(base, location.href);
    if (!secretPattern.test(secret)) throw Error("Secreto inválido.");
    if (parameter) {
      if (!codePattern.test(code)) throw Error("Código de sala inválido.");
      url.searchParams.set(parameter, code);
      url.hash = secret;
    } else {
      url.hash = "copy." + room + "." + secret;
    }
    return url.href;
  }

  function parseInvitation(text, parameter) {
    if (typeof text !== "string" || !text.trim()) return null;
    const value = text.trim();
    if (parameter && codePattern.test(value)) return { code: value };
    let url;
    try { url = new URL(value, location.href); } catch { return null; }
    const hash = url.hash.slice(1);
    if (/^lm1[oa]\.[A-Za-z0-9+/]+={0,2}$/.test(hash)) {
      return hash.startsWith("lm1o.") ? { offer: value } : { answer: value };
    }
    if (parameter) {
      const code = url.searchParams.get(parameter);
      if (!codePattern.test(code) || (hash && !secretPattern.test(hash))) return null;
      return { code, secret: hash || undefined };
    }
    const match = hash.match(/^copy\.([a-f0-9-]{36})\.(.+)$/);
    return match && secretPattern.test(match[2]) ? { room: match[1], secret: match[2] } : null;
  }

  const protocol = 1;

  // Este primer mensaje se mantiene estable incluso si cambia el protocolo de la app.
  function greet(dc, pc, options, auth, fail) {
    const local = { copy: protocol, app: options.appVersion ?? 1 };
    const timer = setTimeout(legacy, 10000);
    function clear() {
      clearTimeout(timer);
      dc.removeEventListener("close", legacy);
      dc.onmessage = null;
    }
    function legacy() {
      clear();
      fail(Error("El otro equipo no reconoció el saludo. Comprobá que ambos tengan una versión reciente."));
    }
    dc.addEventListener("close", legacy);
    dc.onmessage = event => {
      let remote;
      try { remote = JSON.parse(event.data); } catch { return legacy(); }
      if (!Number.isSafeInteger(remote?.copy) || !Number.isSafeInteger(remote.app) ||
          remote.copy < 1 || remote.app < 1) return legacy();
      clear();
      if (remote.copy === local.copy && remote.app === local.app) {
        options.onChannel(dc, pc, auth);
        return;
      }
      if (!options.onMismatch) return fail(Error("Las versiones son incompatibles. Actualizá la copia más antigua."));
      const newer = local.copy !== remote.copy ? local.copy > remote.copy : local.app > remote.app;
      options.onMismatch({ local, remote, newer, dc, pc, auth });
    };
    dc.send(JSON.stringify(local));
  }

  function controlChannel(pc, initiator, ready) {
    if (initiator) {
      const dc = pc.createDataChannel("file", { ordered: true });
      dc.onopen = () => ready(dc);
    } else {
      pc.ondatachannel = ({ channel }) => {
        if (channel.label !== "file") return channel.close();
        if (channel.readyState === "open") ready(channel);
        else channel.onopen = () => ready(channel);
      };
    }
  }

  // Una sesión por cada par de QR. No abre WebSockets ni consulta servidores STUN.
  function manual(options) {
    const { host, onError } = options;
    let timer, closed = false;
    const pc = createPeer(fail);
    function close() {
      closed = true;
      clearTimeout(timer);
      pc.close();
    }
    function fail(error) {
      if (closed) return;
      close();
      onError(error);
    }
    function ready(dc) {
      clearTimeout(timer);
      greet(dc, pc, options, "manual", fail);
      dc.addEventListener("close", close);
    }
    controlChannel(pc, host, ready);
    async function local() {
      await prepareDescription(pc);
      return signalCode(pc.localDescription);
    }
    return {
      close,
      offer: local,
      async receive(code) {
        const description = await decodeCode(code, host ? "answer" : "offer");
        requireDirect(description.sdp);
        await pc.setRemoteDescription(description);
        if (!host) return local();
        if (!closed && pc.connectionState !== "connected") {
          timer = setTimeout(() => fail(Error("No se pudo conectar. Revisá la red local.")), 30000);
        }
      }
    };
  }

  function signingKey(bytes) {
    return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }

  function connect(options) {
    const { room, secret, code, host, multiple = false, stun = [], onReady, onConnecting, onError, onPeerError } = options;
    if (!Array.isArray(stun) || !stun.every(url => typeof url === "string" && /^stuns?:[^\s,]+$/i.test(url))) {
      throw Error("Solo se admiten direcciones STUN.");
    }
    if (code !== undefined && (typeof code !== "string" || !codePattern.test(code))) throw Error("Usá un código de seis dígitos.");
    if (!secret && !code) throw Error("Falta el secreto o el código.");
    const keys = {};
    if (secret) keys.secret = signingKey(Uint8Array.from(atob(secret), c => c.charCodeAt(0)));
    if (code && (host || !secret)) keys.code = signingKey(new TextEncoder().encode(code));
    const receiver = room + "-r";
    const id = host ? room : receiver + (multiple ? "-" + crypto.randomUUID() : "");
    const peers = new Map();
    const timers = new Set();
    const endpoint = "wss://0.peerjs.com/peerjs?key=peerjs&id=" + encodeURIComponent(id) +
      "&token=" + crypto.randomUUID() + "&version=1.5.5";
    let ws, timeout, heartbeat, retry, stopped = false;
    let delay = 1000;

    function disconnect() {
      clearTimeout(timeout);
      clearInterval(heartbeat);
      if (ws) {
        ws.onclose = ws.onmessage = null;
        ws.close();
        ws = null;
      }
    }

    function stop() {
      stopped = true;
      clearTimeout(retry);
      disconnect();
    }

    function fatal(code, message) {
      stop();
      onError(Object.assign(Error(message), { code }));
    }

    function disconnected() {
      if (stopped) return;
      const reason = "Se perdió la conexión con el servicio de señalización.";
      if (!host || !multiple || !options.onSignalingLost) return fatal("SIGNALING_LOST", reason);
      disconnect();
      retry = setTimeout(start, delay);
      delay = Math.min(delay * 2, 30000);
      options.onSignalingLost(Object.assign(Error(reason), { code: "SIGNALING_LOST" }));
    }

    function start() {
      const socket = new WebSocket(endpoint);
      ws = socket;
      timeout = setTimeout(disconnected, host ? 8000 : 30000);
      socket.onclose = disconnected;
      socket.onmessage = event => {
        message(event, socket).catch(error => {
          if (socket !== ws) return;
          if (host && multiple) onPeerError?.(error);
          else onError(error);
        });
      };
    }

    function open(remote, auth) {
      const pc = createPeer(drop, stun);
      peers.set(remote, pc);
      const timer = setTimeout(() => drop(Error("Se agotó el tiempo de conexión.")), 30000);
      timers.add(timer);
      function drop(error) {
        if (peers.get(remote) !== pc) return;
        pc.close();
        remove();
        if (host && multiple) onPeerError?.(error);
        else onError(error);
      }
      function remove() {
        clearTimeout(timer);
        timers.delete(timer);
        peers.delete(remote);
      }
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "closed") remove();
      });
      controlChannel(pc, !host, dc => {
        clearTimeout(timer);
        timers.delete(timer);
        if (!host || !multiple) stop();
        greet(dc, pc, options, auth, drop);
        dc.addEventListener("close", () => { remove(); pc.close(); });
      });
      return pc;
    }

    async function sendDescription(pc, dst, auth, socket) {
      await prepareDescription(pc);
      const sdp = pc.localDescription;
      const signature = await crypto.subtle.sign("HMAC", await keys[auth], new TextEncoder().encode(sdp.sdp));
      const payload = {
        type: "data", connectionId: "dc_" + room, label: "file", reliable: true, serialization: "raw",
        sdp, auth, metadata: btoa(String.fromCharCode(...new Uint8Array(signature)))
      };
      if (socket === ws) socket.send(JSON.stringify({ type: host ? "ANSWER" : "OFFER", dst, payload }));
    }

    async function message(event, socket) {
      const msg = JSON.parse(event.data);
      if (msg.type === "OPEN") {
        delay = 1000;
        heartbeat = setInterval(() => socket.send('{"type":"HEARTBEAT"}'), 5000);
        clearTimeout(timeout);
        if (host) onReady?.();
        else {
          const auth = secret ? "secret" : "code";
          await sendDescription(open(room, auth), room, auth, socket);
        }
        return;
      }
      if (msg.type === "ID-TAKEN") return fatal("ID_TAKEN", "La sala ya está en uso. Elegí otra.");
      if (msg.type === "ERROR" || msg.type === "INVALID-KEY") {
        return fatal("SIGNALING_REJECTED", "El servicio rechazó la conexión.");
      }
      if (msg.type === "EXPIRE") {
        const reason = "El otro equipo no está disponible.";
        if (host && multiple) onPeerError?.(Object.assign(Error(reason), { code: "PEER_UNAVAILABLE" }));
        else fatal("PEER_UNAVAILABLE", reason);
        return;
      }
      const remote = msg.src;
      if (msg.type !== (host ? "OFFER" : "ANSWER")) return;
      if (!host && remote !== room) return;
      if (host && (multiple ? !remote.startsWith(receiver + "-") : remote !== receiver)) return;
      const { sdp: description, metadata, auth = "secret" } = msg.payload;
      if ((auth !== "secret" && auth !== "code") || !keys[auth]) throw Error("Acceso a sala inválido.");
      const signature = Uint8Array.from(atob(metadata), c => c.charCodeAt(0));
      if (description.type !== (host ? "offer" : "answer") ||
          !await crypto.subtle.verify("HMAC", await keys[auth], signature, new TextEncoder().encode(description.sdp))) {
        throw Error("El enlace no coincide con esta conexión.");
      }
      requireDirect(description.sdp);
      if (socket !== ws || (host ? peers.has(remote) : peers.get(remote)?.remoteDescription)) return;
      if (host) onConnecting?.();
      const pc = host ? open(remote, auth) : peers.get(remote);
      await pc.setRemoteDescription(description);
      if (host) await sendDescription(pc, remote, auth, socket);
    }

    start();
    return {
      close() {
        stop();
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        for (const pc of peers.values()) pc.close();
        peers.clear();
      }
    };
  }

  return { connect, manual, protocol, newSecret, invitationURL, parseInvitation, requireDirect };
})();
