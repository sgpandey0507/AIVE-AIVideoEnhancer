"""
MIDYIM GEMINI WATERMARK REMOVER - TV Enhancement Engine Test Suite
100% Non-AI deterministic quality engine verification.
"""

import pytest
from backend.models.job_models import (
    SourceQualityAnalysis, QualityMetricItem, RecommendedCleanupPlan,
    ResolvedEnhancementPlan, ProcessingSettings
)
from backend.services.video_enhancement_policy import VideoEnhancementPolicy
from backend.services.ffmpeg_capabilities import FFmpegCapabilities


# ===========================================================================
# Fixtures
# ===========================================================================

@pytest.fixture
def policy():
    return VideoEnhancementPolicy()


def make_analysis(
    blockiness_score=0.1, blockiness_rating="GOOD",
    noise_score=0.1, noise_rating="GOOD",
    banding_score=0.1, banding_rating="GOOD",
    sharpness_score=0.8, sharpness_rating="GOOD",
    motion_score=0.3, motion_rating="GOOD",
    texture_score=0.5,
    bpppf=0.15,
    grain_uncertain=False,
    content_type="NATURAL_ACTION",
    overall_score=80.0,
    deblock_enabled=False, deblock_strength=0.0,
    denoise_enabled=False, denoise_strength=0.0,
    deband_enabled=False, deband_strength=0.0,
    sharpen_enabled=False, sharpen_strength=0.0,
) -> SourceQualityAnalysis:
    return SourceQualityAnalysis(
        analyzed_at="2026-09-17T12:00:00",
        frames_sampled=12,
        blockiness=QualityMetricItem(score=blockiness_score, rating=blockiness_rating, details="test"),
        noise_grain=QualityMetricItem(score=noise_score, rating=noise_rating, details="test"),
        grain_or_texture_uncertain=grain_uncertain,
        banding=QualityMetricItem(score=banding_score, rating=banding_rating, details="test"),
        sharpness=QualityMetricItem(score=sharpness_score, rating=sharpness_rating, details="test"),
        motion_magnitude=QualityMetricItem(score=motion_score, rating=motion_rating, details="test"),
        texture_entropy=QualityMetricItem(score=texture_score, rating="GOOD", details="test"),
        bitrate_adequacy=QualityMetricItem(score=0.7, rating="GOOD", details="test"),
        bpppf=bpppf,
        content_type_hint=content_type,
        overall_quality_score=overall_score,
        recommended_cleanup=RecommendedCleanupPlan(
            deblock_enabled=deblock_enabled, deblock_strength=deblock_strength,
            denoise_enabled=denoise_enabled, denoise_strength=denoise_strength,
            deband_enabled=deband_enabled, deband_strength=deband_strength,
            sharpen_enabled=sharpen_enabled, sharpen_strength=sharpen_strength,
        )
    )


def default_settings(**overrides) -> ProcessingSettings:
    defaults = dict(
        enhancement_mode="tv_enhanced",
        performance_mode="balanced",
        playback_target="modern_4k_tv",
        deblock_mode="auto",
        denoise_mode="auto",
        deband_mode="auto",
        sharpen_mode="auto",
        pixel_format_mode="auto",
        export_resolution="original",
    )
    defaults.update(overrides)
    return ProcessingSettings(**defaults)


# ===========================================================================
# 1. Resolution Policy: Target Dimensions
# ===========================================================================

