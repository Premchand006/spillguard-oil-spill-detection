# AI SpillGuard Pro (web)

Oil spill segmentation for satellite, SAR and aerial imagery, running entirely in the browser. This is the static web build of [AI SpillGuard Pro](https://github.com/Premchand006/AI_SpillGaurd_Pro), the Streamlit app, with the same model and the same detection pipeline, so it deploys to Vercel with no server.

The U-Net (ResNet34 encoder) was exported to ONNX, quantised to int8 (24.6 MB) and runs with ONNX Runtime Web in WebAssembly. Images never leave the visitor's device.

## Features

| | Streamlit app | Web build |
|---|---|---|
| 4-class segmentation (background, oil spill, look-alike, ship / wake) | PyTorch on the server | ONNX Runtime Web in the browser |
| Preprocessing | `cv2.resize`, `INTER_LINEAR` | Port of OpenCV's fixed-point resize, byte-identical output |
| Alerts for all three classes, warning and critical (2× threshold), priority order | yes | yes |
| Original, mask and overlay views; opacity, outlines, class toggles | yes | yes, updates live without re-running the model |
| Per-class coverage and pixel counts, scene and model details | yes | yes, plus a coverage chart against thresholds |
| Downloads: overlay PNG, mask PNG, JSON report | yes | yes |
| History with overlay and mask images, CSV and JSON export, clear | files on the server | IndexedDB in the visitor's browser |
| History analytics | totals, alert rate, oil coverage mean / max / min | same, plus a per-scan coverage chart |
| Input formats | PNG, JPG, TIFF, BMP | PNG, JPG, BMP, TIFF (8-bit, 16-bit and float, Deflate / LZW / PackBits) |
| API guide | yes | yes, rewritten for the ONNX model |

Parity was checked by running 16 images through both the browser build and Python ONNX Runtime with OpenCV preprocessing: every per-class pixel count matched exactly.

## Project layout

```
public/                  the deployed site (Vercel output directory)
  index.html
  css/app.css
  js/
    main.js              page controller
    engine.js            resize, tensor, argmax, statistics, overlay (pure, unit-tested)
    alerts.js            threshold alerts (pure, unit-tested)
    records.js           history records, CSV, summaries (pure, unit-tested)
    store.js             IndexedDB history
    decode.js            image and TIFF decoding
    runtime.js           model download and ONNX Runtime session
    charts.js            coverage and history charts
  model/spillguard.int8.onnx
  vendor/                onnxruntime-web 1.31.1, UTIF.js 3.1.0, pako 2.2.0 (MIT licences included)
  fonts/                 Barlow, Barlow Semi Condensed (SIL OFL)
tests/                   node:test unit tests and OpenCV fixtures
tools/
  convert_to_onnx.py     .pth -> .onnx -> int8
  make_fixtures.py       regenerate the OpenCV resize fixtures
vercel.json              output directory, security and cache headers
```

Everything is served from the site's own origin; there are no CDN or font requests. That lets `vercel.json` set cross-origin isolation headers, which ONNX Runtime needs for multi-threaded inference (about 0.2–0.35 s per scene on a laptop), and a strict Content Security Policy.

## Deploy to Vercel

The repository is ready to import as it is. `vercel.json` pins the settings, so nothing needs changing in the dashboard.

1. Push this folder to a Git repository.
2. In Vercel, choose **Add New → Project** and import the repository.
3. Deploy. Vercel reads `framework: null`, no build command, and `outputDirectory: public` from `vercel.json`.

Or with the CLI:

```bash
npm i -g vercel
vercel          # preview
vercel --prod   # production
```

The first visit downloads about 40 MB (model plus runtime). The model is cached for a year and the runtime for a week, so later visits start straight away.

## Run locally

```bash
npm run dev     # serves public/ on http://localhost:8080
```

Any static server works, but opening `index.html` from disk does not (module scripts and `fetch` need HTTP). A plain local server doesn't send the isolation headers, so inference runs single-threaded there; results are identical, only slower.

## Tests

```bash
npm test
```

The unit tests check the resize against OpenCV output for six image sizes (downscale, upscale, exact 2×, near 1:1, tall), plus argmax, statistics, overlay blending, alert rules, CSV escaping and history summaries. No dependencies are needed beyond Node 20+.

To regenerate the fixtures after changing the resize: `python tools/make_fixtures.py` (needs `opencv-python` and `numpy`).

## Updating the model

```bash
pip install torch segmentation-models-pytorch==0.3.3 onnx onnxruntime
python tools/convert_to_onnx.py path/to/best_model.pth
```

This writes `public/model/spillguard.int8.onnx` (deployed) and `public/model/spillguard.onnx` (full precision, git-ignored). After replacing the model, bump `MODEL_VERSION` in `public/js/runtime.js`: the model is served with an immutable cache header, and the version string is what makes browsers fetch the new file.

## Notes

- History lives in the visitor's browser. Clearing site data removes it, and it isn't shared between devices.
- Scenes larger than 4096 × 4096 pixels are downsampled before analysis; the details panel says when this happens. Overlays and masks are shown and downloaded at up to 2048 px on the long side.
- PNGs with transparency: browsers premultiply alpha when decoding, so fully transparent pixels arrive as black, where PIL keeps their stored colour. Opaque images, which is what the model was trained on, are unaffected.
- EXIF rotation in JPEGs is ignored, as in the Streamlit app, so the model sees the pixels in stored order.
- 16-bit and floating-point single-band TIFFs are stretched to 8-bit using the 2nd–98th percentile before analysis, as the model expects 8-bit input.

## Licence

MIT. Third-party licences are in `public/vendor/*/LICENSE` and `public/fonts/OFL.txt`.
