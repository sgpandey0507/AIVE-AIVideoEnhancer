"""
AIVE-AIVideoEnhancer Phase 3 — Gate 12: 300-Frame Unique-Frame Temporal Correctness Gate
Verifies that batching WebGPU queue sync (every 8 frames) + explicit final GPU drain does NOT introduce:
- frame ordering shift (frame N corresponds to source frame N)
- duplicated / stale frames
- missing tail frames
- out-of-order frame emission

Decodes a 9-bit binary identity grid + text label from every decoded frame (0..299)
and explicitly asserts batch boundary decoded frame IDs (7, 8, 9, 15, 16, 17, 23..25 ... 291..299).
"""

import sys
import json
import time
import base64
import asyncio
import http.server
import socketserver
import threading
import subprocess
from pathlib import Path
import numpy as np
import cv2
import pytest

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="requires macOS Chrome with Metal WebGPU")

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))
from backend.config import FFMPEG_PATH, FFPROBE_PATH

DIST_DIR = ROOT_DIR / "frontend" / "dist_optimized"
if not DIST_DIR.exists():
    DIST_DIR = ROOT_DIR / "frontend" / "dist"
FIXTURES_DIR = ROOT_DIR / "tests" / "fixtures"

FFMPEG = FFMPEG_PATH
FFPROBE = FFPROBE_PATH


class DistHTTPHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, format, *args):
        pass


def find_worker_js() -> str:
    assets_dir = DIST_DIR / "assets"
    for f in assets_dir.glob("browser_worker-*.js"):
        return f"/assets/{f.name}"
    raise FileNotFoundError("Could not find browser_worker-*.js in dist/assets/")


