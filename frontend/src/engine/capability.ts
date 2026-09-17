import { WebGPUCapabilityResult, ProcessingEngine } from '../types';

/**
 * Asynchronously probes browser WebGPU and WebCodecs hardware acceleration capabilities.
 */
export async function probeWebGPUCapabilities(): Promise<WebGPUCapabilityResult> {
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

  const isBrowserGPUReady = hasWebGPU && hasDecoder && (hasEncoder || typeof MediaRecorder !== 'undefined');
  const recommendedEngine: ProcessingEngine = isBrowserGPUReady ? 'browser_webgpu' : 'server';

  return {
    has_webgpu: hasWebGPU,
    has_webcodecs_decoder: hasDecoder,
    has_webcodecs_encoder: hasEncoder,
    supported_encoders: supportedEncoders,
    recommended_engine: recommendedEngine,
    device_name: deviceName,
    vendor_name: vendorName,
  };
}
