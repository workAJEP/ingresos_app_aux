'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Flashlight, FlashlightOff, Loader2, ScanLine } from 'lucide-react';
import {
  VIDEO_BASE,
  crearConfirmador,
  elegirCamaraTrasera,
  franjaVisible,
  masCentrado,
  zoomInicial,
} from '@/lib/camara';
import { detectorNativo, zxingDetector } from '@/lib/zxingEngine';

const SCAN_TTL_MS = 3000;
// Lapso mínimo entre UN scan y el siguiente (cualquier código): 3 s, para que
// el operario tenga tiempo de mover el lector al siguiente rollo sin dobles.
const DEBOUNCE_MS = 3000;

const READER_ID_FILE = 'ic-barcode-reader-file';
const CAM_KEY = 'ic:cam'; // cámara trasera principal ya identificada en este equipo
const VIVO_KEY = 'ic:scan:vivo'; // el operario usa la cámara en vivo: abrirla sola
const ZOOM_KEY = 'ic:scan:zoom'; // '1' = el operario prefirió sin zoom

// Franja central (fracción del alto visible) donde está la guía y donde se
// busca primero el código. La guía en pantalla usa la misma medida.
const FRANJA_ALTO = 0.5;

function leer(clave) {
  try {
    return window.localStorage.getItem(clave) || '';
  } catch {
    return '';
  }
}
function guardar(clave, valor) {
  try {
    if (valor) window.localStorage.setItem(clave, valor);
    else window.localStorage.removeItem(clave);
  } catch {
    /* sin almacenamiento */
  }
}

const pedirCamara = (video) => navigator.mediaDevices.getUserMedia({ video, audio: false });

// Abre la cámara trasera PRINCIPAL. El navegador a veces entrega el gran angular
// (foco fijo, no lee de cerca): tras el primer permiso se revisan las cámaras y,
// si hay una mejor, se cambia a esa y se recuerda para la próxima vez.
async function abrirCamara() {
  let stream = null;
  const guardada = leer(CAM_KEY);
  if (guardada) {
    try {
      stream = await pedirCamara({ ...VIDEO_BASE, deviceId: { exact: guardada } });
    } catch {
      stream = null; // la cámara guardada ya no existe: se vuelve a elegir
    }
  }
  if (!stream) {
    stream = await pedirCamara({ ...VIDEO_BASE, facingMode: { ideal: 'environment' } });
  }
  try {
    const actual = (stream.getVideoTracks()[0].getSettings() || {}).deviceId || '';
    const mejor = elegirCamaraTrasera(await navigator.mediaDevices.enumerateDevices(), actual);
    let final = actual;
    if (mejor) {
      stream.getTracks().forEach((t) => t.stop());
      try {
        stream = await pedirCamara({ ...VIDEO_BASE, deviceId: { exact: mejor } });
        final = mejor;
      } catch {
        stream = await pedirCamara({ ...VIDEO_BASE, facingMode: { ideal: 'environment' } });
        final = '';
      }
    }
    guardar(CAM_KEY, final);
  } catch {
    /* no se pudo revisar: se sigue con la cámara que dio el navegador */
  }
  return stream;
}

// Dibuja `fuente` (imagen o video) en un canvas, opcionalmente recortada,
// girada y reducida a `maxLado` pixeles por lado.
function aCanvas(fuente, canvas, { sx = 0, sy = 0, sw, sh, maxLado = 0, giro = 0 }) {
  const escala = maxLado ? Math.min(1, maxLado / Math.max(sw, sh, 1)) : 1;
  const w = Math.max(1, Math.round(sw * escala));
  const h = Math.max(1, Math.round(sh * escala));
  const lado = giro === 90 || giro === 270;
  canvas.width = lado ? h : w;
  canvas.height = lado ? w : h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (giro) ctx.rotate((giro * Math.PI) / 180);
  ctx.drawImage(fuente, sx, sy, sw, sh, -w / 2, -h / 2, w, h);
  ctx.restore();
  return canvas;
}

