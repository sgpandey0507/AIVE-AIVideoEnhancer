/**
 * AIVE-AIVideoEnhancer - Browser WebGPU Engine Interface
 * Orchestrates off-main-thread WebCodecs + WebGPU execution via browser_worker.ts.
 */

import { MaskGeometry, ProcessingSettings, BrowserEngineProgress } from '../types';

export class BrowserWebGPUEngine {
  private worker: Worker | null = null;

  public async processVideoFile(
    file: File,
    maskGeom: MaskGeometry,
    settings: ProcessingSettings,
    onProgress?: (progress: BrowserEngineProgress) => void
  ): Promise<string> {
    const hdr = settings.browser_hdr_status;
    const highBitSource = Boolean(hdr && (hdr.source_is_hdr || hdr.source_bit_depth >= 10));
    const dynamicRangeMode = settings.dynamic_range_mode || 'preserve';
    const requestsSdrHighBitOutput = !highBitSource &&
      (dynamicRangeMode === 'enhanced_sdr' || dynamicRangeMode === 'convert_hdr10');

    // Native WebCodecs remains first choice for high-bit preservation. The
    // local x265 codec boundary is also used when an SDR source explicitly
    // requests 10-bit SDR or SDR→HDR10, because the normal browser worker is
    // intentionally an 8-bit H.264/HEVC path.
    if (
      hdr &&
      hdr.wasm_main10_fallback_available &&
      (requestsSdrHighBitOutput || (highBitSource && !hdr.preserve_supported))
    ) {
      try {
        const { processMain10WithWasmFallback } = await import('./browser_main10_wasm');
        const result = await processMain10WithWasmFallback(file, maskGeom, settings, onProgress);
        const blobUrl = URL.createObjectURL(result.blob);
        onProgress?.({
          current_frame: 100,
          total_frames: 100,
          percentage: 100,
          fps: 0,
          status: 'completed',
          message: `Local WebGPU + x265 WASM Main10 ${dynamicRangeMode === 'convert_hdr10' ? 'HDR10 conversion' : dynamicRangeMode === 'enhanced_sdr' ? 'Enhanced SDR' : 'preservation'} complete (${result.validation.profile}).`,
          blob_url: blobUrl,
        });
        return blobUrl;
      } catch (err: any) {
        console.error('[BrowserEngine] WASM Main10 execution failed:', err);
        const rawMessage = typeof err === 'string'
          ? err
          : err?.message || err?.error || (err ? String(err) : '');
        const message = rawMessage && rawMessage !== '[object Object]'
          ? rawMessage
          : 'Local WASM Main10 fallback failed.';
        onProgress?.({
          current_frame: 0,
          total_frames: 0,
          percentage: 0,
          fps: 0,
          status: 'failed',
          message,
          error_message: message,
        });
        throw new Error(message);
      }
    }

    return new Promise((resolve, reject) => {
      try {
        // Instantiate dedicated Web Worker for WebCodecs + WebGPU processing
        this.worker = new Worker(new URL('./browser_worker.ts', import.meta.url), {
          type: 'module',
        });

        this.worker.onmessage = (e: MessageEvent) => {
          const data = e.data;

          if (data.type === 'progress') {
            onProgress?.({
              current_frame: data.current_frame,
              total_frames: data.total_frames,
              percentage: data.percentage,
              fps: data.fps,
              status: 'processing',
              message: data.message,
            });
          } else if (data.type === 'completed') {
            const blobUrl = URL.createObjectURL(data.blob);
            onProgress?.({
              current_frame: 100,
              total_frames: 100,
              percentage: 100,
              fps: 0,
              status: 'completed',
              message: 'Local Browser WebGPU Restoration Complete!',
              blob_url: blobUrl,
            });
            this.cleanup();
            resolve(blobUrl);
          } else if (data.type === 'failed') {
            const errMessage = data.error || 'Browser WebGPU execution failed.';
            onProgress?.({
              current_frame: 0,
              total_frames: 0,
              percentage: 0,
              fps: 0,
              status: 'failed',
              message: errMessage,
              error_message: errMessage,
            });
            this.cleanup();
            reject(new Error(errMessage));
          }
        };

        this.worker.onerror = (err) => {
          const errMsg = err.message || 'Worker thread error.';
          onProgress?.({
            current_frame: 0,
            total_frames: 0,
            percentage: 0,
            fps: 0,
            status: 'failed',
            message: errMsg,
            error_message: errMsg,
          });
          this.cleanup();
          reject(new Error(errMsg));
        };

        this.worker.postMessage({
          file,
          maskGeometry: {
            rect: maskGeom.rect,
            dilation_px: maskGeom.dilation_px,
            feather_px: maskGeom.feather_px,
            ghost_suppression: maskGeom.ghost_suppression,
          },
          settings: {
            export_resolution: settings.export_resolution,
            export_scaler: settings.export_scaler,
            reverse_alpha_gain: settings.reverse_alpha_gain,
            reverse_alpha_profile: settings.reverse_alpha_profile,
            // Inpainting settings
            ai_provider: settings.ai_provider,
            is_gemini_watermark: settings.is_gemini_watermark,
            object_type: settings.object_type,
            temporal_recovery_window: settings.temporal_recovery_window,
            quality_mode: settings.quality_mode,
          },
        });

      } catch (err: any) {
        const message = err.message || 'Failed to initialize Browser WebGPU worker.';
        this.cleanup();
        reject(new Error(message));
      }
    });
  }

  // Legacy fallback method signature kept for interface compatibility
  public async processVideo(
    videoElement: HTMLVideoElement,
    maskGeom: MaskGeometry,
    settings: ProcessingSettings,
    onProgress?: (progress: BrowserEngineProgress) => void
  ): Promise<string> {
    throw new Error('Direct HTMLVideoElement processing is deprecated in V1. Use processVideoFile with local File.');
  }

  public abort(): void {
    if (this.worker) {
      console.log('[BrowserEngine] Aborting active WebGPU worker immediately');
      try {
        this.worker.postMessage({ type: 'abort' });
      } catch {}
      this.worker.terminate();
      this.worker = null;
    }
  }

  private cleanup() {
    this.abort();
  }
}
