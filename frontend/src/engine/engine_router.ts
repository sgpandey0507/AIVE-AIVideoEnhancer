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

  const isBrowserGPUCapable = capabilities?.has_webgpu && capabilities?.has_webcodecs_decoder;

  if (requestedEngine === 'browser_webgpu') {
    if (isBrowserGPUCapable) {
      return {
        engine: 'browser_webgpu',
        is_fallback: false,
        reason: 'Browser Client Engine active with local WebGPU hardware acceleration.',
      };
    } else {
      // BLOCKER 14: NO SILENT FALLBACK TO SERVER
      return {
        engine: 'browser_webgpu',
        is_fallback: false,
        reason: capabilities?.reason || 'Browser WebGPU or WebCodecs is unsupported in this browser environment.',
      };
    }
  }

  // AUTO Mode
  if (isBrowserGPUCapable) {
    return {
      engine: 'browser_webgpu',
      is_fallback: false,
      reason: 'Auto Mode selected Browser WebGPU Engine (Hardware Acceleration Detected).',
    };
  } else {
    return {
      engine: 'server',
      is_fallback: false,
      reason: 'Auto Mode selected Server Native Engine.',
    };
  }
}
