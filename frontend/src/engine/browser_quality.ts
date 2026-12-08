import { ProcessingSettings, ResolvedEnhancementPlan, SourceQualityAnalysis, VideoMetadata } from '../types';
import { sampleFramesAtFractions } from './browser_frame_sampler';

type Rating = 'EXCELLENT' | 'GOOD' | 'FAIR' | 'POOR';

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const scoreToRating = (score: number): Rating => score >= 80 ? 'EXCELLENT' : score >= 60 ? 'GOOD' : score >= 40 ? 'FAIR' : 'POOR';
const metric = (score: number, details: string) => ({ score: Math.round(Math.max(0, Math.min(100, score))), rating: scoreToRating(score), details });

function luma(data: Uint8ClampedArray, i: number): number {
  return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
}

function analyzeFrame(img: ImageData) {
  const { width: w, height: h, data } = img;
  const sx = Math.max(1, Math.floor(w / 320));
  const sy = Math.max(1, Math.floor(h / 180));
  let n = 0;
  let lapEnergy = 0;
  let hfEnergy = 0;
  let blockEdge = 0;
  let blockEdgeN = 0;
  let innerEdge = 0;
  let innerEdgeN = 0;
  let lowGradient = 0;
  let repeatedLowGradient = 0;
  let lastY = -1;
  const hist = new Uint32Array(64);

  for (let y = sy; y < h - sy; y += sy) {
    for (let x = sx; x < w - sx; x += sx) {
      const idx = (y * w + x) * 4;
      const c = luma(data, idx);
      const l = luma(data, (y * w + (x - sx)) * 4);
      const r = luma(data, (y * w + (x + sx)) * 4);
      const u = luma(data, ((y - sy) * w + x) * 4);
      const d = luma(data, ((y + sy) * w + x) * 4);
      const lap = Math.abs(4 * c - l - r - u - d);
      lapEnergy += lap;
      hfEnergy += Math.abs(c - (l + r + u + d) / 4);
      const dx = Math.abs(c - l);
      const dy = Math.abs(c - u);
      if ((x % 8) <= sx || (y % 8) <= sy) {
        blockEdge += dx + dy;
        blockEdgeN += 2;
      } else {
        innerEdge += dx + dy;
        innerEdgeN += 2;
      }
      const grad = Math.max(dx, dy);
      if (grad < 2.5) {
        lowGradient++;
        if (lastY >= 0 && Math.abs(c - lastY) < 0.75) repeatedLowGradient++;
      }
      lastY = c;
      hist[Math.max(0, Math.min(63, Math.floor(c / 4)))]++;
      n++;
    }
  }

  let entropy = 0;
  if (n > 0) {
    for (const count of hist) {
      if (!count) continue;
      const p = count / n;
      entropy -= p * Math.log2(p);
    }
  }
  const edgeRatio = (blockEdge / Math.max(1, blockEdgeN)) / Math.max(0.25, innerEdge / Math.max(1, innerEdgeN));
  return {
    sharpness: lapEnergy / Math.max(1, n),
    noise: hfEnergy / Math.max(1, n),
    blockRatio: edgeRatio,
    banding: repeatedLowGradient / Math.max(1, lowGradient),
    entropy,
  };
}

function motionBetween(a: ImageData, b: ImageData): number {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const sx = Math.max(1, Math.floor(w / 160));
  const sy = Math.max(1, Math.floor(h / 90));
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y += sy) {
    for (let x = 0; x < w; x += sx) {
      const i = (y * a.width + x) * 4;
      const j = (y * b.width + x) * 4;
      sum += Math.abs(luma(a.data, i) - luma(b.data, j));
      n++;
    }
  }
  return sum / Math.max(1, n);
}

