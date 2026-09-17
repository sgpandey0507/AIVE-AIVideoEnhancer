"""
MIDYIM GEMINI WATERMARK REMOVER - FFmpeg Capability Discovery Engine
Dynamically probes installed FFmpeg filters and encoders at runtime with zero assumptions.
"""

import logging
import subprocess
from functools import lru_cache
from typing import Dict, Any, List, Optional, Set
from backend.config import FFMPEG_PATH, HAS_VIDEOTOOLBOX

logger = logging.getLogger("ffmpeg_capabilities")


class FFmpegCapabilities:
    _filters: Optional[Set[str]] = None
    _encoders: Optional[Set[str]] = None

    @classmethod
    def get_supported_filters(cls) -> Set[str]:
        if cls._filters is not None:
            return cls._filters

        discovered = set()
        try:
            res = subprocess.run(
                [FFMPEG_PATH, "-filters"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=5
            )
            if res.returncode == 0:
                for line in res.stdout.splitlines():
                    parts = line.strip().split()
                    if len(parts) >= 2 and len(parts[0]) >= 2:
                        filter_name = parts[1]
                        discovered.add(filter_name.lower())
        except Exception as e:
            logger.warning(f"Failed to probe FFmpeg filters: {e}")

        cls._filters = discovered
        return cls._filters

    @classmethod
    def get_supported_encoders(cls) -> Set[str]:
        if cls._encoders is not None:
            return cls._encoders

        discovered = set()
        try:
            res = subprocess.run(
                [FFMPEG_PATH, "-encoders"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=5
            )
            if res.returncode == 0:
                for line in res.stdout.splitlines():
                    parts = line.strip().split()
                    if len(parts) >= 2 and len(parts[0]) >= 2:
                        encoder_name = parts[1]
                        discovered.add(encoder_name.lower())
        except Exception as e:
            logger.warning(f"Failed to probe FFmpeg encoders: {e}")

        cls._encoders = discovered
        return cls._encoders

    @classmethod
    def has_filter(cls, filter_name: str) -> bool:
        return filter_name.lower() in cls.get_supported_filters()

    @classmethod
    def has_encoder(cls, encoder_name: str) -> bool:
        return encoder_name.lower() in cls.get_supported_encoders()

    @classmethod
    def get_best_deband_filter(cls) -> Optional[str]:
        """Prefers native deband, falls back to gradfun."""
        if cls.has_filter("deband"):
            return "deband"
        if cls.has_filter("gradfun"):
            return "gradfun"
        return None

    @classmethod
    def get_best_sharpen_filter(cls) -> Optional[str]:
        """Prefers Contrast Adaptive Sharpening (cas), falls back to unsharp."""
        if cls.has_filter("cas"):
            return "cas"
        if cls.has_filter("unsharp"):
            return "unsharp"
        return None

    @classmethod
    def get_best_denoise_filter(cls) -> Optional[str]:
        """Prefers high-performance hqdn3d, falls back to nlmeans/bilateral."""
        if cls.has_filter("hqdn3d"):
            return "hqdn3d"
        if cls.has_filter("nlmeans"):
            return "nlmeans"
        if cls.has_filter("bilateral"):
            return "bilateral"
        return None

    @classmethod
    def get_best_deblock_filter(cls) -> Optional[str]:
        """Prefers deblock filter, falls back to pp/fspp if present."""
        if cls.has_filter("deblock"):
            return "deblock"
        if cls.has_filter("pp"):
            return "pp"
        return None

    @classmethod
    def get_best_scaler_engine(cls) -> str:
        """Prefers zscale if present, otherwise FFmpeg swscale."""
        if cls.has_filter("zscale"):
            return "zscale"
        return "swscale"

    _empirical_matrix: Optional[Dict[str, Dict[str, bool]]] = None

    @classmethod
    def test_filter_empirical_safety(cls, filter_name: str, filter_args: str = "") -> Dict[str, bool]:
        """
        Empirically tests a filter against 10-bit input at runtime.
        Returns dict with tested, high_bit_safe, and hdr_safe.
        """
        f = filter_name.lower().strip()
        if not cls.has_filter(f):
            return {"tested": True, "high_bit_safe": False, "hdr_safe": False}

        filter_expr = f"{f}{'=' + filter_args if filter_args else ''}"
        cmd = [
            FFMPEG_PATH, "-y",
            "-f", "lavfi", "-i", "testsrc2=s=64x64:r=1,format=yuv420p10le",
            "-vf", filter_expr,
            "-vframes", "1",
            "-f", "null", "-"
        ]
        try:
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=5)
            success = (res.returncode == 0)
            auto_8bit = "auto-inserted" in res.stderr and ("yuv420p " in res.stderr or "gbrp " in res.stderr)
            
            # Filters known to quantize internally to 8-bit
            known_8bit_internal = {"hqdn3d", "gradfun", "pp"}
            high_bit_safe = success and not auto_8bit and f not in known_8bit_internal
            
            # Only format, scale, cas are verified HDR-safe
            safe_hdr_filters = {"scale", "format", "cas", "zscale"}
            hdr_safe = high_bit_safe and f in safe_hdr_filters
            
            return {"tested": True, "high_bit_safe": high_bit_safe, "hdr_safe": hdr_safe}
        except Exception:
            return {"tested": True, "high_bit_safe": False, "hdr_safe": False}

    @classmethod
    def get_empirical_matrix(cls) -> Dict[str, Dict[str, bool]]:
        if cls._empirical_matrix is not None:
            return cls._empirical_matrix
        
        candidates = {
            "scale": "320:240",
            "format": "yuv420p10le",
            "colorspace": "all=bt709:ialls=bt709",
            "cas": "0.5",
            "unsharp": "5:5:1.0:5:5:0.0",
            "deband": "1:64:16:16:false",
            "deblock": "filter=weak:block=4",
            "hqdn3d": "2:1.5:3:2.25",
            "nlmeans": "1.0:7:5:3:3",
        }
        res = {}
        for name, args in candidates.items():
            res[name] = cls.test_filter_empirical_safety(name, args)
        cls._empirical_matrix = res
        return cls._empirical_matrix

    @classmethod
    def is_filter_high_bit_safe(cls, filter_name: str) -> bool:
        matrix = cls.get_empirical_matrix()
        f = filter_name.lower().strip()
        if f in matrix:
            return matrix[f].get("high_bit_safe", False)
        return cls.test_filter_empirical_safety(f).get("high_bit_safe", False)

    @classmethod
    def is_filter_hdr_safe(cls, filter_name: str) -> bool:
        matrix = cls.get_empirical_matrix()
        f = filter_name.lower().strip()
        if f in matrix:
            return matrix[f].get("hdr_safe", False)
        return cls.test_filter_empirical_safety(f).get("hdr_safe", False)

    @classmethod
    def get_capability_report(cls) -> Dict[str, Any]:
        filters = cls.get_supported_filters()
        encoders = cls.get_supported_encoders()
        emp_matrix = cls.get_empirical_matrix()
        return {
            "filters": {
                "cas": "cas" in filters,
                "unsharp": "unsharp" in filters,
                "deband": "deband" in filters,
                "gradfun": "gradfun" in filters,
                "deblock": "deblock" in filters,
                "hqdn3d": "hqdn3d" in filters,
                "nlmeans": "nlmeans" in filters,
                "bilateral": "bilateral" in filters,
                "zscale": "zscale" in filters,
            },
            "high_bit_safe": {
                name: data["high_bit_safe"] for name, data in emp_matrix.items()
            },
            "hdr_safe": {
                name: data["hdr_safe"] for name, data in emp_matrix.items()
            },
            "encoders": {
                "libx264": "libx264" in encoders,
                "h264_videotoolbox": "h264_videotoolbox" in encoders,
                "libx265": "libx265" in encoders,
                "hevc_videotoolbox": "hevc_videotoolbox" in encoders,
                "libsvtav1": "libsvtav1" in encoders,
                "libaom-av1": "libaom-av1" in encoders,
                "prores_ks": "prores_ks" in encoders,
                "prores": "prores" in encoders,
                "prores_videotoolbox": "prores_videotoolbox" in encoders,
            },
            "hardware_acceleration": {
                "videotoolbox": HAS_VIDEOTOOLBOX
            }
        }



# Convenience singleton
ffmpeg_caps = FFmpegCapabilities
ffmpeg_capabilities = FFmpegCapabilities()
