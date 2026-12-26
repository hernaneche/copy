# Copy

Un archivo por vez, entre equipos que pueden conectarse directamente. Las dos modalidades funcionan sin Internet una vez que tenés el programa o la página en el dispositivo.

## Compu y teléfono · un QR

En la computadora, desde esta carpeta, usá [Bun](https://bun.sh/). En el teléfono solo necesitás la cámara y el navegador.

```sh
bun ./send "mi archivo.zip"
```

Escaneá el QR de la terminal con la cámara del teléfono para descargar el archivo.

```sh
bun ./receive
```

Escaneá el QR y elegí qué archivo enviar. Se guarda en la carpeta actual. También podés elegir una carpeta existente con `bun ./receive ./destino`. Si ya existe un archivo con el mismo nombre, se conserva y podés volver a intentar con otro nombre.

En macOS y Linux podés usar `./send` y `./receive`. Si querés los comandos globales `send` y `receive`, ejecutá `bun link` una vez, después de verificar que esos nombres estén libres.

- La CLI abre un servidor HTTP local temporal. Se apaga después de una transferencia exitosa. Cancelá con Ctrl+C.
- Elegí una red de confianza. HTTP local no cifra los datos y cualquiera con acceso al enlace puede usarlo mientras esté vigente. No publiques el QR.
- Si tenés varias interfaces, agregá por ejemplo `--host 192.168.1.42` con la IPv4 de la computadora en esa interfaz. El teléfono necesita poder alcanzar esa dirección y el puerto impreso.
- Si la cámara no reconoce el QR, reducí el zoom de la terminal hasta verlo completo o abrí la URL en el teléfono.

## Dos navegadores · un QR con Internet

1. Elegí o arrastrá un archivo en **Enviar**.
2. Escaneá el QR con la cámara del otro equipo o desde **Recibir**. También podés copiar el enlace. Compartilo solo con quien deba recibir el archivo.
3. Tocá **Guardar archivo** o **Descargar archivo** y dejá ambas páginas abiertas hasta terminar. Si el navegador bloquea la descarga automática, tocá el botón de descarga otra vez.

El servicio público de PeerJS intercambia los datos de conexión por WebSocket seguro. Puede ver las descripciones WebRTC, incluidas las direcciones que exponga el navegador. La clave para autenticar esos mensajes viaja en el fragmento del enlace. Cuando se abre el canal directo, Copy cierra la señalización. El nombre, el tamaño y los bytes del archivo se envían por el canal WebRTC cifrado.

### Sin Internet · dos QR

Abrí la app en ambos equipos por HTTPS o localhost y esperá a que diga **Listo sin Internet** antes de desconectar Internet. Si el emisor está sin conexión o la señalización no responde, elegí **Continuar sin Internet (dos QR)**. Escaneá el primero desde **Recibir** y el segundo desde **Escanear el segundo QR** en el emisor. Podés usar capturas o pegar los códigos.

Con un QR, Copy consulta el servidor STUN de Google para intentar conexiones directas entre redes distintas. Algunas redes móviles y cortafuegos pueden impedirlo. Con dos QR, Copy prescinde de PeerJS y STUN. En ambos modos se rechaza TURN y el envío se detiene si no hay conexión directa.

Los datos se envían por bloques, con hasta 8 MiB pendientes de confirmación. Cuando el navegador permite elegir destino, se escribe directo en el archivo. En otros casos se usa almacenamiento privado temporal del navegador (OPFS) o, como último recurso, memoria. El espacio disponible y los límites del navegador importan para archivos grandes. Mantené ambas páginas abiertas durante el envío.

## Probar y publicar

El sitio es estático, sin compilación. Para verlo localmente con Bun, ejecutá

```sh
bun dev
```

Abrí http://127.0.0.1:8000/ en la misma computadora. Para probar con la cámara de otro equipo, la app web necesita HTTPS o un localhost propio en ese dispositivo. La CLI funciona directamente sin publicar nada.

Para GitHub Pages o Cloudflare Pages, la raíz contiene el sitio. Los enlaces son relativos y admiten una subcarpeta. Al modificar los recursos de la PWA, actualizá la versión del caché en `sw.js`.

## Dependencias locales

- [qrcode-generator 1.4.4](https://github.com/kazuhikoarase/qrcode-generator), MIT.
- [jsQR 1.4.0](https://github.com/cozmo/jsQR), Apache 2.0.
- [Space Grotesk](https://github.com/floriankarsten/space-grotesk), SIL Open Font License.

Las licencias se incluyen en `vendor/`.
# copy

## Compartir Copy

Cuando la app esté guardada, tocá **Compartir Copy**. Si el sistema no admite compartir HTML, se descarga `copy.html`. Pasalo por el medio que prefieras y abrilo en un navegador que ejecute JavaScript local. Las vistas previas de archivos pueden bloquearlo.

La copia incluye la aplicación y sus recursos, sin archivos personales ni datos de sesión. Puede volver a compartirse sin consultar GitHub. Si GitHub no responde, abrí la copia en ambos equipos y escaneá desde **Recibir**. La cámara del sistema abre la dirección pública del QR. El modo de un QR sigue necesitando señalización por Internet.

Para integrar la conexión, los QR, la transferencia y el empaquetado en otra aplicación, consultá [la biblioteca de Copy](LIBRARY.md).

Las copias que reconocen el saludo de versión pueden intercambiar `copy.html` cuando los protocolos difieren. Ambos usuarios deben confirmar. Guardá y abrí la nueva copia solo si confiás en el emisor. Las copias anteriores al saludo pueden necesitar una actualización por otro medio.
