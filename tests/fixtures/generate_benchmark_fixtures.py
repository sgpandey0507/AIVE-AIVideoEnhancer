#!/usr/bin/env python3
"""
AIVE-AIVideoEnhancer Phase 3 — Benchmark Fixture Matrix Generator & Truth JSON Exporter
Generates deterministic watermarked video fixtures and exact truth JSON files for Phase 3 benchmarking:
1. 1080p30 (1920x1080, 30fps, 10s, H.264, AAC)
2. 1080p60 (1920x1080, 60fps, 10s, H.264, AAC)
3. 720p (1280x720, 30fps, 10s, H.264, AAC)
4. portrait (1080x1920, 30fps, 10s, H.264, AAC)
5. vfr (1920x1080 VFR, 10s, AAC)
6. soak60s (1920x1080, 30fps, 60s, H.264, AAC)
"""

import sys
import subprocess
import json
import numpy as np
import cv2
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT_DIR))
from backend.config import FFMPEG_PATH, FFPROBE_PATH

FIXTURES_DIR = Path(__file__).resolve().parent
FFMPEG = FFMPEG_PATH

def compute_fixture_truth(width: int, height: int, profile: str = "48") -> dict:
    prof_size = 48 if profile == "48" else 96
    mr = 144
    mb = 144
    wx = max(0, width - mr)
    wy = max(0, height - mb)
    return {
        "profile": profile,
        "x": wx,
        "y": wy,
        "width": prof_size,
        "height": prof_size,
        "margin_right": mr,
        "margin_bottom": mb,
        "alpha_gain": 1.0,
        "source_width": width,
        "source_height": height,
    }

def apply_watermark_to_video(input_clean_path: Path, output_marked_path: Path, width: int, height: int, profile: str = "48"):
    from backend.services.reverse_alpha_remover import reverse_alpha_remover
    
    truth = compute_fixture_truth(width, height, profile)
    wx, wy, ww, wh = truth["x"], truth["y"], truth["width"], truth["height"]

    alpha_map = reverse_alpha_remover.get_alpha_map(ww, wh, profile=profile)
    if alpha_map.ndim == 2:
        alpha_map = np.stack([alpha_map] * 3, axis=-1)
    alpha_clamped = np.clip(alpha_map * 1.0, 0.0, 0.99)

    cap = cv2.VideoCapture(str(input_clean_path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))

    temp_avi = FIXTURES_DIR / f"temp_bm_{input_clean_path.stem}.avi"
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(temp_avi), fourcc, fps, (w, h))

    while True:
        ret, frame = cap.read()
        if not ret:
            break
        roi = frame[wy:wy+wh, wx:wx+ww].astype(np.float32)
        watermarked_roi = (1.0 - alpha_clamped) * roi + alpha_clamped * 255.0
        frame[wy:wy+wh, wx:wx+ww] = np.clip(watermarked_roi, 0, 255).astype(np.uint8)
        writer.write(frame)

    cap.release()
    writer.release()

    # Mux back with original AAC audio track
    cmd_mux = [
        FFMPEG, "-y",
        "-i", str(temp_avi),
        "-i", str(input_clean_path),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast",
        "-c:a", "copy",
        "-map", "0:v:0", "-map", "1:a:0",
        str(output_marked_path)
    ]
    subprocess.run(cmd_mux, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    temp_avi.unlink(missing_ok=True)

    # Write truth JSON
    truth_file = FIXTURES_DIR / f"benchmark_{output_marked_path.stem.replace('benchmark_', '')}.truth.json"
    truth_file.write_text(json.dumps(truth, indent=2), encoding="utf-8")


def generate_benchmark_fixtures() -> dict[str, Path]:
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    results = {}

    cases = [
        ("1080p30", 1920, 1080, 30, 10),
        ("1080p60", 1920, 1080, 60, 10),
        ("720p", 1280, 720, 30, 10),
        ("portrait", 1080, 1920, 30, 10),
        ("soak60s", 1920, 1080, 30, 60),
    ]

    for label, w, h, fps, dur in cases:
        clean_file = FIXTURES_DIR / f"benchmark_clean_{label}.mp4"
        marked_file = FIXTURES_DIR / f"benchmark_{label}.mp4"
        truth_file = FIXTURES_DIR / f"benchmark_{label}.truth.json"

        # Always ensure truth JSON exists
        truth = compute_fixture_truth(w, h, profile="48")
        truth_file.write_text(json.dumps(truth, indent=2), encoding="utf-8")

        if not clean_file.exists():
            print(f"Generating clean fixture {label} ({w}x{h} @ {fps}fps, {dur}s)...")
            cmd = [
                FFMPEG, "-y",
                "-f", "lavfi", "-i", f"testsrc=duration={dur}:size={w}x{h}:rate={fps}",
                "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur}",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
                "-c:a", "aac", "-b:a", "128k",
                str(clean_file)
            ]
            subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        if not marked_file.exists():
            print(f"Applying watermark to benchmark fixture {label}...")
            apply_watermark_to_video(clean_file, marked_file, w, h, profile="48")

        results[label] = marked_file

    # VFR fixture case
    vfr_clean = FIXTURES_DIR / "benchmark_clean_vfr.mp4"
    vfr_marked = FIXTURES_DIR / "benchmark_vfr.mp4"
    vfr_truth = FIXTURES_DIR / "benchmark_vfr.truth.json"
    truth_vfr = compute_fixture_truth(1920, 1080, profile="48")
    vfr_truth.write_text(json.dumps(truth_vfr, indent=2), encoding="utf-8")

    if not vfr_marked.exists():
        print("Generating VFR benchmark fixture...")
        seg1 = FIXTURES_DIR / "benchmark_clean_1080p30.mp4"
        seg2 = FIXTURES_DIR / "benchmark_clean_1080p60.mp4"
        concat_txt = FIXTURES_DIR / "bm_vfr_concat.txt"
        concat_txt.write_text(f"file '{seg1.name}'\nfile '{seg2.name}'\n", encoding="utf-8")
        cmd_vfr = [
            FFMPEG, "-y",
            "-f", "concat", "-safe", "0", "-i", str(concat_txt),
            "-c", "copy",
            str(vfr_clean)
        ]
        subprocess.run(cmd_vfr, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        concat_txt.unlink(missing_ok=True)

        apply_watermark_to_video(vfr_clean, vfr_marked, 1920, 1080, profile="48")

    results["vfr"] = vfr_marked
    print(f"✓ All Phase 3 benchmark fixtures and truth JSONs ready in {FIXTURES_DIR}")
    return results

if __name__ == "__main__":
    generate_benchmark_fixtures()
