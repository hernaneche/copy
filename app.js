"use strict";

const $ = id => document.getElementById(id);
let peer, channel, outgoing, incoming, camera, scanTimer, transferTimer;
let output, tempDir, tempName, downloadURL, started, finished = false;
let sent = 0, received = 0, confirmed = 0, endSent = false;
const block = 1024 * 1024;

function run(task) {
  return async (...args) => {
    try { await task(...args); }
    catch (error) { fail(error); }
  };
}

function screen(title, info, ...visible) {
  $("home").hidden = true;
  $("session").hidden = false;
  $("heading").textContent = title;
  $("info").textContent = info;
  $("notice").textContent = "";
  for (const id of ["entry", "qr", "video", "meter", "next", "download", "copy", "paste", "twoQR"]) {
    $(id).hidden = !visible.includes(id);
  }
}

function stopCamera() {
  clearTimeout(scanTimer);
  camera?.getTracks().forEach(track => track.stop());
  camera = null;
  $("video").srcObject = null;
}

async function cleanup() {
  stopCamera();
  stopSignaling();
  peer?.close();
  if (downloadURL) URL.revokeObjectURL(downloadURL);
  if (output) await output.abort().catch(() => {});
  if (tempName) await tempDir.removeEntry(tempName).catch(() => {});
}

function fail(error) {
  if (finished) return;
  finished = true;
  cleanup();
  screen("Se interrumpió el envío", error.message || "Revisá la conexión entre los equipos y probá de nuevo.");
}

function size(bytes) {
  if (bytes < 1024) return bytes + " B";
  const power = Math.min(4, Math.floor(Math.log2(bytes) / 10));
  return (bytes / 1024 ** power).toFixed(1) + ["", " KB", " MB", " GB", " TB"][power];
}

function progress(done, total) {
  const elapsed = Math.max(0.1, (performance.now() - started) / 1000);
  $("meter").hidden = false;
  $("meter").querySelector("progress").value = total ? done / total : 1;
  $("stats").textContent = size(done) + " de " + size(total) + " · " + size(done / elapsed) + "/s";
}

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

function showQR(code) {
  $("copy").hidden = false;
  $("copy").textContent = "Copiar código";
  $("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      $("copy").textContent = "Código copiado";
    } catch {
      prompt("Copiá el código", code);
    }
  };
  try {
    const qr = qrcode(0, "L");
    qr.addData(code);
    qr.make();
    const canvas = $("qr");
    const n = qr.getModuleCount();
    const scale = Math.max(2, Math.floor(Math.min(340, innerWidth - 84) / (n + 8)));
    canvas.width = canvas.height = (n + 8) * scale;
    canvas.style.maxWidth = canvas.width + "px";
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "black";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (qr.isDark(y, x)) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }
    canvas.hidden = false;
  } catch {
    $("notice").textContent = "El código es largo para un QR. Copialo al otro equipo.";
  }
}

function requireDirect(sdp) {
  if (!sdp.startsWith("v=0") || !sdp.includes("m=application") || /m=(audio|video)/.test(sdp)) {
    throw Error("Código incorrecto.");
  }
  const candidates = sdp.split(/[\r\n]+/).filter(line => /^\s*a=candidate:/i.test(line));
  if (!candidates.length) throw Error("No se encontró una dirección local. Revisá la red.");
  for (const line of candidates) {
    const fields = line.trim().split(/\s+/);
    if (fields[6] !== "typ" || fields[7] !== "host") {
      throw Error("Solo se permiten conexiones directas entre equipos. Generá otro QR.");
    }
  }
}

async function prepareDescription() {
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

async function localCode() {
  await prepareDescription();
  return signalCode(peer.localDescription);
}

function createPeer() {
  if (!window.RTCPeerConnection || !window.CompressionStream) throw Error("Usá un navegador actualizado o la terminal.");
  peer = new RTCPeerConnection({ iceServers: [] });
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "failed") fail(Error("No hay conexión directa. Revisá si la red permite la comunicación entre dispositivos."));
  };
}

// El QR lleva la clave en el fragmento de la URL. La firma vincula
// cada descripción WebRTC con el QR que escaneó el receptor.
let socket, heartbeat;

function stopSignaling() {
  clearInterval(heartbeat);
  clearTimeout(transferTimer);
  socket?.close();
  socket = null;
}

function retryScreen() {
  screen("No pudimos generar el QR", "Revisá tu conexión a Internet. El archivo sigue seleccionado.", "next", "twoQR");
  $("next").textContent = "Reintentar";
  $("next").onclick = run(() => sendFile(outgoing));
}

