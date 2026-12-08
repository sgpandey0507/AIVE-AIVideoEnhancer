import math
import subprocess
from pathlib import Path
import cv2
import numpy as np
from backend.config import FFMPEG_PATH

def generate_synthetic_test_video(
    output_path: Path,
    width: int = 640,
    height: int = 360,
    fps: float = 24.0,
    duration_sec: float = 2.0,
    watermark_text: str = "SAMPLE WATERMARK"
) -> Path:
    """
    Generates a synthetic MP4 video with a moving background, a fixed watermark overlay,
    and a synthesized 440Hz audio tone.
    """
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temp_raw_video = output_path.parent / f"{output_path.stem}_raw.mp4"

    total_frames = int(round(duration_sec * fps))

    # FourCC VideoWriter
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    out = cv2.VideoWriter(str(temp_raw_video), fourcc, fps, (width, height))

    for f in range(total_frames):
        # Create moving gradient / background texture
        frame = np.zeros((height, width, 3), dtype=np.uint8)

        # Moving sine background
        shift = int(f * 4)
        for y in range(height):
            r = int(128 + 127 * math.sin((y + shift) / 30.0))
            g = int(128 + 127 * math.cos((y + shift * 0.5) / 40.0))
            b = int(160 + 80 * math.sin((y * 2) / 50.0))
            frame[y, :, 0] = b
            frame[y, :, 1] = g
            frame[y, :, 2] = r

        # Moving geometric subject
        cx = int((width * 0.2 + (f * 8)) % (width * 0.8))
        cy = int(height * 0.5 + 40 * math.sin(f / 5.0))
        cv2.circle(frame, (cx, cy), 35, (0, 255, 255), -1)
        cv2.circle(frame, (cx, cy), 35, (0, 100, 200), 3)

        # Add fixed Watermark Overlay in bottom right
        wx, wy = width - 220, height - 50
        cv2.rectangle(frame, (wx - 10, wy - 25), (wx + 200, wy + 10), (30, 30, 30), -1)
        cv2.putText(
            frame,
            watermark_text,
            (wx, wy),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.5,
            (255, 255, 255),
            1,
            cv2.LINE_AA
        )

        out.write(frame)

    out.release()

    # Re-encode with FFmpeg and synthesize 440Hz sine wave audio
    cmd = [
        FFMPEG_PATH, "-y",
        "-i", str(temp_raw_video),
        "-f", "lavfi", "-i", f"sine=frequency=440:duration={duration_sec}",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-shortest",
        str(output_path)
    ]

    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if temp_raw_video.exists():
        temp_raw_video.unlink(missing_ok=True)

    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg synthetic video generation failed: {res.stderr.decode('utf-8')}")

    return output_path

