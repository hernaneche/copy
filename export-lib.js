import { mkdir, copyFile } from "fs/promises";
import { join } from "path";
import { version } from "./package.json";

const modules = {
  connection: ["lib/connection.js"],
  transfer: ["lib/transfer.js"],
  qr: ["lib/qr.js", "vendor/qrcode.js", "vendor/qrcode-LICENSE.txt"],
  jsQR: ["vendor/jsQR.js", "vendor/jsQR-LICENSE.txt"],
  share: ["lib/share.js"]
};
const [destination, ...selected] = Bun.argv.slice(2);
if (!destination || selected.some(name => !Object.hasOwn(modules, name))) {
  console.error("Uso: bun ./export-lib.js <destino> [connection transfer qr jsQR share]");
  process.exit(1);
}

await mkdir(destination, { recursive: true });
for (const name of new Set(selected.length ? selected : Object.keys(modules))) {
  for (const path of modules[name]) {
    await copyFile(join(import.meta.dir, path), join(destination, path.split("/")[1]));
  }
}
await Bun.write(join(destination, "VERSION"), version + "\n");
console.log("Biblioteca de Copy", version, "exportada en", destination);
