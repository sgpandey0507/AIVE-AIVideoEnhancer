"""
MIDYIM Direct Final Mux Pipeline

Builds the FFmpeg output-side mux plan used by streaming watermark restoration.

The processed video arrives as input #0 (rawvideo pipe). The original media is
opened as input #1 so audio, global metadata, and chapters can be sourced
without first writing an encoded temporary video and remuxing it in a second
FFmpeg process.

Audio decisions remain owned by AudioExportPolicy. Each source audio stream is
resolved independently so compatible tracks can be stream-copied while
incompatible tracks are transcoded to AAC in the same final mux.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Any, List, Optional, Sequence

from backend.models.job_models import AudioExecutionStatus
from backend.services.audio_policy import AudioExportPolicy


@dataclass
class DirectMuxPlan:
    ffmpeg_args: List[str]
    audio_status: AudioExecutionStatus
    audio_actions: List[str]
    output_container: str


class DirectFinalMux:
    """Deterministic command builder for single-encode, direct-final muxing."""

    @staticmethod
    def output_extension_for_encoder(video_encoder: Optional[str]) -> str:
        encoder = (video_encoder or "").lower()
        # ProRes is not supported in the MP4 muxer; QuickTime MOV is its native
        # delivery container and preserves the expected apch/apcn/ap4h tags.
        return ".mov" if "prores" in encoder else ".mp4"

    @staticmethod
    def output_container_for_path(output_path: Path) -> str:
        suffix = output_path.suffix.lower().lstrip(".")
        return suffix or "mp4"

    @staticmethod
    def build_source_input_args(
        original_input: Path,
        start_seconds: float = 0.0,
    ) -> List[str]:
        args: List[str] = []
        if start_seconds > 0.0:
            # Input-side seek keeps source audio aligned with a processed
            # start_frame while allowing stream-copy when the codec policy permits.
            args.extend(["-ss", f"{start_seconds:.9f}"])
        args.extend(["-i", str(original_input)])
        return args

    @staticmethod
    def _parse_bitrate_kbps(value: Optional[str]) -> Optional[int]:
        if not value:
            return None
        v = value.strip().lower()
        try:
            if v.endswith("k"):
                return int(float(v[:-1]))
            if v.endswith("m"):
                return int(float(v[:-1]) * 1000)
            return int(float(v) / 1000.0)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def build_output_plan(
        audio_streams: Sequence[Any],
        output_container: str = "mp4",
        playback_target: str = "maximum_compatibility",
        preserve_audio: bool = True,
        source_input_index: int = 1,
        output_duration_sec: Optional[float] = None,
        map_chapters: bool = True,
    ) -> DirectMuxPlan:
        """
        Build output mappings/options for a command where processed video is
        input #0 and the original source media is input #source_input_index.
        """
        container = (output_container or "mp4").lower().replace(".", "")
        args: List[str] = ["-map", "0:v:0"]

        # Global metadata should come from the original file, not the rawvideo
        # pipe. Chapters are safe to copy for full-length exports; callers can
        # disable chapter mapping for trimmed ranges.
        args.extend(["-map_metadata", str(source_input_index)])
        if map_chapters:
            args.extend(["-map_chapters", str(source_input_index)])

        streams = list(audio_streams or [])
        policies = []
        actions: List[str] = []

        if preserve_audio and streams:
            args.extend(["-map", f"{source_input_index}:a?"])

            for out_audio_idx, stream in enumerate(streams):
                codec = getattr(stream, "codec_name", None)
                channels = getattr(stream, "channels", None) or 2
                sample_rate = getattr(stream, "sample_rate", None) or 48000
                policy = AudioExportPolicy.resolve_audio_export_policy(
                    input_audio_codec=codec,
                    output_container=container,
                    channels=channels,
                    sample_rate=sample_rate,
                    playback_target=playback_target,
                )
                policies.append(policy)
                actions.append(policy.mode)

                if policy.mode == "COPIED":
                    args.extend([f"-c:a:{out_audio_idx}", "copy"])
                else:
                    bitrate = policy.target_bitrate or "192k"
                    args.extend([
                        f"-c:a:{out_audio_idx}", "aac",
                        f"-b:a:{out_audio_idx}", bitrate,
                        f"-ar:a:{out_audio_idx}", str(sample_rate),
                    ])

            copied_count = sum(1 for p in policies if p.mode == "COPIED")
            transcoded_count = len(policies) - copied_count
            first = policies[0]

            if transcoded_count == 0:
                status = AudioExecutionStatus(
                    action="COPIED",
                    source_codec=first.source_codec,
                    output_codec=first.source_codec,
                    lossless_copy=True,
                    reason=f"Direct final mux copied all {copied_count} source audio stream(s) without re-encoding.",
                )
            else:
                output_codec = "aac" if copied_count == 0 else "mixed"
                max_bitrate = max(
                    (
                        DirectFinalMux._parse_bitrate_kbps(p.target_bitrate) or 0
                        for p in policies
                        if p.mode != "COPIED"
                    ),
                    default=0,
                ) or None
                status = AudioExecutionStatus(
                    action="TRANSCODED",
                    source_codec=first.source_codec,
                    output_codec=output_codec,
                    lossless_copy=False,
                    bitrate_kbps=max_bitrate,
                    reason=(
                        "Direct final mux applied AudioExportPolicy per stream: "
                        f"{copied_count} copied, {transcoded_count} transcoded to AAC."
                    ),
                )
        elif not preserve_audio:
            status = AudioExecutionStatus(
                action="NO_AUDIO",
                source_codec=streams[0].codec_name if streams else None,
                output_codec=None,
                lossless_copy=False,
                reason="Audio preservation was disabled by processing settings.",
            )
        else:
            status = AudioExecutionStatus(
                action="NO_AUDIO",
                source_codec=None,
                output_codec=None,
                lossless_copy=False,
                reason="No audio stream present in source media.",
            )

        # Raw processed video starts at t=0. Normalize any source-side negative
        # timestamps and bound the mux to the processed video duration rather
        # than using -shortest (which can incorrectly truncate multi-audio files
        # when one secondary audio stream is shorter than the video).
        args.extend(["-avoid_negative_ts", "make_zero"])
        if output_duration_sec is not None and output_duration_sec > 0:
            args.extend(["-t", f"{output_duration_sec:.9f}"])

        if container in ("mp4", "m4v", "mov"):
            # Places the moov atom up front for progressive/QuickTime playback.
            args.extend(["-movflags", "+faststart"])

        return DirectMuxPlan(
            ffmpeg_args=args,
            audio_status=status,
            audio_actions=actions,
            output_container=container,
        )