async function pair(room, secret, retry = true) {
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(atob(secret), c => c.charCodeAt(0)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const id = outgoing ? room : room + "-r";
  const dst = outgoing ? room + "-r" : room;
  const ws = new WebSocket("wss://0.peerjs.com/peerjs?key=peerjs&id=" + id + "&token=" + crypto.randomUUID() + "&version=1.5.5");
  socket = ws;
  const timeout = () => {
    if (socket !== ws) return;
    if (!outgoing || peer) return fail(Error("No se pudo conectar. Volvé a empezar con un QR nuevo."));
    stopSignaling();
    if (retry && navigator.onLine) {
      screen("Reconectando…", outgoing.name);
      return run(pair)(room, secret, false);
    }
    retryScreen();
  };
  transferTimer = setTimeout(timeout, outgoing ? 8000 : 30000);
  ws.onclose = timeout;

  async function sendDescription() {
    await prepareDescription();
    const sdp = peer.localDescription;
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(sdp.sdp));
    const payload = {
      type: "data", connectionId: "dc_" + room, label: "file", reliable: true, serialization: "raw",
      sdp, metadata: btoa(String.fromCharCode(...new Uint8Array(signature)))
    };
    ws.send(JSON.stringify({ type: outgoing ? "ANSWER" : "OFFER", dst, payload }));
  }

  ws.onmessage = run(async event => {
    if (socket !== ws) return;
    const msg = JSON.parse(event.data);
    if (msg.type === "OPEN") {
      heartbeat = setInterval(() => ws.send('{"type":"HEARTBEAT"}'), 5000);
      if (outgoing) {
        clearTimeout(transferTimer);
        screen("Escaneá con el otro equipo", outgoing.name + " · " + size(outgoing.size), "twoQR");
        showQR(location.origin + location.pathname + "#copy." + room + "." + secret);
      } else {
        // El receptor inicia la negociación al abrir el enlace.
        createPeer();
        attach(peer.createDataChannel("file", { ordered: true }));
        await sendDescription();
      }
      return;
    }
    if (["ERROR", "ID-TAKEN", "EXPIRE"].includes(msg.type)) return timeout();
    if (msg.src !== dst || msg.type !== (outgoing ? "OFFER" : "ANSWER")) return;
    const { sdp: description, metadata } = msg.payload;
    const signature = Uint8Array.from(atob(metadata), c => c.charCodeAt(0));
    if (description.type !== (outgoing ? "offer" : "answer") ||
        !await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(description.sdp))) {
      throw Error("El enlace no coincide con esta conexión.");
    }
    requireDirect(description.sdp);
    if (socket !== ws || peer?.remoteDescription) return;
    if (outgoing) {
      screen("Conectando…", "Mantené ambas páginas abiertas.");
      transferTimer = setTimeout(timeout, 30000);
      createPeer();
      peer.ondatachannel = event => attach(event.channel);
    }
    await peer.setRemoteDescription(description);
    if (outgoing) await sendDescription();
  });
}

async function sendFile(file) {
  if (!file) return;
  outgoing = file;
  screen("Preparando el envío…", file.name);
  if (!navigator.onLine) return retryScreen();
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  await pair(crypto.randomUUID(), secret);
}

async function manualOffer() {
  stopSignaling();
  screen("Preparando dos QR…", outgoing.name);
  createPeer();
  attach(peer.createDataChannel("file", { ordered: true }));
  const code = await localCode();
  screen("1 de 2 · Escaneá este QR", "En el otro equipo, abrí Copy y tocá Recibir.", "next", "paste");
  showQR(code);
  $("next").textContent = "Escanear el segundo QR";
  $("next").onclick = run(scan);
}

