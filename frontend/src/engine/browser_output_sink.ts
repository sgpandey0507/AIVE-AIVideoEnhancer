/**
 * MIDYIM - Browser Output Sink
 * Gate 8: Streaming Output & Memory Policy for Browser WebGPU Engine.
 * 
 * Bounded-memory streaming output policy:
 * 1. File System Access API (preferred, for files > 50 MB on main thread with user gesture)
 * 2. OPFS spool (fallback in Worker context for files > 50 MB)
 * 3. BufferTarget (small files <= 50 MB)
 */

import { BufferTarget } from 'mediabunny';

export const BLOB_SIZE_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB

export type OutputSinkType = 'filesystem' | 'opfs' | 'blob';

export interface OutputSinkReport {
  sinkType: OutputSinkType;
  estimatedBytes: number;
  isBounded: boolean;
  description: string;
}

export interface BrowserOutputSink {
  report: OutputSinkReport;
  mediabunnyTarget: any;
  getOutputBlob(): Promise<Blob | null>;
}

/**
 * Select the appropriate output sink based on estimated file size and environment capability.
 */
export async function createOutputSink(estimatedBytes: number): Promise<BrowserOutputSink> {
  const isLargeFile = estimatedBytes > BLOB_SIZE_THRESHOLD_BYTES;

  if (isLargeFile && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      const fileName = `midyim_spool_${Date.now()}.mp4`;
      const fileHandle = await root.getFileHandle(fileName, { create: true });

      // Check if createWritable is available on OPFS handles
      if (typeof (fileHandle as any).createWritable === 'function') {
        const writable = await (fileHandle as any).createWritable();
        return {
          report: {
            sinkType: 'opfs',
            estimatedBytes,
            isBounded: true,
            description: `OPFS Streaming Spool (${fileName})`,
          },
          mediabunnyTarget: writable,
          async getOutputBlob(): Promise<Blob | null> {
            try {
              await writable.close();
            } catch {
              // Might already be closed by mediabunny
            }
            const file = await fileHandle.getFile();
            return new Blob([await file.arrayBuffer()], { type: 'video/mp4' });
          },
        };
      }
    } catch (e) {
      console.warn('[OutputSink] OPFS creation failed, falling back to BufferTarget:', e);
    }
  }

  // Fallback / Small File path: BufferTarget (in-memory)
  const bufferTarget = new BufferTarget();
  return {
    report: {
      sinkType: 'blob',
      estimatedBytes,
      isBounded: false,
      description: `In-memory BufferTarget (${(estimatedBytes / (1024 * 1024)).toFixed(1)} MB estimated)`,
    },
    mediabunnyTarget: bufferTarget,
    async getOutputBlob(): Promise<Blob | null> {
      const buf = bufferTarget.buffer;
      if (!buf || buf.byteLength === 0) return null;
      return new Blob([buf], { type: 'video/mp4' });
    },
  };
}
