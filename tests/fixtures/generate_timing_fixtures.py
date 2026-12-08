#!/usr/bin/env python3
"""
Generates 5-second synthetic video fixtures for timing tests (Gate 12):
- 24 FPS
- 25 FPS
- 29.97 FPS
- 30 FPS
- 60 FPS
- VFR (variable frame rate)
"""

import sys
import subprocess
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT_DIR))
from backend.config import FFMPEG_PATH, FFPROBE_PATH

FIXTURE_DIR = Path(__file__).resolve().parent
FFMPEG = FFMPEG_PATH

FPS_CASES = [
    ("24", "24"),
    ("25", "25"),
    ("2997", "30000/1001"),
    ("30", "30"),
    ("60", "60"),
]

def generate_timing_fixtures():
    FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
    generated = {}

    for label, rate_expr in FPS_CASES:
        output_path = FIXTURE_DIR / f"timing_{label}_5sec.mp4"
        if not output_path.exists():
            print(f"Generating timing fixture {label} ({rate_expr} FPS)...")
            cmd = [
                FFMPEG, "-y",
                "-f", "lavfi", "-i", f"testsrc=duration=5:size=1280x720:rate={rate_expr}",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
                "-c:a", "aac", "-b:a", "128k",
                str(output_path)
            ]
            subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        generated[label] = output_path

    # Generate VFR fixture by concatenating 24fps and 60fps segments
    vfr_path = FIXTURE_DIR / "timing_vfr_5sec.mp4"
    if not vfr_path.exists():
        print("Generating VFR timing fixture...")
        seg1 = generated["24"]
        seg2 = generated["60"]
        concat_txt = FIXTURE_DIR / "vfr_concat.txt"
        concat_txt.write_text(f"file '{seg1.name}'\nfile '{seg2.name}'\n", encoding="utf-8")
        cmd_vfr = [
            FFMPEG, "-y",
            "-f", "concat", "-safe", "0", "-i", str(concat_txt),
            "-c", "copy",
            str(vfr_path)
        ]
        subprocess.run(cmd_vfr, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        concat_txt.unlink(missing_ok=True)
        print(f"Generated VFR fixture at {vfr_path}")

    generated["vfr"] = vfr_path
    return generated

if __name__ == "__main__":
    generate_timing_fixtures()
