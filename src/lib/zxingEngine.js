// Motor ZXing (WebAssembly) del lector — solo navegador.
// Se carga UNA vez y se comparte entre la cámara en vivo y la lectura por foto
// (antes cada foto y cada intento volvían a crearlo).
import { FORMATOS, ZXING_WASM } from '@/lib/camara';

let promesa = null;

export function zxingDetector() {
  if (!promesa) {
    promesa = (async () => {
      const mod = await import('barcode-detector/ponyfill');
      // El .wasm sale de la propia app (public/zxing), no del CDN: ver camara.js.
      mod.prepareZXingModule({
        overrides: {
          locateFile: (path, prefix) => (path.endsWith('.wasm') ? ZXING_WASM : prefix + path),
        },
      });
      const det = new mod.BarcodeDetector({ formats: FORMATOS });
      // Pre-carga: obliga a bajar y compilar el motor ahora; si falla, se sabe aquí.
      const warm = document.createElement('canvas');
      warm.width = 8;
      warm.height = 8;
      await det.detect(warm);
      return det;
    })().catch((e) => {
      promesa = null; // permitir reintento (p. ej. se cayó la red un momento)
      throw e;
    });
  }
  return promesa;
}

// Lector propio del teléfono (Android/Chrome), con los formatos que soporte.
let nativoPromesa = null;

export function detectorNativo() {
  if (!nativoPromesa) {
    nativoPromesa = (async () => {
      if (typeof window === 'undefined' || !('BarcodeDetector' in window)) return null;
      try {
        const soportados = window.BarcodeDetector.getSupportedFormats
          ? await window.BarcodeDetector.getSupportedFormats()
          : null;
        const formats = soportados ? FORMATOS.filter((f) => soportados.includes(f)) : FORMATOS;
        // Sin Code128 no sirve para rollos: mejor ZXing.
        if (!formats.includes('code_128')) return null;
        return new window.BarcodeDetector({ formats });
      } catch {
        return null;
      }
    })();
  }
  return nativoPromesa;
}
