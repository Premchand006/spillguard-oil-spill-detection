<h1 align="center">AI SpillGuard Pro</h1>

<p align="center"><b>Oil spill detection that runs in your browser.</b><br>
A U-Net deep learning model labels every pixel of a satellite, SAR or aerial image as oil spill, look-alike, ship or background, with no server and no upload.</p>

<p align="center">
  <a href="https://spillgaurdpro.vercel.app"><img alt="Live demo" src="https://img.shields.io/badge/live_demo-spillgaurdpro.vercel.app-14232e?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-536671?style=flat-square"></a>
  <img alt="ONNX Runtime Web" src="https://img.shields.io/badge/ONNX_Runtime_Web-1.31-0b5878?style=flat-square">
  <img alt="Tests" src="https://img.shields.io/badge/tests-24_passing-1d6847?style=flat-square">
  <a href="https://vercel.com/new/clone?repository-url=https://github.com/Premchand006/spillguard-oil-spill-detection"><img alt="Deploy with Vercel" src="https://img.shields.io/badge/deploy-Vercel-000000?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://spillgaurdpro.vercel.app"><img src="docs/social-preview.png" alt="AI SpillGuard Pro: a harbour scene with the detected oil spill highlighted in magenta, next to its four-class segmentation mask" width="860"></a>
</p>

<p align="center"><a href="https://spillgaurdpro.vercel.app"><b>Try it now</b></a>: drop an image and get a segmentation mask, coverage figures and alerts in under a second.</p>

---

## Why this project is different

Most oil spill segmentation projects stop at a notebook, or need a GPU server to demo. This one ships the trained model to the visitor's browser:

- **Zero backend.** The model (U-Net, ResNet34 encoder) is exported to ONNX, quantised to int8 (24.6 MB) and run with ONNX Runtime Web in multi-threaded WebAssembly. Hosting is a static site, so there are no cold starts and no GPU bills.
- **Private by design.** Images are processed on the device and never uploaded. That matters for sensitive survey or incident imagery.
- **Verified against the Python pipeline.** OpenCV's `INTER_LINEAR` resize, the same one used in training, is ported to JavaScript and matches `cv2.resize` byte for byte. Across 16 test images, every per-class pixel count in the browser equals Python ONNX Runtime's.
- **Fast.** 0.2–0.35 s per scene on a laptop CPU once the model is cached.

## Features

| | |
| --- | --- |
| **Four-class segmentation** | Background, oil spill, look-alike, ship / wake, at 256 × 256 model resolution and mapped back to the full image |
| **Alerts** | Per-class coverage thresholds; *warning* above the threshold, *critical* above twice it, ranked with oil spill first |
| **Visual comparison** | Original, mask and alpha-blended overlay with outlines; opacity and class toggles update live without re-running the model |
| **Coverage analytics** | Coverage chart against thresholds, pixel counts per class, scene and model details |
| **Exports** | Overlay PNG, mask PNG and a JSON report for every scene |
| **History** | Every scan saved in the browser with its images; trend chart, summary statistics, CSV and JSON export |
| **Wide input support** | PNG, JPEG, BMP and TIFF (8-bit, 16-bit and float; Deflate, LZW and PackBits), up to 200 MB |
| **Accessible** | WCAG 2.1 AA: zero axe-core violations, full keyboard support, reduced-motion aware |

<p align="center">
  <img src="docs/detection.png" alt="Detection page: settings rail, overlay, original and mask views, an alert summary, coverage chart and pixel counts" width="860">
</p>

<table>
  <tr>
    <td width="68%"><img src="docs/history.png" alt="History page: scan totals, oil spill coverage per scan against the alert threshold, and a table of saved scans"></td>
    <td width="32%"><img src="docs/mobile.png" alt="The detection result on a phone"></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    A[Image file] --> B[Decode<br>PNG / JPEG / BMP / TIFF]
    B --> C[Resize to 256 × 256<br>OpenCV-exact bilinear]
    C --> D[U-Net, ResNet34<br>int8 ONNX in WebAssembly]
    D --> E[Argmax mask<br>4 classes]
    E --> F[Coverage and alerts]
    E --> G[Overlay and mask<br>at display size]
    F --> H[(History in IndexedDB)]
    G --> H
