"""
Generate reference outputs from OpenCV so the browser preprocessing can be
checked against the exact resize the Streamlit app performs.

    python tools/make_fixtures.py

Writes tests/fixtures/resize_<w>x<h>.bin (raw 256x256x3 uint8, RGB) for a set of
deterministic synthetic inputs. tests/engine.test.mjs rebuilds the same inputs
with the same formula and compares byte for byte.
"""

import os

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, "..", "tests", "fixtures")
SIZES = [(700, 500), (512, 512), (100, 80), (1000, 1000), (257, 255), (300, 1200)]


def synthetic(w: int, h: int) -> np.ndarray:
    """Speckle-like deterministic RGB image. Must match synthetic() in the JS tests."""
    y, x = np.mgrid[0:h, 0:w].astype(np.uint64)
    out = np.empty((h, w, 3), dtype=np.uint8)
    for c in range(3):
        v = (x * np.uint64(73856093)) ^ (y * np.uint64(19349663)) ^ np.uint64(c * 83492791)
        v &= np.uint64(0xFFFFFFFF)
        noise = (v % np.uint64(97)).astype(np.int64)
        base = ((x + y * 2 + c * 40) % np.uint64(256)).astype(np.int64)
        out[..., c] = ((base + noise) % 256).astype(np.uint8)
    return out


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    for w, h in SIZES:
        img = synthetic(w, h)
        resized = cv2.resize(img, (256, 256), interpolation=cv2.INTER_LINEAR)
        path = os.path.join(OUT_DIR, f"resize_{w}x{h}.bin")
        resized.astype(np.uint8).tofile(path)
        print(f"{path}  checksum={int(resized.astype(np.uint64).sum())}")


if __name__ == "__main__":
    main()
