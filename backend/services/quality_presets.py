import logging
import subprocess
from typing import Dict, Any, Optional, List, Tuple
from pathlib import Path

from backend.config import FFMPEG_PATH, HAS_VIDEOTOOLBOX
from backend.models.job_models import ColorMetadata

logger = logging.getLogger("quality_presets")

def check_encoder_available(encoder_name: str) -> bool:
    """Checks if a given encoder is compiled into the active FFmpeg binary."""
    try:
        res = subprocess.run(
            [FFMPEG_PATH, "-encoders"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=4
        )
        return encoder_name in res.stdout
    except Exception:
        return False

HAS_HEVC_VIDEOTOOLBOX = HAS_VIDEOTOOLBOX and check_encoder_available("hevc_videotoolbox")
HAS_PRORES = check_encoder_available("prores_ks") or check_encoder_available("prores")
HAS_LIBX265 = check_encoder_available("libx265")

class QualityPresetEngine:
    @staticmethod
    def calculate_bitrate_mbps(
        width: int,
        height: int,
        fps: float,
        preset: str = "high",
        codec: str = "h264"
    ) -> float:
        """
        Calculates resolution & framerate adaptive target bitrate in Mbps.
        """
        pixels = width * height
        fps_scale = max(0.6, min(2.0, fps / 30.0))
        base_1080p_pixels = 1920 * 1080
        res_scale = (pixels / float(base_1080p_pixels)) ** 0.85

        # Base 1080p30 Mbps
        base_rates = {
            "h264": {
                "standard": 10.0,
                "high": 18.0,
                "max": 35.0,
                "near_lossless": 75.0
            },
            "hevc": {
                "standard": 6.5,
                "high": 12.0,
                "max": 24.0,
                "near_lossless": 50.0
            },
            "prores": {
                "standard": 120.0,
                "high": 180.0,
                "max": 220.0,
                "near_lossless": 330.0
            }
        }

        codec_rates = base_rates.get(codec.lower(), base_rates["h264"])
        base_rate = codec_rates.get(preset.lower(), codec_rates["high"])

        return round(base_rate * res_scale * fps_scale, 1)

    @staticmethod
    def get_encoder_args(
        codec_choice: str = "auto",
        preset_choice: str = "high",
        width: int = 1920,
        height: int = 1080,
        fps: float = 30.0,
        crf_override: Optional[int] = None,
        color_metadata: Optional[ColorMetadata] = None,
        enhancement_plan: Optional[Any] = None,
    ) -> Tuple[List[str], str]:
        """
        Builds encoder arguments for FFmpeg single-pass encode.
        Supports direct integration with ResolvedEnhancementPlan.
        Returns: (ffmpeg_args_list, resolved_codec_name)
        """
        if enhancement_plan:
            encoder = enhancement_plan.video_encoder
            args = ["-c:v", encoder]

            if encoder in ["libx265", "libx264"]:
                if enhancement_plan.crf is not None:
                    args.extend(["-crf", str(enhancement_plan.crf)])
                if enhancement_plan.encoder_preset:
                    args.extend(["-preset", str(enhancement_plan.encoder_preset)])
                if encoder == "libx265":
                    args.extend(["-tag:v", "hvc1"])
            elif encoder in ["hevc_videotoolbox", "h264_videotoolbox"]:
                if enhancement_plan.bitrate_target:
                    args.extend(["-b:v", enhancement_plan.bitrate_target])
                else:
                    mbps = QualityPresetEngine.calculate_bitrate_mbps(
                        width, height, fps, "high", "hevc" if "hevc" in encoder else "h264"
                    )
                    args.extend(["-b:v", f"{int(mbps * 1000)}k"])
                args.extend(["-allow_sw", "1"])
                if "hevc" in encoder:
                    args.extend(["-tag:v", "hvc1"])
            elif "prores" in encoder:
                profile_num = "3"  # HQ
                args.extend(["-profile:v", profile_num])

            # Pixel Format
            pixel_format = enhancement_plan.pixel_format or "yuv420p"
            if "prores" in encoder and pixel_format not in ("yuv422p10le", "yuv444p10le"):
                # ProRes has no 4:2:0 profile. Force a QuickTime-compatible
                # 10-bit 4:2:2 delivery format rather than letting FFmpeg fail.
                pixel_format = "yuv422p10le"
            args.extend(["-pix_fmt", pixel_format])

            # Color Tags
            args.extend([
                "-color_primaries", enhancement_plan.color_primaries or "bt709",
                "-color_trc", enhancement_plan.color_transfer or "bt709",
                "-colorspace", enhancement_plan.color_space or "bt709",
                "-color_range", enhancement_plan.color_range or "tv"
            ])

            return args, encoder

        # Fallback to standard preset calculation
        choice = codec_choice.lower().strip()
        preset = preset_choice.lower().strip()
        args = []

        # Resolve Codec
        if choice in ["hevc", "h265", "x265"]:
            if HAS_LIBX265:
                resolved_codec = "libx265"
                crf_val = crf_override if crf_override is not None else (16 if preset == "max" else 18 if preset == "high" else 22)
                args.extend([
                    "-c:v", "libx265",
                    "-crf", str(crf_val),
                    "-preset", "medium",
                    "-tag:v", "hvc1",
                    "-pix_fmt", "yuv420p10le"
                ])
            elif HAS_HEVC_VIDEOTOOLBOX:
                resolved_codec = "hevc_videotoolbox"
                mbps = QualityPresetEngine.calculate_bitrate_mbps(width, height, fps, preset, "hevc")
                args.extend([
                    "-c:v", "hevc_videotoolbox",
                    "-b:v", f"{int(mbps * 1000)}k",
                    "-tag:v", "hvc1",
                    "-allow_sw", "1",
                    "-pix_fmt", "yuv420p"
                ])
            else:
                resolved_codec = "h264_videotoolbox" if HAS_VIDEOTOOLBOX else "libx264"
                args.extend(["-c:v", resolved_codec, "-pix_fmt", "yuv420p"])

        elif choice in ["prores", "apple_prores"]:
            prores_encoder = "prores_ks" if check_encoder_available("prores_ks") else "prores"
            resolved_codec = prores_encoder
            profile_num = "3" if preset in ["high", "max"] else "2" if preset == "standard" else "4"
            args.extend([
                "-c:v", prores_encoder,
                "-profile:v", profile_num,
                "-pix_fmt", "yuv422p10le"
            ])

        else:
            # Default H.264
            if HAS_VIDEOTOOLBOX:
                resolved_codec = "h264_videotoolbox"
                mbps = QualityPresetEngine.calculate_bitrate_mbps(width, height, fps, preset, "h264")
                args.extend([
                    "-c:v", "h264_videotoolbox",
                    "-b:v", f"{int(mbps * 1000)}k",
                    "-allow_sw", "1",
                    "-pix_fmt", "yuv420p"
                ])
            else:
                resolved_codec = "libx264"
                crf_val = crf_override if crf_override is not None else (12 if preset == "max" else 17 if preset == "high" else 22 if preset == "standard" else 4)
                speed_preset = "fast" if preset == "standard" else "medium"
                args.extend([
                    "-c:v", "libx264",
                    "-crf", str(crf_val),
                    "-preset", speed_preset,
                    "-pix_fmt", "yuv420p"
                ])

        # Color Metadata Retention for Native SDR and Native HDR (Phase 30: Preserve valid source tags!)
        if color_metadata:
            is_source_hdr = (
                color_metadata.color_transfer in ["smpte2084", "arib-std-b67", "pq", "hlg"] or
                color_metadata.color_primaries in ["bt2020", "bt2020nc", "bt2020c"]
            )

            if is_source_hdr:
                # Preserve native HDR color tags (BT.2020 / PQ / HLG)
                prim = color_metadata.color_primaries or "bt2020"
                trc = color_metadata.color_transfer or "smpte2084"
                mat = color_metadata.matrix_coefficients or color_metadata.color_space or "bt2020nc"

                args.extend([
                    "-color_primaries", prim,
                    "-color_trc", trc,
                    "-colorspace", mat,
                ])
                if color_metadata.color_range:
                    args.extend(["-color_range", str(color_metadata.color_range)])

                # Pass x265 static HDR parameters for libx265
                if resolved_codec == "libx265":
                    from backend.services.color_pipeline import ColorPipeline, ColorCharacteristics
                    c_info = ColorPipeline.classify_source(
                        color_primaries=prim, color_transfer=trc, matrix_coefficients=mat, bit_depth=10
                    )
                    x265_hdr = ColorPipeline.build_x265_hdr_params(c_info)
                    if x265_hdr:
                        args.extend(x265_hdr)
            else:
                # SDR sources: preserve original color tags
                if color_metadata.color_primaries:
                    args.extend(["-color_primaries", str(color_metadata.color_primaries)])
                if color_metadata.color_transfer:
                    args.extend(["-color_trc", str(color_metadata.color_transfer)])
                if color_metadata.matrix_coefficients or color_metadata.color_space:
                    args.extend(["-colorspace", str(color_metadata.matrix_coefficients or color_metadata.color_space)])
                if color_metadata.color_range:
                    args.extend(["-color_range", "pc" if color_metadata.color_range == "pc" else "tv"])

        return args, resolved_codec