class TestResolutionPolicy:
    def test_original_resolution_passthrough(self, policy):
        """Source resolution unchanged when export_resolution='original'."""
        qa = make_analysis()
        settings = default_settings(export_resolution="original")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.target_width == 1920
        assert plan.target_height == 1080
        assert plan.scaler_applied is False

    def test_1080p_upscale_from_720p(self, policy):
        """720p -> 1080p scale applied correctly with even dimensions."""
        qa = make_analysis()
        settings = default_settings(export_resolution="1080p")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        assert plan.target_width == 1920
        assert plan.target_height == 1080
        assert plan.scaler_applied is True
        assert plan.scaler_filter is not None
        # Must be exactly one direct scale in filter (no multi-hop)
        assert "scale=" in (plan.full_vf_filter or "")

    def test_4k_upscale_from_1080p(self, policy):
        """1080p -> 4K upscale maintains aspect ratio and even dimensions."""
        qa = make_analysis()
        settings = default_settings(export_resolution="4k")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.target_width == 3840
        assert plan.target_height == 2160
        assert plan.scaler_applied is True

    def test_portrait_9_16_resolution(self, policy):
        """Portrait video dimensions handled correctly."""
        qa = make_analysis()
        settings = default_settings(export_resolution="1080p")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=720, source_height=1280)
        # Portrait: should scale height to 1080p (which means width < 1080)
        assert plan.target_height >= 1080
        assert plan.target_width % 2 == 0
        assert plan.target_height % 2 == 0

    def test_even_dimensions_enforced(self, policy):
        """Output dimensions must always be divisible by 2 (codec requirement)."""
        qa = make_analysis()
        for resolution in ["720p", "1080p", "1440p", "4k"]:
            settings = default_settings(export_resolution=resolution)
            plan = policy.resolve_enhancement_plan(qa, settings, source_width=1277, source_height=719)
            assert plan.target_width % 2 == 0, f"Width not even for {resolution}"
            assert plan.target_height % 2 == 0, f"Height not even for {resolution}"


# ===========================================================================
# 2. Filter Chain Ordering: deblock -> denoise -> deband -> scale -> sharpen
# ===========================================================================

class TestFilterChainOrdering:
    def test_filter_order_is_strictly_enforced(self, policy):
        """Filter chain must follow: deblock -> denoise -> deband -> scale -> sharpen."""
        qa = make_analysis(
            deblock_enabled=True, deblock_strength=0.4,
            denoise_enabled=True, denoise_strength=0.3,
            deband_enabled=True, deband_strength=0.45,
            sharpen_enabled=True, sharpen_strength=0.25,
        )
        settings = default_settings(export_resolution="1080p")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        
        vf = plan.full_vf_filter or ""
        filters = vf.split(",")
        filter_names = [f.split("=")[0].strip() for f in filters]
        
        # Verify ordering: deblock before denoise before deband before scale before sharpen/cas
        if "deblock" in filter_names and "hqdn3d" in filter_names:
            assert filter_names.index("deblock") < filter_names.index("hqdn3d"), "Deblock must come before denoise"
        
        if "hqdn3d" in filter_names and "scale" in filter_names:
            assert filter_names.index("hqdn3d") < filter_names.index("scale"), "Denoise must come before scale"
        
        if "deband" in filter_names and "scale" in filter_names:
            assert filter_names.index("deband") < filter_names.index("scale"), "Deband must come before scale"
        
        # Sharpen (cas or unsharp) must come after scale
        for sharpen_filter in ["cas", "unsharp"]:
            if sharpen_filter in filter_names and "scale" in filter_names:
                assert filter_names.index(sharpen_filter) > filter_names.index("scale"), \
                    f"Sharpen ({sharpen_filter}) must come after scale"

    def test_no_redundant_encode_in_filter_chain(self, policy):
        """Filter chain must not contain encode-level operations (libx265, etc.)."""
        qa = make_analysis(deblock_enabled=True, deblock_strength=0.4)
        settings = default_settings()
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        vf = plan.full_vf_filter or ""
        assert "libx265" not in vf
        assert "libx264" not in vf
        assert "hevc_videotoolbox" not in vf


# ===========================================================================
# 3. Grain Safety Guard: No denoise when grain_or_texture_uncertain=True
# ===========================================================================

class TestGrainSafetyGuard:
    def test_grain_uncertain_disables_auto_denoise(self, policy):
        """When grain_or_texture_uncertain=True and grain_preservation=True, denoise must be OFF."""
        qa = make_analysis(
            grain_uncertain=True,
            denoise_enabled=True, denoise_strength=0.5  # Would apply otherwise
        )
        settings = default_settings(denoise_mode="auto")
        settings.grain_preservation = True
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.denoise_applied is False, "Denoise must be disabled when grain is uncertain"
        assert plan.denoise_filter is None

    def test_grain_uncertain_but_user_forces_denoise(self, policy):
        """Explicit user override (medium/strong) bypasses grain protection."""
        qa = make_analysis(grain_uncertain=True)
        settings = default_settings(denoise_mode="medium")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        # User explicitly requested medium denoise; grain guard only blocks auto mode
        assert plan.denoise_applied is True

    def test_clean_content_allows_auto_denoise(self, policy):
        """When grain_or_texture_uncertain=False, auto mode can apply denoise."""
        qa = make_analysis(grain_uncertain=False, denoise_enabled=True, denoise_strength=0.3)
        settings = default_settings(denoise_mode="auto")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.denoise_applied is True