// Decodifica un código 1D/QR desde una FOTO fija. Primero sobre una copia
// reducida (una foto de 12 MP entera tarda varios segundos en analizarse y casi
// nunca hace falta), luego a tamaño completo y por último girada. En cada paso:
// lector del teléfono → ZXing. NO usa jsQR (es solo QR). Devuelve el texto o null.
async function decodeImageFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new window.Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;

    const nativo = await detectorNativo();
    async function intentar(target) {
      const w = target.width || iw;
      const h = target.height || ih;
      if (nativo) {
        try {
          const c = masCentrado(await nativo.detect(target), w, h);
          if (c) return c.rawValue;
        } catch {
          /* siguiente método */
        }
      }
      try {
        const zx = await zxingDetector();
        const c = masCentrado(await zx.detect(target), w, h);
        if (c) return c.rawValue;
      } catch {
        /* sin resultado */
      }
      return null;
    }

    const canvas = document.createElement('canvas');
    const pasos = [
      () => aCanvas(img, canvas, { sw: iw, sh: ih, maxLado: 2000 }),
      () => (Math.max(iw, ih) > 2000 ? img : null), // tamaño completo (si era más grande)
      () => aCanvas(img, canvas, { sw: iw, sh: ih, maxLado: 1600, giro: 90 }),
      // Solo el centro, ampliado: código pequeño en una foto tomada de lejos.
      () =>
        aCanvas(img, canvas, {
          sx: Math.round(iw * 0.2),
          sy: Math.round(ih * 0.2),
          sw: Math.round(iw * 0.6),
          sh: Math.round(ih * 0.6),
          maxLado: 2400,
        }),
    ];
    for (const paso of pasos) {
      let target = null;
      try {
        target = paso();
      } catch {
        target = null;
      }
      if (!target) continue;
      const val = await intentar(target);
      if (val) return val;
    }

    // Último recurso opcional: html5-qrcode scanFile.
    try {
      const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
      const instance = new Html5Qrcode(READER_ID_FILE, {
        formatsToSupport: [
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.ITF,
          Html5QrcodeSupportedFormats.CODABAR,
        ],
        verbose: false,
      });
      try {
        const decodedText = await instance.scanFile(file, false);
        if (decodedText) return decodedText;
      } finally {
        try {
          await instance.clear();
        } catch {
          /* nunca renderizó */
        }
      }
    } catch {
      /* sin resultado */
    }

    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Escáner de códigos (1D + QR).
 *
 * Cámara en vivo (método principal): cámara trasera PRINCIPAL a 1080p, enfoque
 * continuo y zoom 2x; lee con el lector del teléfono (Android) o con ZXing
 * WebAssembly servido desde la app (iPhone). ZXing analiza solo la franja de la
 * guía, y cada tanto todo lo visible. Si el operario ya la usó, se abre sola.
 *
 * Foto (respaldo): input con `capture="environment"` + `decodeImageFile`.
 *
 * Anti-doble-escaneo compartido: caché Map código->timestamp (3 s) + lapso
 * global (3 s) + prop `disabled` mientras se procesa una respuesta.
 */
