import { mkdir, copyFile } from "fs/promises";
import { join } from "path";

const [destination, ...extra] = Bun.argv.slice(2);
if (!destination || extra.length) {
  console.error("Uso: bun ./export-lib.js <carpeta de destino>");
  process.exit(1);
}

await mkdir(destination, { recursive: true });
const files = [
  "lib/connection.js", "lib/transfer.js", "lib/qr.js", "lib/share.js",
  "vendor/qrcode.js", "vendor/qrcode-LICENSE.txt", "vendor/jsQR.js", "vendor/jsQR-LICENSE.txt"
];
for (const path of files) {
  await copyFile(join(import.meta.dir, path), join(destination, path.split("/")[1]));
}
console.log("Biblioteca de Copy actualizada en", destination);
