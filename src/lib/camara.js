// Decisiones del lector de códigos que no dependen del navegador (módulo PURO,
// se prueba con `npm test`).

// Formatos 1D (+ QR por si acaso). El barcode del rollo es Code128/Code39
// alfanumérico (ej. "1B10697899"); los demás se incluyen por robustez.
export const FORMATOS = [
  'code_128',
  'code_39',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'qr_code',
];

// El motor ZXing (WebAssembly) se sirve DESDE LA APP (public/zxing). La librería
// lo baja por defecto de un CDN: con la red de bodega eso tarda o falla, y en
// iPhone (que no trae lector propio) la cámara en vivo se quedaba sin leer.
// El nombre lleva la versión: si se actualiza `zxing-wasm` hay que copiar el
// archivo nuevo (test/camara.test.mjs lo vigila).
export const ZXING_VERSION = '3.1.0';
export const ZXING_WASM = `/zxing/zxing_reader-${ZXING_VERSION}.wasm`;

// Lo que se le pide a la cámara. 1080p y no 1440p/4K: sobra para un código de
// barras y cada cuadro se analiza ~2-4 veces más rápido. 30 fps y no 60: a 60
// el teléfono acorta la exposición y con poca luz la imagen sale con grano.
export const VIDEO_BASE = {
  width: { ideal: 1920 },
  height: { ideal: 1080 },
  frameRate: { ideal: 30 },
};

const TRASERA = /back|rear|trasera|environment|posterior/i;
const FRONTAL = /front|frontal|user|selfie/i;
// Lentes que NO sirven para leer de cerca: el gran angular suele ser de foco fijo.
const SECUNDARIA = /ultra|wide|gran angular|tele|macro|depth|profundidad/i;

// Elige la cámara trasera PRINCIPAL entre las del dispositivo.
//
// POR QUÉ: en teléfonos con varias cámaras traseras (Samsung serie A, etc.) el
// navegador a veces entrega el gran angular, que no enfoca de cerca: el código
// se ve borroso y nunca lee. En Android las etiquetas son "camera2 0, facing
// back", "camera2 2, facing back"…; la de número más bajo es la principal.
// Devuelve el deviceId elegido, o '' si no hay nada mejor que la ya abierta.
export function elegirCamaraTrasera(dispositivos, actualId = '') {
  const cams = (Array.isArray(dispositivos) ? dispositivos : []).filter(
    (d) => d && d.kind === 'videoinput' && d.deviceId && d.label,
  );
  const traseras = cams.filter((d) => TRASERA.test(d.label) && !FRONTAL.test(d.label));
  if (traseras.length < 2) return '';

  const numero = (d) => {
    const m = /camera2?\s*(\d+)/i.exec(d.label);
    return m ? Number(m[1]) : null;
  };
  const principales = traseras.filter((d) => !SECUNDARIA.test(d.label));
  const lista = principales.length ? principales : traseras;
  const conNumero = lista.filter((d) => numero(d) != null);

  let mejor = null;
  if (conNumero.length) {
    mejor = conNumero.reduce((a, b) => (numero(b) < numero(a) ? b : a));
  } else if (principales.length && principales.length < traseras.length) {
    mejor = principales[0];
  }
  if (!mejor || mejor.deviceId === actualId) return '';
  return mejor.deviceId;
}

// Zoom inicial. Pegar el teléfono al código lo deja más cerca de lo que la
// cámara puede enfocar; con zoom se lee desde ~25 cm, ya enfocado.
export function zoomInicial(caps, deseado = 2) {
  const z = caps && caps.zoom;
  if (!z || typeof z.max !== 'number' || typeof z.min !== 'number') return null;
  if (z.max <= z.min) return null;
  return Math.min(z.max, Math.max(z.min, deseado));
}

// Parte del cuadro de video que se le pasa al lector: lo que el operario VE
// (el video se muestra recortado para llenar el recuadro) y, de eso, la franja
// central donde está la guía. Menos pixeles = lectura más rápida, y se evita
// leer el código de otro rollo que quedó en la orilla.
//   vw×vh: tamaño real del video · cw×ch: tamaño del recuadro en pantalla
//   fAncho/fAlto: fracción de lo visible que se analiza (1 = todo)
export function franjaVisible(vw, vh, cw, ch, fAncho = 1, fAlto = 1) {
  if (!vw || !vh) return null;
  let visW = vw;
  let visH = vh;
  if (cw > 0 && ch > 0) {
    const escala = Math.max(cw / vw, ch / vh); // object-cover
    visW = Math.min(vw, cw / escala);
    visH = Math.min(vh, ch / escala);
  }
  const sw = Math.max(1, Math.round(visW * Math.min(1, fAncho)));
  const sh = Math.max(1, Math.round(visH * Math.min(1, fAlto)));
  return {
    sx: Math.round((vw - sw) / 2),
    sy: Math.round((vh - sh) / 2),
    sw,
    sh,
  };
}

// De varios códigos vistos en el mismo cuadro, el más cercano al centro (el
// que el operario está apuntando). w×h: tamaño de la imagen analizada.
export function masCentrado(codigos, w, h) {
  const lista = (Array.isArray(codigos) ? codigos : []).filter((c) => c && c.rawValue);
  if (lista.length < 2 || !w || !h) return lista[0] || null;
  const dist = (c) => {
    const b = c.boundingBox;
    if (!b) return Infinity;
    const dx = b.x + b.width / 2 - w / 2;
    const dy = b.y + b.height / 2 - h / 2;
    return dx * dx + dy * dy;
  };
  return lista.reduce((a, b) => (dist(b) < dist(a) ? b : a));
}

// Formatos con dígito verificador fuerte: una sola lectura basta. Los demás
// (Code39, ITF, Codabar…) pueden "leer" un código que no es con una imagen
// movida, así que en vivo se exige verlo DOS veces seguidas igual.
const FUERTES = new Set(['code_128', 'qr_code', 'ean_13', 'upc_a']);

export function crearConfirmador(ventanaMs = 1500) {
  let previo = '';
  let cuando = 0;
  return function aceptar(valor, formato, ahora) {
    const v = String(valor || '').trim();
    if (!v) return false;
    if (FUERTES.has(formato)) {
      previo = '';
      return true;
    }
    if (v === previo && ahora - cuando <= ventanaMs) {
      previo = '';
      return true;
    }
    previo = v;
    cuando = ahora;
    return false;
  };
}