```

| Class | Colour | Meaning |
| --- | --- | --- |
| 0 Background | `#000000` | Everything else in the scene |
| 1 Oil spill | `#FF007C` | The main target; drives the top-priority alert |
| 2 Look-alike | `#FFCC33` | Surfaces that resemble a spill but are not one |
| 3 Ship / wake | `#33DDFF` | Vessel activity and wake patterns |

## Quick start

```bash
git clone https://github.com/Premchand006/spillguard-oil-spill-detection.git
cd spillguard-oil-spill-detection
npm run dev        # serves public/ at http://localhost:8080
```

No install step and no build step. Any static server works; opening `index.html` straight from disk does not, because module scripts need HTTP.

### Deploy your own

Click **Deploy with Vercel** above, or:

```bash
npm i -g vercel
vercel --prod
```

`vercel.json` sets everything up: output directory, cross-origin isolation headers (needed for threaded WebAssembly), a strict Content Security Policy, and long-lived caching for the model.

## Use the model in your own code

The same ONNX file runs anywhere ONNX Runtime does:

```python
import cv2, numpy as np, onnxruntime as ort

session = ort.InferenceSession("public/model/spillguard.int8.onnx")
image = cv2.cvtColor(cv2.imread("scene.png"), cv2.COLOR_BGR2RGB)
x = cv2.resize(image, (256, 256), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
mask = session.run(None, {"input": x.transpose(2, 0, 1)[None]})[0].argmax(axis=1)[0]
print(f"Oil spill coverage: {(mask == 1).mean() * 100:.2f}%")
```

The **API** tab in the app has JavaScript and FastAPI versions and the JSON report format.

## Project structure

```text
public/                 static site (Vercel output directory)
  index.html
  css/app.css
  js/
    engine.js           resize, tensor, argmax, statistics, overlay   (pure, unit-tested)
    alerts.js           threshold alerts                              (pure, unit-tested)
    records.js          history records, CSV, summaries               (pure, unit-tested)
    decode.js           PNG / JPEG / BMP / TIFF decoding
    runtime.js          model download and ONNX Runtime session
    store.js            IndexedDB history
    charts.js           coverage and history charts
    main.js             page controller
  model/spillguard.int8.onnx
  vendor/               onnxruntime-web, UTIF.js, pako (self-hosted, licences included)
tests/                  node:test suite with OpenCV reference fixtures
tools/
  convert_to_onnx.py    PyTorch checkpoint -> ONNX -> int8
  make_fixtures.py      regenerate the OpenCV fixtures
```

## Tests

```bash
npm test
```

24 tests, no dependencies beyond Node 20+. They cover the OpenCV resize port on six image shapes (downscale, upscale, exact 2×, near 1:1, tall), EXIF orientation, area downsampling, argmax, statistics, overlay blending, alert rules, CSV escaping and history summaries.

## Retraining or updating the model

```bash
pip install torch segmentation-models-pytorch==0.3.3 onnx onnxruntime
python tools/convert_to_onnx.py path/to/best_model.pth
```

Then bump `MODEL_VERSION` in `public/js/runtime.js` so returning visitors fetch the new file instead of their cached copy.

## Limitations

- The model was trained on 256 × 256 tiles of aerial harbour imagery (see the training notebook in the [original repository](https://github.com/Premchand006/AI_SpillGaurd_Pro)). Expect weaker results on scenes far from that distribution, such as raw open-ocean SAR.
- It is a screening aid, not a certified detection system. Confirm critical alerts with an analyst or other sources.
- Scenes larger than 4096 × 4096 px are downsampled before analysis, and the app says when.
- History lives in the browser that made it. Clearing site data removes it.

## Related

- [AI_SpillGaurd_Pro](https://github.com/Premchand006/AI_SpillGaurd_Pro): the original Streamlit app with the PyTorch model and training notebook.

## Licence

[MIT](LICENSE) © 2025 Prem Chand. Third-party licences are in `public/vendor/*/LICENSE` and `public/fonts/OFL.txt`.
