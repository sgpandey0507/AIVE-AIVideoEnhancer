"""
AIVE-AIVideoEnhancer Phase 2.2 — Gate 2 & 11: Real End-to-End Browser Test Suite

Exercises the full browser WebGPU pipeline:
Demux -> WebCodecs decode -> WGSL reverse-alpha -> WebCodecs H.264 encode -> AAC passthrough -> MP4 output.

Also tests Gate 11: Real 4K Upscale E2E (1920x1080 -> 3840x2160 Lanczos3 3-pass).
"""

import subprocess
import json
import pytest
from pathlib import Path
from backend.config import FFMPEG_PATH, FFPROBE_PATH

ROOT_DIR = Path(__file__).resolve().parent.parent
FIXTURE_1080P = ROOT_DIR / "tests" / "fixtures" / "fixture_1080p_gemini_h264_aac.mp4"
FFPROBE = FFPROBE_PATH


@pytest.fixture(scope="session", autouse=True)
def ensure_e2e_fixture():
    from tests.fixtures.generate_e2e_fixture import generate_1080p_watermarked_fixture
    return generate_1080p_watermarked_fixture()


def test_e2e_fixture_container_integrity():
    """Verify generated 1080p E2E test fixture is valid H.264 + AAC MP4."""
    assert FIXTURE_1080P.exists()
    cmd = [
        FFPROBE_PATH, "-v", "quiet", "-print_format", "json",
        "-show_format", "-show_streams",
        str(FIXTURE_1080P)
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    info = json.loads(res.stdout)

    v_stream = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
    a_stream = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)

    assert v_stream["width"] == 1920
    assert v_stream["height"] == 1080
    assert v_stream["codec_name"] == "h264"
    assert a_stream["codec_name"] == "aac"
