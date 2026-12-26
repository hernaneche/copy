# Biblioteca de Copy

Desde el repositorio consumidor, exportá una copia local con Bun a una carpeta reservada para Copy. Ejemplo para Radio con lectura de QR incluida

```sh
bun /Users/hernaneche/dev/look-mom-no-servers/export-lib.js ./radio/vendor/copy connection transfer qr jsQR share
```

Sin lista se exporta todo. `qr` incluye el generador y su licencia. `jsQR` incluye el lector y su licencia. Para solo dibujar, omití `jsQR`. El comando conserva archivos anteriores, así que usá una carpeta nueva si querés verificar el tamaño de un subconjunto. `VERSION` indica la versión del paquete de la última exportación. Actualizá juntos los módulos que uses.

Son scripts clásicos de navegador. Cargalos antes de los scripts de la app. Mantené los cambios en Copy y repetí la exportación para actualizar el consumidor.

## Conexión con señalización

`connection.js` expone `CopyConnection`. Elegí un identificador estable por sala y aplicación. Evitá incluir una versión en el identificador. El emisor crea un secreto por sesión con `CopyConnection.newSecret()` y lo incluye en el fragmento del enlace del QR. Para admitir también el ingreso manual, el emisor puede pasar un código de seis dígitos como texto.

```js
const session = CopyConnection.connect({
  room, host: soyEmisor, multiple: true, appVersion: 1,
  secret, code,
  stun: ["stun:stun.l.google.com:19302"],
  onReady() { mostrarSala(); },
  onSignalingLost() { mostrarEstadoSinSeñalización(); },
  onChannel(control, pc, auth) { conectarOyente(control, pc, auth); },
  onMismatch(info) { ofrecerActualizacion(info); },
  onPeerError(error) { console.warn(error); },
  onError(error) { terminar(error); }
});
```

- Emisor con ambas entradas habilitadas: pasá `secret` y `code`. Para admitir solo QR, omití `code`.
- Receptor por QR: pasá `secret`. Si recibe las dos credenciales, usa exclusivamente el secreto. Una firma incorrecta interrumpe el intento.
- Receptor manual: pasá solo `code`. Los dos equipos deben calcular el mismo `room`, por ejemplo con el nombre de la app y el número de sala. PeerJS ve ese identificador. Si contiene el código, el servidor también conoce la credencial manual. Habilitarla permite que alguien con el código entre como oyente aunque ignore el secreto del QR. Para una sala privada usá solo QR y un identificador aleatorio.
- `auth` indica el acceso usado por cada enlace y vale `secret`, `code` o `manual` (dos QR).

En ambos extremos usá el mismo valor de `multiple`. Cada oyente obtiene su propio canal ordenado y el emisor mantiene la señalización para admitir nuevas conexiones. `onReady` avisa al emisor cuando puede mostrar la sala. `onChannel` recibe un RTCDataChannel abierto y su RTCPeerConnection después de comprobar las versiones. Usá el canal principal para los mensajes JSON de control. Cerrarlo desconecta a ese oyente. `session.close()` cierra la sesión local.

PeerJS intercambia las descripciones WebRTC. La lista `stun` está vacía por defecto. La aplicación puede pasar URLs STUN para intentar conectar redes distintas. El servidor STUN ve la IP pública. Algunas redes móviles, NAT y cortafuegos impiden la conexión directa. Se aceptan candidatos `host`, `srflx` y `prflx`. Se rechazan TURN, los candidatos `relay` y los tipos desconocidos. Si no hay ruta directa, la transferencia se detiene.

## Invitaciones

La biblioteca mantiene el formato de los enlaces. Para una sala de Radio usá el mismo parámetro en ambos sentidos.

```js
const href = CopyConnection.invitationURL(pageURL, { code: room, secret }, "radio");
const join = CopyConnection.parseInvitation(text, "radio");
```

El lector devuelve `{ code, secret }` para una URL de sala, `{ code }` para seis dígitos, `{ offer }` o `{ answer }` para los dos QR y `null` para entradas inválidas. Un secreto presente pero mal formado invalida el enlace. Al iniciar una sesión aceptá solo `code` u `offer`. Reservá `answer` para la respuesta al emisor. Copy usa las mismas funciones sin el argumento de parámetro y pasa `{ room, secret }` con un UUID como sala.

## Reconexión del emisor

En una sala con `host: true` y `multiple: true`, definir `onSignalingLost` activa la reconexión automática. Si se corta el WebSocket o vence el tiempo de conexión, la biblioteca mantiene los canales activos y reintenta con el mismo identificador. Espera un segundo al principio y duplica la espera hasta un máximo de 30 segundos. Cada recuperación vuelve a llamar a `onReady`. Actualizá el indicador sin reiniciar el audio. `close()` cancela los reintentos.

- `onSignalingLost(error)` indica `SIGNALING_LOST`. Describe un problema de señalización, que también puede ocurrir aunque el equipo tenga Internet.
- `onError(error)` indica que la sesión no se recuperará automáticamente. Entre los códigos están `ID_TAKEN` y `SIGNALING_REJECTED`. Si no se habilitó la reconexión, también recibe `SIGNALING_LOST`. Cerrá la sesión al salir.
- `onPeerError(error)` aísla un fallo de un oyente. Por ejemplo, `PEER_UNAVAILABLE` indica que el otro equipo no está disponible.

## Dos QR sin servidores

Cada oyente necesita su propio intercambio. Conservá la sesión del emisor hasta escanear la respuesta y durante la transmisión. La aplicación muestra y lee los códigos mediante CopyQR. No se abre un WebSocket ni se consulta STUN.

```js
// Emisor
const emisor = CopyConnection.manual({ host: true, appVersion: 1, onChannel, onMismatch, onError });
const primerQR = await emisor.offer();

// Receptor
const receptor = CopyConnection.manual({ host: false, appVersion: 1, onChannel, onMismatch, onError });
const segundoQR = await receptor.receive(primerQR);

// Emisor
await emisor.receive(segundoQR);
```

Capturá los errores de las promesas y llamá a `close()` al salir. Para abrir la aplicación correcta, el QR de oferta usa la ruta web actual bajo HTTPS. Desde el HTML autónomo se escanea dentro de la app.

## Compatibilidad y actualización entre equipos

El primer mensaje del canal principal de cada extremo siempre tiene la forma `{"copy":1,"app":1}`. La biblioteca lo envía y lo consume. `CopyConnection.protocol` es la versión de protocolo común. Cada aplicación define su propio entero positivo `appVersion` para cambios incompatibles de sus mensajes. Ambos son independientes de la versión del paquete. Mantené estables el descubrimiento, el saludo y el intercambio básico de archivos de actualización.

Una diferencia llama a `onMismatch({ local, remote, newer, dc, pc, auth })` en lugar de `onChannel`. Se compara primero `copy` y después `app`. Sin manejador, se cierra ese enlace con un error. Para ofrecer la actualización, seguí `offerUpdate` en app.js. La parte más nueva ofrece su HTML preparado con CopyShare y, tras la confirmación, lo envía mediante CopyTransfer sobre `dc`. La otra parte escucha la oferta, verifica el nombre esperado y pide permiso para guardar. No ejecutes contenido recibido ni reemplaces la aplicación automáticamente. La versión declarada no acredita la procedencia del HTML.

El saludo necesita una conexión abierta. Las copias sin este protocolo, con identificadores distintos o señalización incompatible pueden requerir compartir el HTML por fuera de la sala. En esos casos un tiempo de espera no identifica la causa.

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
