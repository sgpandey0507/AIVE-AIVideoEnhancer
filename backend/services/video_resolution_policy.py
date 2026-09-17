import math
import logging
from typing import Dict, Any, Optional, Tuple, List

logger = logging.getLogger("video_resolution_policy")

# Standard Resolution Heights / Presets
RESOLUTION_TARGETS = {
    "original": 0,
    "720p": 720,
    "1080p": 1080,
    "1440p": 1440,
    "2k": 1440,
    "2160p": 2160,
    "4k": 2160,
    "4320p": 4320,
    "8k": 4320,
}

SCALER_FLAGS = {
    "lanczos": "lanczos+accurate_rnd+full_chroma_int+full_chroma_inp",
    "spline36": "spline+accurate_rnd+full_chroma_int+full_chroma_inp",
    "bicubic": "bicubic+accurate_rnd",
    "bilinear": "bilinear+accurate_rnd",
    "nearest": "neighbor",
}

class VideoResolutionPolicy:
    @staticmethod
    def classify_aspect_ratio(width: int, height: int) -> Tuple[str, str]:
        """
        Classifies the aspect ratio of the video.
        Returns: (ratio_string, category_name)
        """
        if width <= 0 or height <= 0:
            return ("16:9", "16:9")

        ratio = width / float(height)

        if abs(ratio - (16.0 / 9.0)) < 0.05:
            return ("16:9", "16:9 Widescreen")
        elif abs(ratio - (9.0 / 16.0)) < 0.05:
            return ("9:16", "9:16 Vertical / Shorts / TikTok")
        elif abs(ratio - 1.0) < 0.05:
            return ("1:1", "1:1 Square")
        elif abs(ratio - (4.0 / 3.0)) < 0.05:
            return ("4:3", "4:3 Classic")
        elif abs(ratio - (3.0 / 4.0)) < 0.05:
            return ("3:4", "3:4 Portrait")
        elif abs(ratio - (21.0 / 9.0)) < 0.10 or abs(ratio - 2.39) < 0.10 or abs(ratio - 2.35) < 0.10:
            return ("21:9", "21:9 Ultrawide Cinema")
        else:
            gcd_val = math.gcd(width, height)
            ratio_str = f"{width // gcd_val}:{height // gcd_val}" if gcd_val > 1 else f"{width}:{height}"
            return (ratio_str, f"Custom ({ratio_str})")

    @staticmethod
    def calculate_target_dimensions(
        source_width: int,
        source_height: int,
        target_preset: str = "original",
        custom_width: Optional[int] = None,
        custom_height: Optional[int] = None
    ) -> Tuple[int, int]:
        """
        Calculates output width and height strictly preserving the source aspect ratio
        and enforcing even pixel dimensions (w % 2 == 0, h % 2 == 0).
        """
        if source_width <= 0 or source_height <= 0:
            return (1920, 1080)

        # Custom dimensions provided directly
        if custom_width and custom_height and custom_width > 0 and custom_height > 0:
            w = (int(round(custom_width)) // 2) * 2
            h = (int(round(custom_height)) // 2) * 2
            return (max(2, w), max(2, h))

        preset_key = target_preset.lower().strip()

        # Multiplier presets (1.5x, 2x, 3x, 4x)
        if preset_key.endswith("x"):
            try:
                factor = float(preset_key[:-1])
                w = (int(round(source_width * factor)) // 2) * 2
                h = (int(round(source_height * factor)) // 2) * 2
                return (max(2, w), max(2, h))
            except ValueError:
                pass

        # Original source resolution
        if preset_key in ["original", "source", "none", "0"] or preset_key not in RESOLUTION_TARGETS:
            w = (source_width // 2) * 2
            h = (source_height // 2) * 2
            return (max(2, w), max(2, h))

        target_base = RESOLUTION_TARGETS[preset_key]
        if target_base == 0:
            return ((source_width // 2) * 2, (source_height // 2) * 2)

        aspect = source_width / float(source_height)

        if source_width >= source_height:
            # Landscape / Widescreen: target_base represents height
            target_h = target_base
            target_w = int(round(target_h * aspect))
        else:
            # Portrait / Vertical: target_base represents width
            target_w = target_base
            target_h = int(round(target_w / aspect))

        # Enforce even dimensions
        final_w = (target_w // 2) * 2
        final_h = (target_h // 2) * 2

        return (max(2, final_w), max(2, final_h))

    @staticmethod
    def get_available_upscale_options(source_width: int, source_height: int) -> List[Dict[str, Any]]:
        """
        Returns all valid upscale and standard resolution targets for the source video.
        """
        options = []
        is_portrait = source_height > source_width
        current_base = source_width if is_portrait else source_height

        # 1. Source Option
        options.append({
            "id": "original",
            "label": f"Original ({source_width}×{source_height})",
            "width": (source_width // 2) * 2,
            "height": (source_height // 2) * 2,
            "is_upscale": False,
            "is_downscale": False
        })

        # 2. Standard targets
        targets = [("720p", 720), ("1080p", 1080), ("1440p", 1440), ("4k", 2160)]
        for tid, base in targets:
            tw, th = VideoResolutionPolicy.calculate_target_dimensions(source_width, source_height, tid)
            if tw == source_width and th == source_height:
                continue
            is_up = (tw * th) > (source_width * source_height)
            options.append({
                "id": tid,
                "label": f"{tid.upper()} ({tw}×{th})" + (" ⚡ Upscale" if is_up else " Downscale"),
                "width": tw,
                "height": th,
                "is_upscale": is_up,
                "is_downscale": not is_up
            })

        # 3. Factor targets
        for factor in [1.5, 2.0]:
            tw, th = VideoResolutionPolicy.calculate_target_dimensions(source_width, source_height, f"{factor}x")
            options.append({
                "id": f"{factor}x",
                "label": f"{factor}× Crisp Upscale ({tw}×{th})",
                "width": tw,
                "height": th,
                "is_upscale": True,
                "is_downscale": False
            })

        return options

    @staticmethod
    def build_video_filter_chain(
        source_width: int,
        source_height: int,
        target_width: int,
        target_height: int,
        scaler: str = "lanczos",
        sharpen: bool = False,
        sharpen_strength: float = 0.25
    ) -> Optional[str]:
        """
        Generates FFmpeg -vf filter chain containing direct scaling and optional unsharp mask.
        """
        filters = []
        needs_scale = (source_width != target_width) or (source_height != target_height)

        if needs_scale:
            flags = SCALER_FLAGS.get(scaler.lower(), SCALER_FLAGS["lanczos"])
            filters.append(f"scale={target_width}:{target_height}:flags={flags}")

        if sharpen and sharpen_strength > 0.01:
            la = max(0.05, min(1.0, float(sharpen_strength)))
            filters.append(f"unsharp=lx=3:ly=3:la={la:.2f}:cx=3:cy=3:ca=0.0")

        return ",".join(filters) if filters else None