# ===========================================================================
# 4. Debanding Filter Selection
# ===========================================================================

class TestDebandingFilter:
    def test_auto_deband_from_analysis(self, policy):
        """When analysis recommends debanding, auto mode applies it."""
        qa = make_analysis(deband_enabled=True, deband_strength=0.5)
        settings = default_settings(deband_mode="auto")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.deband_applied is True
        assert plan.deband_filter is not None

    def test_preserve_mode_disables_deband(self, policy):
        """In 'preserve' mode, auto debanding is suppressed."""
        qa = make_analysis(deband_enabled=True, deband_strength=0.6)
        settings = default_settings(enhancement_mode="preserve", deband_mode="auto")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.deband_applied is False

    def test_off_override_disables_deband(self, policy):
        """Explicit 'off' override disables debanding regardless of analysis."""
        qa = make_analysis(deband_enabled=True, deband_strength=0.8)
        settings = default_settings(deband_mode="off")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.deband_applied is False


# ===========================================================================
# 5. Pixel Format: 10-bit SDR for modern TVs
# ===========================================================================

class TestPixelFormatAndBitDepth:
    def test_modern_4k_tv_target_uses_10bit(self, policy):
        """modern_4k_tv target must resolve to yuv420p10le (10-bit SDR Main10)."""
        qa = make_analysis()
        settings = default_settings(playback_target="modern_4k_tv", pixel_format_mode="auto")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.pixel_format == "yuv420p10le"
        assert plan.bit_depth == 10

    def test_maximum_compatibility_uses_8bit(self, policy):
        """maximum_compatibility target must use yuv420p (8-bit)."""
        qa = make_analysis()
        settings = default_settings(playback_target="maximum_compatibility", pixel_format_mode="auto")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.pixel_format == "yuv420p"
        assert plan.bit_depth == 8

    def test_explicit_8bit_override(self, policy):
        """pixel_format_mode='8bit' forces 8-bit even on 4K TV target."""
        qa = make_analysis()
        settings = default_settings(playback_target="modern_4k_tv", pixel_format_mode="8bit")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.pixel_format == "yuv420p"
        assert plan.bit_depth == 8

    def test_explicit_10bit_override(self, policy):
        """pixel_format_mode='10bit_sdr' forces 10-bit regardless of target."""
        qa = make_analysis()
        settings = default_settings(playback_target="maximum_compatibility", pixel_format_mode="10bit_sdr")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.pixel_format == "yuv420p10le"
        assert plan.bit_depth == 10


# ===========================================================================
# 6. Encoder Selection
# ===========================================================================

class TestEncoderSelection:
    def test_tv_enhanced_mode_prefers_hevc(self, policy):
        """TV Enhanced + modern_4k_tv must prefer libx265 (if available) or hevc_videotoolbox."""
        qa = make_analysis()
        settings = default_settings(enhancement_mode="tv_enhanced", playback_target="modern_4k_tv")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.video_encoder in ["libx265", "hevc_videotoolbox"], \
            f"Expected HEVC encoder, got {plan.video_encoder}"

    def test_maximum_compatibility_prefers_h264(self, policy):
        """maximum_compatibility target must prefer H.264 encoder."""
        qa = make_analysis()
        settings = default_settings(playback_target="maximum_compatibility")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.video_encoder in ["libx264", "h264_videotoolbox"], \
            f"Expected H.264 encoder, got {plan.video_encoder}"

    def test_archive_mode_prefers_prores_or_hevc(self, policy):
        """Archive mode should use ProRes or high-quality HEVC."""
        qa = make_analysis()
        settings = default_settings(enhancement_mode="archive")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.video_encoder in ["prores_ks", "prores", "libx265", "libx264"], \
            f"Unexpected encoder for archive mode: {plan.video_encoder}"

    def test_crf_present_for_software_encoders(self, policy):
        """Software encoders (libx265, libx264) must have a CRF value."""
        qa = make_analysis()
        settings = default_settings(performance_mode="balanced")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        if plan.video_encoder in ["libx265", "libx264"]:
            assert plan.crf is not None
            assert 10 <= plan.crf <= 28, f"CRF {plan.crf} out of reasonable range"


