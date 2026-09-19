"""
MIDYIM GEMINI WATERMARK REMOVER - High-Bit Depth & Native HDR Frame Pipeline
Zero uint8 downsampling. Pure 16-bit / float32 pipeline for 10-bit SDR, HDR10 PQ, and HLG.

ARCHITECTURE:
  Input (10/12-bit Video)
    ↓
  FFmpeg rawvideo rgb48le Pipe (uint16 array: 0..65535)
    ↓
  High-Precision Reverse-Alpha Restoration (uint16 / float32)
    - Domain: encoded_code_domain OR linear_light_domain (PQ / HLG EOTF)
    - ROI-Only: pixels outside ROI remain 100% untouched
  FFmpeg High-Bit Filter & Encoder Pipe (format=yuv420p10le)
    ↓
  Single Final Encode (HEVC Main10 / ProRes 422 HQ with original color metadata)
"""

import logging
import os
import subprocess
import numpy as np
from typing import Optional, Dict, Any, List, Tuple
from pathlib import Path

from backend.config import FFMPEG_PATH
from backend.services.color_pipeline import ColorPipeline, ColorCharacteristics, HDRClassification
from backend.services.ffmpeg_capabilities import FFmpegCapabilities
from backend.services.direct_mux import DirectFinalMux

logger = logging.getLogger("high_bit_frame_pipeline")


