import { WebGPUCapabilityResult, ProcessingEngine } from '../types';
import { detectBrowserReleasePolicy } from './browser_release_policy';

/**
 * Asynchronously probes browser WebGPU and WebCodecs hardware acceleration capabilities.
 */
export async function probeWebGPUCapabilities(): Promise<WebGPUCapabilityResult> {
  const browserPolicy = detectBrowserReleasePolicy();
  let hasWebGPU = false;
  let deviceName: string | undefined = undefined;
  let vendorName: string | undefined = undefined;

  // 1. Probe WebGPU
  if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        hasWebGPU = true;
        if ('info' in adapter && (adapter as any).info) {
          const info = (adapter as any).info;
          deviceName = info.device || info.architecture || 'GPU Hardware Accelerator';
          vendorName = info.vendor || 'Generic Vendor';
        } else {
          deviceName = 'WebGPU Compatible GPU';
        }
      }
    } catch {
      hasWebGPU = false;
    }
  }

  // 2. Probe WebCodecs Decoder & Encoder
  const hasDecoder = typeof window !== 'undefined' && 'VideoDecoder' in window && typeof window.VideoDecoder === 'function';
  const hasEncoder = typeof window !== 'undefined' && 'VideoEncoder' in window && typeof window.VideoEncoder === 'function';
  const hasAudioDecoder = typeof window !== 'undefined' && 'AudioDecoder' in window && typeof (window as any).AudioDecoder === 'function';
  const hasAudioEncoder = typeof window !== 'undefined' && 'AudioEncoder' in window && typeof (window as any).AudioEncoder === 'function';

  const testCodecs = [
    { name: 'H.264 (High Profile)', codec: 'avc1.640033' },
    { name: 'H.264 (Main Profile)', codec: 'avc1.4D401F' },
    { name: 'VP9', codec: 'vp09.00.41.08' },
    { name: 'HEVC / H.265', codec: 'hvc1.1.6.L93.B0' },
    { name: 'AV1', codec: 'av01.0.04M.08' },
  ];

  const supportedEncoders: string[] = [];

  if (hasEncoder) {
    for (const item of testCodecs) {
      try {
        const support = await (window as any).VideoEncoder.isConfigSupported({
          codec: item.codec,
          width: 1920,
          height: 1080,
          bitrate: 5_000_000,
          framerate: 30,
        });
        if (support.supported) {
          supportedEncoders.push(item.name);
        }
      } catch {
        // Codec not supported by this GPU/browser
      }
    }
  }

  const supportedAudioEncoders: string[] = [];
  if (hasAudioEncoder) {
    for (const item of [
      { name: 'AAC', codec: 'mp4a.40.2', bitrate: 192_000 },
      { name: 'Opus', codec: 'opus', bitrate: 160_000 },
    ]) {
      try {
        const support = await (window as any).AudioEncoder.isConfigSupported({
          codec: item.codec,
          sampleRate: 48_000,
          numberOfChannels: 2,
          bitrate: item.bitrate,
        });
        if (support.supported) supportedAudioEncoders.push(item.name);
      } catch {
        // Audio codec unavailable in this browser/platform.
      }
    }
  }

  const hasH264Encoder = supportedEncoders.some((name) => name.startsWith('H.264'));
  const hasCrossOriginIsolation = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const isBrowserGPUReady = Boolean(
    browserPolicy.release1_supported &&
    hasWebGPU &&
    hasDecoder &&
    hasEncoder &&
    hasH264Encoder
  );
  const recommendedEngine: ProcessingEngine = isBrowserGPUReady ? 'browser_webgpu' : 'server';

  return {
    has_webgpu: hasWebGPU,
    has_webcodecs_decoder: hasDecoder,
    has_webcodecs_encoder: hasEncoder,
    supported_encoders: supportedEncoders,
    has_webcodecs_audio_decoder: hasAudioDecoder,
    has_webcodecs_audio_encoder: hasAudioEncoder,
    supported_audio_encoders: supportedAudioEncoders,
    release1_chrome_supported: browserPolicy.release1_supported,
    browser_family: browserPolicy.family,
    browser_name: browserPolicy.displayName,
    has_cross_origin_isolation: hasCrossOriginIsolation,
    has_h264_encoder: hasH264Encoder,
    recommended_engine: recommendedEngine,
    device_name: deviceName,
    vendor_name: vendorName,
    reason: isBrowserGPUReady
      ? undefined
      : [
          !browserPolicy.release1_supported ? browserPolicy.reason || 'Release 1 requires Google Chrome' : null,
          !hasWebGPU ? 'WebGPU unavailable' : null,
          !hasDecoder ? 'WebCodecs VideoDecoder unavailable' : null,
          !hasEncoder ? 'WebCodecs VideoEncoder unavailable' : null,
          !hasH264Encoder ? 'H.264 WebCodecs encoder unavailable' : null,
        ].filter(Boolean).join(', '),
  };
}
