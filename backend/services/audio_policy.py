"""
MIDYIM GEMINI WATERMARK REMOVER - Audio Export Policy Engine
Deterministic Single Source of Truth for Audio Stream Copy & Transcoding.
"""

import logging
from typing import Optional, List, Dict, Any, Tuple
from pydantic import BaseModel

logger = logging.getLogger("audio_policy")

class AudioPolicyResult(BaseModel):
    mode: str  # "COPIED", "TRANSCODED", "NO_AUDIO", "UNSUPPORTED"
    source_codec: Optional[str] = None
    target_codec: Optional[str] = None
    target_bitrate: Optional[str] = None
    reason: str
    preserves_original_audio: bool
    ffmpeg_args: List[str]

class AudioExportPolicy:
    # Reliable direct stream-copy audio codecs for standard MP4 (ISO/IEC 14496-14)
    # AAC and MP3 are universally compliant in MP4
    # AC3 / E-AC3 are supported in MP4 with proper muxer tags
    MP4_DIRECT_COPY_CODECS = {
        "aac",
        "mp3",
        "mp3float",
        "ac3",
        "eac3",
        "alac",
    }

    # Codecs that require transcoding when exporting to standard MP4
    TRANSCODE_TO_AAC_CODECS = {
        "opus": "Opus stream copy is not universally compliant in standard MP4 containers; transcoding to high-quality AAC.",
        "vorbis": "Vorbis audio cannot be directly multiplexed into standard MP4; transcoding to AAC.",
        "flac": "FLAC in MP4 is restricted across playback environments; transcoding to AAC.",
        "pcm_s16le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "pcm_s24le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "pcm_f32le": "Uncompressed PCM requires AAC compression for MP4 container delivery.",
        "wav": "WAV/PCM requires AAC compression for MP4 container delivery.",
        "wma": "WMA is incompatible with MP4 containers; transcoding to AAC.",
        "wmav2": "WMA is incompatible with MP4 containers; transcoding to AAC.",
    }

    @staticmethod
    def resolve_audio_export_policy(
        input_audio_codec: Optional[str],
        output_container: str = "mp4",
        channels: Optional[int] = 2,
        sample_rate: Optional[int] = 48000,
        user_preference: str = "auto"
    ) -> AudioPolicyResult:
        """
        Determines whether the input audio can be direct stream-copied losslessly
        into the target container, or if a high-quality deterministic transcode is required.
        """
        if not input_audio_codec:
            return AudioPolicyResult(
                mode="NO_AUDIO",
                source_codec=None,
                target_codec=None,
                target_bitrate=None,
                reason="No audio stream detected in source media container.",
                preserves_original_audio=False,
                ffmpeg_args=[]
            )

        codec_clean = input_audio_codec.lower().strip()
        container_clean = output_container.lower().strip().replace(".", "")
        num_channels = channels or 2
        
        # Calculate target bitrate appropriate to channel count
        # 1-2 ch: 192k, 6 ch (5.1): 384k, 8 ch (7.1): 448k
        if num_channels >= 8:
            bitrate_str = "448k"
        elif num_channels >= 6:
            bitrate_str = "384k"
        else:
            bitrate_str = "192k"

        if container_clean in ["mp4", "m4v", "mov"]:
            if codec_clean in AudioExportPolicy.MP4_DIRECT_COPY_CODECS:
                return AudioPolicyResult(
                    mode="COPIED",
                    source_codec=codec_clean,
                    target_codec=codec_clean,
                    target_bitrate=None,
                    reason=f"Direct stream copy supported: {codec_clean.upper()} is natively compatible with MP4 container.",
                    preserves_original_audio=True,
                    ffmpeg_args=["-c:a", "copy"]
                )
            else:
                reason = AudioExportPolicy.TRANSCODE_TO_AAC_CODECS.get(
                    codec_clean,
                    f"Audio codec '{codec_clean}' cannot be direct-copied into MP4 container; transcoding to AAC {bitrate_str}."
                )
                return AudioPolicyResult(
                    mode="TRANSCODED",
                    source_codec=codec_clean,
                    target_codec="aac",
                    target_bitrate=bitrate_str,
                    reason=reason,
                    preserves_original_audio=False,
                    ffmpeg_args=["-c:a", "aac", "-b:a", bitrate_str, "-ar", str(sample_rate or 48000)]
                )

        # Default fallback for unlisted containers
        return AudioPolicyResult(
            mode="TRANSCODED",
            source_codec=codec_clean,
            target_codec="aac",
            target_bitrate="192k",
            reason=f"Transcoding audio to AAC for maximum compatibility in {container_clean.upper()}.",
            preserves_original_audio=False,
            ffmpeg_args=["-c:a", "aac", "-b:a", "192k"]
        )

# Module-level alias for convenient importing
resolve_audio_export_policy = AudioExportPolicy.resolve_audio_export_policy
