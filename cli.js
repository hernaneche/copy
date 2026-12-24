"use strict";
const fs = require("fs");
const path = require("path");
const os = require("os");
const qrCode = require("./vendor/qrcode.js");

function printQR(url) {
  const qr = qrCode(0, "M");
  qr.addData(url);
  qr.make();
  const size = qr.getModuleCount();
  const black = (x, y) => x >= 0 && y >= 0 && x < size && y < size && qr.isDark(y, x);
  for (let y = -4; y < size + 4; y += 2) {
    let row = "";
    for (let x = -4; x < size + 4; x++) {
      row += " ▀▄█"[Number(black(x, y)) + 2 * Number(black(x, y + 1))];
    }
    console.log("\x1b[30;107m" + row + "\x1b[0m");
  }
}

const uploadPage = `<!doctype html><html lang="es"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Enviar · Look Mom, No Servers!</title>
<style>
body{margin:0;min-height:100svh;display:grid;place-items:center;background:#f8f6ed;color:#18263c;font:17px system-ui;text-align:center}
main{padding:24px;width:min(80%,420px)}h1{letter-spacing:-.06em}button{border:2px solid #18263c;border-radius:14px;background:#364dfa;color:white;font:inherit;font-weight:bold;padding:16px;width:100%;box-shadow:3px 4px #18263c}
progress{width:100%;accent-color:#364dfa}p{overflow-wrap:anywhere}
</style>
<main><b>Look Mom, No Servers!</b><h1>Enviar a la compu</h1>
<p id="info">Elegí un archivo para enviarlo por esta red.</p>
<input id="file" type="file" hidden><button id="pick">Elegir y enviar</button>
<progress id="bar" hidden max="1"></progress></main>
<script>
const pick=document.querySelector("#pick"), file=document.querySelector("#file"),
info=document.querySelector("#info"), bar=document.querySelector("#bar");
pick.onclick=()=>file.click();
file.onchange=()=>{
  const selected=file.files[0];
  if(!selected)return;
  pick.hidden=true;bar.hidden=false;bar.value=0;info.textContent=selected.name;
  const req=new XMLHttpRequest();
  req.open("POST",location.pathname);
  req.setRequestHeader("X-Filename",encodeURIComponent(selected.name));
  req.upload.onprogress=e=>{if(e.lengthComputable)bar.value=e.loaded/e.total};
  req.onloadend=()=>{
    bar.hidden=true;file.value="";
    pick.hidden=req.status===201;
    info.textContent=req.responseText||"Se cortó la conexión. Intentá de nuevo.";
  };
  req.send(selected);
};
</script></html>`;

module.exports = function run(mode) {
  const args = Bun.argv.slice(2);
  const i = args.indexOf("--host");
  const interfaces = Object.values(os.networkInterfaces()).flat().filter(n => n.family === "IPv4");
  const host = i === -1 ? interfaces.find(n => !n.internal)?.address : args.splice(i, 2)[1];
  const sending = mode === "send";
  if (args.includes("--help") || args.length > 1 || (sending && !args.length)) {
    console.log("Uso: " + mode + (sending ? " archivo" : " [carpeta]") + " [--host IP]");
    return;
  }
  if (!host || !interfaces.some(n => n.address === host)) {
    console.error("Elegí la IPv4 de tu interfaz con --host IP.");
    process.exitCode = 1;
    return;
  }
  const target = path.resolve(args[0] || ".");
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!(sending ? stat?.isFile() : stat?.isDirectory())) {
    console.error(sending ? "Elegí un archivo existente." : "Elegí una carpeta existente.");
    process.exitCode = 1;
    return;
  }
  const token = "/" + crypto.randomUUID();
  let busy = false;
  const server = Bun.serve({
    hostname: host,
    port: 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(req) {
      const headers = new Headers({
        "Cache-Control": "no-store",
        "Connection": "close",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer"
      });
      const reply = (status, text) => new Response(text, { status, headers });
      if (new URL(req.url).pathname !== token) return reply(404, "Enlace inválido.");
      if (!sending && req.method === "GET") {
        headers.set("Content-Type", "text/html; charset=utf-8");
        return reply(200, uploadPage);
      }
      if (req.method !== (sending ? "GET" : "POST")) return reply(405, "Método inválido.");
      if (busy) return reply(409, "Ya hay una transferencia en curso.");
      if (sending) {
        const name = encodeURIComponent(path.basename(target)).replace(/'/g, "%27");
        headers.set("Content-Type", "application/octet-stream");
        headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + name);
        busy = true;
        const reader = Bun.file(target).stream().getReader();
        return reply(200, new ReadableStream({
          async pull(controller) {
            const { done, value } = await reader.read();
            if (!done) return controller.enqueue(value);
            controller.close();
            console.log("Enviado:", target);
            server.stop(false);
          },
          cancel() {
            busy = false;
            return reader.cancel();
          }
        }));
      }

      let name;
      try {
        name = decodeURIComponent(req.headers.get("X-Filename") || "");
      } catch {
        return reply(400, "Nombre de archivo inválido.");
      }
      if (!name || /[\\/:\x00-\x1f]/.test(name) || name === "." || name === "..") {
        return reply(400, "Nombre de archivo inválido.");
      }
      busy = true;
      const destination = path.join(target, name);
      let file;
      try {
        file = await fs.promises.open(destination, "wx");
        if (req.body) {
          for await (const chunk of req.body) {
            const { bytesWritten } = await file.write(chunk);
            if (bytesWritten !== chunk.byteLength) throw new Error("Escritura incompleta.");
          }
        }
        const length = req.headers.get("Content-Length");
        if (length !== null && (await file.stat()).size !== Number(length)) {
          throw new Error("Archivo incompleto.");
        }
        await file.close();
        console.log("Recibido:", destination);
        server.stop(false);
        return reply(201, "¡Listo! Archivo recibido en la computadora.");
      } catch (error) {
        if (file) {
          await file.close().catch(() => {});
          await fs.promises.unlink(destination).catch(() => {});
        }
        console.error("Transferencia interrumpida:", error.message);
        return reply(409, error.code === "EEXIST" ? "Ese nombre ya existe. Elegí otro archivo." : "No se pudo completar la transferencia.");
      } finally {
        busy = false;
      }
    }
  });
  const url = "http://" + host + ":" + server.port + token;
  console.log(sending ? "Descargar en el teléfono" : "Enviar desde el teléfono");
  console.log(url);
  printQR(url);
  console.log("HTTP local · Usá una red de confianza · Ctrl+C para cancelar");
};
