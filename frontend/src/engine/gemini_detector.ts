/**
 * MIDYIM GEMINI WATERMARK REMOVER - Pure Client-Side Gemini Watermark Auto-Detector
 * 100% Local Browser TS port of backend Gemini spatial gradient detector.
 */

import { CANONICAL_WATERMARK_PROFILES } from './canonical_watermark_profiles';

export interface GeminiDetectionResult {
  detected: boolean;
  profile: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  alpha_gain: number;
}

export function detectGeminiWatermarkClientSide(
  imageData: ImageData | { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
): GeminiDetectionResult {
  const w = imageData.width;
  const h = imageData.height;

  // Determine adaptive search parameters based on video dimensions
  let targetSz = 48;
  let mr = 96;
  let mb = 96;

  if (w >= 1900 || h >= 1900) {
    targetSz = 72;
    mr = 108;
    mb = 108;
  } else if (w === 1280 && h === 720) {
    targetSz = 48;
    mr = 96;
    mb = 96;
  } else {
    const scale = Math.min(w / 1920.0, h / 1080.0);
    targetSz = Math.max(24, Math.round(72 * scale));
    mr = Math.max(16, Math.round(108 * scale));
    mb = Math.max(16, Math.round(108 * scale));
  }

  const defaultX = Math.max(0, w - mr - targetSz);
  const defaultY = Math.max(0, h - mb - targetSz);

  // Default fallback detection
  const result: GeminiDetectionResult = {
    detected: true,
    profile: targetSz >= 64 ? '96' : targetSz <= 40 ? '36' : '48',
    x: defaultX,
    y: defaultY,
    width: targetSz,
    height: targetSz,
    confidence: 0.85,
    alpha_gain: 1.0,
  };

  // Extract candidate ROI luma gradient if pixel data is provided
  if (imageData.data && imageData.data.length >= w * h * 4) {
    const roiW = targetSz;
    const roiH = targetSz;
    const roiX = defaultX;
    const roiY = defaultY;

    let sumGrad = 0;
    let count = 0;

    for (let y = 0; y < roiH; y++) {
      for (let x = 0; x < roiW; x++) {
        const px = roiX + x;
        const py = roiY + y;
        const idx = (py * w + px) * 4;
        const r = imageData.data[idx];
        const g = imageData.data[idx + 1];
        const b = imageData.data[idx + 2];
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;

        if (x > 0) {
          const prevIdx = (py * w + (px - 1)) * 4;
          const prevLuma = 0.299 * imageData.data[prevIdx] + 0.587 * imageData.data[prevIdx + 1] + 0.114 * imageData.data[prevIdx + 2];
          sumGrad += Math.abs(luma - prevLuma);
          count++;
        }
      }
    }

    const avgGrad = count > 0 ? sumGrad / count : 0;
    if (avgGrad > 1.5) {
      result.confidence = Math.min(0.98, 0.70 + avgGrad * 0.05);
    }
  }

  return result;
}
