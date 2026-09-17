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

    @classmethod
    def is_filter_high_bit_safe(cls, filter_name: str) -> bool:
        """
        Checks if a filter is verified safe for high bit depth (>=10-bit) processing.
        Filters that internally quantize or downsample to 8-bit are marked UNSAFE.
        """
        f = filter_name.lower().strip()
        # High-bit safe filters:
        # scale, format, colorspace, cas, deband, unsharp, deblock, tonemap
        # hqdn3d is unsafe for high-bit as it downsamples internal precision to 8-bit
        unsafe_filters = {"hqdn3d", "gradfun", "pp"}
        if f in unsafe_filters:
            return False
        return cls.has_filter(f)

    @classmethod
    def is_filter_hdr_safe(cls, filter_name: str) -> bool:
        """
        Checks if a filter is verified safe for native HDR10 / HLG processing.
        HDR filters must preserve PQ/HLG transfer and BT.2020 wide gamut without clipping.
        """
        f = filter_name.lower().strip()
        # HDR safe filters: format, scale (with 10/16-bit params), colorspace, cas, deband
        safe_hdr_filters = {"scale", "format", "colorspace", "cas", "deband", "zscale"}
        return f in safe_hdr_filters and cls.has_filter(f)

    @classmethod
    def get_capability_report(cls) -> Dict[str, Any]:
        filters = cls.get_supported_filters()
        encoders = cls.get_supported_encoders()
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
                "scale": cls.is_filter_high_bit_safe("scale"),
                "cas": cls.is_filter_high_bit_safe("cas"),
                "deband": cls.is_filter_high_bit_safe("deband"),
                "unsharp": cls.is_filter_high_bit_safe("unsharp"),
                "hqdn3d": cls.is_filter_high_bit_safe("hqdn3d"),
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
