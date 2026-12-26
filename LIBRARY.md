# Biblioteca de Copy

Desde el repositorio consumidor, exportá una copia local con Bun. El destino es una carpeta reservada para la biblioteca. El comando actualiza ocho archivos conocidos y conserva los demás.

```sh
bun /Users/hernaneche/dev/look-mom-no-servers/export-lib.js ./radio/vendor/copy
```

Mantené los cambios en Copy y repetí la exportación para actualizar el consumidor. Incluí las dos licencias en el despliegue. Son scripts clásicos de navegador, sin compilación. Cargá solo los que uses, antes de los scripts de la app.

## Conexión

`connection.js` expone `CopyConnection`. El emisor y los receptores comparten el mismo identificador de sala y secreto en base64. En Copy se generan con `crypto.randomUUID()` y `CopyConnection.newSecret()`. El secreto viaja en el fragmento del enlace. Mantené los enlaces privados. Un código corto de sala ofrece mucha menos protección que el secreto aleatorio.

```js
const session = CopyConnection.connect({
  room, secret, host: soyEmisor, multiple: true,
  onReady() { mostrarSala(); },
  onChannel(control, pc) { conectarOyente(control, pc); },
  onPeerError(error) { console.warn(error); },
  onError(error) { terminar(error); }
});
```

En ambos extremos usá el mismo valor de `multiple`. Con varios oyentes, cada uno obtiene su propio canal ordenado y el emisor conserva la señalización abierta para admitir nuevas conexiones. `onReady` avisa al emisor cuando puede mostrar la sala. `onChannel` recibe un RTCDataChannel abierto y su RTCPeerConnection. Usá el canal principal para los mensajes JSON de control. Cerrarlo desconecta a ese oyente. `session.close()` cierra todas las conexiones de la sesión local.

El servidor público de PeerJS solo intercambia descripciones y datos de conexión. Se admiten únicamente candidatos ICE de tipo host, sin STUN ni TURN. Las redes que bloquean la comunicación local o mDNS pueden impedir la conexión. Para el modo sin señalización con dos QR, consultá `manualOffer` y `useCode` en app.js.

## Un archivo por canal

`transfer.js` expone `CopyTransfer.bind`. Para varios archivos usá un canal adicional por archivo. El receptor instala su manejador antes de avisar por el canal de control que está listo. El emisor puede enviar después de recibir ese aviso.

```js
// Receptor
pc.ondatachannel = ({ channel }) => {
  CopyTransfer.bind(channel, {
    onOffer({ name, size, meta }, accept) {
      const parts = [];
      accept({
        write(bytes) { parts.push(bytes); },
        close() { guardar(meta.id, new File(parts, name, { type: "audio/mpeg" })); }
      });
    },
    onError: informarError
  });
};

// Emisor
CopyTransfer.bind(pc.createDataChannel("track"), {
  file, meta: { id, title }, maxMessageSize: pc.sctp.maxMessageSize,
  onDone: enviarSiguiente, onError: informarError
});
```

El receptor decide qué ofertas acepta según la sesión, el identificador y el tamaño. Puede cerrar el canal para cancelar. Los métodos del escritor pueden ser asíncronos. La app gestiona los archivos parciales y su descarte. También hay callbacks `onStart()` en el emisor y `onProgress(bytes, total)` y `onDone()` en ambos. El protocolo confirma la escritura por bloques y cierra el canal al terminar.

## QR

Cargá `qrcode.js` para generar, `jsQR.js` si necesitás leer, y después `qr.js`. Usá `CopyQR.draw(canvas, texto, "M")` y `CopyQR.readQR(video, ancho, alto)`. La cámara y los permisos quedan a cargo de la aplicación.

## Compartir una copia HTML

`share.js` expone `CopyShare`. Llamá a `prepare` después de llenar la caché o cuando exista `CopyShare.files` en una copia autónoma. Habilitá el botón cuando el archivo esté listo. Llamá a `share` directamente desde el clic.

```js
const file = await CopyShare.prepare({
  name: "radio.html",
  media: ["topes-fraunces.woff2", "tocadiscos.jpg", "icon-192.png"]
});
button.onclick = () => CopyShare.share(file, "Radio");
```

El empaquetador está pensado para el HTML de estas dos apps. Necesita un `<body>` simple y referencias locales explícitas con el formato `<script src="ruta"></script>` y `<link rel="stylesheet" href="ruta">`. Incluí share.js y todas las dependencias en index.html y en el service worker. Los nombres de los medios deben coincidir con las rutas en CSS. Para medios creados desde JavaScript, usá `CopyShare.files?.["tocadiscos.jpg"]` en la copia local. Solo empaquetá recursos estáticos de confianza.

El archivo se arma desde la caché o sus recursos integrados. Si falta alguno, `prepare` rechaza la promesa. La app puede ocultar el botón y seguir funcionando. `share` devuelve `shared`, `cancelled` o `download`. La última opción indica que se solicitó la descarga al navegador.
