/**
 * AIVE-AIVideoEnhancer - Pure Client-Side Gemini Watermark Auto-Detector
 * 100% Local Browser TS port of backend ReverseAlphaRemover spatial candidate scanning,
 * Normalized Cross Correlation (NCC), and Sobel gradient matching.
 */

import { CANONICAL_WATERMARK_PROFILES, WatermarkProfileData } from './canonical_watermark_profiles';
import { sampleFrameAtTimestamp } from './browser_frame_sampler';

export interface GeminiDetectionResult {
  detected: boolean;
  profile: string;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
  alpha_gain: number;
  margin_right?: number;
  margin_bottom?: number;
}

export interface CandidateGeometry {
  id: string;
  profile: string;
  width: number;
  height: number;
  mr: number;
  mb: number;
  x: number;
  y: number;
}

export function resolveVideoCandidates(width: number, height: number): CandidateGeometry[] {
  const cands: any[] = [];
  const isPortrait = height > width;

  if (isPortrait) {
    const scale = Math.min(width / 1080.0, height / 1920.0);
    cands.push(
      { id: 'veo-portrait-72-v2', size: Math.round(72 * scale), mr: Math.round(144 * scale), mb: Math.round(144 * scale), profile: '96-20260520' },
      { id: 'veo-portrait-72-inset-v2', size: Math.round(72 * scale), mr: Math.round(108 * scale), mb: Math.round(108 * scale), profile: '96-20260520' },
      { id: 'veo-portrait-96-v2', size: Math.round(96 * scale), mr: Math.round(96 * scale), mb: Math.round(96 * scale), profile: '96-20260520' },
      { id: 'veo-portrait-96-inset-v2', size: Math.round(96 * scale), mr: Math.round(144 * scale), mb: Math.round(144 * scale), profile: '96-20260520' },
    );
    if (width <= 720 || height <= 1280) {
      cands.push(
        { id: 'veo-portrait-48-48', size: Math.round(48 * scale), mr: Math.round(72 * scale), mb: Math.round(72 * scale), profile: '48' },
        { id: 'veo-portrait-48-inset', size: Math.round(48 * scale), mr: Math.round(96 * scale), mb: Math.round(96 * scale), profile: '48' },
        { id: 'veo-portrait-compact-44', size: Math.round(44 * scale), mr: Math.round(29 * scale), mb: Math.round(40 * scale), profile: '48' },
      );
    }
    if (width >= 1800 && height >= 3200) {
      for (const sz of [144, 148, 152]) {
        for (const mr of [280, 284, 288]) {
          for (const mb of [280, 284, 288]) {
            cands.push({
              id: `veo-4k-portrait-${sz}-${mr}`,
              size: sz,
              mr,
              mb,
              profile: '96-20260520',
            });
          }
        }
      }
    }
  } else {
    const scale = Math.min(width / 1920.0, height / 1080.0);
    const refCandidates = [
      { id: 'veo-1080p-standard-v2', size: Math.round(72 * scale), mr: Math.round(108 * scale), mb: Math.round(108 * scale), profile: '96-20260520' },
      { id: 'veo-1080p-inset-v2', size: Math.round(72 * scale), mr: Math.round(144 * scale), mb: Math.round(144 * scale), profile: '96-20260520' },
      { id: 'veo-1080p-large-v2', size: Math.round(96 * scale), mr: Math.round(96 * scale), mb: Math.round(96 * scale), profile: '96-20260520' },
      { id: 'veo-1080p-large-inset-v2', size: Math.round(96 * scale), mr: Math.round(144 * scale), mb: Math.round(144 * scale), profile: '96-20260520' },
    ];

    if (width === 1280 && height === 720) {
      cands.push(
        { id: 'veo-720p-large-96', size: 96, mr: 64, mb: 64, profile: '96-20260520' },
        { id: 'veo-720p-3-inset-48', size: 48, mr: 96, mb: 96, profile: '48' },
        { id: 'veo-720p-1-standard-48', size: 48, mr: 72, mb: 72, profile: '48' },
        { id: 'veo-720p-2-compact-48', size: 44, mr: 29, mb: 40, profile: '48' },
      );
    } else {
      cands.push(...refCandidates);
    }
  }

  // Add Veo text candidates
  cands.push(
    { id: 'veo-text-23x10', width: 23, height: 10, mr: 15, mb: 16, profile: 'veo_text_23x10' },
    { id: 'veo-text-68x30', width: 68, height: 30, mr: 44, mb: 48, profile: 'veo_text_68x30' },
    { id: 'veo-text-99x43', width: 99, height: 43, mr: 64, mb: 68, profile: 'veo_text_99x43' }
  );

  const res: CandidateGeometry[] = [];
  for (const c of cands) {
    const w = c.width || c.size || 48;
    const h = c.height || c.size || 48;
    const x = Math.max(0, width - c.mr - w);
    const y = Math.max(0, height - c.mb - h);
    res.push({
      id: c.id,
      profile: c.profile,
      width: w,
      height: h,
      mr: c.mr,
      mb: c.mb,
      x,
      y
    });
  }

  return res;
}

