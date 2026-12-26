"use strict";

const $ = id => document.getElementById(id);
let connection, peer, channel, outgoing, incoming, camera, scanTimer, transferTimer;
let output, tempDir, tempName, downloadURL, started, finished = false;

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
  clearTimeout(transferTimer);
  connection?.close();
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
    const canvas = $("qr");
    CopyQR.draw(canvas, code);
    canvas.hidden = false;
  } catch {
    $("notice").textContent = "El código es largo para un QR. Copialo al otro equipo.";
  }
}

async function localCode() {
  await CopyConnection.prepareDescription(peer);
  return CopyConnection.signalCode(peer.localDescription);
}

function retryScreen() {
  screen("No pudimos generar el QR", "Revisá tu conexión a Internet. El archivo sigue seleccionado.", "next", "twoQR");
  $("next").textContent = "Reintentar";
  $("next").onclick = run(() => sendFile(outgoing));
}

function pair(room, secret, retry = true) {
  connection = CopyConnection.connect({
    room, secret, host: !!outgoing,
    onReady() {
      screen("Escaneá con el otro equipo", outgoing.name + " · " + size(outgoing.size), "twoQR");
      const url = CopyShare.files || location.protocol === "file:" ? "https://hernaneche.github.io/copy/" : location.origin + location.pathname;
      showQR(url + "#copy." + room + "." + secret);
    },
    onConnecting() {
      screen("Conectando…", "Mantené ambas páginas abiertas.");
    },
    onChannel(dc, pc) {
      peer = pc;
      attach(dc);
    },
    onError(error) {
      if (!outgoing || channel) return fail(error);
      connection.close();
      if (retry && navigator.onLine) {
        screen("Reconectando…", outgoing.name);
        return run(pair)(room, secret, false);
      }
      retryScreen();
    }
  });
}

async function sendFile(file) {
  if (!file) return;
  outgoing = file;
  screen("Preparando el envío…", file.name);
  if (!navigator.onLine) return retryScreen();
  pair(crypto.randomUUID(), CopyConnection.newSecret());
}

async function manualOffer() {
  connection?.close();
  screen("Preparando dos QR…", outgoing.name);
  peer = CopyConnection.createPeer(fail);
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
    screen("Conectando…", "Mantené ambas páginas abiertas.");
    return pair(link[1], link[2]);
  }
  const type = outgoing ? "answer" : "offer";
  let description;
  try {
    description = await CopyConnection.decodeCode(code, type);
  } catch {
    manual();
    $("notice").textContent = outgoing ? "Necesitás el QR de respuesta del receptor." : "Usá el QR o código que generó el emisor.";
    return;
  }
  CopyConnection.requireDirect(description.sdp);
  stopCamera();
  screen("Conectando…", "Mantené ambas páginas abiertas.");
  if (!outgoing) {
    peer = CopyConnection.createPeer(fail);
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
    const code = video.readyState >= 2 && CopyQR.readQR(video, video.videoWidth, video.videoHeight);
    if (code) run(useCode)(code);
    else scanTimer = setTimeout(tick, 180);
  }
  tick();
}

function attach(dc) {
  if (channel || dc.label !== "file") return dc.close();
  channel = dc;
  function opened() {
    clearTimeout(transferTimer);
    if (outgoing) screen("Esperando aceptación", outgoing.name + " · " + size(outgoing.size));
  }
  if (dc.readyState === "open") opened();
  else dc.onopen = opened;
  CopyTransfer.bind(dc, {
    file: outgoing, maxMessageSize: peer.sctp?.maxMessageSize,
    onError: fail, onProgress: progress,
    onStart() {
      started = performance.now();
      screen("Enviando…", outgoing.name);
    },
    onOffer(info, receive) {
      incoming = info;
      screen("Archivo entrante", incoming.name + " · " + size(incoming.size), "next");
      $("next").textContent = window.showSaveFilePicker ? "Guardar archivo" : "Descargar archivo";
      $("next").onclick = run(() => accept(receive));
    },
    onDone() {
      finished = true;
      if (outgoing) return screen("¡Enviado!", outgoing.name + " · " + size(outgoing.size));
      output = null;
      screen(downloadURL ? "Archivo recibido" : "¡Guardado!", incoming.name + " · " + size(incoming.size));
      if (downloadURL) {
        $("download").hidden = false;
        $("info").textContent += ". Si la descarga no empieza, tocá el botón.";
        $("download").href = downloadURL;
        $("download").download = incoming.name;
        $("download").click();
      }
    }
  });
}

async function accept(receive) {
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
  receive(output);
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
    const data = CopyQR.readQR(image, image.width, image.height);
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
if (CopyShare.files) {
  $("offline").textContent = "Copia local";
  prepareShare();
} else if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const previous = navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (previous && !$("home").hidden && !$("guide").open) location.reload();
  });
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    $("offline").textContent = "Listo sin Internet";
    $("offline").className = "ready";
    prepareShare().catch(() => { $("shareApp").hidden = true; });
  }).catch(() => { $("offline").textContent = "Modo sin conexión no disponible"; });
}
if (location.hash.startsWith("#lm1o.") || location.hash.startsWith("#copy.")) {
  const offer = location.hash;
  history.replaceState(null, "", location.pathname);
  run(useCode)(offer);
}

async function prepareShare() {
  const file = await CopyShare.prepare({
    name: "copy.html",
    media: ["icon.svg", "icon-192.png", "vendor/space-grotesk-latin-wght-normal.woff2"]
  });
  $("shareApp").hidden = false;
  $("shareApp").onclick = async () => {
    if (await CopyShare.share(file, "Copy") === "download") {
      $("notice").textContent = "Pasá copy.html al otro equipo y abrilo con un navegador.";
    }
  };
}
