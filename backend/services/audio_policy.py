"""
MIDYIM GEMINI WATERMARK REMOVER - Audio Export Policy Engine

Two-layer deterministic audio policy:

  Layer 1 — ContainerAudioCapability
    Can this codec be legally/reliably muxed into the target container?
    Based on verified FFmpeg muxer compatibility.

  Layer 2 — PlaybackAudioPolicy
    Should this codec be copied, or is transcoding preferred for the
    selected playback target?
    (e.g. AC3 can be muxed into MP4, but AAC is preferred for
     maximum_compatibility targets because AC3 decoding is not universal)

The final AudioExportPolicy.resolve_audio_export_policy() produces a simple
AudioPolicyResult (backward compatible) suitable for job execution.

The new AudioExportPolicy.resolve_detailed() returns AudioDetailedExecutionStatus
with all fields for transparent API/CLI reporting.
"""

import logging
from typing import Optional, List, Dict
from pydantic import BaseModel

logger = logging.getLogger("audio_policy")


# ---------------------------------------------------------------------------
# Layer 1 — Container muxer capability tables
# ---------------------------------------------------------------------------

# MP4 / M4V / MOV container: verified FFmpeg muxer codec support
# Source: FFmpeg libavformat mp4/mov muxer documentation
_MP4_CONTAINER_COPY_CODECS: frozenset = frozenset({
    "aac",       # native MP4 audio — ISO 14496-3
    "mp3",       # MP3 in MP4 allowed (ISO 13818-3)
    "mp3float",  # same codec, float decode variant
    "ac3",       # Dolby AC-3 — muxable in MP4 with correct tag
    "eac3",      # Dolby E-AC-3 — muxable in MP4 with ec-3 tag
    "alac",      # Apple Lossless — native in MOV/MP4
    "flac",      # FLAC — technically muxable in MP4 (fLaC box)
})

# MKV / Matroska: accepts virtually everything
_MKV_CONTAINER_COPY_CODECS: frozenset = frozenset({
    "aac", "mp3", "mp3float", "ac3", "eac3", "alac", "flac",
    "opus", "vorbis", "pcm_s16le", "pcm_s24le", "dts", "truehd",
})

# Codecs that cannot be directly muxed into any standard container without transcode
_ALWAYS_TRANSCODE_CODECS: frozenset = frozenset({
    "wmav2", "wma", "wmapro",  # Windows Media Audio — no standard container match
})

# ---------------------------------------------------------------------------
# Layer 2 — Playback target preference tables
# ---------------------------------------------------------------------------

# MAXIMUM_COMPATIBILITY: MP4 for broadest device reach
#   Prefer AAC. Even if AC3/EAC3 can be muxed, not all devices decode it.
_MAX_COMPAT_PREFERRED_COPY = frozenset({"aac", "mp3", "mp3float", "alac"})
_MAX_COMPAT_PREFERRED_TRANSCODE_REASON: Dict[str, str] = {
    "ac3":  "AC3 is muxable into MP4 but not decoded by all devices; AAC preferred for maximum compatibility.",
    "eac3": "E-AC3 is muxable into MP4 but decoder support varies; AAC preferred for maximum compatibility.",
    "flac": "FLAC in MP4 has limited playback device support; AAC preferred for maximum compatibility.",
}

# MODERN_4K_TV: smart TVs support AC3/EAC3 natively (Dolby passthrough)
#   AAC: copy
#   AC3/EAC3: copy (Dolby passthrough on modern TVs)
#   Opus: DO NOT assume TV compatibility — transcode to AAC
_MODERN_4K_TV_PREFERRED_COPY = frozenset({"aac", "mp3", "mp3float", "ac3", "eac3", "alac"})
_MODERN_4K_TV_TRANSCODE_REASON: Dict[str, str] = {
    "opus":    "Opus is not widely supported by smart TV receivers; AAC preferred for TV playback.",
    "vorbis":  "Vorbis is not supported by standard TV receivers; AAC preferred.",
    "flac":    "FLAC playback support on smart TVs is inconsistent; AAC preferred.",
}

# EDITING_ARCHIVE: preserve source when container supports it
#   Accept anything the container can hold losslessly
_EDITING_ARCHIVE_PREFERRED_COPY = frozenset({
    "aac", "mp3", "mp3float", "ac3", "eac3", "alac", "flac",
    "pcm_s16le", "pcm_s24le", "opus", "vorbis", "dts", "truehd",
})

