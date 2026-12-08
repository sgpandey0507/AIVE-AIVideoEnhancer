/**
 * Browser Main10 fallback codec layer.
 *
 * Native WebCodecs remains the first choice. This module is lazy-loaded only
 * when Chrome can identify a 10-bit/HDR source but cannot expose raw P10
 * decoder planes and/or a HEVC Main10 VideoEncoder. FFmpeg.wasm supplies the
 * missing HEVC Main10 codec boundary; all pixel processing stays in the
 * existing rgba16float WebGPU HighBitFrameProcessor.
 *
 * Important constraints:
 * - 100% local: core JS/WASM is served from /ffmpeg, source is WORKERFS-mounted.
 * - CFR only for the WASM fallback today. VFR high-bit sources fail closed.
 * - Reverse-alpha/Gemini restoration only. High-bit manual optical-flow
 *   inpainting remains Native-only until the flow stack itself is 10-bit.
 * - Chunked raw decode/encode bounds JS/WASM working memory.
 */

import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { BrowserEngineProgress, MaskGeometry, ProcessingSettings } from '../types';
import { CANONICAL_WATERMARK_PROFILES, type WatermarkProfileData } from './canonical_watermark_profiles';
import { HighBitFrameProcessor } from './browser_high_bit';

const CORE_URL = '/ffmpeg/ffmpeg-core.js';
const WASM_URL = '/ffmpeg/ffmpeg-core.wasm';
const CLASS_WORKER_URL = '/ffmpeg/ffmpeg-class-worker.js';
const CORE_WORKER_URL = '/ffmpeg/ffmpeg-core.worker.js';
const RAW_CHUNK_BUDGET = 96 * 1024 * 1024;
const MIN_CHUNK_FRAMES = 2;
const MAX_CHUNK_FRAMES = 12;

export interface WasmMain10Validation {
  codec_name: string;
  profile: string;
  pix_fmt: string;
  codec_tag_string: string;
  color_space: string;
  color_transfer: string;
  color_primaries: string;
  bit_depth_ok: boolean;
  transfer_ok: boolean;
  primaries_ok: boolean;
  matrix_ok: boolean;
  hvc1_ok: boolean;
}

export interface WasmMain10Result {
  blob: Blob;
  validation: WasmMain10Validation;
  route: 'wasm-main10';
}

interface HDRStaticMetadata {
  master_display?: {
    red_x: number; red_y: number;
    green_x: number; green_y: number;
    blue_x: number; blue_y: number;
    white_point_x: number; white_point_y: number;
    min_luminance: number; max_luminance: number;
  };
  max_cll?: { max_content: number; max_average: number };
}

type ProgressFn = (progress: BrowserEngineProgress) => void;

function postProgress(
  cb: ProgressFn | undefined,
  percentage: number,
  current: number,
  total: number,
  message: string,
  status: BrowserEngineProgress['status'] = 'processing',
  fps: number = 0,
) {
  cb?.({
    current_frame: current,
    total_frames: total,
    percentage: Math.max(0, Math.min(100, Math.round(percentage))),
    fps,
    status,
    message,
  });
}

function even(n: number) {
  const v = Math.max(2, Math.round(n));
  return v - (v % 2);
}

function targetDimensions(srcWidth: number, srcHeight: number, resolution?: string) {
  let width = srcWidth;
  let height = srcHeight;
  const landscape = srcWidth >= srcHeight;
  switch ((resolution || 'original').toLowerCase()) {
    case '2160p':
    case '4k':
      width = landscape ? 3840 : 2160;
      height = landscape ? 2160 : 3840;
      break;
    case '1440p':
    case '2k':
      width = landscape ? 2560 : 1440;
      height = landscape ? 1440 : 2560;
      break;
    case '1080p':
      width = landscape ? 1920 : 1080;
      height = landscape ? 1080 : 1920;
      break;
    case '720p':
      width = landscape ? 1280 : 720;
      height = landscape ? 720 : 1280;
      break;
    case '1.5x':
      width = srcWidth * 1.5;
      height = srcHeight * 1.5;
      break;
    case '2x':
      width = srcWidth * 2;
      height = srcHeight * 2;
      break;
  }
  return { width: even(width), height: even(height) };
}

