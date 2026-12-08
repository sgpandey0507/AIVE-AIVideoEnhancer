import { ProcessingEngine, WebGPUCapabilityResult } from '../types';

export interface ResolvedEngineChoice {
  engine: 'browser_webgpu' | 'server';
  is_fallback: boolean;
  reason: string;
}

export function resolveProcessingEngine(
  requestedEngine: ProcessingEngine = 'auto',
  capabilities: WebGPUCapabilityResult | null
): ResolvedEngineChoice {
  if (requestedEngine === 'server') {
    return {
      engine: 'server',
      is_fallback: false,
      reason: 'Server Native Engine explicitly selected by user.',
    };
  }

  const isBrowserGPUCapable = Boolean(
    capabilities?.has_webgpu &&
    capabilities?.has_webcodecs_decoder &&
    capabilities?.has_webcodecs_encoder &&
    capabilities?.release1_chrome_supported !== false &&
    capabilities?.has_h264_encoder !== false
  );

  if (requestedEngine === 'browser_webgpu') {
    if (isBrowserGPUCapable) {
      return {
        engine: 'browser_webgpu',
        is_fallback: false,
        reason: 'Browser Local active in supported Google Chrome with local WebGPU hardware acceleration.',
      };
    } else {
      // BLOCKER 14: NO SILENT FALLBACK TO SERVER
      return {
        engine: 'browser_webgpu',
        is_fallback: false,
        reason: capabilities?.reason || 'Browser WebGPU, WebCodecs decoding, or WebCodecs encoding is unsupported in this browser environment.',
      };
    }
  }

  // AUTO Mode
  if (isBrowserGPUCapable) {
    return {
      engine: 'browser_webgpu',
      is_fallback: false,
      reason: 'Auto Mode selected Browser Local in supported Google Chrome.',
    };
  } else {
    return {
      engine: 'server',
      is_fallback: false,
      reason: 'Auto Mode selected Server Native Engine.',
    };
  }
}
