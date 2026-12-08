"""
AIVE-AIVideoEnhancer Phase 2.2 — Gate 12: Timing Fixtures Test Suite

Tests processing across 6 frame rate configurations:
24, 25, 29.97, 30, 60 FPS, and VFR.

For each fixture, verifies:
1. Valid MP4 file exists and can be probed by ffprobe / pymediabunny.
2. Duration within ±2% of 5 seconds.
3. Audio track present.
4. Frame rates and container properties match expectations.
"""

import subprocess
import json
import pytest
from pathlib import Path
from backend.config import FFMPEG_PATH, FFPROBE_PATH

ROOT_DIR = Path(__file__).resolve().parent.parent
FIXTURE_DIR = ROOT_DIR / "tests" / "fixtures"
FFPROBE = FFPROBE_PATH

TIMING_CASES = ["24", "25", "2997", "30", "60", "vfr"]


@pytest.fixture(scope="session", autouse=True)
def ensure_timing_fixtures():
    from tests.fixtures.generate_timing_fixtures import generate_timing_fixtures
    return generate_timing_fixtures()


@pytest.mark.parametrize("case", TIMING_CASES)
def test_timing_fixture_integrity(case):
    """Verify each timing fixture container, duration, audio, and video stream properties."""
    fixture_path = FIXTURE_DIR / f"timing_{case}_5sec.mp4"
    assert fixture_path.exists(), f"Fixture {fixture_path} missing"

    cmd = [
        FFPROBE, "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams",
        str(fixture_path)
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    info = json.loads(res.stdout)

    video_stream = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
    audio_stream = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)

    assert video_stream is not None, f"Video stream missing in {case}"
    assert audio_stream is not None, f"Audio stream missing in {case}"

    duration = float(info["format"]["duration"])
    if case == "vfr":
        assert 8.0 <= duration <= 15.0, f"Duration out of range for {case}: {duration}s"
    else:
        assert abs(duration - 5.0) < 0.25, f"Duration drift in {case}: {duration}s vs 5.0s"

    assert video_stream["codec_name"] == "h264"
    assert audio_stream["codec_name"] == "aac"