function frameBytes420P10(width: number, height: number) {
  const y = width * height;
  const c = Math.ceil(width / 2) * Math.ceil(height / 2);
  return (y + c * 2) * 2;
}

function tightI420P10Layout(width: number, height: number) {
  const cw = Math.ceil(width / 2);
  const ch = Math.ceil(height / 2);
  const yBytes = width * height * 2;
  const cBytes = cw * ch * 2;
  return [
    { offset: 0, stride: width * 2 },
    { offset: yBytes, stride: cw * 2 },
    { offset: yBytes + cBytes, stride: cw * 2 },
  ];
}

function normalizeTransfer(value?: string) {
  const v = (value || 'bt709').toLowerCase();
  if (v === 'pq' || v === 'smpte2084') return { web: 'pq', ffmpeg: 'smpte2084', x265: 'smpte2084' };
  if (v === 'hlg' || v === 'arib-std-b67') return { web: 'hlg', ffmpeg: 'arib-std-b67', x265: 'arib-std-b67' };
  return { web: 'bt709', ffmpeg: 'bt709', x265: 'bt709' };
}

function normalizePrimaries(value?: string) {
  return (value || '').toLowerCase().includes('2020') ? 'bt2020' : 'bt709';
}

function normalizeMatrix(value?: string) {
  const v = (value || '').toLowerCase();
  return v.includes('2020') ? { web: 'bt2020-ncl', ffmpeg: 'bt2020nc', x265: 'bt2020nc' } : { web: 'bt709', ffmpeg: 'bt709', x265: 'bt709' };
}

function x265Preset(settings: ProcessingSettings) {
  if (settings.quality_mode === 'FAST' || settings.performance_mode === 'fast') return 'ultrafast';
  if (settings.quality_mode === 'HIGH_QUALITY' || settings.performance_mode === 'best_quality') return 'veryfast';
  return 'ultrafast';
}

function x265Crf(settings: ProcessingSettings) {
  if (typeof settings.export_crf === 'number') return String(Math.max(0, Math.min(51, settings.export_crf)));
  if (settings.quality_mode === 'HIGH_QUALITY' || settings.performance_mode === 'best_quality') return '16';
  if (settings.quality_mode === 'FAST' || settings.performance_mode === 'fast') return '21';
  return '18';
}

async function textFile(ffmpeg: FFmpeg, path: string) {
  const data = await ffmpeg.readFile(path, 'utf8');
  return typeof data === 'string' ? data : new TextDecoder().decode(data);
}

function fractionToScaledInt(value: unknown, scale: number): number {
  if (typeof value === 'number') return Math.round(value * scale);
  const text = String(value ?? '0');
  const [n, d] = text.split('/').map(Number);
  if (Number.isFinite(n) && Number.isFinite(d) && d !== 0) return Math.round((n / d) * scale);
  const parsed = Number(text);
  return Number.isFinite(parsed) ? Math.round(parsed * scale) : 0;
}

function parseHdrStaticMetadata(payload: any): HDRStaticMetadata {
  const sideData = payload?.frames?.[0]?.side_data_list || [];
  const mastering = sideData.find((x: any) => x?.side_data_type === 'Mastering display metadata');
  const cll = sideData.find((x: any) => x?.side_data_type === 'Content light level metadata');
  const result: HDRStaticMetadata = {};
  if (mastering) {
    result.master_display = {
      red_x: fractionToScaledInt(mastering.red_x, 50000),
      red_y: fractionToScaledInt(mastering.red_y, 50000),
      green_x: fractionToScaledInt(mastering.green_x, 50000),
      green_y: fractionToScaledInt(mastering.green_y, 50000),
      blue_x: fractionToScaledInt(mastering.blue_x, 50000),
      blue_y: fractionToScaledInt(mastering.blue_y, 50000),
      white_point_x: fractionToScaledInt(mastering.white_point_x, 50000),
      white_point_y: fractionToScaledInt(mastering.white_point_y, 50000),
      min_luminance: fractionToScaledInt(mastering.min_luminance, 10000),
      max_luminance: fractionToScaledInt(mastering.max_luminance, 10000),
    };
  }
  if (cll) {
    result.max_cll = {
      max_content: Number(cll.max_content || 0),
      max_average: Number(cll.max_average || 0),
    };
  }
  return result;
}

