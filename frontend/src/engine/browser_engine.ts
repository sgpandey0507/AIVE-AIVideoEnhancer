/**
 * MIDYIM GEMINI WATERMARK REMOVER - Browser WebGPU Engine Interface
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
          maskGeometry: maskGeom,
          settings,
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

  private cleanup() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