class HighBitDepthFramePipeline:
    """
    High-Bit Depth and Native HDR Frame Processing Pipeline.
    Enforces strict uint16/float32 working precision contracts.
    """

    @staticmethod
    def assert_high_bit_dtype(array: np.ndarray, context_msg: str = "") -> None:
        """
        Runtime assertion: Fails if an HDR or high-bit depth frame is accidentally
        downsampled to uint8 BGR/RGB.
        """
        if array.dtype == np.uint8:
            raise TypeError(
                f"HIGH-BIT PIPELINE ASSERTION FAILURE: Frame was downsampled to uint8 (8-bit)! {context_msg}"
            )
        if array.dtype not in (np.uint16, np.float32, np.float64):
            raise TypeError(
                f"HIGH-BIT PIPELINE ASSERTION FAILURE: Invalid working dtype {array.dtype}. Expected uint16 or float32/float64. {context_msg}"
            )

    @staticmethod
    def assert_hdr_filter_graph_safety(filter_graph: str) -> None:
        """
        Runtime assertion: Fails if an 8-bit pixel format filter is present in an HDR filter graph.
        """
        if not filter_graph:
            return
        unsafe_formats = ["format=yuv420p,", "format=yuv420p\n", "format=rgb24", "format=bgr24"]
        fg_lower = filter_graph.lower()
        for uf in unsafe_formats:
            if uf in fg_lower:
                raise ValueError(
                    f"HIGH-BIT FILTER GRAPH ASSERTION FAILURE: Found 8-bit format filter '{uf}' in HDR filter graph: {filter_graph}"
                )

    @staticmethod
    def extract_single_frame_16bit(
        video_path: Path,
        frame_idx: int = 0
    ) -> np.ndarray:
        """
        Extracts a single frame as a uint16 RGB array (shape: HxWx3, range 0..65535)
        via FFmpeg rawvideo rgb48le pipe without uint8 downsampling.
        """
        # First probe dimensions
        cmd_probe = [
            FFMPEG_PATH, "-ss", "0", "-i", str(video_path),
            "-vf", f"select=gte(n\\,{frame_idx})",
            "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb48le", "pipe:1"
        ]
        proc = subprocess.Popen(cmd_probe, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        raw_bytes, stderr = proc.communicate()

        if proc.returncode != 0 or not raw_bytes:
            raise RuntimeError(f"FFmpeg 16-bit frame extraction failed: {stderr.decode(errors='ignore')}")

        # Determine frame size from probe
        from backend.services.video_service import VideoService
        meta = VideoService.probe_video(video_path, "single_frame_probe")
        w, h = meta.width, meta.height

        expected_bytes = w * h * 3 * 2
        if len(raw_bytes) < expected_bytes:
            raise RuntimeError(f"FFmpeg rawvideo returned {len(raw_bytes)} bytes, expected {expected_bytes}")

        frame_16 = np.frombuffer(raw_bytes[:expected_bytes], dtype=np.uint16).reshape((h, w, 3))
        HighBitDepthFramePipeline.assert_high_bit_dtype(frame_16, "Single frame extraction")
        return frame_16

    @staticmethod
    def restore_reverse_alpha_16bit(
        frame_16: np.ndarray,
        mask_roi: Tuple[int, int, int, int],  # x, y, w, h
        alpha_map: np.ndarray,                 # float32 in [0, 1]
        logo_template_norm: np.ndarray,        # float32 in [0, 1]
        color_info: ColorCharacteristics,
        restoration_domain: str = "encoded_code_domain",
        alpha_gain: float = 1.0,
        epsilon: float = 1e-4
    ) -> np.ndarray:
        """
        Performs high-precision reverse-alpha restoration on a 16-bit frame array.

        16-bit high-precision working pipeline (ROI-only in-memory array restoration).
        WORKING DTYPE: uint16 / float32 (NO uint8).
        """
        HighBitDepthFramePipeline.assert_high_bit_dtype(frame_16, "Reverse-alpha input frame")

        x, y, w, h = mask_roi
        img_h, img_w = frame_16.shape[:2]

        # Clamp ROI to image bounds
        x1 = max(0, x)
        y1 = max(0, y)
        x2 = min(img_w, x + w)
        y2 = min(img_h, y + h)

        if x2 <= x1 or y2 <= y1:
            return frame_16  # ROI invalid or out of bounds

        # Create output copy (non-ROI pixels will be untouched)
        out_frame = frame_16.copy()

        # Extract ROI patch (uint16 HxWx3)
        roi_uint16 = out_frame[y1:y2, x1:x2]

        # Crop alpha and logo to ROI patch size
        rw = x2 - x1
        rh = y2 - y1

        if alpha_map.shape[:2] != (rh, rw):
            from cv2 import resize, INTER_LINEAR
            a_patch = resize(alpha_map, (rw, rh), interpolation=INTER_LINEAR)
        else:
            a_patch = alpha_map

        if logo_template_norm.shape[:2] != (rh, rw):
            from cv2 import resize, INTER_LINEAR
            l_patch = resize(logo_template_norm, (rw, rh), interpolation=INTER_LINEAR)
        else:
            l_patch = logo_template_norm

        # Ensure 3-channel alpha
        if a_patch.ndim == 2:
            a_patch = np.dstack([a_patch] * 3)
        if l_patch.ndim == 2:
            l_patch = np.dstack([l_patch] * 3)

        a_patch = np.clip(a_patch * alpha_gain, 0.0, 0.999).astype(np.float32)
        l_patch = np.clip(l_patch, 0.0, 1.0).astype(np.float32)

        # Convert ROI to normalized float32 in [0.0, 1.0]
        roi_norm = roi_uint16.astype(np.float32) / 65535.0

        if restoration_domain == "linear_light_domain":
            # ── Linear Light Domain Restoration ───────────────────────────────
            if color_info.classification == HDRClassification.HDR10_PQ:
                linear_src = ColorPipeline.pq_eotf(roi_norm)
                linear_logo = ColorPipeline.pq_eotf(l_patch)
                denom = np.maximum(1.0 - a_patch, epsilon)
                linear_restored = (linear_src - a_patch * linear_logo) / denom
                linear_restored = np.clip(linear_restored, 0.0, 1.0)
                restored_norm = ColorPipeline.pq_inverse_eotf(linear_restored)
            elif color_info.classification == HDRClassification.HDR_HLG:
                linear_src = ColorPipeline.hlg_eotf(roi_norm)
                linear_logo = ColorPipeline.hlg_eotf(l_patch)
                denom = np.maximum(1.0 - a_patch, epsilon)
                linear_restored = (linear_src - a_patch * linear_logo) / denom
                linear_restored = np.clip(linear_restored, 0.0, 1.0)
                restored_norm = ColorPipeline.hlg_inverse_eotf(linear_restored)
            else:
                # Default linear restoration
                denom = np.maximum(1.0 - a_patch, epsilon)
                restored_norm = (roi_norm - a_patch * l_patch) / denom
        else:
            # ── Encoded Code Value Domain Restoration (Default) ───────────────
            denom = np.maximum(1.0 - a_patch, epsilon)
            restored_norm = (roi_norm - a_patch * l_patch) / denom

        # Quantize back to 16-bit uint16
        restored_uint16 = np.clip(restored_norm * 65535.0 + 0.5, 0.0, 65535.0).astype(np.uint16)
        HighBitDepthFramePipeline.assert_high_bit_dtype(restored_uint16, "Restored ROI patch")

        # Insert restored ROI into output frame
        out_frame[y1:y2, x1:x2] = restored_uint16
        return out_frame

    @staticmethod
    def process_high_bit_video_stream(
        input_path: Path,
        output_path: Path,
        mask_roi: Tuple[int, int, int, int],
        alpha_map: np.ndarray,
        logo_template: np.ndarray,
        color_info: ColorCharacteristics,
        video_encoder: str = "libx265",
        pixel_format: str = "yuv420p10le",
        target_resolution: Optional[Tuple[int, int]] = None,
        filter_chain_str: Optional[str] = None,
        restoration_domain: str = "encoded_code_domain",
        alpha_gain: float = 1.0,
        encoder_preset: Optional[str] = None,
        crf: Optional[int] = None,
        dynamic_range_mode: str = "preserve",
        hdr_style: str = "bright",
        hdr_peak: int = 600,
        scene_cut_indices: Optional[List[int]] = None,
        progress_callback: Optional[Any] = None,
        cancel_event: Optional[Any] = None,
        audio_streams: Optional[List[Any]] = None,
        preserve_audio: bool = True,
        playback_target: str = "maximum_compatibility",
        source_start_seconds: float = 0.0,
        output_duration_sec: Optional[float] = None,
        map_chapters: bool = True,
    ) -> Path:
        """
        Executes end-to-end native high-bit depth streaming pipeline.
        INPUT -> FFmpeg rgb48le Pipe -> 16-bit Reverse Alpha -> Optional SDR->HDR10
        -> FFmpeg High-Bit Encode + source audio/metadata direct final mux -> OUTPUT.
        ONE FINAL VIDEO ENCODE. NO INTERMEDIATE ENCODED VIDEO / REMUX PASS.
        """
        import tempfile
        from backend.services.color_pipeline import SDRToHDRToneMapper
        from backend.services.video_service import VideoService
        meta = VideoService.probe_video(input_path, "high_bit_stream")
        src_w, src_h = meta.width, meta.height
        total_frames = meta.total_frames
        fps = meta.fps

        target_w, target_h = target_resolution or (src_w, src_h)

        if "prores" in video_encoder.lower() and pixel_format not in ("yuv422p10le", "yuv444p10le"):
            pixel_format = "yuv422p10le"

        is_convert_hdr10 = (dynamic_range_mode == "convert_hdr10")
        tone_mapper = SDRToHDRToneMapper() if is_convert_hdr10 else None
        scene_cuts = set(scene_cut_indices or [])

        # Override output color characteristics if SDR -> HDR10 conversion is active
        out_primaries = "bt2020" if is_convert_hdr10 else color_info.color_primaries
        out_transfer = "smpte2084" if is_convert_hdr10 else color_info.color_transfer
        out_space = "bt2020nc" if is_convert_hdr10 else color_info.color_space

        # Build FFmpeg Decode Pipe Command
        cmd_decode = [
            FFMPEG_PATH, "-y",
            "-i", str(input_path),
            "-f", "rawvideo", "-pix_fmt", "rgb48le", "pipe:1"
        ]

        # Build Filter Graph for Encoder Pipe
        vf_filters = []

        # High-bit safe scaling with BT.2020 matrix preservation
        if is_convert_hdr10:
            if (target_w != src_w or target_h != src_h):
                vf_filters.append(f"scale={target_w}:{target_h}:out_color_matrix=bt2020:flags=lanczos+accurate_rnd+full_chroma_int")
            else:
                vf_filters.append("scale=out_color_matrix=bt2020:flags=accurate_rnd+full_chroma_int")
        elif (target_w != src_w or target_h != src_h):
            vf_filters.append(f"scale={target_w}:{target_h}:flags=lanczos+accurate_rnd+full_chroma_int")

        if filter_chain_str:
            vf_filters.append(filter_chain_str)

        # Force high-bit pixel format conversion at end of filter chain
        vf_filters.append(f"format={pixel_format}")

        vf_graph = ",".join(vf_filters)
        HighBitDepthFramePipeline.assert_hdr_filter_graph_safety(vf_graph)

        # Build FFmpeg Encode Pipe Command
        cmd_encode = [
            FFMPEG_PATH, "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb48le",
            "-s", f"{src_w}x{src_h}",
            "-r", str(fps),
            "-i", "pipe:0",
        ]
        cmd_encode.extend(
            DirectFinalMux.build_source_input_args(
                input_path,
                start_seconds=source_start_seconds,
            )
        )

        if vf_graph:
            cmd_encode.extend(["-vf", vf_graph])

        cmd_encode.extend(["-c:v", video_encoder])

        # Codec quality options & presets
        if video_encoder in ("libx265", "libx264"):
            preset = encoder_preset or ("fast" if target_w >= 2560 else "medium")
            crf_val = str(crf or 18)
            cmd_encode.extend(["-crf", crf_val, "-preset", preset])
            if video_encoder == "libx265":
                cmd_encode.extend(["-tag:v", "hvc1"])
        elif video_encoder == "hevc_videotoolbox":
            cmd_encode.extend(["-b:v", "25M", "-tag:v", "hvc1"])
            if is_convert_hdr10 or out_transfer == "smpte2084":
                cmd_encode.extend(["-bsf:v", "hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9"])
        elif video_encoder == "h264_videotoolbox":
            cmd_encode.extend(["-b:v", "20M"])

        # Preserve / set output color tags
        if out_primaries:
            cmd_encode.extend(["-color_primaries", out_primaries])
        if out_transfer:
            cmd_encode.extend(["-color_trc", out_transfer])
        if out_space:
            cmd_encode.extend(["-colorspace", out_space])

        # Apply x265 parameters for static HDR metadata
        if is_convert_hdr10 and video_encoder == "libx265":
            x265_opts = [
                "hdr10=1", "hdr10-opt=1",
                "colorprim=bt2020", "transfer=smpte2084", "colormatrix=bt2020nc",
                f"master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L({hdr_peak}0000,1)",
                f"max-cll={hdr_peak},{int(hdr_peak * 0.4)}"
            ]
            cmd_encode.extend(["-x265-params", ":".join(x265_opts)])
        else:
            x265_hdr = ColorPipeline.build_x265_hdr_params(color_info)
            if x265_hdr and video_encoder == "libx265":
                cmd_encode.extend(x265_hdr)

        if output_duration_sec is None and fps > 0 and total_frames > 0:
            output_duration_sec = total_frames / fps

        mux_plan = DirectFinalMux.build_output_plan(
            audio_streams=audio_streams or meta.audio_streams,
            output_container=DirectFinalMux.output_container_for_path(output_path),
            playback_target=playback_target,
            preserve_audio=preserve_audio,
            source_input_index=1,
            output_duration_sec=output_duration_sec,
            map_chapters=map_chapters,
        )
        cmd_encode.extend(mux_plan.ffmpeg_args)
        cmd_encode.append(str(output_path))

        # Launch decode & encode processes using TemporaryFiles for stderr to eliminate OS pipe buffer deadlocks
        with tempfile.TemporaryFile() as decode_err_file, tempfile.TemporaryFile() as encode_err_file:
            proc_decode = subprocess.Popen(cmd_decode, stdout=subprocess.PIPE, stderr=decode_err_file)
            proc_encode = subprocess.Popen(cmd_encode, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=encode_err_file)

            frame_bytes = src_w * src_h * 3 * 2  # 16-bit RGB = 6 bytes per pixel
            frame_idx = 0
            cancelled = False

            try:
                while True:
                    if cancel_event and cancel_event.is_set():
                        cancelled = True
                        proc_decode.kill()
                        proc_encode.kill()
                        break

                    raw_data = proc_decode.stdout.read(frame_bytes)
                    if not raw_data or len(raw_data) < frame_bytes:
                        break  # End of video stream

                    # Load frame as 16-bit uint16
                    frame_16 = np.frombuffer(raw_data, dtype=np.uint16).reshape((src_h, src_w, 3))
                    HighBitDepthFramePipeline.assert_high_bit_dtype(frame_16, f"Frame {frame_idx}")

                    # Restore ROI in source domain
                    restored_16 = HighBitDepthFramePipeline.restore_reverse_alpha_16bit(
                        frame_16=frame_16,
                        mask_roi=mask_roi,
                        alpha_map=alpha_map,
                        logo_template_norm=logo_template,
                        color_info=color_info,
                        restoration_domain=restoration_domain,
                        alpha_gain=alpha_gain
                    )

                    # Optional SDR -> HDR10 Inverse Tone Mapping Engine
                    if is_convert_hdr10 and tone_mapper is not None:
                        is_cut = (frame_idx in scene_cuts) or (frame_idx == 0)
                        # Normalize 16-bit restored frame to float32 BT.709 linear
                        norm_16 = restored_16.astype(np.float32) / 65535.0
                        linear_709 = ColorPipeline.bt709_eotf(norm_16)
                        
                        # Map linear SDR to PQ HDR10 code values
                        pq_hdr = tone_mapper.map_sdr_to_hdr_frame(
                            rgb_sdr_linear=linear_709,
                            style=hdr_style,
                            target_peak_nits=hdr_peak,
                            is_scene_cut=is_cut
                        )
                        final_frame_16 = (pq_hdr * 65535.0).astype(np.uint16)
                    else:
                        final_frame_16 = restored_16

                    # Write restored 16-bit frame into encode pipe
                    proc_encode.stdin.write(final_frame_16.tobytes())
                    frame_idx += 1

                    if progress_callback and (frame_idx % 2 == 0 or frame_idx == total_frames):
                        progress_callback(frame_idx, total_frames)

            finally:
                if proc_encode.stdin:
                    try:
                        proc_encode.stdin.close()
                    except Exception:
                        pass
                proc_decode.wait()
                proc_encode.wait()

            if cancelled:
                output_path.unlink(missing_ok=True)
                raise RuntimeError("Job cancelled by user.")

            if proc_encode.returncode != 0:
                encode_err_file.seek(0)
                err = encode_err_file.read().decode(errors="ignore")
                raise RuntimeError(f"FFmpeg high-bit encoder failed (code {proc_encode.returncode}): {err}")

        return output_path