async function probeHdrStaticMetadata(ffmpeg: FFmpeg, path: string, tag: string): Promise<HDRStaticMetadata> {
  const output = `/hdr-static-${tag}.json`;
  try {
    await ffmpeg.ffprobe([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_frames',
      '-read_intervals', '0%+1',
      '-show_entries', 'frame=side_data_list',
      '-of', 'json',
      path,
      '-o', output,
    ]);
    return parseHdrStaticMetadata(JSON.parse(await textFile(ffmpeg, output)));
  } catch {
    return {};
  } finally {
    await ffmpeg.deleteFile(output).catch(() => false);
  }
}

function x265MasterDisplay(meta: HDRStaticMetadata['master_display']): string | null {
  if (!meta) return null;
  return `G(${meta.green_x},${meta.green_y})B(${meta.blue_x},${meta.blue_y})R(${meta.red_x},${meta.red_y})WP(${meta.white_point_x},${meta.white_point_y})L(${meta.max_luminance},${meta.min_luminance})`;
}

function generatedHdr10StaticMetadata(peakNits: number): HDRStaticMetadata {
  const peak = Math.max(100, Math.min(10000, Math.round(peakNits || 600)));
  return {
    master_display: {
      green_x: 13250, green_y: 34500,
      blue_x: 7500, blue_y: 3000,
      red_x: 34000, red_y: 16000,
      white_point_x: 15635, white_point_y: 16450,
      min_luminance: 1,
      max_luminance: peak * 10000,
    },
    max_cll: { max_content: peak, max_average: Math.round(peak * 0.4) },
  };
}

function sameMasterDisplay(a?: HDRStaticMetadata['master_display'], b?: HDRStaticMetadata['master_display']): boolean {
  if (!a) return true;
  if (!b) return false;
  return Object.keys(a).every((key) => Math.abs((a as any)[key] - (b as any)[key]) <= 1);
}

function sameMaxCll(a?: HDRStaticMetadata['max_cll'], b?: HDRStaticMetadata['max_cll']): boolean {
  if (!a) return true;
  if (!b) return false;
  return a.max_content === b.max_content && a.max_average === b.max_average;
}

function safeName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_') || 'input.mp4';
}

async function probeSource(file: File) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const tracks = await input.getVideoTracks();
  const track = tracks[0];
  if (!track) throw new Error('WASM Main10 fallback: no video track found.');
  const [width, height, duration, stats, metrics, audioTracks] = await Promise.all([
    track.getCodedWidth(),
    track.getCodedHeight(),
    input.computeDuration(),
    track.computePacketStats(256),
    track.computeFrameRateMetrics().catch(() => null),
    input.getAudioTracks(),
  ]);
  const fps = metrics?.bestGuessFrameRate || stats.averagePacketRate || 30;
  const isVfr = metrics ? metrics.underlyingFrameRate === null : false;
  const audioCodec = audioTracks[0] ? await audioTracks[0].getCodec().catch(() => null) : null;
  return {
    width: even(width || 1920),
    height: even(height || 1080),
    duration: Math.max(0.001, duration || 0.001),
    fps: Math.max(1, fps || 30),
    isVfr,
    audioCodec,
  };
}

function makeInputFrame(
  bytes: Uint8Array,
  width: number,
  height: number,
  timestamp: number,
  duration: number,
  primaries: string,
  transfer: string,
  matrix: string,
  fullRange: boolean,
) {
  return new VideoFrame(bytes, {
    format: 'I420P10' as VideoPixelFormat,
    codedWidth: width,
    codedHeight: height,
    timestamp,
    duration,
    colorSpace: {
      primaries: primaries as VideoColorPrimaries,
      transfer: transfer as VideoTransferCharacteristics,
      matrix: matrix as VideoMatrixCoefficients,
      fullRange,
    },
    layout: tightI420P10Layout(width, height),
  });
}