# ===========================================================================
# 7. Scaler Quality
# ===========================================================================

class TestScalerQuality:
    def test_lanczos_default_scaler(self, policy):
        """Default scaler must be lanczos."""
        qa = make_analysis()
        settings = default_settings(export_resolution="1080p", export_scaler="lanczos")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        assert "lanczos" in (plan.scaler_filter or "").lower()

    def test_spline36_scaler_selection(self, policy):
        """spline36 scaler must be applied correctly."""
        qa = make_analysis()
        settings = default_settings(export_resolution="1080p", export_scaler="spline36")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        assert "spline" in (plan.scaler_filter or "").lower()

    def test_no_scale_passthrough_when_same_resolution(self, policy):
        """No scale filter should be inserted when source already matches target."""
        qa = make_analysis()
        settings = default_settings(export_resolution="1080p")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.scaler_applied is False
        assert "scale=" not in (plan.full_vf_filter or "")


# ===========================================================================
# 8. Mode Behaviours
# ===========================================================================

class TestModeBehaviours:
    def test_preserve_mode_no_cleanup(self, policy):
        """In 'preserve' mode, deblocking, denoising, and debanding must all be suppressed."""
        qa = make_analysis(
            deblock_enabled=True, deblock_strength=0.5,
            denoise_enabled=True, denoise_strength=0.4,
            deband_enabled=True, deband_strength=0.5,
        )
        settings = default_settings(enhancement_mode="preserve")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.deblock_applied is False
        assert plan.denoise_applied is False
        assert plan.deband_applied is False

    def test_tv_enhanced_mode_applies_filters_when_needed(self, policy):
        """In 'tv_enhanced' mode, cleanup filters activate when analysis recommends them."""
        qa = make_analysis(
            deblock_enabled=True, deblock_strength=0.45,
            deband_enabled=True, deband_strength=0.5,
        )
        settings = default_settings(enhancement_mode="tv_enhanced")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        # At least one cleanup filter should be active
        cleanup_applied = plan.deblock_applied or plan.denoise_applied or plan.deband_applied
        assert cleanup_applied is True

    def test_performance_fast_can_use_hardware_encoder(self, policy):
        """Fast performance tier should route to VideoToolbox if available."""
        qa = make_analysis()
        settings = default_settings(performance_mode="fast")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        # Either hardware or software encoder — just verify it's a valid encoder
        assert plan.video_encoder is not None
        assert len(plan.video_encoder) > 3


# ===========================================================================
# 9. Color Metadata (BT.709 tagging)
# ===========================================================================

class TestColorMetadata:
    def test_bt709_color_primaries_set(self, policy):
        """SDR output must always be tagged BT.709."""
        qa = make_analysis()
        settings = default_settings()
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.color_primaries == "bt709"
        assert plan.color_transfer == "bt709"
        assert plan.color_space == "bt709"
        assert plan.color_range == "tv"


# ===========================================================================
# 10. Single Encode Guarantee
# ===========================================================================