export async function analyzeBrowserVideoQuality(file: File, meta: Pick<VideoMetadata, 'width' | 'height' | 'duration' | 'fps' | 'size_bytes'>): Promise<SourceQualityAnalysis> {
  const fractions = meta.duration < 3 ? [0.3, 0.7] : [0.15, 0.5, 0.85];
  const frames = await sampleFramesAtFractions(file, fractions);
  if (!frames.length) {
    return {
      analyzed_at: new Date().toISOString(), frames_sampled: 0, grain_or_texture_uncertain: true,
      overall_quality_score: 70, content_type_hint: 'UNKNOWN',
    };
  }
  const per = frames.map(analyzeFrame);
  const avg = (key: keyof typeof per[number]) => per.reduce((s, x) => s + x[key], 0) / per.length;
  const motion = frames.length > 1 ? frames.slice(1).reduce((s, f, i) => s + motionBetween(frames[i], f), 0) / (frames.length - 1) : 0;

  const sharpRaw = avg('sharpness');
  const noiseRaw = avg('noise');
  const blockRaw = avg('blockRatio');
  const bandRaw = avg('banding');
  const entropyRaw = avg('entropy');
  const bpppf = meta.duration > 0 && meta.fps > 0 && meta.width > 0 && meta.height > 0
    ? (meta.size_bytes * 8) / Math.max(1, meta.duration * meta.fps * meta.width * meta.height)
    : undefined;

  const sharpScore = 100 * clamp01((sharpRaw - 2.5) / 18);
  const noiseScore = 100 * (1 - clamp01((noiseRaw - 1.8) / 18));
  const blockScore = 100 * (1 - clamp01((blockRaw - 1.05) / 1.4));
  const bandScore = 100 * (1 - clamp01((bandRaw - 0.25) / 0.65));
  const textureScore = 100 * clamp01((entropyRaw - 3.2) / 2.5);
  const bitrateScore = bpppf === undefined ? 70 : 100 * clamp01((bpppf - 0.015) / 0.11);
  const motionScore = 100 * (1 - clamp01(motion / 45));
  const grainUncertain = noiseRaw > 6 && entropyRaw > 4.4;

  const overall = 0.22 * sharpScore + 0.18 * noiseScore + 0.16 * blockScore + 0.14 * bandScore + 0.12 * textureScore + 0.18 * bitrateScore;
  const reasons: string[] = [];
  const deblockStrength = blockScore < 45 ? 0.75 : blockScore < 65 ? 0.45 : 0;
  const denoiseStrength = !grainUncertain && noiseScore < 45 ? 0.65 : !grainUncertain && noiseScore < 65 ? 0.35 : 0;
  const debandStrength = bandScore < 50 ? 0.65 : bandScore < 70 ? 0.35 : 0;
  const sharpenStrength = sharpScore < 45 ? 0.45 : sharpScore < 70 ? 0.22 : 0;
  if (deblockStrength) reasons.push('Compression block boundaries detected; light GPU deblocking recommended.');
  if (denoiseStrength) reasons.push('High-frequency noise detected; adaptive GPU denoise recommended.');
  if (debandStrength) reasons.push('Low-gradient quantization patterns detected; GPU debanding recommended.');
  if (sharpenStrength) reasons.push('Edge energy is low; post-process sharpening recommended.');
  if (grainUncertain) reasons.push('Fine texture may be intentional film grain; denoise should be conservative.');

  return {
    analyzed_at: new Date().toISOString(),
    frames_sampled: frames.length,
    blockiness: metric(blockScore, `8px boundary ratio ${blockRaw.toFixed(2)}×`),
    noise_grain: metric(noiseScore, `high-frequency residual ${noiseRaw.toFixed(2)}`),
    grain_or_texture_uncertain: grainUncertain,
    banding: metric(bandScore, `flat-gradient repetition ${(bandRaw * 100).toFixed(1)}%`),
    sharpness: metric(sharpScore, `Laplacian energy ${sharpRaw.toFixed(2)}`),
    motion_magnitude: metric(motionScore, `frame delta ${motion.toFixed(2)}`),
    texture_entropy: metric(textureScore, `luma entropy ${entropyRaw.toFixed(2)} bits`),
    bitrate_adequacy: metric(bitrateScore, bpppf === undefined ? 'bitrate density unavailable' : `${bpppf.toFixed(4)} bpppf`),
    bpppf,
    content_type_hint: motion > 18 ? 'HIGH_MOTION' : entropyRaw > 4.8 ? 'TEXTURED' : 'GENERAL',
    overall_quality_score: Math.round(overall),
    recommended_cleanup: {
      deblock_enabled: deblockStrength > 0,
      deblock_strength: deblockStrength,
      denoise_enabled: denoiseStrength > 0,
      denoise_strength: denoiseStrength,
      deband_enabled: debandStrength > 0,
      deband_strength: debandStrength,
      sharpen_enabled: sharpenStrength > 0,
      sharpen_strength: sharpenStrength,
      reasons,
    },
  };
}