export default function BarcodeScanner({ onDetected, disabled = false, className = '' }) {
  const [showLive, setShowLive] = useState(false);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [zoom, setZoom] = useState(null); // { min, cerca, actual } | null
  const [diag, setDiag] = useState('');
  const [leido, setLeido] = useState(false); // destello verde al leer

  const [processingPhoto, setProcessingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState('');

  const videoRef = useRef(null);
  const cajaRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const loopTimerRef = useRef(null);
  const leidoTimerRef = useRef(null);
  const sesionRef = useRef(0); // cada arranque tiene su número: los viejos se descartan
  const ocupadoRef = useRef(false); // arrancando o activa
  const showLiveRef = useRef(false);
  const ajustesRef = useRef({}); // { torch, zoom } vigentes: se reaplican juntos
  const fileInputRef = useRef(null);
  const cacheRef = useRef(new Map());
  const lastGlobalRef = useRef(0);
  const disabledRef = useRef(disabled);

  useEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  const handleDecoded = useCallback(
    (decodedText) => {
      if (disabledRef.current) return false;

      const now = Date.now();
      if (now - lastGlobalRef.current < DEBOUNCE_MS) return false;

      const codigo = String(decodedText || '').trim();
      if (!codigo) return false;

      const last = cacheRef.current.get(codigo);
      if (last && now - last < SCAN_TTL_MS) return false;

      cacheRef.current.set(codigo, now);
      lastGlobalRef.current = now;

      if (cacheRef.current.size > 200) {
        for (const [key, ts] of cacheRef.current) {
          if (now - ts > SCAN_TTL_MS) cacheRef.current.delete(key);
        }
      }

      onDetected?.(codigo);
      return true;
    },
    [onDetected]
  );
  const handleDecodedRef = useRef(handleDecoded);
  useEffect(() => {
    handleDecodedRef.current = handleDecoded;
  }, [handleDecoded]);

  const detener = useCallback(() => {
    sesionRef.current += 1;
    ocupadoRef.current = false;
    if (loopTimerRef.current) {
      clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    ajustesRef.current = {};
    setTorchOn(false);
    setTorchSupported(false);
    setZoom(null);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      video.srcObject = null;
    }
    setActive(false);
    setStarting(false);
  }, []);

  const iniciar = useCallback(async () => {
    if (ocupadoRef.current) return;
    ocupadoRef.current = true;
    const sesion = ++sesionRef.current;
    const vigente = () => sesionRef.current === sesion;
    setStarting(true);
    setError('');

    // Los lectores se preparan MIENTRAS abre la cámara (antes iban después).
    const nativoP = detectorNativo();
    const zxP = zxingDetector().catch(() => null);

    let stream = null;
    try {
      stream = await abrirCamara();
    } catch {
      if (vigente()) {
        ocupadoRef.current = false;
        setStarting(false);
        setError('No se pudo iniciar la cámara. Verifica los permisos del navegador.');
      }
      return;
    }
    const video = videoRef.current;
    if (!vigente() || !video) {
      stream.getTracks().forEach((t) => t.stop());
      if (vigente()) {
        ocupadoRef.current = false;
        setStarting(false);
      }
      return;
    }
    streamRef.current = stream;

    try {
      video.srcObject = stream;
      await video.play();
    } catch {
      if (vigente()) {
        detener();
        setError('No se pudo iniciar la cámara. Verifica los permisos del navegador.');
      }
      return;
    }
    if (!vigente()) return;
    setActive(true);
    setStarting(false);

    // Capacidades: linterna, enfoque continuo (crítico para 1D) y zoom.
    const track = stream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (caps && 'torch' in caps) setTorchSupported(true);
    try {
      if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      }
    } catch {
      /* opcional */
    }
    try {
      const cerca = zoomInicial(caps);
      if (cerca != null) {
        const actual = leer(ZOOM_KEY) === '1' ? caps.zoom.min : cerca;
        await track.applyConstraints({ advanced: [{ zoom: actual }] });
        ajustesRef.current.zoom = actual;
        if (vigente()) setZoom({ min: caps.zoom.min, cerca, actual });
      }
    } catch {
      /* opcional */
    }
    // Si el sistema corta la cámara (llamada, otra app), avisar en vez de
    // dejar la imagen congelada.
    track.addEventListener('ended', () => {
      if (vigente()) {
        detener();
        setError('La cámara se detuvo. Toca "Reintentar cámara".');
      }
    });

    const nativo = await nativoP;
    // Sin lector del teléfono (iPhone) hay que esperar a ZXing; con él, ZXing
    // entra de respaldo cuando termine de cargar, sin frenar el arranque.
    let zx = nativo ? null : await zxP;
    if (nativo) zxP.then((d) => (zx = d));
    if (!vigente()) return;
    if (!nativo && !zx) {
      detener();
      setError('Este dispositivo no puede decodificar en vivo. Usa "Tomar foto del código".');
      return;
    }

    const st = track.getSettings ? track.getSettings() : {};
    setDiag(
      [
        nativo ? 'nativo' : 'ZXing',
        `${video.videoWidth || st.width || '?'}×${video.videoHeight || st.height || '?'}`,
        track.label || '',
      ]
        .filter(Boolean)
        .join(' · ')
    );

    const confirmar = crearConfirmador();
    let turno = 0;
    let ultimoZx = 0;

    const medidas = () => {
      const caja = cajaRef.current;
      return [caja ? caja.clientWidth : 0, caja ? caja.clientHeight : 0];
    };

    async function loop() {
      if (!vigente()) return;
      const v = videoRef.current;
      const listo = v && v.readyState >= 2 && v.videoWidth > 0;
      // Mientras se procesa un rollo (o la pestaña está oculta) no se analiza.
      if (!listo || disabledRef.current || document.hidden) {
        loopTimerRef.current = setTimeout(loop, 150);
        return;
      }

      const vw = v.videoWidth;
      const vh = v.videoHeight;
      const [cw, ch] = medidas();
      let hit = null;

      if (nativo) {
        try {
          // Solo cuentan los códigos que el operario VE en el recuadro (el
          // video real es más grande: en la orilla puede estar otro rollo).
          const vis = franjaVisible(vw, vh, cw, ch) || { sx: 0, sy: 0, sw: vw, sh: vh };
          const dentro = (await nativo.detect(v)).filter((c) => {
            const b = c.boundingBox;
            if (!b) return true;
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            return x >= vis.sx && x <= vis.sx + vis.sw && y >= vis.sy && y <= vis.sy + vis.sh;
          });
          hit = masCentrado(dentro, vw, vh);
        } catch {
          /* seguir intentando */
        }
      }

      const ahora = performance.now();
      if (!hit && zx && canvasRef.current && (!nativo || ahora - ultimoZx > 300)) {
        ultimoZx = ahora;
        try {
          // 2 de cada 3 veces solo la franja de la guía a resolución completa
          // (rápido y nítido); la tercera, todo lo visible reducido.
          const todo = turno++ % 3 === 2;
          const f = franjaVisible(vw, vh, cw, ch, 1, todo ? 1 : FRANJA_ALTO);
          const c = aCanvas(v, canvasRef.current, { ...f, maxLado: todo ? 1280 : 1920 });
          hit = masCentrado(await zx.detect(c), c.width, c.height);
        } catch {
          /* seguir intentando */
        }
      }

      if (!vigente()) return;
      if (hit && confirmar(hit.rawValue, hit.format, Date.now())) {
        if (handleDecodedRef.current(hit.rawValue)) {
          setLeido(true);
          if (leidoTimerRef.current) clearTimeout(leidoTimerRef.current);
          leidoTimerRef.current = setTimeout(() => setLeido(false), 500);
          try {
            navigator.vibrate?.(60);
          } catch {
            /* sin vibración */
          }
        }
      }
      loopTimerRef.current = setTimeout(loop, nativo ? 60 : 30);
    }
    loop();
  }, [detener]);

  // Linterna y zoom se aplican JUNTOS: en algunos teléfonos, cambiar uno solo
  // devuelve el otro a su valor por defecto.
  const aplicarAjustes = useCallback(async (cambios) => {
    const stream = streamRef.current;
    if (!stream) return false;
    const track = stream.getVideoTracks()[0];
    const nuevos = { ...ajustesRef.current, ...cambios };
    try {
      await track.applyConstraints({ advanced: [nuevos] });
      ajustesRef.current = nuevos;
      return true;
    } catch {
      return false;
    }
  }, []);

  const toggleTorch = useCallback(async () => {
    const next = !torchOn;
    if (await aplicarAjustes({ torch: next })) setTorchOn(next);
    else setError('La linterna no está disponible en este dispositivo.');
  }, [torchOn, aplicarAjustes]);

  const toggleZoom = useCallback(async () => {
    if (!zoom) return;
    const destino = zoom.actual === zoom.cerca ? zoom.min : zoom.cerca;
    if (await aplicarAjustes({ zoom: destino })) {
      setZoom({ ...zoom, actual: destino });
      guardar(ZOOM_KEY, destino === zoom.min ? '1' : '');
    }
  }, [zoom, aplicarAjustes]);

  // Tocar el video re-enfoca (ayuda cuando el enfoque se quedó en el fondo).
  const tapFocus = useCallback(async () => {
    const stream = streamRef.current;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    try {
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const modes = caps && Array.isArray(caps.focusMode) ? caps.focusMode : [];
      const mode = modes.includes('continuous')
        ? 'continuous'
        : modes.includes('single-shot')
          ? 'single-shot'
          : null;
      if (mode) await track.applyConstraints({ advanced: [{ focusMode: mode }] });
    } catch {
      /* sin soporte */
    }
  }, []);

  const toggleLive = useCallback(() => {
    if (showLive) {
      detener();
      setShowLive(false);
      guardar(VIVO_KEY, '');
    } else {
      setPhotoError('');
      setShowLive(true);
      guardar(VIVO_KEY, '1');
    }
  }, [showLive, detener]);

  // Si el operario ya usaba la cámara en vivo, se abre sola al entrar.
  useEffect(() => {
    if (leer(VIVO_KEY) === '1') setShowLive(true);
  }, []);

  // Al abrir la vista en vivo la cámara arranca SOLA. Si falla, queda el aviso
  // + Reintentar.
  useEffect(() => {
    showLiveRef.current = showLive;
    if (showLive) iniciar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLive]);

  // Al volver a la app (cambio de pestaña, pantalla bloqueada) la cámara suele
  // quedar congelada: se suelta al salir y se vuelve a abrir al regresar.
  useEffect(() => {
    const alCambiar = () => {
      if (document.hidden) {
        if (ocupadoRef.current) detener();
      } else if (showLiveRef.current) {
        iniciar();
      }
    };
    document.addEventListener('visibilitychange', alCambiar);
    return () => document.removeEventListener('visibilitychange', alCambiar);
  }, [detener, iniciar]);

  const abrirCamaraFoto = useCallback(() => {
    if (disabled || processingPhoto) return;
    setPhotoError('');
    fileInputRef.current?.click();
  }, [disabled, processingPhoto]);

  const handlePhotoChange = useCallback(
    async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setPhotoError('');
      setProcessingPhoto(true);

      try {
        const decodedText = await decodeImageFile(file);
        if (decodedText) {
          handleDecoded(decodedText);
        } else {
          setPhotoError(
            'No se pudo leer el código. Acércate, enfoca bien y toma la foto de nuevo.'
          );
        }
      } catch {
        setPhotoError('No se pudo leer el código. Acércate, enfoca bien y toma la foto de nuevo.');
      } finally {
        setProcessingPhoto(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [handleDecoded]
  );

  useEffect(
    () => () => {
      sesionRef.current += 1;
      if (loopTimerRef.current) clearTimeout(loopTimerRef.current);
      if (leidoTimerRef.current) clearTimeout(leidoTimerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    },
    []
  );

  const esquina = leido ? 'border-green-400' : 'border-white/90';

  return (
    <div className={`space-y-3 ${className}`}>
      {/* Div oculto requerido por el fallback html5-qrcode scanFile */}
      <div id={READER_ID_FILE} className="hidden" />
      <canvas ref={canvasRef} className="hidden" />

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handlePhotoChange}
      />

      {!showLive && (
        <button
          type="button"
          onClick={toggleLive}
          disabled={disabled || processingPhoto}
          className="w-full flex items-center justify-center gap-2 min-h-[52px] bg-blue-800 hover:bg-blue-900 text-white text-base font-semibold px-4 py-3 rounded-lg transition-colors disabled:opacity-60"
        >
          <ScanLine className="w-5 h-5" aria-hidden="true" />
          Escanear con la cámara
        </button>
      )}

      {showLive && (
        <div className="space-y-3">
          <div
            ref={cajaRef}
            className="relative w-full rounded-xl overflow-hidden bg-slate-900 aspect-[4/3] min-h-[280px]"
          >
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onClick={tapFocus}
              className="w-full h-full object-cover"
            />

            {active ? (
              <div className="absolute inset-0 pointer-events-none flex flex-col items-center justify-center gap-3">
                <div className="w-[88%] relative" style={{ height: `${FRANJA_ALTO * 100}%` }}>
                  <span className={`absolute top-0 left-0 w-6 h-6 border-t-4 border-l-4 rounded-tl-lg ${esquina}`} />
                  <span className={`absolute top-0 right-0 w-6 h-6 border-t-4 border-r-4 rounded-tr-lg ${esquina}`} />
                  <span className={`absolute bottom-0 left-0 w-6 h-6 border-b-4 border-l-4 rounded-bl-lg ${esquina}`} />
                  <span className={`absolute bottom-0 right-0 w-6 h-6 border-b-4 border-r-4 rounded-br-lg ${esquina}`} />
                  <span
                    className={`absolute inset-x-0 top-1/2 -translate-y-1/2 h-0.5 ${
                      leido ? 'bg-green-400' : 'bg-red-500/80'
                    }`}
                  />
                </div>
                <p className="absolute bottom-2 text-xs font-semibold text-white bg-black/50 px-2.5 py-1 rounded-full">
                  {leido ? 'Leído' : 'Código dentro del recuadro, a una cuarta de distancia'}
                </p>
              </div>
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/80">
                {starting ? (
                  <>
                    <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
                    <p className="text-sm font-semibold">Iniciando cámara…</p>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={iniciar}
                    className="flex items-center gap-2 bg-white/10 hover:bg-white/20 border border-white/30 text-white text-sm font-semibold px-4 py-2.5 rounded-lg transition-colors"
                  >
                    <Camera className="w-5 h-5" aria-hidden="true" />
                    Reintentar cámara
                  </button>
                )}
              </div>
            )}

            {active && zoom && zoom.cerca > zoom.min && (
              <button
                type="button"
                onClick={toggleZoom}
                aria-label="Cambiar zoom"
                className="absolute top-2 left-2 z-10 flex items-center justify-center w-11 h-11 rounded-full shadow bg-white/90 text-blue-800 text-xs font-bold"
              >
                {zoom.actual === zoom.cerca ? `${Math.round(zoom.cerca * 10) / 10}x` : '1x'}
              </button>
            )}

            {active && torchSupported && (
              <button
                type="button"
                onClick={toggleTorch}
                aria-label="Alternar linterna"
                className={`absolute top-2 right-2 z-10 flex items-center justify-center w-11 h-11 rounded-full shadow transition-colors ${
                  torchOn ? 'bg-blue-600 text-white' : 'bg-white/90 text-blue-800'
                }`}
              >
                {torchOn ? (
                  <FlashlightOff className="w-5 h-5" aria-hidden="true" />
                ) : (
                  <Flashlight className="w-5 h-5" aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          {/* Con qué lector y cámara está trabajando: sirve para diagnosticar
              por teléfono cuando a alguien "no le lee". */}
          {active && diag && (
            <p className="text-[10px] text-slate-500 text-center leading-tight break-words">{diag}</p>
          )}

          {error && <p className="text-sm text-red-600">{error}</p>}

          <button
            type="button"
            onClick={toggleLive}
            className="w-full flex items-center justify-center gap-2 min-h-[44px] bg-slate-700 hover:bg-slate-800 text-white text-sm font-semibold px-4 py-2.5 rounded-lg transition-colors"
          >
            <CameraOff className="w-5 h-5" aria-hidden="true" />
            Cerrar cámara
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={abrirCamaraFoto}
        disabled={disabled || processingPhoto}
        className="w-full flex items-center justify-center gap-2 min-h-[44px] bg-white border border-slate-200 text-blue-800 hover:bg-slate-50 text-sm font-medium px-4 py-2.5 rounded-lg transition-colors disabled:opacity-60"
      >
        {processingPhoto ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
            Leyendo código…
          </>
        ) : (
          <>
            <Camera className="w-5 h-5" aria-hidden="true" />
            {showLive ? '¿No lee? Tomar foto del código' : 'Tomar foto del código'}
          </>
        )}
      </button>

      {photoError && <p className="text-sm text-red-600">{photoError}</p>}
    </div>
  );
}
