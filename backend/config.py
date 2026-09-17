import os
import shutil
import subprocess
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv

# Base paths
BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(dotenv_path=BASE_DIR / ".env")

# Server Config
HOST: str = os.getenv("HOST", "0.0.0.0")
PORT: int = int(os.getenv("PORT", "8765"))

# Directories
TEMP_DIR: Path = Path(os.getenv("TEMP_DIR", BASE_DIR / "temp")).resolve()
OUTPUT_DIR: Path = Path(os.getenv("OUTPUT_DIR", BASE_DIR / "output")).resolve()
TEMP_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# AI Settings
GEMINI_API_KEY: Optional[str] = os.getenv("GEMINI_API_KEY")
AI_PROVIDER: str = os.getenv("AI_PROVIDER", "gemini")
MAX_PARALLEL_AI_REQUESTS: int = int(os.getenv("MAX_PARALLEL_AI_REQUESTS", "2"))
GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-image")

# Detect FFmpeg & FFprobe
def _find_binary(name: str) -> str:
    # Check standard paths first
    common_paths = [
        Path("/opt/homebrew/bin") / name,
        Path("/usr/local/bin") / name,
        Path("/usr/bin") / name,
    ]
    for p in common_paths:
        if p.exists() and os.access(p, os.X_OK):
            return str(p)
    found = shutil.which(name)
    if found:
        return found
    return name

FFMPEG_PATH: str = _find_binary("ffmpeg")
FFPROBE_PATH: str = _find_binary("ffprobe")

def check_videotoolbox_support() -> bool:
    """Checks if Apple Silicon VideoToolbox hardware encoder is available."""
    try:
        res = subprocess.run(
            [FFMPEG_PATH, "-encoders"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=5,
        )
        return "h264_videotoolbox" in res.stdout
    except Exception:
        return False

HAS_VIDEOTOOLBOX: bool = check_videotoolbox_support()
DEFAULT_VIDEO_CODEC: str = "h264_videotoolbox" if HAS_VIDEOTOOLBOX else "libx264"

