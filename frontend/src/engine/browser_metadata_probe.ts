/**
 * AIVE-AIVideoEnhancer - Browser Metadata Probe
 * Gate 6: Probes actual video metadata using Mediabunny before displaying UI.
 * Returns real codec, FPS, audio tracks, dimensions, and duration.
 * Zero network requests — reads from local File object only.
 */

import {
  Input,
  BlobSource,
  ALL_FORMATS,
} from 'mediabunny';

export interface BrowserVideoMetadata {
  width: number;
  height: number;
  duration: number;
  codec: string;
  fps: number;
  fps_source: 'measured' | 'estimated' | 'unknown';
  total_frames: number;
  is_vfr: boolean;
  min_fps?: number;
  max_fps?: number;
  audio_codec: string | null;
  audio_stream_count: number;
  pixel_format: string;
  size_bytes: number;
}

/**
 * Probe a local video file's metadata using Mediabunny demuxer.
 * Only reads container metadata — does not decode frames.
 */
export async function probeBrowserVideoMetadata(file: File): Promise<BrowserVideoMetadata> {
  const blobSource = new BlobSource(file);
  const input = new Input({ source: blobSource, formats: ALL_FORMATS });

  let width = 0;
  let height = 0;
  let duration = 1.0;
  let codec = 'unknown';
  let fps = 0;
  let fps_source: 'measured' | 'estimated' | 'unknown' = 'unknown';
  let total_frames = 0;
  let is_vfr = false;
  let min_fps: number | undefined;
  let max_fps: number | undefined;
  let audio_codec: string | null = null;
  let audio_stream_count = 0;

  try {
    const videoTracks = await input.getVideoTracks();
    if (videoTracks && videoTracks.length > 0) {
      const vt = videoTracks[0];

      width = (await vt.getDisplayWidth()) || (await vt.getCodedWidth()) || 0;
      height = (await vt.getDisplayHeight()) || (await vt.getCodedHeight()) || 0;

      try {
        codec = (await vt.getCodecParameterString()) || 'unknown';
      } catch {
        codec = 'unknown';
      }

      try {
        duration = (await input.computeDuration()) || file.size / 1_000_000; // rough fallback
      } catch {
        duration = 1.0;
      }

      try {
        const frameMetrics = await vt.computeFrameRateMetrics();
        if (frameMetrics.bestGuessFrameRate && frameMetrics.bestGuessFrameRate > 0) {
          fps = frameMetrics.bestGuessFrameRate;
          fps_source = 'measured';
        }
        is_vfr = frameMetrics.underlyingFrameRate === null;
        min_fps = frameMetrics.minFrameRate > 0 ? frameMetrics.minFrameRate : undefined;
        max_fps = frameMetrics.maxFrameRate > 0 ? frameMetrics.maxFrameRate : undefined;
      } catch {
        // Fall back to packet-rate estimation below.
      }

      try {
        const stats = await vt.computePacketStats(256);
        if (fps <= 0 && stats.averagePacketRate && stats.averagePacketRate > 0) {
          fps = stats.averagePacketRate;
          fps_source = 'estimated';
        }
        if (stats.packetCount && stats.packetCount > 0) {
          total_frames = stats.packetCount;
        } else if (fps > 0) {
          total_frames = Math.max(1, Math.round(duration * fps));
        }
      } catch {
        if (fps > 0) total_frames = Math.max(1, Math.round(duration * fps));
      }
    }
  } catch (e) {
    console.warn('[BrowserMetadataProbe] Video track probe failed:', e);
  }

  try {
    const audioTracks = await input.getAudioTracks();
    if (audioTracks && audioTracks.length > 0) {
      audio_stream_count = audioTracks.length;
      try {
        audio_codec = await audioTracks[0].getCodec() || null;
      } catch {
        audio_codec = null;
      }
    }
  } catch {
    // No audio or probe failed
  }

  // Map mediabunny codec string to pixel_format hint
  // In browser, WebCodecs decode to RGBA; source is typically yuv420p for H.264
  const pixel_format = codec.toLowerCase().startsWith('avc') ? 'yuv420p' : 'unknown';

  return {
    width: width || 1920,
    height: height || 1080,
    duration: duration,
    codec,
    fps: fps > 0 ? fps : 30,
    fps_source,
    total_frames: total_frames > 0 ? total_frames : Math.max(1, Math.round(duration * (fps > 0 ? fps : 30))),
    is_vfr,
    min_fps,
    max_fps,
    audio_codec,
    audio_stream_count,
    pixel_format,
    size_bytes: file.size,
  };
}