function modeStrength(mode: ProcessingSettings['denoise_mode'], autoValue: number): number {
  if (!mode || mode === 'auto') return autoValue;
  if (mode === 'off') return 0;
  if (mode === 'light') return 0.25;
  if (mode === 'medium') return 0.5;
  return 0.8;
}

export function buildBrowserEnhancementPlan(meta: Pick<VideoMetadata, 'width' | 'height'>, qa: SourceQualityAnalysis | undefined, settings: ProcessingSettings): ResolvedEnhancementPlan {
  const cleanup = qa?.recommended_cleanup;
  const enabled = settings.enhancement_mode === 'tv_enhanced';
  const deblock = enabled ? modeStrength(settings.deblock_mode, cleanup?.deblock_strength || 0) : 0;
  let denoise = enabled ? modeStrength(settings.denoise_mode, cleanup?.denoise_strength || 0) : 0;
  const deband = enabled ? modeStrength(settings.deband_mode, cleanup?.deband_strength || 0) : 0;
  const sharpen = enabled ? modeStrength(settings.sharpen_mode, settings.export_sharpen ? (settings.sharpen_strength || 0.25) : (cleanup?.sharpen_strength || 0)) : 0;
  if (settings.grain_preservation !== false && qa?.grain_or_texture_uncertain && (!settings.denoise_mode || settings.denoise_mode === 'auto')) {
    denoise *= 0.25;
  }

  const res = settings.export_resolution || 'original';
  let targetW = meta.width;
  let targetH = meta.height;
  const landscape = meta.width >= meta.height;
  if (res === '4k' || res === '2160p') [targetW, targetH] = landscape ? [3840, 2160] : [2160, 3840];
  else if (res === '1440p' || res === '2k') [targetW, targetH] = landscape ? [2560, 1440] : [1440, 2560];
  else if (res === '1080p') [targetW, targetH] = landscape ? [1920, 1080] : [1080, 1920];
  else if (res === '720p') [targetW, targetH] = landscape ? [1280, 720] : [720, 1280];
  else if (res === '1.5x') [targetW, targetH] = [Math.round(meta.width * 1.5), Math.round(meta.height * 1.5)];
  else if (res === '2x') [targetW, targetH] = [meta.width * 2, meta.height * 2];
  targetW -= targetW % 2; targetH -= targetH % 2;

  const reasons: string[] = [];
  if (!enabled) reasons.push('Preserve mode: enhancement filters are disabled.');
  if (deblock) reasons.push(`WebGPU deblock enabled (${deblock.toFixed(2)}).`);
  if (denoise) reasons.push(`WebGPU denoise enabled (${denoise.toFixed(2)}).`);
  if (deband) reasons.push(`WebGPU deband enabled (${deband.toFixed(2)}).`);
  if (sharpen) reasons.push(`WebGPU sharpen enabled (${sharpen.toFixed(2)}).`);
  if (settings.grain_preservation !== false && qa?.grain_or_texture_uncertain) reasons.push('Grain protection reduced automatic denoise.');

  return {
    enhancement_mode: settings.enhancement_mode || 'preserve',
    performance_mode: settings.performance_mode || 'balanced',
    playback_target: settings.playback_target || 'maximum_compatibility',
    source_width: meta.width, source_height: meta.height,
    target_width: targetW, target_height: targetH,
    scaler_applied: targetW !== meta.width || targetH !== meta.height,
    scaler_filter: 'WebGPU Lanczos3',
    deblock_applied: deblock > 0, deblock_strength: deblock,
    denoise_applied: denoise > 0, denoise_strength: denoise,
    deband_applied: deband > 0, deband_strength: deband,
    sharpen_applied: sharpen > 0, sharpen_strength: sharpen,
    pixel_format: 'rgba8unorm', bit_depth: 8,
    video_encoder: settings.export_codec === 'hevc' ? 'WebCodecs HEVC' : 'WebCodecs H.264',
    encoder_preset: 'hardware-preferred',
    audio_action: 'capability-gated', audio_codec: 'source/AAC',
    reasons,
  };
}