async function useCode(code) {
  const link = code.trim().match(/#copy\.([a-f0-9-]{36})\.([A-Za-z0-9+/]{43}=)$/);
  if (link && !outgoing) {
    stopCamera();
    screen("Conectando\u2026", "Manten\u00E9 ambas p\u00E1ginas abiertas.");
    return pair(link[1], link[2]);
  }
  const type = outgoing ? "answer" : "offer";
  let description;
  try {
    description = await decodeCode(code, type);
  } catch {
    manual();
    $("notice").textContent = outgoing ? "Necesitás el QR de respuesta del receptor." : "Usá el QR o código que generó el emisor.";
    return;
  }
  requireDirect(description.sdp);
  stopCamera();
  screen("Conectando…", "Mantené ambas páginas abiertas.");
  if (!outgoing) {
    createPeer();
    peer.ondatachannel = event => attach(event.channel);
  }
  await peer.setRemoteDescription(description);
  if (outgoing) {
    if (channel.readyState !== "open") {
      transferTimer = setTimeout(() => fail(Error("No se pudo conectar. Probá en otra red o usá la terminal.")), 30000);
    }
  } else {
    const answer = await localCode();
    if (!finished && channel?.readyState !== "open") {
      screen("2 de 2 · Mostrá este QR", "En el equipo que envía, tocá Escanear el segundo QR y apuntá a esta pantalla.");
      showQR(answer);
    }
  }
}

function manual() {
  stopCamera();
  $("code").value = "";
  screen(outgoing ? "Código de respuesta" : "Recibir archivo", "Pegá el código del otro equipo o elegí una captura del QR.", "entry", "next");
  $("next").textContent = "Usar cámara";
  $("next").onclick = run(scan);
}

const frame = document.createElement("canvas");
const context = frame.getContext("2d", { willReadFrequently: true });
function readQR(source, width, height) {
  const scale = Math.min(1, 1280 / Math.max(width, height));
  frame.width = width * scale;
  frame.height = height * scale;
  context.drawImage(source, 0, 0, frame.width, frame.height);
  const data = context.getImageData(0, 0, frame.width, frame.height);
  return jsQR(data.data, data.width, data.height, { inversionAttempts: "dontInvert" })?.data;
}

async function scan() {
  const video = $("video");
  screen("Escaneá el QR", "Apuntá al código del otro equipo.", "video", "paste");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }
    });
    if (video.hidden) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    camera = video.srcObject = stream;
    await video.play();
  } catch {
    manual();
    $("notice").textContent = "La cámara no está disponible. Podés usar una captura o pegar el código.";
    return;
  }
  function tick() {
    if (!camera) return;
    const code = video.readyState >= 2 && readQR(video, video.videoWidth, video.videoHeight);
    if (code) run(useCode)(code);
    else scanTimer = setTimeout(tick, 180);
  }
  tick();
}

function attach(dc) {
  if (channel || dc.label !== "file") return dc.close();
  channel = dc;
  dc.binaryType = "arraybuffer";
  dc.onclose = () => fail(Error("El otro equipo se desconectó."));
  dc.onerror = () => fail(Error("Se perdió la conexión con el otro equipo."));
  function opened() {
    stopSignaling();
    if (outgoing) {
      screen("Esperando aceptación", outgoing.name + " · " + size(outgoing.size));
      dc.send(JSON.stringify({ name: outgoing.name, size: outgoing.size }));
    }
  }
  if (dc.readyState === "open") opened();
  else dc.onopen = opened;
  // Serializar las escrituras aunque lleguen varios bloques en el mismo instante.
  let pending = Promise.resolve();
  dc.onmessage = event => {
    pending = pending.then(() => handle(event.data)).catch(fail);
  };
}

async function handle(data) {
  if (finished) return;
  if (typeof data !== "string") {
    if (!output || received + data.byteLength > incoming.size) throw Error("Tamaño inesperado.");
    await output.write(data);
    received += data.byteLength;
    if (received - confirmed >= block || received === incoming.size) {
      confirmed = received;
      channel.send(JSON.stringify({ ack: received }));
      progress(received, incoming.size);
    }
    return;
  }
  const msg = JSON.parse(data);
  if (outgoing) {
    if (msg.ready && !started) {
      started = performance.now();
      screen("Enviando…", outgoing.name);
      await pump();
    } else if (msg.done && endSent) {
      finished = true;
      screen("¡Enviado!", outgoing.name + " · " + size(outgoing.size));
      channel.close();
    } else if (Number.isSafeInteger(msg.ack) && msg.ack > confirmed && msg.ack <= sent) {
      confirmed = msg.ack;
      progress(confirmed, outgoing.size);
      await pump();
    }
    return;
  }
  if (!incoming && typeof msg.name === "string" && Number.isSafeInteger(msg.size) && msg.size >= 0) {
    incoming = { name: msg.name.replace(/[\\/]/g, "_") || "archivo", size: msg.size };
    screen("Archivo entrante", incoming.name + " · " + size(incoming.size), "next");
    $("next").textContent = window.showSaveFilePicker ? "Guardar archivo" : "Descargar archivo";
    $("next").onclick = run(accept);
  } else if (msg.end && output && received === incoming.size) {
    await output.close();
    output = null;
    finished = true;
    screen(downloadURL ? "Archivo recibido" : "¡Guardado!", incoming.name + " · " + size(received));
    if (downloadURL) {
      $("download").hidden = false;
      $("info").textContent += ". Si la descarga no empieza, tocá el botón.";
      $("download").href = downloadURL;
      $("download").download = incoming.name;
      $("download").click();
    }
    channel.send('{"done":true}');
  }
}