async function strictValidate(
  ffmpeg: FFmpeg,
  outputPath: string,
  transfer: ReturnType<typeof normalizeTransfer>,
  primaries: string,
  matrix: ReturnType<typeof normalizeMatrix>,
  expectedStaticMetadata: HDRStaticMetadata,
): Promise<WasmMain10Validation> {
  const jsonPath = '/validate-main10.json';
  // ffmpeg.wasm's ffprobe binding currently returns -1 even when it emits a
  // valid result file, so validation is driven by the parsed probe payload,
  // not that unreliable return code.
  await ffmpeg.ffprobe([
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,profile,pix_fmt,codec_tag_string,color_space,color_transfer,color_primaries',
    '-of', 'json',
    outputPath,
    '-o', jsonPath,
  ]);
  const parsed = JSON.parse(await textFile(ffmpeg, jsonPath));
  await ffmpeg.deleteFile(jsonPath).catch(() => false);
  const stream = parsed?.streams?.[0] || {};
  const validation: WasmMain10Validation = {
    codec_name: String(stream.codec_name || ''),
    profile: String(stream.profile || ''),
    pix_fmt: String(stream.pix_fmt || ''),
    codec_tag_string: String(stream.codec_tag_string || ''),
    color_space: String(stream.color_space || ''),
    color_transfer: String(stream.color_transfer || ''),
    color_primaries: String(stream.color_primaries || ''),
    bit_depth_ok: /10/.test(String(stream.profile || '')) && /10/.test(String(stream.pix_fmt || '')),
    transfer_ok: String(stream.color_transfer || '') === transfer.ffmpeg,
    primaries_ok: String(stream.color_primaries || '') === primaries,
    matrix_ok: String(stream.color_space || '') === matrix.ffmpeg,
    hvc1_ok: String(stream.codec_tag_string || '').toLowerCase() === 'hvc1',
  };
  const outputStaticMetadata = await probeHdrStaticMetadata(ffmpeg, outputPath, 'output');
  const masteringOk = sameMasterDisplay(expectedStaticMetadata.master_display, outputStaticMetadata.master_display);
  const maxCllOk = sameMaxCll(expectedStaticMetadata.max_cll, outputStaticMetadata.max_cll);
  if (
    validation.codec_name !== 'hevc' ||
    !validation.bit_depth_ok ||
    !validation.transfer_ok ||
    !validation.primaries_ok ||
    !validation.matrix_ok ||
    !validation.hvc1_ok ||
    !masteringOk ||
    !maxCllOk
  ) {
    throw new Error(
      'WASM Main10 strict validation failed: ' + JSON.stringify({
        ...validation,
        mastering_metadata_ok: masteringOk,
        content_light_metadata_ok: maxCllOk,
      }),
    );
  }
  return validation;
}

