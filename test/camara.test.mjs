import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  ZXING_VERSION,
  ZXING_WASM,
  crearConfirmador,
  elegirCamaraTrasera,
  franjaVisible,
  masCentrado,
  zoomInicial,
} from '../src/lib/camara.js';

const cam = (deviceId, label) => ({ kind: 'videoinput', deviceId, label });

describe('motor ZXing servido desde la app', () => {
  it('la versión coincide con la instalada y el archivo existe', () => {
    const pkg = JSON.parse(readFileSync('node_modules/zxing-wasm/package.json', 'utf8'));
    assert.equal(pkg.version, ZXING_VERSION);
    assert.ok(existsSync(`public${ZXING_WASM}`));
  });
});

describe('elegirCamaraTrasera', () => {
  const samsung = [
    cam('f', 'camera2 1, facing front'),
    cam('w', 'camera2 2, facing back'),
    cam('m', 'camera2 0, facing back'),
  ];
  it('elige la trasera de número más bajo', () => {
    assert.equal(elegirCamaraTrasera(samsung, 'w'), 'm');
  });
  it('si ya es la principal no cambia', () => {
    assert.equal(elegirCamaraTrasera(samsung, 'm'), '');
  });
  it('iPhone: descarta gran angular y tele', () => {
    const iphone = [
      cam('u', 'Back Ultra Wide Camera'),
      cam('t', 'Back Telephoto Camera'),
      cam('b', 'Back Camera'),
    ];
    assert.equal(elegirCamaraTrasera(iphone, 'u'), 'b');
  });
  it('sin etiquetas o con una sola no cambia', () => {
    assert.equal(elegirCamaraTrasera([cam('a', ''), cam('b', '')], 'a'), '');
    assert.equal(elegirCamaraTrasera([cam('b', 'Back Camera')], 'b'), '');
  });
});

describe('zoomInicial', () => {
  it('2x dentro del rango, o el máximo', () => {
    assert.equal(zoomInicial({ zoom: { min: 1, max: 8 } }), 2);
    assert.equal(zoomInicial({ zoom: { min: 1, max: 1.5 } }), 1.5);
  });
  it('sin zoom devuelve null', () => {
    assert.equal(zoomInicial({}), null);
    assert.equal(zoomInicial({ zoom: { min: 1, max: 1 } }), null);
  });
});

describe('franjaVisible', () => {
  it('video vertical en recuadro 4:3: recorta a lo que se ve y a la franja', () => {
    // 1080×1920 mostrado en 360×270 → se ven 1080×810; franja 50% de alto.
    const f = franjaVisible(1080, 1920, 360, 270, 1, 0.5);
    assert.deepEqual(f, { sx: 0, sy: 758, sw: 1080, sh: 405 });
  });
  it('video horizontal en recuadro 4:3', () => {
    const f = franjaVisible(1920, 1080, 400, 300, 1, 1);
    assert.deepEqual(f, { sx: 240, sy: 0, sw: 1440, sh: 1080 });
  });
  it('sin medidas del recuadro usa el cuadro completo', () => {
    assert.deepEqual(franjaVisible(640, 480, 0, 0), { sx: 0, sy: 0, sw: 640, sh: 480 });
    assert.equal(franjaVisible(0, 0, 10, 10), null);
  });
});

describe('masCentrado', () => {
  const c = (rawValue, x, y) => ({ rawValue, boundingBox: { x, y, width: 100, height: 40 } });
  it('prefiere el código del centro', () => {
    const r = masCentrado([c('ORILLA', 0, 0), c('CENTRO', 450, 230)], 1000, 500);
    assert.equal(r.rawValue, 'CENTRO');
  });
  it('uno solo o ninguno', () => {
    assert.equal(masCentrado([c('A', 0, 0)], 1000, 500).rawValue, 'A');
    assert.equal(masCentrado([], 1000, 500), null);
  });
});

describe('crearConfirmador', () => {
  it('Code128 y QR pasan a la primera', () => {
    const ok = crearConfirmador();
    assert.equal(ok('1B10697899', 'code_128', 0), true);
    assert.equal(ok('X', 'qr_code', 10), true);
  });
  it('Code39 necesita dos lecturas iguales seguidas', () => {
    const ok = crearConfirmador();
    assert.equal(ok('1B10697899', 'code_39', 0), false);
    assert.equal(ok('1B10697899', 'code_39', 100), true);
  });
  it('una lectura distinta en medio reinicia', () => {
    const ok = crearConfirmador();
    assert.equal(ok('AAAAAAA', 'itf', 0), false);
    assert.equal(ok('BBBBBBB', 'itf', 100), false);
    assert.equal(ok('AAAAAAA', 'itf', 200), false);
    assert.equal(ok('AAAAAAA', 'itf', 300), true);
  });
  it('si pasó mucho tiempo no cuenta como seguida', () => {
    const ok = crearConfirmador(1500);
    assert.equal(ok('AAAAAAA', 'code_39', 0), false);
    assert.equal(ok('AAAAAAA', 'code_39', 5000), false);
  });
});
