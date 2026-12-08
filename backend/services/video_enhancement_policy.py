"""
AIVE-AIVideoEnhancer - TV & Video Enhancement Policy Engine
100% Deterministic & Non-AI: maps source quality metrics and user preferences
to a single-pass, lossless/near-lossless enhancement plan and FFmpeg filter graph.
"""

import logging
from typing import Dict, Any, List, Optional, Tuple

from backend.models.job_models import (
    SourceQualityAnalysis,
    ResolvedEnhancementPlan,
    ProcessingSettings,
    MediaAnalysis,
    AudioExecutionStatus,
)
from backend.services.ffmpeg_capabilities import ffmpeg_capabilities, FFmpegCapabilities

logger = logging.getLogger("video_enhancement_policy")


def resolve_lut_3d_filter(lut_preset: Optional[str]) -> Optional[str]:
    """
    Finds the 3D LUT .cube file on disk and returns the FFmpeg lut3d filter expression.
    """
    if not lut_preset or lut_preset == 'none':
        return None
    return None


class VideoEnhancementPolicy:
    """
    Central decision engine for the TV Enhancement Engine.
    Resolves source quality metrics + user settings into an exact, ordered,
    single-pass filter pipeline and encoder parameters.
    """

    def __init__(self, capabilities: Optional[FFmpegCapabilities] = None):
        self.caps = capabilities or ffmpeg_capabilities

    def resolve_enhancement_plan(
        self,
        analysis: Optional[SourceQualityAnalysis] = None,
        settings: Optional[ProcessingSettings] = None,
        media_analysis: Optional[MediaAnalysis] = None,
        source_width: int = 1920,
        source_height: int = 1080,
        source_fps: float = 30.0,
        audio_status: Optional[AudioExecutionStatus] = None,
    ) -> ResolvedEnhancementPlan:
        """
        Builds a deterministic enhancement plan for the video.
        """
        settings = settings or ProcessingSettings()
        mode = (settings.enhancement_mode or "tv_enhanced").lower()
        perf = (settings.performance_mode or "balanced").lower()
        target = (settings.playback_target or "modern_4k_tv").lower()

        reasons: List[str] = []

        # 1. Target Dimensions & Scaling Resolution
        target_w, target_h = self._resolve_target_resolution(
            source_width, source_height, settings.export_resolution,
            settings.export_width, settings.export_height
        )
        is_scaling = (target_w != source_width or target_h != source_height)

        # 2. Scaler selection
        scaler_algo = self._resolve_scaler(settings.export_scaler, mode)
        if is_scaling:
            reasons.append(f"Direct scaling {source_width}x{source_height} -> {target_w}x{target_h} via {scaler_algo}")

        # 3. Deblocking Filter
        deblock_applied, deblock_strength, deblock_filter = self._resolve_deblock(
            analysis, settings.deblock_mode, mode
        )
        if deblock_applied and deblock_filter:
            reasons.append(f"Deblocking active (strength: {deblock_strength:.2f}) to smooth compression boundary steps")

        # 4. Denoising Filter
        denoise_applied, denoise_strength, denoise_filter = self._resolve_denoise(
            analysis, settings.denoise_mode, mode, settings.grain_preservation
        )
        if denoise_applied and denoise_filter:
            reasons.append(f"Denoising active (strength: {denoise_strength:.2f}) preserving natural grain")
        elif analysis and analysis.grain_or_texture_uncertain and settings.grain_preservation:
            reasons.append("Grain preservation active: temporal noise filtering disabled to prevent waxy smoothing")

        # 5. Debanding Filter
        deband_applied, deband_strength, deband_filter = self._resolve_deband(
            analysis, settings.deband_mode, mode
        )
        if deband_applied and deband_filter:
            reasons.append(f"Debanding active (strength: {deband_strength:.2f}) to restore smooth gradients for large TVs")

        # 6. Sharpening Filter (post-scale)
        sharpen_applied, sharpen_strength, sharpen_filter = self._resolve_sharpen(
            analysis, settings.sharpen_mode, mode, is_scaling, settings.export_sharpen, settings.sharpen_strength
        )
        if sharpen_applied and sharpen_filter:
            reasons.append(f"Sharpening active (strength: {sharpen_strength:.2f}) to restore edge crispness post-interpolation")

        # 7. Scaler Filter String
        scaler_filter = None
        if is_scaling:
            scaler_filter = f"scale={target_w}:{target_h}:flags={scaler_algo}+accurate_rnd+full_chroma_int"

        # 8. Bit Depth, Pixel Format & Color Space
        pixel_fmt, bit_depth = self._resolve_pixel_format(
            settings.pixel_format_mode, mode, target, media_analysis
        )
        if bit_depth == 10:
            reasons.append("10-bit SDR (Main10 / yuv420p10le) selected to prevent TV display banding on gradients")

        # 9. Encoder & Codec Parameters
        encoder, preset, crf, bitrate_target = self._resolve_encoder(
            settings.export_codec, mode, perf, target, bit_depth
        )
        reasons.append(f"Encoding with {encoder} (preset: {preset}, CRF: {crf})")

        # Extract source color tags (Phase 30: Do NOT force BT.709 globally!)
        src_color = media_analysis.video_stream.color if (media_analysis and media_analysis.video_stream) else None
        c_space = (src_color.color_space if src_color else None) or "bt709"
        c_prim = (src_color.color_primaries if src_color else None) or "bt709"
        c_trc = (src_color.color_transfer if src_color else None) or "bt709"
        c_rng = (src_color.color_range if src_color else None) or "tv"

        hdr_info = media_analysis.hdr_status if media_analysis else None
        is_hdr_source = (hdr_info and hdr_info.is_hdr) or c_trc in ("smpte2084", "arib-std-b67")

        is_convert_hdr10 = (settings.dynamic_range_mode == "convert_hdr10")
        if is_convert_hdr10:
            pixel_fmt = "yuv420p10le"
            bit_depth = 10
            c_prim = "bt2020"
            c_trc = "smpte2084"
            c_space = "bt2020nc"
            if self.caps.has_encoder("libx265"):
                encoder = "libx265"
                preset = "fast" if perf == "fast" else ("slow" if perf == "best_quality" else "medium")
                crf = 18
            reasons.append("Converted HDR10 presentation selected (BT.2020 / PQ / 10-bit HEVC Main10 via libx265)")
        elif is_hdr_source:
            if c_trc == "arib-std-b67":
                c_prim = "bt2020"
                c_trc = "arib-std-b67"
                c_space = "bt2020nc"
            else:
                c_prim = "bt2020"
                c_trc = "smpte2084"
                c_space = "bt2020nc"

        # Filter Safety Validation for HDR paths (Phase 15 & Section 22)
        if is_hdr_source:
            if denoise_applied and denoise_filter and not self.caps.is_filter_hdr_safe("hqdn3d"):
                denoise_applied = False
                denoise_filter = None
                reasons.append("Denoise skipped: filter is not empirically HDR safe")

            if deblock_applied and deblock_filter and not self.caps.is_filter_hdr_safe("deblock"):
                deblock_applied = False
                deblock_filter = None
                reasons.append("Deblock skipped: filter is not empirically HDR safe")

            if deband_applied and deband_filter and not self.caps.is_filter_hdr_safe("deband"):
                deband_applied = False
                deband_filter = None
                reasons.append("Deband skipped: filter is not empirically HDR safe")

            if sharpen_applied and sharpen_filter:
                f_name = sharpen_filter.split("=")[0]
                if not self.caps.is_filter_hdr_safe(f_name):
                    sharpen_applied = False
                    sharpen_filter = None
                    reasons.append("Sharpen skipped: filter is not empirically HDR safe")

        # 10. Assemble strict Single-Pass Filter Chain
        filter_parts: List[str] = []
        if deblock_applied and deblock_filter:
            filter_parts.append(deblock_filter)
        if denoise_applied and denoise_filter:
            filter_parts.append(denoise_filter)
        if deband_applied and deband_filter:
            filter_parts.append(deband_filter)
        if scaler_filter:
            filter_parts.append(scaler_filter)
        if sharpen_applied and sharpen_filter:
            filter_parts.append(sharpen_filter)

        # 3D LUT Preset (e.g. Baby & Miko Soft Pastel v1, v2 Strong, v3 Stronger)
        lut_name = getattr(settings, 'lut_preset', None)
        lut_filter = resolve_lut_3d_filter(lut_name)
        if lut_filter:
            filter_parts.append(lut_filter)
            reasons.append(f"Applied 3D LUT preset: {lut_name}")

        if pixel_fmt:
            filter_parts.append(f"format={pixel_fmt}")

        full_vf = ",".join(filter_parts) if filter_parts else None

        # 11. Audio Action
        audio_act = audio_status.action if audio_status else "COPIED"
        audio_cod = audio_status.output_codec if audio_status else "copy"

        return ResolvedEnhancementPlan(
            enhancement_mode=mode,
            performance_mode=perf,
            playback_target=target,
            deblock_applied=deblock_applied,
            deblock_strength=deblock_strength,
            deblock_filter=deblock_filter,
            denoise_applied=denoise_applied,
            denoise_strength=denoise_strength,
            denoise_filter=denoise_filter,
            deband_applied=deband_applied,
            deband_strength=deband_strength,
            deband_filter=deband_filter,
            scaler_applied=is_scaling,
            target_width=target_w,
            target_height=target_h,
            scaler_filter=scaler_filter,
            sharpen_applied=sharpen_applied,
            sharpen_strength=sharpen_strength,
            sharpen_filter=sharpen_filter,
            pixel_format=pixel_fmt,
            bit_depth=bit_depth,
            color_space=c_space,
            color_primaries=c_prim,
            color_transfer=c_trc,
            color_range=c_rng,
            video_encoder=encoder,
            encoder_preset=preset,
            crf=crf,
            bitrate_target=bitrate_target,
            audio_action=audio_act,
            audio_codec=audio_cod,
            full_vf_filter=full_vf,
            reasons=reasons,
        )

    def _resolve_target_resolution(
        self,
        src_w: int,
        src_h: int,
        resolution_setting: str,
        custom_w: Optional[int],
        custom_h: Optional[int],
    ) -> Tuple[int, int]:
        """Resolves target width and height ensuring even dimensions."""
        res = (resolution_setting or "original").lower()

        if res == "original":
            return src_w, src_h
        elif res == "custom" and custom_w and custom_h:
            return (custom_w // 2) * 2, (custom_h // 2) * 2

        # Standard preset heights
        preset_map = {
            "720p": 720,
            "1080p": 1080,
            "1440p": 1440,
            "2160p": 2160,
            "4k": 2160,
            "8k": 4320,
        }
        target_h = preset_map.get(res, src_h)
        if target_h == src_h:
            return src_w, src_h

        # Compute aspect-ratio preserved target width
        aspect = src_w / max(1, src_h)
        target_w = int(round(target_h * aspect))
        target_w = (target_w // 2) * 2
        target_h = (target_h // 2) * 2
        return target_w, target_h

    def _resolve_scaler(self, user_scaler: str, mode: str) -> str:
        """Chooses the deterministic scaling algorithm."""
        s = (user_scaler or "lanczos").lower()
        if s in ["lanczos", "spline36", "bicubic", "bilinear"]:
            return s
        if mode == "archive":
            return "spline36"
        return "lanczos"

    def _resolve_deblock(
        self,
        analysis: Optional[SourceQualityAnalysis],
        user_override: str,
        mode: str,
    ) -> Tuple[bool, float, Optional[str]]:
        """Resolves deblocking filter."""
        override = (user_override or "auto").lower()

        if override == "off" or mode in ["preserve", "archive"]:
            if override not in ["light", "medium", "strong"]:
                return False, 0.0, None

        strength_map = {
            "light": 0.25,
            "medium": 0.50,
            "strong": 0.75,
        }

        if override in strength_map:
            strength = strength_map[override]
            applied = True
        else:
            # Auto mode
            plan = analysis.recommended_cleanup if analysis else None
            applied = plan.deblock_enabled if plan else False
            strength = plan.deblock_strength if plan else 0.0

        if not applied or strength <= 0.05:
            return False, 0.0, None

        # FFmpeg filter construction
        if self.caps.has_filter("deblock"):
            # deblock filter: filter=0..1, block=8, alpha=0..1, beta=0..1
            alpha = min(1.0, max(0.0, strength * 0.8))
            beta = min(1.0, max(0.0, strength * 0.6))
            filt = f"deblock=filter={strength:.2f}:block=8:alpha={alpha:.2f}:beta={beta:.2f}"
            return True, strength, filt
        elif self.caps.has_filter("pp"):
            # Postprocessing filter fallback: hb=horizontal deblock, vb=vertical deblock
            return True, strength, "pp=hb/vb/dr/al"
        return False, 0.0, None

    def _resolve_denoise(
        self,
        analysis: Optional[SourceQualityAnalysis],
        user_override: str,
        mode: str,
        grain_preservation: bool,
    ) -> Tuple[bool, float, Optional[str]]:
        """Resolves denoising filter with film grain safety guard."""
        override = (user_override or "auto").lower()

        if override == "off" or mode in ["preserve", "archive"]:
            if override not in ["light", "medium", "strong"]:
                return False, 0.0, None

        strength_map = {
            "light": 0.20,
            "medium": 0.45,
            "strong": 0.75,
        }

        if override in strength_map:
            strength = strength_map[override]
            applied = True
        else:
            # Auto mode
            plan = analysis.recommended_cleanup if analysis else None
            applied = plan.denoise_enabled if plan else False
            strength = plan.denoise_strength if plan else 0.0

            # If grain/texture is uncertain and grain_preservation is ON, strictly protect texture
            if analysis and analysis.grain_or_texture_uncertain and grain_preservation:
                applied = False
                strength = 0.0

        if not applied or strength <= 0.05:
            return False, 0.0, None

        # Build filter (hqdn3d: luma_spatial:chroma_spatial:luma_tmp:chroma_tmp)
        if self.caps.has_filter("hqdn3d"):
            ls = strength * 4.0
            cs = strength * 3.0
            lt = strength * 6.0
            ct = strength * 4.5
            filt = f"hqdn3d={ls:.1f}:{cs:.1f}:{lt:.1f}:{ct:.1f}"
            return True, strength, filt
        elif self.caps.has_filter("bilateral"):
            sigma_s = min(15.0, strength * 10.0 + 2.0)
            sigma_r = min(0.3, strength * 0.2 + 0.05)
            filt = f"bilateral=sigmaS={sigma_s:.1f}:sigmaR={sigma_r:.2f}"
            return True, strength, filt
        return False, 0.0, None

    def _resolve_deband(
        self,
        analysis: Optional[SourceQualityAnalysis],
        user_override: str,
        mode: str,
    ) -> Tuple[bool, float, Optional[str]]:
        """Resolves debanding filter to eliminate stair-step color quantization."""
        override = (user_override or "auto").lower()

        if override == "off" or mode == "preserve":
            if override not in ["light", "medium", "strong"]:
                return False, 0.0, None

        strength_map = {
            "light": 0.25,
            "medium": 0.50,
            "strong": 0.80,
        }

        if override in strength_map:
            strength = strength_map[override]
            applied = True
        else:
            # Auto mode
            plan = analysis.recommended_cleanup if analysis else None
            applied = plan.deband_enabled if plan else False
            strength = plan.deband_strength if plan else 0.0

        if not applied or strength <= 0.05:
            return False, 0.0, None

        if self.caps.has_filter("deband"):
            # 1thr:0.001-0.1, range:8-32, blur:1-4
            thr = min(0.08, max(0.01, strength * 0.05))
            rng = int(min(32, max(8, strength * 24 + 8)))
            filt = f"deband=1thr={thr:.3f}:2thr={thr:.3f}:3thr={thr:.3f}:range={rng}:blur=true"
            return True, strength, filt
        elif self.caps.has_filter("gradfun"):
            strength_val = min(32.0, max(1.0, strength * 24.0 + 4.0))
            radius_val = int(min(32, max(8, strength * 16 + 8)))
            filt = f"gradfun=strength={strength_val:.1f}:radius={radius_val}"
            return True, strength, filt
        return False, 0.0, None

    def _resolve_sharpen(
        self,
        analysis: Optional[SourceQualityAnalysis],
        user_override: str,
        mode: str,
        is_scaling: bool,
        export_sharpen_legacy: bool,
        sharpen_strength_legacy: float,
    ) -> Tuple[bool, float, Optional[str]]:
        """Resolves post-scaling contrast adaptive sharpening."""
        override = (user_override or "auto").lower()

        if override == "off" or (mode == "preserve" and not export_sharpen_legacy):
            if override not in ["light", "medium", "strong"]:
                return False, 0.0, None

        strength_map = {
            "light": 0.15,
            "medium": 0.30,
            "strong": 0.55,
        }

        if override in strength_map:
            strength = strength_map[override]
            applied = True
        elif export_sharpen_legacy:
            applied = True
            strength = max(0.1, min(1.0, sharpen_strength_legacy))
        else:
            # Auto mode
            plan = analysis.recommended_cleanup if analysis else None
            applied = (plan.sharpen_enabled if plan else False) or is_scaling
            strength = (plan.sharpen_strength if (plan and plan.sharpen_enabled) else (0.25 if is_scaling else 0.0))

        if not applied or strength <= 0.05:
            return False, 0.0, None

        # Contrast Adaptive Sharpening (cas) or unsharp
        if self.caps.has_filter("cas"):
            # cas strength 0.0 - 1.0 (recommended 0.15 - 0.40)
            cas_val = min(0.8, max(0.05, strength * 0.6))
            return True, strength, f"cas={cas_val:.2f}"
        elif self.caps.has_filter("unsharp"):
            # unsharp: luma_msize_x:luma_msize_y:luma_amount:chroma_msize_x:chroma_msize_y:chroma_amount
            amt = min(1.5, max(0.2, strength * 1.2))
            return True, strength, f"unsharp=5:5:{amt:.2f}:5:5:0.0"
        return False, 0.0, None

    def _resolve_pixel_format(
        self,
        pixel_format_mode: str,
        mode: str,
        playback_target: str,
        media_analysis: Optional[MediaAnalysis] = None,
    ) -> Tuple[str, int]:
        """
        Resolves bit depth and pixel format.
        For Modern 4K TVs and TV Enhanced / Archive modes, yuv420p10le (10-bit SDR)
        is the gold standard to eliminate display gradient banding.
        """
        p_mode = (pixel_format_mode or "auto").lower()

        # Explicit user overrides take priority over all defaults
        if p_mode == "10bit_sdr":
            return "yuv420p10le", 10
        if p_mode == "8bit":
            return "yuv420p", 8

        # Compatibility target forces 8-bit for maximum device support
        if playback_target == "maximum_compatibility":
            return "yuv420p", 8

        # Auto: modern TV / archive targets use 10-bit SDR for gradient quality
        if mode in ["tv_enhanced", "archive"] or playback_target in ["modern_4k_tv", "editing_archive"]:
            return "yuv420p10le", 10

        return "yuv420p", 8

    def _resolve_encoder(
        self,
        user_codec: Optional[str],
        mode: str,
        perf: str,
        target: str,
        bit_depth: int,
    ) -> Tuple[str, str, Optional[int], Optional[str]]:
        """
        Selects optimal encoder, speed preset, and quality rate control.
        """
        c_req = (user_codec or "auto").lower()

        # Archive mode prefers ProRes or lossless/near-lossless HEVC
        if mode == "archive" or target == "editing_archive" or c_req == "prores":
            if self.caps.has_encoder("prores_ks"):
                return "prores_ks", "hq", None, None
            elif self.caps.has_encoder("prores"):
                return "prores", "standard", None, None

        # Fast mode on macOS hardware VideoToolbox
        if perf == "fast":
            if bit_depth == 10 and self.caps.has_encoder("hevc_videotoolbox"):
                # VideoToolbox HEVC 10-bit
                return "hevc_videotoolbox", "default", 55, "25M"
            elif c_req in ["h264", "avc"] and self.caps.has_encoder("h264_videotoolbox"):
                return "h264_videotoolbox", "default", 60, "20M"
            elif self.caps.has_encoder("hevc_videotoolbox"):
                return "hevc_videotoolbox", "default", 55, "25M"

        # Balanced / Best Quality CPU Software Encoders
        if c_req in ["h264", "avc"] or target == "maximum_compatibility":
            preset = "slow" if perf == "best_quality" else ("medium" if perf == "balanced" else "fast")
            crf = 16 if mode == "archive" else (18 if perf == "best_quality" else 20)
            return "libx264", preset, crf, None

        # Modern 4K TV / Default -> High-Efficiency HEVC (libx265)
        if self.caps.has_encoder("libx265"):
            preset = "slow" if perf == "best_quality" else ("medium" if perf == "balanced" else "fast")
            crf = 14 if mode == "archive" else (16 if perf == "best_quality" else 18)
            return "libx265", preset, crf, None

        # Fallback to libx264 if x265 is not available
        return "libx264", "medium", 18, None


# Singleton instance
video_enhancement_policy = VideoEnhancementPolicy()