export function canOfferWasmMain10Fallback(
  status: ProcessingSettings['browser_hdr_status'],
  settings?: ProcessingSettings,
) {
  if (!status) return false;
  if (typeof WebAssembly === 'undefined' || !navigator.gpu || !crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') return false;
  const codec = (status.decoder_codec || '').toLowerCase();
  const sourceIsHevc = codec.startsWith('hvc1') || codec.startsWith('hev1') || codec.includes('hevc');
  const transfer = normalizeTransfer(status.source_transfer).web;
  const supportedTransfer = transfer === 'pq' || transfer === 'hlg' || transfer === 'bt709';
  const mode = settings?.dynamic_range_mode || 'preserve';
  const sdrPromotion = status.source_bit_depth < 10 && !status.source_is_hdr &&
    (mode === 'enhanced_sdr' || mode === 'convert_hdr10');
  const highBitPreservation = status.source_bit_depth >= 10 && sourceIsHevc;
  return Boolean(
    status.rgba16float_webgpu &&
    supportedTransfer &&
    (sdrPromotion || highBitPreservation)
  );
}

async function execFfmpeg(
  ffmpeg: FFmpeg,
  args: string[],
  stage: string,
  logs: string[],
): Promise<number> {
  try {
    const code = await ffmpeg.exec(args);
    if (code !== 0) {
      const recentLogs = logs.slice(-10).join(' | ');
      throw new Error(`${stage} failed with exit code ${code}.${recentLogs ? ` Log: ${recentLogs}` : ''}`);
    }
    return code;
  } catch (err: any) {
    if (err instanceof Error && err.message.startsWith(stage)) {
      throw err;
    }
    const rawDetail = typeof err === 'string'
      ? err
      : err?.message || err?.error || (err ? String(err) : 'unknown error');
    const recentLogs = logs.slice(-10).join(' | ');
    throw new Error(`${stage} error: ${rawDetail}.${recentLogs ? ` Recent logs: ${recentLogs}` : ''}`);
  }
}

export async function processMain10WithWasmFallback(
  file: File,
  maskGeometry: MaskGeometry,
  settings: ProcessingSettings,
  onProgress?: ProgressFn,
): Promise<WasmMain10Result> {
  const hdr = settings.browser_hdr_status;
  if (!hdr || !canOfferWasmMain10Fallback(hdr, settings)) {
    throw new Error('WASM Main10 fallback is not available for this source/browser combination.');
  }
  if (settings.ai_provider === 'local_classical' || !settings.is_gemini_watermark) {
    throw new Error('WASM Main10 fallback currently supports reverse-alpha/Gemini restoration only. Use Native Reference for 10-bit manual inpainting.');
  }
  if (!maskGeometry.rect) throw new Error('WASM Main10 fallback requires a valid watermark rectangle.');

  const jobStartTime = performance.now();
  const computeFps = (frames: number) => {
    const elapsed = (performance.now() - jobStartTime) / 1000;
    return frames > 0 && elapsed > 0 ? Math.round((frames / elapsed) * 10) / 10 : 0;
  };

  postProgress(onProgress, 1, 0, 1, 'Loading local x265 Main10 WASM fallback...', 'initializing', 0);
  const ffmpeg = new FFmpeg();
  const logs: string[] = [];
  ffmpeg.on('log', ({ message }) => {
    logs.push(message);
    if (logs.length > 100) logs.shift();
  });

  let device: GPUDevice | null = null;
  let processor: HighBitFrameProcessor | null = null;
  let mounted = false;
  try {
    await ffmpeg.load({ coreURL: CORE_URL, wasmURL: WASM_URL, workerURL: CORE_WORKER_URL, classWorkerURL: CLASS_WORKER_URL });
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new Error('WASM Main10 fallback could not obtain a WebGPU adapter.');
    device = await adapter.requestDevice();

    const source = await probeSource(file);
    if (source.isVfr) {
      throw new Error('WASM Main10 fallback currently requires CFR input so frame timestamps remain exact. Use Native Reference for VFR HDR/10-bit media.');
    }
    const target = (() => {
      const raw = targetDimensions(source.width, source.height, settings.export_resolution);
      // WASM x265 Main10 is ~10× slower than native; 4K HEVC encode yields ~0.3 FPS
      // which is unusable. Cap the encode target at 1080p (long-edge ≤ 1920).
      const MAX_WASM_LONG_EDGE = 1920;
      const longEdge = Math.max(raw.width, raw.height);
      if (longEdge > MAX_WASM_LONG_EDGE) {
        const scale = MAX_WASM_LONG_EDGE / longEdge;
        const w = Math.round(raw.width * scale);
        const h = Math.round(raw.height * scale);
        const capped = { width: w % 2 === 0 ? w : w - 1, height: h % 2 === 0 ? h : h - 1 };
        console.warn(
          `[WASM Main10] Capping encode target from ${raw.width}×${raw.height} → ${capped.width}×${capped.height} ` +
          `(WASM x265 4K is too slow; use Native Reference for 4K HDR10 output).`
        );
        return capped;
      }
      return raw;
    })();
    const dynamicRangeMode = settings.dynamic_range_mode || 'preserve';
    const inputTransfer = normalizeTransfer(hdr.source_transfer);
    const inputPrimaries = normalizePrimaries(hdr.source_primaries);
    const inputMatrix = normalizeMatrix(hdr.source_matrix);
    const inputFullRange = Boolean(hdr.source_full_range);
    const outputTransfer = dynamicRangeMode === 'convert_hdr10'
      ? normalizeTransfer('pq')
      : dynamicRangeMode === 'enhanced_sdr'
        ? normalizeTransfer('bt709')
        : inputTransfer;
    const outputPrimaries = dynamicRangeMode === 'convert_hdr10' ? 'bt2020' : inputPrimaries;
    const outputMatrix = dynamicRangeMode === 'convert_hdr10' ? normalizeMatrix('bt2020nc') : inputMatrix;
    const outputFullRange = dynamicRangeMode === 'convert_hdr10' ? false : inputFullRange;
    const frameDurationUs = Math.round(1_000_000 / source.fps);
    const totalFramesEstimate = Math.max(1, Math.round(source.duration * source.fps));

    const profileKey = settings.reverse_alpha_profile || '96';
    const profile: WatermarkProfileData = CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96'];
    processor = new HighBitFrameProcessor(device, {
      srcWidth: source.width,
      srcHeight: source.height,
      targetWidth: target.width,
      targetHeight: target.height,
      rect: maskGeometry.rect,
      alpha: profile.alpha,
      alphaWidth: profile.width,
      alphaHeight: profile.height,
      alphaGain: settings.reverse_alpha_gain ?? 0.5,
      transfer: inputTransfer.web,
      primaries: inputPrimaries,
      matrix: inputMatrix.web,
      fullRange: inputFullRange,
      outputTransfer: outputTransfer.web,
      outputPrimaries,
      outputMatrix: outputMatrix.web,
      outputFullRange,
      dynamicRangeMode,
      hdrStyle: settings.hdr_style || 'bright',
      hdrPeakNits: settings.hdr_peak || 600,
    });

    const inputDir = '/input';
    await ffmpeg.createDir(inputDir).catch(() => false);
    await ffmpeg.mount(FFFSType.WORKERFS, { files: [file] }, inputDir);
    mounted = true;
    const inputPath = `${inputDir}/${file.name}`;
    const sourceStaticMetadata = inputTransfer.web === 'pq'
      ? await probeHdrStaticMetadata(ffmpeg, inputPath, 'input')
      : {};
    const outputStaticMetadata = dynamicRangeMode === 'convert_hdr10'
      ? generatedHdr10StaticMetadata(settings.hdr_peak || 600)
      : sourceStaticMetadata;

    const sourceFrameBytes = frameBytes420P10(source.width, source.height);
    const outputFrameBytes = frameBytes420P10(target.width, target.height);
    const perFrameWorkingBytes = Math.max(sourceFrameBytes, outputFrameBytes);
    // rawIn (source resolution) is deleted from MEMFS before rawOut (output resolution) is
    // written — they never coexist — so peak MEMFS usage per frame = max(source, output).
    const framesPerChunk = Math.max(
      MIN_CHUNK_FRAMES,
      Math.min(MAX_CHUNK_FRAMES, Math.floor(RAW_CHUNK_BUDGET / Math.max(1, perFrameWorkingBytes))),
    );
    const chunkSeconds = framesPerChunk / source.fps;
    const totalFramesEst = Math.max(1, Math.round(source.duration * source.fps));
    const totalChunks = Math.max(1, Math.ceil(totalFramesEst / framesPerChunk));
    const hevcSegments: Uint8Array[] = [];
    let processedFrames = 0;
    let chunkIndex = 0;

    const masterDisplay = x265MasterDisplay(outputStaticMetadata.master_display);
    const maxCll = outputStaticMetadata.max_cll
      ? `${outputStaticMetadata.max_cll.max_content},${outputStaticMetadata.max_cll.max_average}`
      : null;
    const x265Params = [
      'repeat-headers=1',
      'annexb=1',
      'pools=none',
      'numa-pools=none',
      'frame-threads=1',
      'wpp=0',
      'bframes=0',
      'rc-lookahead=0',
      'b-adapt=0',
      'scenecut=0',
      'no-open-gop=1',
      `colorprim=${outputPrimaries}`,
      `transfer=${outputTransfer.x265}`,
      `colormatrix=${outputMatrix.x265}`,
      `range=${outputFullRange ? 'full' : 'limited'}`,
      ...(outputTransfer.web === 'pq' ? ['hdr10=1', 'hdr10-opt=1'] : []),
      ...(masterDisplay ? [`master-display=${masterDisplay}`] : []),
      ...(maxCll ? [`max-cll=${maxCll}`] : []),
    ].join(':');

    for (let frameStart = 0; frameStart < totalFramesEst; frameStart += framesPerChunk) {
      // Use integer frame counts to avoid floating-point drift across many chunks.
      const framesThisChunk = Math.min(framesPerChunk, totalFramesEst - frameStart);
      const start = frameStart / source.fps;
      const duration = framesThisChunk / source.fps;
      const rawIn = `/decode-${chunkIndex}.yuv`;
      const rawOut = `/processed-${chunkIndex}.yuv`;
      const hevcOut = `/encoded-${chunkIndex}.hevc`;

      postProgress(
        onProgress,
        5 + (chunkIndex / totalChunks) * 72,
        processedFrames,
        totalFramesEstimate,
        `WASM 10-bit decode chunk ${chunkIndex + 1}/${totalChunks} • ${processedFrames}/${totalFramesEstimate}`,
        'processing',
        computeFps(processedFrames),
      );

      await execFfmpeg(
        ffmpeg,
        [
          // @ffmpeg/core-mt can leave H.264 decoder worker threads waiting after
          // EOF. Keep decode single-threaded; x265 remains the expensive stage.
          '-threads', '1',
          '-ss', start.toFixed(6),
          '-i', inputPath,
          '-threads', '1',
          '-t', duration.toFixed(6),
          '-map', '0:v:0',
          '-an', '-sn', '-dn',
          '-fps_mode', 'passthrough',
          '-pix_fmt', 'yuv420p10le',
          '-f', 'rawvideo',
          rawIn,
        ],
        `WASM Main10 decoder chunk ${chunkIndex + 1}`,
        logs,
      );
      const decoded = await ffmpeg.readFile(rawIn);
      if (!(decoded instanceof Uint8Array)) throw new Error('WASM Main10 decoder did not produce binary raw video.');
      const frameCount = Math.floor(decoded.byteLength / sourceFrameBytes);
      if (frameCount <= 0) throw new Error(`WASM Main10 decoder produced no frames for chunk ${chunkIndex + 1}.`);
      const processedRaw = new Uint8Array(frameCount * outputFrameBytes);

      for (let i = 0; i < frameCount; i++) {
        const globalFrame = processedFrames + i;
        const src = decoded.subarray(i * sourceFrameBytes, (i + 1) * sourceFrameBytes);
        const inputFrame = makeInputFrame(
          src,
          source.width,
          source.height,
          globalFrame * frameDurationUs,
          frameDurationUs,
          inputPrimaries,
          inputTransfer.web,
          inputMatrix.web,
          inputFullRange,
        );
        const outFrame = await processor.process(inputFrame);
        inputFrame.close();
        const targetSlice = processedRaw.subarray(i * outputFrameBytes, (i + 1) * outputFrameBytes);
        await outFrame.copyTo(targetSlice, { layout: tightI420P10Layout(target.width, target.height) });
        outFrame.close();
      }
      processedFrames += frameCount;
      await ffmpeg.deleteFile(rawIn).catch(() => false);
      await ffmpeg.writeFile(rawOut, processedRaw);

      postProgress(
        onProgress,
        5 + ((chunkIndex + 0.72) / totalChunks) * 72,
        processedFrames,
        totalFramesEstimate,
        `WebGPU rgba16float ${dynamicRangeMode === 'convert_hdr10' ? 'SDR→HDR10 tone map' : dynamicRangeMode === 'enhanced_sdr' ? 'Enhanced SDR' : 'preservation'} complete • x265 Main10 chunk ${chunkIndex + 1}/${totalChunks}`,
        'encoding',
        computeFps(processedFrames),
      );

      await execFfmpeg(
        ffmpeg,
        [
          '-threads', '1',
          '-f', 'rawvideo',
          '-pix_fmt', 'yuv420p10le',
          '-s:v', `${target.width}x${target.height}`,
          '-r', source.fps.toFixed(6),
          '-i', rawOut,
          '-threads', '1',
          '-an',
          '-c:v', 'libx265',
          '-profile:v', 'main10',
          '-preset', x265Preset(settings),
          '-crf', x265Crf(settings),
          '-pix_fmt', 'yuv420p10le',
          '-x265-params', x265Params,
          '-f', 'hevc',
          hevcOut,
        ],
        `x265 WASM Main10 encoder chunk ${chunkIndex + 1}`,
        logs,
      );
      const segment = await ffmpeg.readFile(hevcOut);
      if (!(segment instanceof Uint8Array) || segment.byteLength === 0) {
        throw new Error(`x265 WASM Main10 encoder produced an empty chunk ${chunkIndex + 1}.`);
      }
      hevcSegments.push(new Uint8Array(segment));
      await Promise.all([
        ffmpeg.deleteFile(rawOut).catch(() => false),
        ffmpeg.deleteFile(hevcOut).catch(() => false),
      ]);
      chunkIndex++;
    }

    const totalHevcBytes = hevcSegments.reduce((sum, item) => sum + item.byteLength, 0);
    const joined = new Uint8Array(totalHevcBytes);
    let cursor = 0;
    for (const segment of hevcSegments) {
      joined.set(segment, cursor);
      cursor += segment.byteLength;
    }
    const joinedPath = '/processed-main10.hevc';
    await ffmpeg.writeFile(joinedPath, joined);

    const ext = settings.export_container === 'mov' ? 'mov' : 'mp4';
    const outputPath = `/final-main10.${ext}`;
    const audioArgs = source.audioCodec === 'aac'
      ? ['-c:a', 'copy']
      : ['-c:a', 'aac', '-b:a', '192k'];

    postProgress(onProgress, 88, processedFrames, processedFrames, 'Muxing Main10 video + audio + metadata...', 'encoding', computeFps(processedFrames));
    await execFfmpeg(
      ffmpeg,
      [
        '-threads', '1',
        '-fflags', '+genpts',
        '-r', source.fps.toFixed(6),
        '-i', joinedPath,
        '-i', inputPath,
        '-threads', '1',
        '-map', '0:v:0',
        ...(settings.preserve_audio === false ? [] : ['-map', '1:a:0?']),
        '-map_metadata', '1',
        '-map_chapters', '1',
        '-c:v', 'copy',
        ...(settings.preserve_audio === false ? [] : audioArgs),
        '-tag:v', 'hvc1',
        '-color_primaries', outputPrimaries,
        '-color_trc', outputTransfer.ffmpeg,
        '-colorspace', outputMatrix.ffmpeg,
        ...(ext === 'mp4' ? ['-movflags', '+faststart'] : []),
        outputPath,
      ],
      'WASM Main10 final mux',
      logs,
    );

    postProgress(onProgress, 95, processedFrames, processedFrames, 'Strictly validating Main10 + HDR signaling...', 'encoding', computeFps(processedFrames));
    const validation = await strictValidate(
      ffmpeg,
      outputPath,
      outputTransfer,
      outputPrimaries,
      outputMatrix,
      outputStaticMetadata,
    );
    const out = await ffmpeg.readFile(outputPath);
    if (!(out instanceof Uint8Array)) throw new Error('WASM Main10 output was not binary.');
    const mime = ext === 'mov' ? 'video/quicktime' : 'video/mp4';
    const blob = new Blob([new Uint8Array(out)], { type: mime });

    postProgress(onProgress, 100, processedFrames, processedFrames, `${dynamicRangeMode === 'convert_hdr10' ? 'HDR10 conversion' : dynamicRangeMode === 'enhanced_sdr' ? 'Enhanced 10-bit SDR' : 'HDR/10-bit preservation'} completed via local x265 WASM (${validation.profile}).`, 'completed', computeFps(processedFrames));
    return { blob, validation, route: 'wasm-main10' };
  } finally {
    processor?.destroy();
    device?.destroy();
    if (mounted) await ffmpeg.unmount('/input').catch(() => false);
    ffmpeg.terminate();
  }
}