# ---------------------------------------------------------------------------
# Return types
# ---------------------------------------------------------------------------

class AudioPolicyResult(BaseModel):
    """Backward-compatible simple result used internally by job execution."""
    mode: str  # "COPIED", "TRANSCODED", "NO_AUDIO", "UNSUPPORTED"
    source_codec: Optional[str] = None
    target_codec: Optional[str] = None
    target_bitrate: Optional[str] = None
    reason: str
    preserves_original_audio: bool
    ffmpeg_args: List[str]


class AudioDetailedResult(BaseModel):
    """Full two-layer result for API/CLI reporting and test verification."""
    source_codec: Optional[str] = None
    container: str
    container_copy_supported: bool
    playback_target: str
    playback_copy_recommended: bool
    action: str          # "COPIED" | "TRANSCODED" | "NO_AUDIO"
    output_codec: Optional[str] = None
    output_bitrate: Optional[str] = None
    reason: str
    ffmpeg_args: List[str]


# ---------------------------------------------------------------------------
# Policy engine
# ---------------------------------------------------------------------------

class AudioExportPolicy:
    """
    Deterministic two-layer audio export policy.

    Usage:
        # Simple (backward compatible)
        result = AudioExportPolicy.resolve_audio_export_policy(...)

        # Detailed (new)
        result = AudioExportPolicy.resolve_detailed(...)
    """

    # Expose tables for external inspection / testing
    MP4_DIRECT_COPY_CODECS = _MP4_CONTAINER_COPY_CODECS  # backward compat alias
    TRANSCODE_TO_AAC_CODECS = {                           # backward compat alias
        "opus":      "Opus stream copy is not universally compliant in standard MP4 containers; transcoding to high-quality AAC.",
        "vorbis":    "Vorbis audio cannot be directly multiplexed into standard MP4; transcoding to AAC.",
        "pcm_s16le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "pcm_s24le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "pcm_f32le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "wav":       "WAV/PCM requires AAC compression for MP4 container delivery.",
        "wma":       "WMA is incompatible with MP4 containers; transcoding to AAC.",
        "wmav2":     "WMA is incompatible with MP4 containers; transcoding to AAC.",
    }

    @staticmethod
    def _bitrate_for_channels(channels: int) -> str:
        if channels >= 8:
            return "448k"
        if channels >= 6:
            return "384k"
        return "192k"

    @staticmethod
    def _container_supports_copy(codec: str, container: str) -> bool:
        """Layer 1: can the codec be muxed directly into the container?"""
        c = container.lower().replace(".", "")
        if c in ("mp4", "m4v", "mov"):
            return codec in _MP4_CONTAINER_COPY_CODECS
        if c in ("mkv", "matroska", "webm"):
            return codec in _MKV_CONTAINER_COPY_CODECS
        return False

    @staticmethod
    def _playback_prefers_copy(codec: str, playback_target: str) -> tuple[bool, str]:
        """
        Layer 2: given the playback target, should we copy this codec?
        Returns (should_copy, reason_if_not).
        """
        t = (playback_target or "maximum_compatibility").lower()
        if t == "maximum_compatibility":
            if codec in _MAX_COMPAT_PREFERRED_COPY:
                return True, ""
            reason = _MAX_COMPAT_PREFERRED_TRANSCODE_REASON.get(
                codec,
                f"Codec '{codec}' not preferred for maximum compatibility; transcoding to AAC."
            )
            return False, reason

        if t in ("modern_4k_tv", "tv"):
            if codec in _MODERN_4K_TV_PREFERRED_COPY:
                return True, ""
            reason = _MODERN_4K_TV_TRANSCODE_REASON.get(
                codec,
                f"Codec '{codec}' has uncertain smart TV support; transcoding to AAC."
            )
            return False, reason

        if t in ("editing_archive", "archive"):
            if codec in _EDITING_ARCHIVE_PREFERRED_COPY:
                return True, ""
            return False, f"Codec '{codec}' not supported in editing archive target."

        # AUTO / unknown: conservative — prefer AAC
        if codec in _MAX_COMPAT_PREFERRED_COPY:
            return True, ""
        return False, f"Codec '{codec}' transcoded to AAC for safety."

    @staticmethod
    def resolve_detailed(
        input_audio_codec: Optional[str],
        output_container: str = "mp4",
        channels: Optional[int] = 2,
        sample_rate: Optional[int] = 48000,
        playback_target: str = "maximum_compatibility",
    ) -> AudioDetailedResult:
        """
        Full two-layer audio policy resolution.
        Returns AudioDetailedResult with container_copy_supported,
        playback_copy_recommended, action, output_codec, reason, ffmpeg_args.
        """
        container = output_container.lower().replace(".", "")
        num_ch = channels or 2
        sr = sample_rate or 48000
        bitrate = AudioExportPolicy._bitrate_for_channels(num_ch)

        # ── No audio ─────────────────────────────────────────────────────────
        if not input_audio_codec:
            return AudioDetailedResult(
                source_codec=None,
                container=container,
                container_copy_supported=False,
                playback_target=playback_target,
                playback_copy_recommended=False,
                action="NO_AUDIO",
                output_codec=None,
                output_bitrate=None,
                reason="No audio stream detected in source media container.",
                ffmpeg_args=[],
            )

        codec = input_audio_codec.lower().strip()

        # ── Layer 1: can the container mux this? ─────────────────────────────
        container_copy_ok = AudioExportPolicy._container_supports_copy(codec, container)

        # ── Layer 2: does the playback target want copy? ──────────────────────
        playback_wants_copy, playback_reason = AudioExportPolicy._playback_prefers_copy(
            codec, playback_target
        )

        # ── Decision ─────────────────────────────────────────────────────────
        if container_copy_ok and playback_wants_copy:
            return AudioDetailedResult(
                source_codec=codec,
                container=container,
                container_copy_supported=True,
                playback_target=playback_target,
                playback_copy_recommended=True,
                action="COPIED",
                output_codec=codec,
                output_bitrate=None,
                reason=(
                    f"Direct stream copy: {codec.upper()} is compatible with "
                    f"{container.upper()} container and preferred for {playback_target} target."
                ),
                ffmpeg_args=["-c:a", "copy"],
            )

        # Transcode to AAC
        if container_copy_ok and not playback_wants_copy:
            reason = playback_reason or (
                f"Container supports {codec.upper()} copy, but playback target "
                f"'{playback_target}' prefers AAC."
            )
        elif not container_copy_ok:
            reason = (
                f"{codec.upper()} cannot be directly muxed into {container.upper()} container; "
                "transcoding to AAC."
            )
        else:
            reason = f"Transcoding {codec.upper()} to AAC ({bitrate})."

        return AudioDetailedResult(
            source_codec=codec,
            container=container,
            container_copy_supported=container_copy_ok,
            playback_target=playback_target,
            playback_copy_recommended=False,
            action="TRANSCODED",
            output_codec="aac",
            output_bitrate=bitrate,
            reason=reason,
            ffmpeg_args=["-c:a", "aac", "-b:a", bitrate, "-ar", str(sr)],
        )

    @staticmethod
    def resolve_audio_export_policy(
        input_audio_codec: Optional[str],
        output_container: str = "mp4",
        channels: Optional[int] = 2,
        sample_rate: Optional[int] = 48000,
        user_preference: str = "auto",
        playback_target: str = "maximum_compatibility",
    ) -> AudioPolicyResult:
        """
        Backward-compatible simple policy resolution.
        Delegates to resolve_detailed() and maps to AudioPolicyResult.
        """
        detailed = AudioExportPolicy.resolve_detailed(
            input_audio_codec=input_audio_codec,
            output_container=output_container,
            channels=channels,
            sample_rate=sample_rate,
            playback_target=playback_target,
        )
        return AudioPolicyResult(
            mode=detailed.action,
            source_codec=detailed.source_codec,
            target_codec=detailed.output_codec,
            target_bitrate=detailed.output_bitrate,
            reason=detailed.reason,
            preserves_original_audio=(detailed.action == "COPIED"),
            ffmpeg_args=detailed.ffmpeg_args,
        )


# Module-level alias for convenient importing (backward compat)
resolve_audio_export_policy = AudioExportPolicy.resolve_audio_export_policy