def generate_300frame_numbered_fixture() -> Path:
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    fix_path = FIXTURES_DIR / "fixture_300frames_numbered.mp4"

    # Always recreate fixture to ensure binary identity grid is present
    print("Generating 300-frame unique numbered video fixture with binary ID grid...")
    w, h, fps = 1920, 1080, 30.0
    num_frames = 300

    temp_avi = FIXTURES_DIR / "temp_300frames.avi"
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(temp_avi), fourcc, fps, (w, h))

    for i in range(num_frames):
        # Background gradient per frame
        bg_color = (int((i * 7) % 255), int((i * 13) % 255), int((i * 19) % 255))
        frame = np.full((h, w, 3), bg_color, dtype=np.uint8)

        # 1. High-contrast Machine-Readable 9-Bit Frame Identity Grid at (50, 50)
        # 9 bits encoding frame index 0..299
        for bit in range(9):
            val = (i >> bit) & 1
            color = (255, 255, 255) if val == 1 else (0, 0, 0)
            bx = 50 + bit * 30
            cv2.rectangle(frame, (bx, 50), (bx + 28, 80), color, -1)
            # White border around each bit box for clear contrast separation
            cv2.rectangle(frame, (bx, 50), (bx + 28, 80), (128, 128, 128), 1)

        # 2. Human-Readable FRAME_### Text Label
        label = f"FRAME_{i:03d}"
        cv2.putText(frame, label, (150, 200), cv2.FONT_HERSHEY_SIMPLEX, 3.5, (255, 255, 255), 8, cv2.LINE_AA)

        # 3. Watermark ROI at (1776, 936, 48, 48)
        from backend.services.reverse_alpha_remover import reverse_alpha_remover
        alpha_map = reverse_alpha_remover.get_alpha_map(48, 48, profile="48")
        if alpha_map.ndim == 2:
            alpha_map = np.stack([alpha_map] * 3, axis=-1)
        alpha_clamped = np.clip(alpha_map * 1.0, 0.0, 0.99)
        wx, wy, ww, wh = 1776, 936, 48, 48
        roi = frame[wy:wy+wh, wx:wx+ww].astype(np.float32)
        watermarked_roi = (1.0 - alpha_clamped) * roi + alpha_clamped * 255.0
        frame[wy:wy+wh, wx:wx+ww] = np.clip(watermarked_roi, 0, 255).astype(np.uint8)

        writer.write(frame)

    writer.release()

    # Generate AAC audio
    sine_audio = FIXTURES_DIR / "temp_audio_10s.aac"
    cmd_audio = [
        FFMPEG, "-y",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
        "-c:a", "aac", "-b:a", "128k",
        str(sine_audio)
    ]
    subprocess.run(cmd_audio, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    # Combine video and audio
    cmd_mux = [
        FFMPEG, "-y",
        "-i", str(temp_avi),
        "-i", str(sine_audio),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast",
        "-c:a", "copy",
        "-map", "0:v:0", "-map", "1:a:0",
        str(fix_path)
    ]
    subprocess.run(cmd_mux, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    temp_avi.unlink(missing_ok=True)
    sine_audio.unlink(missing_ok=True)
    print(f"Generated 300-frame fixture at {fix_path}")
    return fix_path


def decode_frame_id_from_image(frame: np.ndarray) -> int:
    """Decodes 9-bit binary grid from frame at (50, 50)."""
    if frame is None:
        return -1
    frame_id = 0
    for bit in range(9):
        bx = 50 + bit * 30 + 14
        sample_pixel = frame[65, bx]
        intensity = np.mean(sample_pixel)
        bit_val = 1 if intensity > 128 else 0
        frame_id |= (bit_val << bit)
    return frame_id


@pytest.mark.anyio
async def test_300frame_temporal_correctness_gate():
    from playwright.async_api import async_playwright

    fix_path = generate_300frame_numbered_fixture()
    worker_url = find_worker_js()

    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 0), DistHTTPHandler)
    port = httpd.server_address[1]
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()
    app_url = f"http://127.0.0.1:{port}"

    f_bytes = fix_path.read_bytes()
    f_b64 = base64.b64encode(f_bytes).decode("ascii")

    mask_geom = {
        "type": "rect",
        "rect": {"x": 1776, "y": 936, "width": 48, "height": 48},
        "dilation_px": 2,
        "feather_px": 2,
    }
    settings = {
        "export_resolution": "original",
        "reverse_alpha_gain": 1.0,
        "reverse_alpha_profile": "48",
        "debug_trace": True,
    }

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            headless=True,
            args=[
                "--headless=new",
                "--enable-unsafe-webgpu",
                "--use-gl=angle",
                "--use-angle=metal",
                "--allow-file-access-from-files",
            ]
        )
        context = await browser.new_context()
        page = await context.new_page()

        await page.goto(app_url)
        await page.wait_for_load_state("domcontentloaded")

        js_runner = """
        async (args) => {
            const { fileB64, fileName, maskGeom, settings, workerUrl } = args;
            const binaryStr = atob(fileB64);
            const bytes = new Uint8Array(binaryStr.length);
            for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);
            const file = new File([bytes], fileName, { type: 'video/mp4' });

            return new Promise((resolve) => {
                const worker = new Worker(workerUrl, { type: 'module' });
                worker.onmessage = (e) => {
                    const data = e.data;
                    if (data.type === 'completed') {
                        const blob = data.blob;
                        const reader = new FileReader();
                        reader.onloadend = () => {
                            const b64 = reader.result.split(',')[1];
                            worker.terminate();
                            resolve({ ok: true, outputB64: b64, frameTrace: data.frameTrace });
                        };
                        reader.readAsDataURL(blob);
                    } else if (data.type === 'failed') {
                        worker.terminate();
                        resolve({ ok: false, error: data.error });
                    }
                };
                worker.onerror = (err) => {
                    worker.terminate();
                    resolve({ ok: false, error: err.message || 'Worker crash' });
                };
                worker.postMessage({ file, maskGeometry: maskGeom, settings });
            });
        }
        """

        res = await page.evaluate(js_runner, {
            "fileB64": f_b64,
            "fileName": "fixture_300frames.mp4",
            "maskGeom": mask_geom,
            "settings": settings,
            "workerUrl": worker_url,
        })
        await browser.close()
        httpd.shutdown()

    assert res.get("ok"), f"Worker processing failed: {res.get('error')}"

    out_bytes = base64.b64decode(res["outputB64"])
    out_file = FIXTURES_DIR / "output_temporal_300frames.mp4"
    out_file.write_bytes(out_bytes)

    # 1. Probe decoded video frame count via ffprobe
    probe_cmd = [FFPROBE, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(out_file)]
    probe_info = json.loads(subprocess.run(probe_cmd, capture_output=True, text=True, check=True).stdout)
    out_dur = float(probe_info["format"]["duration"])
    assert abs(out_dur - 10.0) < 0.3, f"Output duration mismatch: {out_dur}s"

    # 2. Decode every single frame and extract exact 9-bit machine-readable frame ID
    cap_out = cv2.VideoCapture(str(out_file))

    decoded_ids = []
    while cap_out.isOpened():
        ret, frame = cap_out.read()
        if not ret or frame is None:
            break
        fid = decode_frame_id_from_image(frame)
        decoded_ids.append(fid)
    cap_out.release()

    total_decoded = len(decoded_ids)
    expected_set = set(range(300))
    decoded_set = set(decoded_ids)

    missing_ids = expected_set - decoded_set
    missing_count = len(missing_ids)

    # Duplicate IDs: occurrences beyond first
    seen = set()
    duplicates_count = 0
    for fid in decoded_ids:
        if fid in seen:
            duplicates_count += 1
        else:
            seen.add(fid)

    # Out-of-order IDs: count of indices k where decoded_ids[k] < decoded_ids[k-1]
    out_of_order_count = 0
    for k in range(1, len(decoded_ids)):
        if decoded_ids[k] < decoded_ids[k-1]:
            out_of_order_count += 1

    # Stale IDs: count of indices k where decoded_ids[k] != k
    stale_count = 0
    for k in range(len(decoded_ids)):
        if decoded_ids[k] != k:
            stale_count += 1

    # Explicit Batch-Boundary Decoded ID Assertions
    batch_boundary_results = {}

    # Check boundaries 7, 8, 9; 15, 16, 17; 23, 24, 25 ... up to 291..299
    boundaries_to_check = [
        [7, 8, 9],
        [15, 16, 17],
        [23, 24, 25],
        [31, 32, 33],
        [291, 292, 293, 294, 295, 296, 297, 298, 299],
    ]

    for group in boundaries_to_check:
        group_label = f"frames_{group[0]}_to_{group[-1]}"
        group_pass = all(decoded_ids[idx] == idx for idx in group if idx < total_decoded)
        batch_boundary_results[group_label] = {
            "passed": group_pass,
            "actual_ids": [decoded_ids[idx] if idx < total_decoded else None for idx in group]
        }

    print(f"\n=== 300-FRAME TEMPORAL CORRECTNESS DECODED ID RESULTS ===")
    print(f" Total Decoded Frames: {total_decoded} / 300")
    print(f" Exact Sequence Match: {decoded_ids == list(range(300))}")
    print(f" Missing IDs Count:   {missing_count} ({sorted(list(missing_ids))[:5]}...)")
    print(f" Duplicate IDs Count: {duplicates_count}")
    print(f" Out-of-Order Count:  {out_of_order_count}")
    print(f" Stale IDs Count:     {stale_count}")
    print(f" Batch Boundaries:    {batch_boundary_results}")

    assert total_decoded == 300, f"Decoded frame count mismatch: {total_decoded} != 300"
    assert decoded_ids == list(range(300)), f"Decoded frame ID sequence mismatch! First 10: {decoded_ids[:10]}"
    assert missing_count == 0, f"Missing IDs detected: {missing_count}"
    assert duplicates_count == 0, f"Duplicate IDs detected: {duplicates_count}"
    assert out_of_order_count == 0, f"Out-of-order frame emission detected: {out_of_order_count}"
    assert stale_count == 0, f"Stale frame ID mismatches detected: {stale_count}"

    print("\n✓ 300-FRAME TEMPORAL CORRECTNESS GATE PASSED (100% Exact Sequence [0..299])")
    return {
        "decoded_count": total_decoded,
        "missing": missing_count,
        "duplicates": duplicates_count,
        "out_of_order": out_of_order_count,
        "stale": stale_count,
        "batch_boundaries": batch_boundary_results,
    }


if __name__ == "__main__":
    asyncio.run(test_300frame_temporal_correctness_gate())
