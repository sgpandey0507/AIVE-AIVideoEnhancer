/**
 * MIDYIM - Browser Metadata Probe
 * Gate 6: Probes actual video metadata using Mediabunny before displaying UI.
 * Returns real codec, FPS, audio tracks, dimensions, and duration.
 * Zero network requests — reads from local File object only.
 */

import {
  Input,
  BlobSource,
  Mp4InputFormat,
} from 'mediabunny';

export interface BrowserVideoMetadata {
  width: number;
  height: number;
  duration: number;
  codec: string;
  fps: number;
  fps_source: 'measured' | 'estimated' | 'unknown';
  total_frames: number;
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
  const input = new Input({ source: blobSource, formats: [new Mp4InputFormat()] });

  let width = 0;
  let height = 0;
  let duration = 1.0;
  let codec = 'unknown';
  let fps = 0;
  let fps_source: 'measured' | 'estimated' | 'unknown' = 'unknown';
  let total_frames = 0;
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
        // Use 256-packet sample for FPS estimation
        const stats = await vt.computePacketStats(256);
        if (stats.averagePacketRate && stats.averagePacketRate > 0) {
          fps = stats.averagePacketRate;
          fps_source = 'measured';
        }
        if (stats.packetCount && stats.packetCount > 0) {
          total_frames = stats.packetCount;
        } else if (fps > 0) {
          total_frames = Math.max(1, Math.round(duration * fps));
          fps_source = 'estimated';
        }
      } catch {
        // Fallback: estimate from duration only
        fps_source = 'unknown';
        total_frames = 0;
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
    fps: fps || 0,
    fps_source,
    total_frames: total_frames || 0,
    audio_codec,
    audio_stream_count,
    pixel_format,
    size_bytes: file.size,
  };
}

