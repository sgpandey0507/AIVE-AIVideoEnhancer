/**
 * AIVE-AIVideoEnhancer - Browser Output Sink
 * Bounded-memory streaming output policy:
 * 1. OPFS / FileSystem Access streaming output via mediabunny StreamTarget
 * 2. BufferTarget for small in-memory files (<= threshold)
 */

import { Target, BufferTarget, StreamTarget } from 'mediabunny';

export const BLOB_SIZE_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MB default

export type OutputSinkType = 'filesystem' | 'opfs' | 'blob';

export interface OutputSinkReport {
  sinkType: OutputSinkType;
  estimatedBytes: number;
  isBounded: boolean;
  description: string;
}

export interface BrowserOutputSink {
  report: OutputSinkReport;
  mediabunnyTarget: Target;
  getOutputBlob(): Promise<Blob | null>;
}

/**
 * Cleanup stale AIVE spool files older than maxAgeMs (default 24h).
 */
export async function cleanupStaleOpfsFiles(maxAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
    return 0;
  }
  let cleanedCount = 0;
  const now = Date.now();
  try {
    const root = await navigator.storage.getDirectory();
    for await (const [name] of (root as any).entries()) {
      if (name.startsWith('aive_spool_')) {
        try {
          const tsStr = name.replace('aive_spool_', '').replace(/\.(mp4|mov)$/i, '');
          const fileTs = parseInt(tsStr, 10);
          if (!isNaN(fileTs) && (now - fileTs > maxAgeMs)) {
            await root.removeEntry(name);
            cleanedCount++;
          }
        } catch {
          // Skip if locked or in use by active job
        }
      }
    }
  } catch {
    // Ignore OPFS access errors
  }
  return cleanedCount;
}

/**
 * Select the appropriate output sink based on estimated file size and environment capability.
 * @param estimatedBytes Estimated output file size in bytes
 * @param thresholdBytes Optional threshold to force OPFS/streaming target for tests
 */
export async function createOutputSink(
  estimatedBytes: number,
  thresholdBytes = BLOB_SIZE_THRESHOLD_BYTES,
  container: 'mp4' | 'mov' = 'mp4',
): Promise<BrowserOutputSink> {
  // Clean up any stale OPFS files from previous runs
  cleanupStaleOpfsFiles().catch(() => {});

  const isLargeFile = estimatedBytes > thresholdBytes;

  if (isLargeFile && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.getDirectory) {
    try {
      const root = await navigator.storage.getDirectory();
      const fileName = `aive_spool_${Date.now()}.${container}`;
      const fileHandle = await root.getFileHandle(fileName, { create: true });

      if (typeof (fileHandle as any).createWritable === 'function') {
        const writable: WritableStream = await (fileHandle as any).createWritable();
        const streamTarget = new StreamTarget(writable, { chunked: true });

        return {
          report: {
            sinkType: 'opfs',
            estimatedBytes,
            isBounded: true,
            description: `OPFS Streaming Spool (${fileName})`,
          },
          mediabunnyTarget: streamTarget,
          async getOutputBlob(): Promise<Blob | null> {
            const file = await fileHandle.getFile();
            return file; // File inherits from Blob directly — zero ArrayBuffer memory copying!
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
      return new Blob([buf], { type: container === 'mov' ? 'video/quicktime' : 'video/mp4' });
    },
  };
}