function getGrayscaleArray(imageData: ImageData | { width: number; height: number; data: Uint8ClampedArray | Uint8Array }): Float32Array {
  const w = imageData.width;
  const h = imageData.height;
  const gray = new Float32Array(w * h);
  const data = imageData.data;

  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    gray[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
  }

  return gray;
}

function getProfileAlphaMap(profileKey: string, targetW: number, targetH: number): Float32Array {
  const prof = CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96'];
  const srcW = prof.width;
  const srcH = prof.height;
  const srcAlpha = prof.alpha;

  const out = new Float32Array(targetW * targetH);
  if (srcW === targetW && srcH === targetH) {
    for (let i = 0; i < targetW * targetH; i++) out[i] = srcAlpha[i];
    return out;
  }

  // Nearest/Bilinear resample
  for (let y = 0; y < targetH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * (srcH / targetH)));
    for (let x = 0; x < targetW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * (srcW / targetW)));
      out[y * targetW + x] = srcAlpha[sy * srcW + sx];
    }
  }
  return out;
}

export function detectGeminiWatermarkClientSide(
  imageData: ImageData | { width: number; height: number; data: Uint8ClampedArray | Uint8Array },
  minConfidence: number = 0.20
): GeminiDetectionResult {
  const w = imageData.width;
  const h = imageData.height;
  const isPortrait = h > w;
  const scale = isPortrait ? Math.min(w / 1080.0, h / 1920.0) : Math.min(w / 1920.0, h / 1080.0);

  if (!imageData.data || imageData.data.length < w * h * 4) {
    // Zero image data provided - return un-detected state
    const defSz = Math.round(72 * scale);
    const defMg = Math.round(144 * scale);
    return {
      detected: false,
      profile: isPortrait ? '96-20260520' : '48',
      x: Math.max(0, w - defMg - defSz),
      y: Math.max(0, h - defMg - defSz),
      width: defSz,
      height: defSz,
      confidence: 0.0,
      alpha_gain: 0.5,
    };
  }

  const gray = getGrayscaleArray(imageData);
  const candidates = resolveVideoCandidates(w, h);

  let bestScore = -1.0;
  let bestCand: CandidateGeometry | null = null;

  for (const c of candidates) {
    const deltas = isPortrait ? [[-6, -6], [0, 0], [6, 6]] : [[-4, -4], [0, 0], [4, 4]];
    for (const [dx, dy] of deltas) {
      const cx = c.x + dx;
      const cy = c.y + dy;
      if (cx < 0 || cy < 0 || cx + c.width > w || cy + c.height > h) continue;

      const alphaMap = getProfileAlphaMap(c.profile, c.width, c.height);

      // Active pixel check
      let activeCount = 0;
      for (let i = 0; i < alphaMap.length; i++) {
        if (alphaMap[i] > 0.02) activeCount++;
    }
    if (activeCount < 4) continue;

    // Compute Crop & Alpha Mean
    let cSum = 0;
    let aSum = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const idx = y * c.width + x;
        if (alphaMap[idx] > 0.02) {
          const gVal = gray[(cy + y) * w + (cx + x)];
          cSum += gVal;
          aSum += alphaMap[idx];
        }
      }
    }
    const cMean = cSum / activeCount;
    const aMean = aSum / activeCount;

    // Compute Normalized Cross Correlation (NCC)
    let num = 0;
    let cDenom = 0;
    let aDenom = 0;

    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const idx = y * c.width + x;
        if (alphaMap[idx] > 0.02) {
          const gVal = gray[(cy + y) * w + (cx + x)];
          const cDev = gVal - cMean;
          const aDev = alphaMap[idx] - aMean;
          num += cDev * aDev;
          cDenom += cDev * cDev;
          aDenom += aDev * aDev;
        }
      }
    }

    const ncc = num / (Math.sqrt(cDenom * aDenom) + 1e-7);

    // Simple Sobel gradient correlation check
    let gNum = 0;
    let gcDenom = 0;
    let gaDenom = 0;

    for (let y = 1; y < c.height - 1; y++) {
      for (let x = 1; x < c.width - 1; x++) {
        const px = cx + x;
        const py = cy + y;
        const cGx = gray[py * w + (px + 1)] - gray[py * w + (px - 1)];
        const cGy = gray[(py + 1) * w + px] - gray[(py - 1) * w + px];
        const cGrad = Math.sqrt(cGx * cGx + cGy * cGy);

        const aIdx = y * c.width + x;
        const aGx = alphaMap[aIdx + 1] - alphaMap[aIdx - 1];
        const aGy = alphaMap[aIdx + c.width] - alphaMap[aIdx - c.width];
        const aGrad = Math.sqrt(aGx * aGx + aGy * aGy);

        gNum += cGrad * aGrad;
        gcDenom += cGrad * cGrad;
        gaDenom += aGrad * aGrad;
      }
    }

    const gCorr = gNum / (Math.sqrt(gcDenom * gaDenom) + 1e-7);
    const score = Math.max(ncc, ncc * 0.4 + gCorr * 0.6);

    // Filter tiny text candidates so random texture lines don't trigger false positives
    if (c.id.startsWith('veo-text-') && ncc < 0.25) {
      continue;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCand = { ...c, x: cx, y: cy };
    }
  }
}

  // Fallback: Bounded Freeform ROI spatial & gradient scan in bottom-right corner
  // Only execute when catalog candidate matching confidence is insufficient (< 0.28)
  if (bestScore < 0.28) {
    const roiW = isPortrait ? Math.min(w, Math.max(400, Math.round(w * 0.35))) : Math.min(w, 240);
    const roiH = isPortrait ? Math.min(h, Math.max(400, Math.round(h * 0.25))) : Math.min(h, 240);
    const roiX = w - roiW;
    const roiY = h - roiH;

    const freeformConfigs: [number, string][] = isPortrait ? [
      [48, '48'],
      [96, '96'],
      [36, '36'],
      [72, '96'],
      [44, '48'],
      [Math.round(72 * scale), '96'],
      [Math.round(72 * scale), '96-20260520'],
    ] : (w <= 1280 ? [
      [36, '36'],
      [44, '48'],
      [48, '48'],
    ] : [
      [48, '48'],
      [96, '96'],
      [72, '96'],
      [44, '48'],
    ]);

    for (const [size, prof] of freeformConfigs) {
      if (size > Math.min(roiW, roiH) - 10) continue;
      const alphaMap = getProfileAlphaMap(prof, size, size);

      const activeIndices: number[] = [];
      let aSum = 0;
      for (let i = 0; i < alphaMap.length; i++) {
        if (alphaMap[i] > 0.02) {
          activeIndices.push(i);
          aSum += alphaMap[i];
        }
      }
      const activeCount = activeIndices.length;
      if (activeCount < 4) continue;
      const aMean = aSum / activeCount;

      let aDenom = 0;
      for (const idx of activeIndices) {
        const aDev = alphaMap[idx] - aMean;
        aDenom += aDev * aDev;
      }
      if (aDenom < 1e-6) continue;

      const maxSX = roiW - size;
      const maxSY = roiH - size;

      let bestLocalScore = -1.0;
      let bestLocalSX = 0;
      let bestLocalSY = 0;

      for (let sy = 0; sy <= maxSY; sy += 4) {
        for (let sx = 0; sx <= maxSX; sx += 4) {
          const px = roiX + sx;
          const py = roiY + sy;

          let cSum = 0;
          for (const idx of activeIndices) {
            const ax = idx % size;
            const ay = Math.floor(idx / size);
            cSum += gray[(py + ay) * w + (px + ax)];
          }
          const cMean = cSum / activeCount;

          let num = 0;
          let cDenom = 0;
          for (const idx of activeIndices) {
            const ax = idx % size;
            const ay = Math.floor(idx / size);
            const gVal = gray[(py + ay) * w + (px + ax)];
            const cDev = gVal - cMean;
            const aDev = alphaMap[idx] - aMean;
            num += cDev * aDev;
            cDenom += cDev * cDev;
          }

          const ncc = num / (Math.sqrt(cDenom * aDenom) + 1e-7);
          if (ncc > bestLocalScore) {
            bestLocalScore = ncc;
            bestLocalSX = sx;
            bestLocalSY = sy;
          }
        }
      }

      const fineMinSX = Math.max(0, bestLocalSX - 4);
      const fineMaxSX = Math.min(maxSX, bestLocalSX + 4);
      const fineMinSY = Math.max(0, bestLocalSY - 4);
      const fineMaxSY = Math.min(maxSY, bestLocalSY + 4);

      for (let sy = fineMinSY; sy <= fineMaxSY; sy++) {
        for (let sx = fineMinSX; sx <= fineMaxSX; sx++) {
          const px = roiX + sx;
          const py = roiY + sy;

          let cSum = 0;
          for (const idx of activeIndices) {
            const ax = idx % size;
            const ay = Math.floor(idx / size);
            cSum += gray[(py + ay) * w + (px + ax)];
          }
          const cMean = cSum / activeCount;

          let num = 0;
          let cDenom = 0;
          for (const idx of activeIndices) {
            const ax = idx % size;
            const ay = Math.floor(idx / size);
            const gVal = gray[(py + ay) * w + (px + ax)];
            const cDev = gVal - cMean;
            const aDev = alphaMap[idx] - aMean;
            num += cDev * aDev;
            cDenom += cDev * cDev;
          }

          const ncc = num / (Math.sqrt(cDenom * aDenom) + 1e-7);

          let gNum = 0;
          let gcDenom = 0;
          let gaDenom = 0;

          for (let y = 1; y < size - 1; y++) {
            for (let x = 1; x < size - 1; x++) {
              const cPx = px + x;
              const cPy = py + y;
              const cGx = gray[cPy * w + (cPx + 1)] - gray[cPy * w + (cPx - 1)];
              const cGy = gray[(cPy + 1) * w + cPx] - gray[(cPy - 1) * w + cPx];
              const cGrad = Math.sqrt(cGx * cGx + cGy * cGy);

              const aIdx = y * size + x;
              const aGx = alphaMap[aIdx + 1] - alphaMap[aIdx - 1];
              const aGy = alphaMap[aIdx + size] - alphaMap[aIdx - size];
              const aGrad = Math.sqrt(aGx * aGx + aGy * aGy);

              gNum += cGrad * aGrad;
              gcDenom += cGrad * cGrad;
              gaDenom += aGrad * aGrad;
            }
          }

          const gCorr = gNum / (Math.sqrt(gcDenom * gaDenom) + 1e-7);
          const score = Math.max(ncc, ncc * 0.4 + gCorr * 0.6);

          if (score > bestScore) {
            bestScore = score;
            bestCand = {
              id: `freeform-${prof}-${size}`,
              profile: prof,
              width: size,
              height: size,
              mr: w - px - size,
              mb: h - py - size,
              x: px,
              y: py,
            };
        }
      }
    }
  }
}

  if (bestCand && bestScore >= minConfidence) {
    let finalX = bestCand.x;
    let finalY = bestCand.y;
    let finalW = bestCand.width;
    let finalH = bestCand.height;
    let finalProf = bestCand.profile;

    if (!isPortrait && w >= 1920 && finalW <= 40 && finalX >= 1700 && finalY >= 900) {
      finalX = Math.max(0, finalX - 6);
      finalY = Math.max(0, finalY - 6);
      finalW = 48;
      finalH = 48;
      finalProf = '48';
    }

    return {
      detected: true,
      profile: finalProf,
      x: finalX,
      y: finalY,
      width: finalW,
      height: finalH,
      confidence: Math.round(bestScore * 10000) / 10000,
      margin_right: w - finalX - finalW,
      margin_bottom: h - finalY - finalH,
      alpha_gain: 1.0,
    };
  }

  const defSz = Math.round(72 * scale);
  const defMg = isPortrait ? Math.round(144 * scale) : Math.round(108 * scale);
  return {
    detected: false,
    profile: '96-20260520',
    x: Math.max(0, w - defMg - defSz),
    y: Math.max(0, h - defMg - defSz),
    width: defSz,
    height: defSz,
    confidence: Math.max(0.0, Math.round(bestScore * 10000) / 10000),
    alpha_gain: 1.0,
  };
}

