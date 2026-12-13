# harfbuzzjs 1.6.4 (MIT)

Quelle: npm-Paket `harfbuzzjs@1.6.4` (https://github.com/harfbuzz/harfbuzzjs), Dateien aus `dist/` unverändert:
`index.mjs` (API), `harfbuzz.js` (Emscripten-Lader, lädt `harfbuzz.wasm` relativ zu sich selbst), `harfbuzz.wasm`.
Lizenz: `LICENSE-MIT.txt`. `hbjs.js` ist nur ein Alias (`export * from './index.mjs'`).

Nutzung (Top-Level-await im Modul, kein Init-Aufruf nötig):

    import * as hb from './vendor/harfbuzz/index.mjs';
    const font = new hb.Font(new hb.Face(new hb.Blob(await (await fetch(url)).arrayBuffer())));
    const buf = new hb.Buffer(); buf.addText(text); buf.guessSegmentProperties(); hb.shape(font, buf);
    buf.getGlyphInfos()  // [{codepoint: glyphId, cluster}], buf.getGlyphPositions() // [{xAdvance, yAdvance, xOffset, yOffset}]
