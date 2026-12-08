import sys
import subprocess
import numpy as np
import cv2
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT_DIR))
from backend.config import FFMPEG_PATH, FFPROBE_PATH
FIXTURE_DIR = Path(__file__).resolve().parent
import json

FFMPEG = FFMPEG_PATH
FIXTURE_1080P_PATH = FIXTURE_DIR / "fixture_1080p_gemini_h264_aac.mp4"
FIXTURE_CLEAN_PATH = FIXTURE_DIR / "fixture_1080p_clean_reference.mp4"
FIXTURE_TRUTH_PATH = FIXTURE_DIR / "fixture_1080p_gemini_h264_aac.truth.json"

TRUTH_DATA = {
    "profile": "48",
    "x": 1776,
    "y": 936,
    "width": 48,
    "height": 48,
    "alpha_gain": 1.0,
}

def generate_1080p_watermarked_fixture():
    # Always write truth json
    FIXTURE_TRUTH_PATH.write_text(json.dumps(TRUTH_DATA, indent=2))

    if FIXTURE_1080P_PATH.exists() and FIXTURE_CLEAN_PATH.exists():
        print(f"Fixtures already exist at {FIXTURE_1080P_PATH} and {FIXTURE_CLEAN_PATH}")
        return FIXTURE_1080P_PATH

    print(f"Generating 1080p E2E test fixture and clean reference...")
    
    # 1. Generate 10-second 1920x1080 video + AAC audio using ffmpeg test sources
    cmd = [
        FFMPEG, "-y",
        "-f", "lavfi", "-i", "testsrc=duration=10:size=1920x1080:rate=30",
        "-f", "lavfi", "-i", "sine=frequency=440:duration=10",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        "-c:a", "aac", "-b:a", "128k",
        str(FIXTURE_CLEAN_PATH)
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    # 2. Overlay synthetic Gemini watermark on bottom-right 48x48 ROI using OpenCV
    from backend.services.reverse_alpha_remover import reverse_alpha_remover
    alpha_map = reverse_alpha_remover.get_alpha_map(48, 48, profile="48")
    if alpha_map.ndim == 2:
        alpha_map = np.stack([alpha_map] * 3, axis=-1)
    alpha_clamped = np.clip(alpha_map * 1.0, 0.0, 0.99)

    cap = cv2.VideoCapture(str(FIXTURE_CLEAN_PATH))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    
    temp_avi = FIXTURE_DIR / "temp_marked.avi"
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(temp_avi), fourcc, fps, (w, h))

    wx, wy, ww, wh = TRUTH_DATA["x"], TRUTH_DATA["y"], TRUTH_DATA["width"], TRUTH_DATA["height"]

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

    # 3. Combine marked video with original AAC audio track
    cmd_mux = [
        FFMPEG, "-y",
        "-i", str(temp_avi),
        "-i", str(FIXTURE_CLEAN_PATH),
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "fast",
        "-c:a", "copy",
        "-map", "0:v:0", "-map", "1:a:0",
        str(FIXTURE_1080P_PATH)
    ]
    subprocess.run(cmd_mux, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    # Cleanup temp avi
    temp_avi.unlink(missing_ok=True)

    print(f"Successfully generated {FIXTURE_1080P_PATH} and {FIXTURE_CLEAN_PATH}")
    return FIXTURE_1080P_PATH

if __name__ == "__main__":
    generate_1080p_watermarked_fixture()