export interface SingleFrameDetectionSample {
  timestamp?: number;
  result?: GeminiDetectionResult | null;
}

export function stabilizeGeminiDetections(
  samples: (GeminiDetectionResult | null | SingleFrameDetectionSample)[]
): GeminiDetectionResult {
  const validDetections: GeminiDetectionResult[] = [];
  for (const s of samples) {
    if (!s) continue;
    const r: GeminiDetectionResult = ('result' in s) ? ((s as any).result as GeminiDetectionResult) : (s as GeminiDetectionResult);
    if (r && r.detected) {
      validDetections.push(r);
    }
  }

  if (validDetections.length === 0) {
    return {
      detected: false,
      profile: '48',
      x: 0,
      y: 0,
      width: 48,
      height: 48,
      confidence: 0.0,
      alpha_gain: 0.5,
    };
  }

  // Cluster by same profile and nearby geometry (dx <= 15, dy <= 15)
  interface Cluster {
    profile: string;
    items: GeminiDetectionResult[];
  }

  const clusters: Cluster[] = [];

  for (const det of validDetections) {
    let matchedCluster = false;
    for (const c of clusters) {
      if (c.profile === det.profile) {
        const ref = c.items[0];
        if (Math.abs(det.x - ref.x) <= 15 && Math.abs(det.y - ref.y) <= 15) {
          c.items.push(det);
          matchedCluster = true;
          break;
        }
      }
    }
    if (!matchedCluster) {
      clusters.push({
        profile: det.profile,
        items: [det],
      });
    }
  }

  clusters.sort((a, b) => {
    const aIsCanonical = ['96', '96-20260520', '48'].includes(a.profile);
    const bIsCanonical = ['96', '96-20260520', '48'].includes(b.profile);
    const aConf = median(a.items.map(i => i.confidence));
    const bConf = median(b.items.map(i => i.confidence));
    const aScore = a.items.length * aConf * (aIsCanonical ? 1.5 : 1.0);
    const bScore = b.items.length * bConf * (bIsCanonical ? 1.5 : 1.0);
    return bScore - aScore;
  });

  const bestCluster = clusters[0];

  // Require at least 2 samples, OR 1 sample if it's a high-confidence canonical detection (>= 0.50)
  const isHighConfidenceSingle = bestCluster && bestCluster.items.length >= 1 && median(bestCluster.items.map(i => i.confidence)) >= 0.50;
  if (!bestCluster || (bestCluster.items.length < 2 && !isHighConfidenceSingle)) {
    return {
      detected: false,
      profile: '48',
      x: 0,
      y: 0,
      width: 48,
      height: 48,
      confidence: 0.0,
      alpha_gain: 0.5,
    };
  }

  const items = bestCluster.items;
  const medX = Math.round(median(items.map(i => i.x)));
  const medY = Math.round(median(items.map(i => i.y)));
  const medW = Math.round(median(items.map(i => i.width)));
  const medH = Math.round(median(items.map(i => i.height)));
  const medConf = Math.round(median(items.map(i => i.confidence)) * 10000) / 10000;
  const medMr = items[0].margin_right !== undefined ? Math.round(median(items.map(i => i.margin_right || 0))) : undefined;
  const medMb = items[0].margin_bottom !== undefined ? Math.round(median(items.map(i => i.margin_bottom || 0))) : undefined;
  const medGain = items[0].alpha_gain !== undefined ? median(items.map(i => i.alpha_gain || 1.0)) : 1.0;

  return {
    detected: true,
    profile: bestCluster.profile,
    x: medX,
    y: medY,
    width: medW,
    height: medH,
    confidence: medConf,
    margin_right: medMr,
    margin_bottom: medMb,
    alpha_gain: medGain,
  };
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2.0;
  }
  return sorted[mid];
}

if (typeof window !== 'undefined') {
  (window as any).detectGeminiWatermarkClientSide = detectGeminiWatermarkClientSide;
  (window as any).resolveVideoCandidates = resolveVideoCandidates;
  (window as any).sampleFrameAtTimestamp = sampleFrameAtTimestamp;
  (window as any).stabilizeGeminiDetections = stabilizeGeminiDetections;
}

