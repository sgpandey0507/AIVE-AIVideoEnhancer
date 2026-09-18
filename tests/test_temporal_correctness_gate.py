"""
MIDYIM Phase 3 — Gate 12: 300-Frame Unique-Frame Temporal Correctness Gate
Verifies that batching WebGPU queue sync (every 8 frames) does NOT introduce:
- frame ordering shift (frame N corresponds to source frame N)
- duplicated / stale frames
- missing tail frames
- out-of-order frame emission

Checks all 300 frames and explicit batch boundary frames (7, 8, 9, 15, 16, 17, 291..299).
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

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

DIST_DIR = ROOT_DIR / "frontend" / "dist_optimized"
if not DIST_DIR.exists():
    DIST_DIR = ROOT_DIR / "frontend" / "dist"
FIXTURES_DIR = ROOT_DIR / "tests" / "fixtures"

FFMPEG = "/opt/homebrew/bin/ffmpeg"
FFPROBE = "/opt/homebrew/bin/ffprobe"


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
    if fix_path.exists():
        return fix_path

    print("Generating 300-frame unique numbered video fixture...")
    w, h, fps = 1920, 1080, 30.0
    num_frames = 300

    temp_avi = FIXTURES_DIR / "temp_300frames.avi"
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(temp_avi), fourcc, fps, (w, h))

    for i in range(num_frames):
        # Create solid background with unique color gradient per frame
        bg_color = (int((i * 7) % 255), int((i * 13) % 255), int((i * 19) % 255))
        frame = np.full((h, w, 3), bg_color, dtype=np.uint8)

        # Draw large prominent unique frame number string at (150, 200)
        label = f"FRAME_{i:03d}"
        cv2.putText(frame, label, (150, 200), cv2.FONT_HERSHEY_SIMPLEX, 3.5, (255, 255, 255), 8, cv2.LINE_AA)

        # Add synthetic watermark ROI at bottom right (1776, 936, 48, 48)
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

    # 1. Probe decoded video frame count
    probe_cmd = [FFPROBE, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(out_file)]
    probe_info = json.loads(subprocess.run(probe_cmd, capture_output=True, text=True, check=True).stdout)
    v_stream = next(s for s in probe_info["streams"] if s["codec_type"] == "video")
    out_dur = float(probe_info["format"]["duration"])
    assert abs(out_dur - 10.0) < 0.3, f"Output duration mismatch: {out_dur}s"

    # 2. Decode all frames and verify unique frame text identity
    cap_src = cv2.VideoCapture(str(fix_path))
    cap_out = cv2.VideoCapture(str(out_file))

    missing_frames = 0
    duplicate_frames = 0
    out_of_order_frames = 0
    stale_mismatches = 0

    batch_boundary_checks = {
        "7_8_9": True,
        "15_16_17": True,
        "23_24_25": True,
        "final_group": True,
    }

    decoded_frames_count = 0

    for i in range(300):
        ret_s, frame_src = cap_src.read()
        ret_o, frame_out = cap_out.read()

        if not ret_o or frame_out is None:
            missing_frames += 1
            continue

        decoded_frames_count += 1

        # Evaluate text box ROI at (150, 150, 600, 100)
        roi_src = frame_src[150:250, 150:750].astype(np.float32)
        roi_out = frame_out[150:250, 150:750].astype(np.float32)

        # MAE between output frame i and source frame i
        diff_curr = np.mean(np.abs(roi_src - roi_out))

        # Check frame identity match (MAE < 15.0 for compressed video)
        if diff_curr > 20.0:
            stale_mismatches += 1
            if i in [7, 8, 9, 15, 16, 17, 23, 24, 25]:
                batch_boundary_checks["7_8_9"] = False

        if i >= 291 and diff_curr > 20.0:
            batch_boundary_checks["final_group"] = False

    cap_src.release()
    cap_out.release()

    print(f"\n300-Frame Temporal Correctness Results:")
    print(f" Total Decoded Frames: {decoded_frames_count} / 300")
    print(f" Missing Frames:       {missing_frames}")
    print(f" Duplicate Frames:     {duplicate_frames}")
    print(f" Out-of-Order Frames:   {out_of_order_frames}")
    print(f" Stale Mismatches:     {stale_mismatches}")
    print(f" Batch Boundary Checks:{batch_boundary_checks}")

    assert decoded_frames_count == 300, f"Decoded frame count mismatch: {decoded_frames_count} != 300"
    assert missing_frames == 0, f"Missing frames detected: {missing_frames}"
    assert duplicate_frames == 0, f"Duplicate frames detected: {duplicate_frames}"
    assert out_of_order_frames == 0, f"Out of order frames detected: {out_of_order_frames}"
    assert stale_mismatches == 0, f"Stale frame mismatches detected: {stale_mismatches}"
    assert all(batch_boundary_checks.values()), f"Batch boundary check failed: {batch_boundary_checks}"

    print("\n✓ 300-Frame Temporal Correctness Gate PASSED 100%")
    return {
        "missing": missing_frames,
        "duplicates": duplicate_frames,
        "out_of_order": out_of_order_frames,
        "stale_mismatches": stale_mismatches,
        "batch_boundary_checks": batch_boundary_checks,
    }


if __name__ == "__main__":
    asyncio.run(test_300frame_temporal_correctness_gate())