// Como máximo ocho bloques pendientes de confirmación en el receptor.
async function pump() {
  if (endSent) return;
  const chunk = Math.min(65536, peer.sctp.maxMessageSize || 16384);
  while (sent < outgoing.size && sent - confirmed < 8 * block) {
    const bytes = await outgoing.slice(sent, sent + block).arrayBuffer();
    for (let i = 0; i < bytes.byteLength; i += chunk) channel.send(bytes.slice(i, i + chunk));
    sent += bytes.byteLength;
  }
  if (sent === outgoing.size) {
    endSent = true;
    channel.send('{"end":true}');
  }
}

async function accept() {
  $("next").disabled = true;
  try {
    if (window.showSaveFilePicker) {
      const file = await showSaveFilePicker({ suggestedName: incoming.name });
      output = await file.createWritable();
    } else if (navigator.storage?.getDirectory && window.FileSystemFileHandle?.prototype.createWritable) {
      tempDir = await navigator.storage.getDirectory();
      tempName = "lmns-" + crypto.randomUUID();
      const file = await tempDir.getFileHandle(tempName, { create: true });
      const writer = await file.createWritable();
      output = {
        write: data => writer.write(data),
        abort: () => writer.abort(),
        async close() {
          await writer.close();
          downloadURL = URL.createObjectURL(await file.getFile());
        }
      };
    } else {
      const parts = [];
      output = {
        write: data => parts.push(data),
        abort: () => parts.length = 0,
        close: () => { downloadURL = URL.createObjectURL(new Blob(parts)); }
      };
    }
  } catch (err) {
    if (err.name === "AbortError") return;
    throw err;
  } finally {
    $("next").disabled = false;
  }
  screen("Recibiendo…", incoming.name);
  started = performance.now();
  channel.send('{"ready":true}');
}

$("send").onclick = () => $("picker").click();
$("picker").onchange = run(() => sendFile($("picker").files[0]));
$("receive").onclick = run(scan);
$("twoQR").onclick = run(manualOffer);
$("manual").onclick = $("paste").onclick = manual;
$("connect").onclick = run(() => useCode($("code").value));
$("photo").onclick = () => $("image").click();
$("image").onchange = run(async () => {
  const file = $("image").files[0];
  if (!file) return;
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const data = readQR(image, image.width, image.height);
    if (data) await useCode(data);
    else $("notice").textContent = "No pude leer el QR. Probá otra imagen.";
  } finally {
    URL.revokeObjectURL(image.src);
    $("image").value = "";
  }
});
$("back").onclick = async () => {
  finished = true;
  await cleanup();
  location.reload();
};
window.addEventListener("pagehide", cleanup);
window.addEventListener("dragover", event => {
  event.preventDefault();
  if (!$("home").hidden) document.body.classList.add("dragging");
});
window.addEventListener("dragleave", event => {
  if (!event.relatedTarget) document.body.classList.remove("dragging");
});
window.addEventListener("drop", run(event => {
  event.preventDefault();
  document.body.classList.remove("dragging");
  if ($("home").hidden) return;
  const files = event.dataTransfer.files;
  if (files.length !== 1) $("notice").textContent = "Elegí un archivo por vez.";
  else return sendFile(files[0]);
}));
for (const id of ["help", "terminal"]) {
  $(id).onclick = () => {
    $("steps").hidden = id !== "help";
    $("commands").hidden = id !== "terminal";
    $("guide").showModal();
  };
}
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const previous = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (previous && !$("home").hidden && !$("guide").open) location.reload();
  });
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    $("offline").textContent = "Listo sin Internet";
    $("offline").className = "ready";
  }).catch(() => { $("offline").textContent = "Modo sin conexión no disponible"; });
}
if (location.hash.startsWith("#lm1o.") || location.hash.startsWith("#copy.")) {
  const offer = location.hash;
  history.replaceState(null, "", location.pathname);
  run(useCode)(offer);
}