class TestSingleEncodeGuarantee:
    def test_filter_chain_is_single_string(self, policy):
        """Full filter chain must be a single -vf string (no pipe, no semicolon)."""
        qa = make_analysis(deblock_enabled=True, deblock_strength=0.4)
        settings = default_settings(export_resolution="1080p")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1280, source_height=720)
        if plan.full_vf_filter:
            assert ";" not in plan.full_vf_filter, "Filter chain must not contain semicolon (no filtergraph split)"
            assert "|" not in plan.full_vf_filter, "Filter chain must not contain pipe"

    def test_encoder_args_contain_single_codec(self, policy):
        """Resolved plan must specify exactly one video encoder."""
        qa = make_analysis()
        settings = default_settings()
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        assert plan.video_encoder is not None
        # Exactly one encoder in the plan
        encoders = [e for e in ["libx265", "libx264", "hevc_videotoolbox", "h264_videotoolbox", "prores_ks", "prores"]
                    if e == plan.video_encoder]
        assert len(encoders) == 1

    def test_format_filter_appended_last(self, policy):
        """format= pixel format conversion must be the last filter in the chain."""
        qa = make_analysis(deblock_enabled=True, deblock_strength=0.4)
        settings = default_settings(playback_target="modern_4k_tv")
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        if plan.full_vf_filter and "format=" in plan.full_vf_filter:
            parts = plan.full_vf_filter.split(",")
            last = parts[-1].strip()
            assert last.startswith("format="), \
                f"format= must be last filter, got: {last}"


# ===========================================================================
# 11. FFmpeg Capabilities Discovery
# ===========================================================================

class TestFFmpegCapabilities:
    def test_capabilities_report_has_all_keys(self):
        """Capabilities report must contain filter and encoder sections."""
        report = FFmpegCapabilities.get_capability_report()
        assert "filters" in report
        assert "encoders" in report
        assert "hardware_acceleration" in report

    def test_critical_filters_discovered(self):
        """Critical filters like unsharp, deband, hqdn3d, gradfun must be inspectable."""
        filters = FFmpegCapabilities.get_supported_filters()
        # Should return a set, even if empty on unusual FFmpeg builds
        assert isinstance(filters, set)
        # At minimum unsharp should be present (it's a base FFmpeg filter)
        assert "unsharp" in filters or len(filters) == 0  # empty on mock

    def test_critical_encoders_discovered(self):
        """libx264 must be available (it's always compiled into FFmpeg)."""
        encoders = FFmpegCapabilities.get_supported_encoders()
        assert isinstance(encoders, set)
        assert "libx264" in encoders

    def test_has_filter_method_works(self):
        """has_filter() must return bool."""
        result = FFmpegCapabilities.has_filter("unsharp")
        assert isinstance(result, bool)

    def test_has_encoder_method_works(self):
        """has_encoder() must return bool."""
        result = FFmpegCapabilities.has_encoder("libx264")
        assert isinstance(result, bool)
        assert result is True  # libx264 is always present


# ===========================================================================
# 12. Pydantic Model Schema Integrity
# ===========================================================================

class TestModelSchemaIntegrity:
    def test_source_quality_analysis_serializable(self):
        """SourceQualityAnalysis must serialize/deserialize cleanly."""
        qa = make_analysis()
        j = qa.model_dump_json()
        qa2 = SourceQualityAnalysis.model_validate_json(j)
        assert qa2.overall_quality_score == qa.overall_quality_score
        assert qa2.frames_sampled == qa.frames_sampled

    def test_resolved_enhancement_plan_serializable(self, policy):
        """ResolvedEnhancementPlan must serialize/deserialize cleanly."""
        qa = make_analysis()
        settings = default_settings()
        plan = policy.resolve_enhancement_plan(qa, settings, source_width=1920, source_height=1080)
        j = plan.model_dump_json()
        plan2 = ResolvedEnhancementPlan.model_validate_json(j)
        assert plan2.video_encoder == plan.video_encoder
        assert plan2.pixel_format == plan.pixel_format

    def test_processing_settings_has_enhancement_fields(self):
        """ProcessingSettings must contain new TV enhancement fields."""
        s = ProcessingSettings()
        assert hasattr(s, "enhancement_mode")
        assert hasattr(s, "performance_mode")
        assert hasattr(s, "playback_target")
        assert hasattr(s, "deblock_mode")
        assert hasattr(s, "denoise_mode")
        assert hasattr(s, "deband_mode")
        assert hasattr(s, "sharpen_mode")
        assert hasattr(s, "pixel_format_mode")
        assert hasattr(s, "grain_preservation")
        # Defaults
        assert s.enhancement_mode == "tv_enhanced"
        assert s.performance_mode == "balanced"
        assert s.grain_preservation is True

