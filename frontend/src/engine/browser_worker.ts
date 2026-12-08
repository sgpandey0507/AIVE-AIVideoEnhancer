/**
 * AIVE-AIVideoEnhancer - Dedicated WebGPU + WebCodecs Processing Worker
 * Runs 100% off the main thread: Mediabunny MP4 demuxing, WebCodecs VideoDecoder,
 * WGSL ROI Reverse-Alpha + 2-Pass Lanczos3 4K upscaler, WebCodecs VideoEncoder (H.264),
 * AAC passthrough, and local MP4 muxing.
 *
 * Phase 3 Final Integrity Gate: Truthful CPU recording vs GPU execution profiling,
 * explicit final GPU drain, timestamp query probing, and bounded backpressure.
 */

import {
  Input,
  BlobSource,
  ALL_FORMATS,
  Output,
  Mp4OutputFormat,
  MovOutputFormat,
  EncodedPacket,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  AudioSampleSink,
  AudioSampleSource,
  VideoSampleSink
} from 'mediabunny';
import { CANONICAL_WATERMARK_PROFILES, WatermarkProfileData } from './canonical_watermark_profiles';
import { WGSL_SHADERS } from './wgsl_shaders';
import { createOutputSink, OutputSinkType, BLOB_SIZE_THRESHOLD_BYTES } from './browser_output_sink';
import { HighBitFrameProcessor, selectMain10Codec } from './browser_high_bit';
import { loadLutData } from './lut_engine';

export interface WorkerProcessRequest {
  file: File;
  maskGeometry: {
    rect?: { x: number; y: number; width: number; height: number };
    dilation_px?: number;
    feather_px?: number;
    ghost_suppression?: boolean;
  };
  settings: {
    lut_preset?: string;
    export_resolution?: string;
    export_scaler?: string;
    export_codec?: string;
    export_container?: 'mp4' | 'mov';
    playback_target?: 'modern_4k_tv' | 'maximum_compatibility' | 'editing_archive';
    preserve_audio?: boolean;
    reverse_alpha_gain?: number;
    reverse_alpha_profile?: string;
    force_sink_threshold?: number;
    debug_trace?: boolean;
    benchmark_mode?: boolean;
    ai_provider?: 'reverse_alpha' | 'local_classical';
    is_gemini_watermark?: boolean;
    object_type?: 'STATIC' | 'MOVING' | 'SEMI_TRANSPARENT';
    temporal_recovery_window?: number;
    quality_mode?: 'FAST' | 'BALANCED' | 'HIGH_QUALITY';
    enhancement_mode?: 'preserve' | 'tv_enhanced' | 'archive';
    browser_enhancement?: {
      enabled: boolean;
      deblock_strength: number;
      denoise_strength: number;
      deband_strength: number;
      sharpen_strength: number;
      grain_protection: boolean;
    };
    browser_hdr_status?: {
      source_is_hdr: boolean;
      source_bit_depth: number;
      source_transfer?: string;
      source_primaries?: string;
      source_matrix?: string;
      source_full_range?: boolean | null;
      decoder_codec?: string;
      decoded_frame_format?: string | null;
      raw_high_bit_planes_accessible: boolean;
      rgba16float_webgpu: boolean;
      hevc_main10_encoder: boolean;
      preserve_supported: boolean;
      status: string;
      reasons: string[];
    };
    start_frame?: number;
    end_frame?: number;
  };
}

export interface WorkerProgressMessage {
  type: 'progress';
  current_frame: number;
  total_frames: number;
  percentage: number;
  fps: number;
  message: string;
  output_sink: OutputSinkType;
}

export interface StageProfilingMetrics {
  demux_ms: number;
  decode_queue_ms: number;
  decode_wait_ms: number;
  gpu_import_ms: number;
  reverse_alpha_record_ms: number;
  lanczos_h_record_ms: number;
  lanczos_v_record_ms: number;
  gpu_submit_ms: number;
  gpu_explicit_sync_wait_ms: number;
  frame_construct_ms: number;
  encode_enqueue_ms: number;
  encode_emit_ms: number;
  audio_passthrough_ms: number;
  mux_add_ms: number;
  mux_finalize_ms: number;
  sink_write_ms: number;
  unattributed_async_wait_ms: number;
  wall_time_ms: number;
  gpu_timestamp_queries_supported: boolean;
}

export interface QueueMetrics {
  peak_decode_queue_size: number;
  peak_encode_queue_size: number;
  peak_in_flight_frames: number;
  peak_pending_mux_writes: number;
}

export interface MemoryMetrics {
  reusable_textures_count: number;
  active_video_frames_peak: number;
  js_heap_used_bytes?: number;
  output_sink_type: string;
}

export interface FrameTraceItem {
  frameIndex: number;
  sourceTimestamp: number;
  decodeQueued: number;
  decodeCompleted: number;
  gpuStarted: number;
  gpuSubmittedAt: number;
  gpuExplicitSyncCompletedAt?: number;
  encodeSubmitted: number;
  encodedChunkEmitted: number;
  muxCompleted: number;
}

export interface WorkerSuccessMessage {
  type: 'completed';
  blob: Blob;
  output_sink: 'blob' | 'opfs' | 'filesystem';
  passesExecuted: {
    reverseAlpha: number;
    inpaintTemporal: number;
    inpaintDiffusion: number;
    opticalFlowInit: number;
    opticalFlowRefine: number;
    opticalWarp: number;
    enhance: number;
    lanczosH: number;
    lanczosV: number;
  };
  muxCounters: { encoderChunksEmitted: number; muxAddsStarted: number; muxAddsCompleted: number };
  stageProfiling?: StageProfilingMetrics;
  queueMetrics?: QueueMetrics;
  memoryMetrics?: MemoryMetrics;
  frameTrace?: FrameTraceItem[];
}

export interface WorkerErrorMessage {
  type: 'failed';
  error: string;
}

self.onmessage = async (e: MessageEvent<WorkerProcessRequest>) => {
  const { file, maskGeometry, settings } = e.data;
  const isDebugTrace = Boolean(settings.debug_trace || settings.benchmark_mode);
  const wallStart = performance.now();

  // Profiling accumulators
  let demux_ms = 0;
  let decode_queue_ms = 0;
  let decode_wait_ms = 0;
  let gpu_import_ms = 0;
  let reverse_alpha_record_ms = 0;
  let lanczos_h_record_ms = 0;
  let lanczos_v_record_ms = 0;
  let gpu_submit_ms = 0;
  let gpu_explicit_sync_wait_ms = 0;
  let frame_construct_ms = 0;
  let encode_enqueue_ms = 0;
  let encode_emit_ms = 0;
  let audio_passthrough_ms = 0;
  let mux_add_ms = 0;
  let mux_finalize_ms = 0;
  let sink_write_ms = 0;

  let peak_decode_queue_size = 0;
  let peak_encode_queue_size = 0;
  let peak_in_flight_frames = 0;
  let peak_pending_mux_writes = 0;
  let active_video_frames_peak = 0;

  const frameTrace: FrameTraceItem[] = [];

  try {
    postProgress(0, 100, 0, 0, 'Initializing WebCodecs & WebGPU Worker pipeline...');

    // 1. WebGPU Device Initialization with Timestamp Query Probing
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser environment.');
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('No suitable GPUAdapter found for WebGPU processing.');
    }

    const gpu_timestamp_queries_supported = Boolean(adapter.features && adapter.features.has('timestamp-query'));
    let device: GPUDevice;

    if (gpu_timestamp_queries_supported) {
      try {
        device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
      } catch (err) {
        device = await adapter.requestDevice();
      }
    } else {
      device = await adapter.requestDevice();
    }
    let uncapturedGpuError: string | null = null;
    device.addEventListener('uncapturederror', (event: GPUUncapturedErrorEvent) => {
      if (uncapturedGpuError === null) {
        uncapturedGpuError = event.error.message;
        console.error('[Worker] Uncaptured WebGPU error:', uncapturedGpuError);
      }
    });

    // 2. Mediabunny MP4 Demuxer & Real Source Metadata Probing
    const tDemuxStart = performance.now();
    const blobSource = new BlobSource(file);
    const input = new Input({ source: blobSource, formats: ALL_FORMATS });

    const videoTracks = await input.getVideoTracks();
    if (!videoTracks || videoTracks.length === 0) {
      throw new Error('No valid video track found in input MP4 container.');
    }

    const videoTrack = videoTracks[0];
    const srcWidth = (await videoTrack.getCodedWidth()) || (await videoTrack.getDisplayWidth()) || 1920;
    const srcHeight = (await videoTrack.getCodedHeight()) || (await videoTrack.getDisplayHeight()) || 1080;
    const srcDurationSec = (await input.computeDuration()) || 1.0;
    const codecStr = (await videoTrack.getCodecParameterString()) || 'avc1.4d401f';
    const trackColorSpace = await videoTrack.getColorSpace().catch(() => ({} as VideoColorSpaceInit));
    const trackIsHdr = await videoTrack.hasHighDynamicRange().catch(() => false);
    const hdrStatus = settings.browser_hdr_status;
    const highBitSource = Boolean(
      trackIsHdr ||
      hdrStatus?.source_is_hdr ||
      (hdrStatus?.source_bit_depth || 8) >= 10
    );
    if (highBitSource && !hdrStatus?.preserve_supported) {
      const reason = hdrStatus?.reasons?.join(' ') ||
        'The browser did not prove raw high-bit frame access plus HEVC Main10 encoding.';
      throw new Error(
        `Browser WebGPU refused to silently downconvert this HDR/10-bit source. ${reason} Use Native Reference for preservation.`
      );
    }
    if (highBitSource && settings.ai_provider === 'local_classical') {
      throw new Error(
        '10-bit/HDR manual inpainting is not enabled yet. Use Native Reference for high-bit manual restoration.'
      );
    }
    const useHighBitPipeline = Boolean(highBitSource && hdrStatus?.preserve_supported);

    const packetStats = await videoTrack.computePacketStats(256);
    const estimatedFps = packetStats.averagePacketRate || 30.0;
    const estimatedTotalFrames = packetStats.packetCount || Math.max(1, Math.round(srcDurationSec * estimatedFps));
    const trimStartFrame = Math.max(0, settings.start_frame || 0);
    const trimEndFrame = (settings.end_frame !== undefined && settings.end_frame !== null && settings.end_frame > trimStartFrame)
      ? Math.min(settings.end_frame, estimatedTotalFrames - 1)
      : (estimatedTotalFrames - 1);
    const targetFramesToProcess = Math.max(1, trimEndFrame - trimStartFrame + 1);
    demux_ms += performance.now() - tDemuxStart;

    // Target Resolution Resolution
    let targetWidth = srcWidth;
    let targetHeight = srcHeight;
    const pres = settings.export_resolution || 'original';
    if (pres === '2160p' || pres === '4k') {
      targetWidth = srcWidth >= srcHeight ? 3840 : 2160;
      targetHeight = srcWidth >= srcHeight ? 2160 : 3840;
    } else if (pres === '1440p' || pres === '2k') {
      targetWidth = srcWidth >= srcHeight ? 2560 : 1440;
      targetHeight = srcWidth >= srcHeight ? 1440 : 2560;
    } else if (pres === '1080p') {
      targetWidth = srcWidth >= srcHeight ? 1920 : 1080;
      targetHeight = srcWidth >= srcHeight ? 1080 : 1920;
    } else if (pres === '720p') {
      targetWidth = srcWidth >= srcHeight ? 1280 : 720;
      targetHeight = srcWidth >= srcHeight ? 720 : 1280;
    } else if (pres === '1.5x') {
      targetWidth = Math.round(srcWidth * 1.5);
      targetHeight = Math.round(srcHeight * 1.5);
    } else if (pres === '2x') {
      targetWidth = srcWidth * 2;
      targetHeight = srcHeight * 2;
    }

    // Enforce even dimensions
    targetWidth = targetWidth - (targetWidth % 2);
    targetHeight = targetHeight - (targetHeight % 2);

    const isScalingRequired = targetWidth !== srcWidth || targetHeight !== srcHeight;

    // 3. WebGPU OffscreenCanvas Swapchain & Shaders Setup
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    const gpuContext = canvas.getContext('webgpu') as GPUCanvasContext;
    if (!gpuContext) {
      throw new Error('Failed to obtain GPUCanvasContext for OffscreenCanvas.');
    }

    gpuContext.configure({
      device,
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST,
    });

    // Compile WGSL Shader Modules (created once per job)
    const reverseAlphaModule = device.createShaderModule({ code: WGSL_SHADERS.reverseAlpha });
    const lanczosModule = device.createShaderModule({ code: WGSL_SHADERS.lanczos3Scaler });

    const reverseAlphaPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: reverseAlphaModule, entryPoint: 'vertexMain' },
      fragment: { module: reverseAlphaModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });

    const lanczosPipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: lanczosModule, entryPoint: 'vertexMain' },
      fragment: { module: lanczosModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });

    // Profile Selection & Alpha Texture Allocation
    let profileKey = settings.reverse_alpha_profile;
    if (!profileKey || profileKey === 'auto' || !CANONICAL_WATERMARK_PROFILES[profileKey]) {
      const rw = maskGeometry.rect?.width || 48;
      if (rw <= 40) {
        profileKey = '36';
      } else if (rw <= 60) {
        profileKey = '48';
      } else {
        profileKey = '96-20260520';
      }
    }
    const profileData: WatermarkProfileData = CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96-20260520'] || CANONICAL_WATERMARK_PROFILES['48'];

    const profWidth = profileData.width;
    const profHeight = profileData.height;

    const alphaTexture = device.createTexture({
      size: [profWidth, profHeight, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    // Apply edge boost for video compression
    const rawAlphaArray = new Uint8Array(profWidth * profHeight);
    let maxGrad = 0;
    const grads = new Float32Array(profWidth * profHeight);
    for (let y = 1; y < profHeight - 1; y++) {
      for (let x = 1; x < profWidth - 1; x++) {
        const idx = y * profWidth + x;
        const gx = profileData.alpha[idx + 1] - profileData.alpha[idx - 1];
        const gy = profileData.alpha[idx + profWidth] - profileData.alpha[idx - profWidth];
        const g = Math.sqrt(gx * gx + gy * gy);
        grads[idx] = g;
        if (g > maxGrad) maxGrad = g;
      }
    }
    const denom = maxGrad > 0 ? maxGrad : 1e-6;
    for (let i = 0; i < profWidth * profHeight; i++) {
      const edge = Math.sqrt(grads[i] / denom);
      const boosted = Math.max(0.0, Math.min(0.99, profileData.alpha[i] + edge * 0.045));
      rawAlphaArray[i] = Math.max(0, Math.min(255, Math.round(boosted * 255)));
    }
    const paddedBytesPerRow = Math.ceil(profWidth / 256) * 256;
    const paddedAlphaArray = new Uint8Array(paddedBytesPerRow * profHeight);
    for (let y = 0; y < profHeight; y++) {
      paddedAlphaArray.set(rawAlphaArray.subarray(y * profWidth, (y + 1) * profWidth), y * paddedBytesPerRow);
    }
    device.queue.writeTexture(
      { texture: alphaTexture },
      paddedAlphaArray,
      { bytesPerRow: paddedBytesPerRow },
      [profWidth, profHeight, 1]
    );

    // Uniform Buffers Allocation
    const reverseAlphaUniformBuffer = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const rect = maskGeometry.rect || { x: srcWidth - profWidth, y: srcHeight - profHeight, width: profWidth, height: profHeight };
    const gain = settings.reverse_alpha_gain ?? 1.0;

    let highBitProcessor: HighBitFrameProcessor | null = null;
    if (useHighBitPipeline) {
      const transfer = hdrStatus?.source_transfer || String(trackColorSpace.transfer || 'bt709');
      const primaries = hdrStatus?.source_primaries || String(trackColorSpace.primaries || (trackIsHdr ? 'bt2020' : 'bt709'));
      const matrix = hdrStatus?.source_matrix || String(trackColorSpace.matrix || (trackIsHdr ? 'bt2020-ncl' : 'bt709'));
      highBitProcessor = new HighBitFrameProcessor(device, {
        srcWidth,
        srcHeight,
        targetWidth,
        targetHeight,
        rect,
        alpha: profileData.alpha,
        alphaWidth: profWidth,
        alphaHeight: profHeight,
        alphaGain: gain,
        transfer,
        primaries,
        matrix,
        fullRange: Boolean(hdrStatus?.source_full_range ?? trackColorSpace.fullRange ?? false),
      });
    }

    const raUniformData = new Float32Array([
      rect.x / srcWidth, rect.y / srcHeight, rect.width / srcWidth, rect.height / srcHeight,
      gain, 0.0, 0.0, 0.0,
      srcWidth, srcHeight, targetWidth, targetHeight
    ]);
    device.queue.writeBuffer(reverseAlphaUniformBuffer, 0, raUniformData);

    // Reusable Texture Pools & Texture Views (allocated ONCE per job)
    let reusableTexturesCount = 2; // inputTexture + alphaTexture
    const inputTexture = device.createTexture({
      size: [srcWidth, srcHeight, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const inputTextureView = inputTexture.createView();
    const alphaTextureView = alphaTexture.createView();

    let tempTexture1: GPUTexture | null = null;
    let tempTexture2: GPUTexture | null = null;
    let tempTexture1View: GPUTextureView | null = null;
    let tempTexture2View: GPUTextureView | null = null;
    let hScalerUniformBuffer: GPUBuffer | null = null;
    let vScalerUniformBuffer: GPUBuffer | null = null;
    let hBindGroup: GPUBindGroup | null = null;
    let vBindGroup: GPUBindGroup | null = null;

    const sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });

    const reverseAlphaBindGroup = device.createBindGroup({
      layout: reverseAlphaPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: sampler },
        { binding: 1, resource: inputTextureView },
        { binding: 2, resource: alphaTextureView },
        { binding: 3, resource: { buffer: reverseAlphaUniformBuffer } },
      ],
    });

    if (isScalingRequired) {
      reusableTexturesCount += 2; // tempTexture1 + tempTexture2
      tempTexture1 = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      tempTexture1View = tempTexture1.createView();

      tempTexture2 = device.createTexture({
        size: [targetWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      tempTexture2View = tempTexture2.createView();

      hScalerUniformBuffer = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const hData = new Float32Array([srcWidth, srcHeight, targetWidth, srcHeight]);
      const hDataU32 = new Uint32Array([0, 0, 0, 0]);
      device.queue.writeBuffer(hScalerUniformBuffer, 0, hData);
      device.queue.writeBuffer(hScalerUniformBuffer, 16, hDataU32);

      vScalerUniformBuffer = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const vData = new Float32Array([targetWidth, srcHeight, targetWidth, targetHeight]);
      const vDataU32 = new Uint32Array([1, 0, 0, 0]);
      device.queue.writeBuffer(vScalerUniformBuffer, 0, vData);
      device.queue.writeBuffer(vScalerUniformBuffer, 16, vDataU32);

      hBindGroup = device.createBindGroup({
        layout: lanczosPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: tempTexture1View },
          { binding: 2, resource: { buffer: hScalerUniformBuffer } },
        ],
      });

      vBindGroup = device.createBindGroup({
        layout: lanczosPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: tempTexture2View },
          { binding: 2, resource: { buffer: vScalerUniformBuffer } },
        ],
      });
    }

    // Browser TV-enhancement resources. This path is deterministic and local;
    // Native FFmpeg enhancement remains separate and unchanged.
    const enhancement = settings.browser_enhancement;
    const isEnhancementEnabled = Boolean(
      enhancement?.enabled &&
      ((enhancement.deblock_strength || 0) +
        (enhancement.denoise_strength || 0) +
        (enhancement.deband_strength || 0) +
        (enhancement.sharpen_strength || 0)) > 0.001
    );
    let enhanceInputTexture: GPUTexture | null = null;
    let enhanceInputView: GPUTextureView | null = null;
    let enhanceOutputTexture: GPUTexture | null = null;
    let enhancePipeline: GPURenderPipeline | null = null;
    let enhanceUniformBuffer: GPUBuffer | null = null;

    if (isEnhancementEnabled && enhancement) {
      reusableTexturesCount += isScalingRequired ? 1 : 2;
      const enhanceModule = device.createShaderModule({ code: WGSL_SHADERS.videoEnhance });
      enhancePipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module: enhanceModule, entryPoint: 'vertexMain' },
        fragment: {
          module: enhanceModule,
          entryPoint: 'fragmentMain',
          targets: [{ format: 'rgba8unorm' }],
        },
        primitive: { topology: 'triangle-list' },
      });
      enhanceInputTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      enhanceInputView = enhanceInputTexture.createView();
      if (!isScalingRequired) {
        enhanceOutputTexture = device.createTexture({
          size: [srcWidth, srcHeight, 1],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
        });
      }
      enhanceUniformBuffer = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(enhanceUniformBuffer, 0, new Float32Array([
        enhancement.deblock_strength || 0,
        enhancement.denoise_strength || 0,
        enhancement.deband_strength || 0,
        enhancement.sharpen_strength || 0,
        enhancement.grain_protection ? 1 : 0,
        srcWidth,
        srcHeight,
        0,
      ]));
    }

    // Cinematic 3D LUT pipeline resources
    const lutPreset = settings.lut_preset;
    let lutPipeline: GPURenderPipeline | null = null;
    let lutBindGroup: GPUBindGroup | null = null;
    let lutInterTexture: GPUTexture | null = null;
    let lut3dTexture: GPUTexture | null = null;

    if (lutPreset && lutPreset !== 'none') {
      try {
        const lutData = await loadLutData(lutPreset);
        if (lutData) {
          reusableTexturesCount += 2;
          lut3dTexture = device.createTexture({
            size: [33, 33, 33],
            dimension: '3d',
            format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          device.queue.writeTexture(
            { texture: lut3dTexture },
            lutData.buffer as ArrayBuffer,
            { bytesPerRow: 33 * 4, rowsPerImage: 33 },
            [33, 33, 33]
          );
          const lutSampler = device.createSampler({
            magFilter: 'linear',
            minFilter: 'linear',
          });
          const lutModule = device.createShaderModule({ code: WGSL_SHADERS.lut3d });
          lutPipeline = device.createRenderPipeline({
            layout: 'auto',
            vertex: { module: lutModule, entryPoint: 'vertexMain' },
            fragment: { module: lutModule, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
            primitive: { topology: 'triangle-list' },
          });
          lutInterTexture = device.createTexture({
            size: [targetWidth, targetHeight, 1],
            format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
          });
          lutBindGroup = device.createBindGroup({
            layout: lutPipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: lutSampler },
              { binding: 1, resource: lutInterTexture.createView() },
              { binding: 2, resource: lut3dTexture.createView() },
            ],
          });
        }
      } catch (lutErr) {
        console.warn('[WebGPUWorker] Could not initialize 3D LUT pass:', lutErr);
      }
    }

    // WebGPU inpainting resources (optical flow + Navier-Stokes diffusion).
    const isInpaintMode = settings.ai_provider === 'local_classical';
    if (isInpaintMode && !maskGeometry.rect) {
      throw new Error('Browser WebGPU inpainting requires a selected rectangular region.');
    }

    const nsDiffusionIters = settings.quality_mode === 'FAST'
      ? 8
      : settings.quality_mode === 'HIGH_QUALITY'
        ? 64
        : 32;
    const donorRingMax = Math.min(
      5,
      Math.max(1, Math.round((settings.temporal_recovery_window || 5) / 2)),
    );
    const donorRing: VideoFrame[] = [];
    const opticalFlowScale = settings.quality_mode === 'FAST' ? 4 : settings.quality_mode === 'HIGH_QUALITY' ? 2 : 3;
    const opticalFlowIters = settings.quality_mode === 'FAST' ? 2 : settings.quality_mode === 'HIGH_QUALITY' ? 6 : 4;
    const opticalFlowWidth = Math.max(1, Math.ceil(srcWidth / opticalFlowScale));
    const opticalFlowHeight = Math.max(1, Math.ceil(srcHeight / opticalFlowScale));

    let inpaintMaskTexture: GPUTexture | null = null;
    let inpaintDonorTexture: GPUTexture | null = null;
    let inpaintDonorBTexture: GPUTexture | null = null;
    let inpaintDonorCTexture: GPUTexture | null = null;
    let inpaintOutputTexture: GPUTexture | null = null;
    let inpaintPingTexture: GPUTexture | null = null;
    let inpaintPongTexture: GPUTexture | null = null;
    let inpaintTemporalPipeline: GPUComputePipeline | null = null;
    let inpaintNsPipeline: GPUComputePipeline | null = null;
    let opticalFlowInitPipeline: GPUComputePipeline | null = null;
    let opticalFlowRefinePipeline: GPUComputePipeline | null = null;
    let flowPastPing: GPUTexture | null = null;
    let flowPastPong: GPUTexture | null = null;
    let flowFuturePing: GPUTexture | null = null;
    let flowFuturePong: GPUTexture | null = null;

    const makeNsBindGroup = (
      pipeline: GPUComputePipeline,
      inTex: GPUTexture,
      maskTex: GPUTexture,
      outTex: GPUTexture,
    ): GPUBindGroup => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: inTex.createView() },
        { binding: 1, resource: maskTex.createView() },
        { binding: 2, resource: outTex.createView() },
      ],
    });

    if (isInpaintMode) {
      reusableTexturesCount += 11;

      const inpaintBlendModule = device.createShaderModule({ code: WGSL_SHADERS.inpaintOpticalWarp });
      const inpaintNsModule = device.createShaderModule({ code: WGSL_SHADERS.inpaintNsDiffusion });
      const flowInitModule = device.createShaderModule({ code: WGSL_SHADERS.opticalFlowInit });
      const flowRefineModule = device.createShaderModule({ code: WGSL_SHADERS.opticalFlowRefine });
      inpaintTemporalPipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: inpaintBlendModule, entryPoint: 'main' },
      });
      inpaintNsPipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: inpaintNsModule, entryPoint: 'main' },
      });
      opticalFlowInitPipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: flowInitModule, entryPoint: 'main' },
      });
      opticalFlowRefinePipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module: flowRefineModule, entryPoint: 'main' },
      });

      const selected = maskGeometry.rect!;
      const dilPx = Math.max(0, Math.round(maskGeometry.dilation_px || 4));
      const featherPx = Math.max(0, Math.round(maskGeometry.feather_px || 2));
      const maskPaddedBpr = Math.ceil(srcWidth / 256) * 256;
      const maskData = new Uint8Array(maskPaddedBpr * srcHeight);
      const mx0 = Math.max(0, Math.round(selected.x) - dilPx);
      const my0 = Math.max(0, Math.round(selected.y) - dilPx);
      const mx1 = Math.min(srcWidth - 1, Math.round(selected.x + selected.width) + dilPx);
      const my1 = Math.min(srcHeight - 1, Math.round(selected.y + selected.height) + dilPx);

      if (settings.is_gemini_watermark) {
        // A rectangular mask destroys valid texture around the Gemini glyph
        // and leaves an obvious blur patch. Build the inpaint mask from the
        // canonical alpha silhouette so only actual watermark pixels change.
        const baseMask = new Uint8Array(maskData.length);
        const rx0 = Math.max(0, Math.floor(selected.x));
        const ry0 = Math.max(0, Math.floor(selected.y));
        const rx1 = Math.min(srcWidth - 1, Math.ceil(selected.x + selected.width) - 1);
        const ry1 = Math.min(srcHeight - 1, Math.ceil(selected.y + selected.height) - 1);
        for (let py = ry0; py <= ry1; py++) {
          const profileY = Math.min(
            profHeight - 1,
            Math.max(0, Math.floor(((py + 0.5 - selected.y) / selected.height) * profHeight)),
          );
          for (let px = rx0; px <= rx1; px++) {
            const profileX = Math.min(
              profWidth - 1,
              Math.max(0, Math.floor(((px + 0.5 - selected.x) / selected.width) * profWidth)),
            );
            if (profileData.alpha[profileY * profWidth + profileX] >= 0.04) {
              baseMask[py * maskPaddedBpr + px] = 255;
            }
          }
        }

        const silhouetteDilation = Math.min(2, dilPx);
        for (let py = ry0; py <= ry1; py++) {
          for (let px = rx0; px <= rx1; px++) {
            if (baseMask[py * maskPaddedBpr + px] === 0) continue;
            for (let dy = -silhouetteDilation; dy <= silhouetteDilation; dy++) {
              const yy = py + dy;
              if (yy < 0 || yy >= srcHeight) continue;
              for (let dx = -silhouetteDilation; dx <= silhouetteDilation; dx++) {
                const xx = px + dx;
                if (xx < 0 || xx >= srcWidth) continue;
                maskData[yy * maskPaddedBpr + xx] = 255;
              }
            }
          }
        }
      } else {
        for (let py = my0; py <= my1; py++) {
          for (let px = mx0; px <= mx1; px++) {
            const edgeDist = Math.min(px - mx0, mx1 - px, py - my0, my1 - py);
            const featherAlpha = featherPx > 0 ? Math.min(1, edgeDist / featherPx) : 1;
            maskData[py * maskPaddedBpr + px] = Math.round(featherAlpha * 255);
          }
        }
      }

      inpaintMaskTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: inpaintMaskTexture },
        maskData,
        { bytesPerRow: maskPaddedBpr },
        [srcWidth, srcHeight, 1],
      );

      inpaintDonorTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      inpaintDonorBTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      inpaintDonorCTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const makeFlowTexture = () => device.createTexture({
        size: [opticalFlowWidth, opticalFlowHeight, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
      });
      flowPastPing = makeFlowTexture();
      flowPastPong = makeFlowTexture();
      flowFuturePing = makeFlowTexture();
      flowFuturePong = makeFlowTexture();
      inpaintOutputTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      inpaintPingTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
      });
      inpaintPongTexture = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
      });
    }

    // 4. Mediabunny MP4 Output & Muxer Setup — Tiered output sink.
    // Estimate from the same bitrate used by the encoder so 4K/2x jobs do not
    // accidentally fall back to an unbounded in-memory blob.
    const targetPixels = targetWidth * targetHeight;
    const targetBitrate = targetPixels > 3840 * 2160
      ? 25_000_000
      : targetPixels >= 3840 * 2160
        ? 15_000_000
        : targetPixels >= 2560 * 1440
          ? 10_000_000
          : targetPixels <= 1280 * 720
            ? 4_000_000
            : 6_000_000;
    const estimatedBytes = Math.round(srcDurationSec * targetBitrate / 8);
    const threshold = settings.force_sink_threshold !== undefined ? settings.force_sink_threshold : BLOB_SIZE_THRESHOLD_BYTES;
    const outputContainer = settings.export_container === 'mov' ? 'mov' : 'mp4';
    const outputSink = await createOutputSink(estimatedBytes, threshold, outputContainer);
    const outputFormat = outputContainer === 'mov'
      ? new MovOutputFormat({ fastStart: 'reserve' })
      : new Mp4OutputFormat({ fastStart: 'reserve' });
    const output = new Output({ target: outputSink.mediabunnyTarget, format: outputFormat });
    const maxVideoPackets = Math.max(32, Math.ceil(estimatedTotalFrames * 1.34) + 8);
    const maxAudioPackets = Math.max(128, Math.ceil(srcDurationSec * 200) + 64);

    // Choose the exact browser video codec before creating the mux track. HEVC
    // is only accepted when WebCodecs explicitly reports a supported config.
    const videoCodecChoice = useHighBitPipeline
      ? {
          mediaCodec: 'hevc' as const,
          codecString: await selectMain10Codec(
            targetWidth,
            targetHeight,
            targetBitrate,
            estimatedFps,
            hdrStatus?.decoder_codec || codecStr,
          ),
          hardwareAcceleration: 'no-preference' as const,
        }
      : await selectBrowserVideoCodec(
          settings.export_codec || 'auto', targetWidth, targetHeight, targetBitrate, estimatedFps,
        );
    const videoSource = new EncodedVideoPacketSource(videoCodecChoice.mediaCodec);
    const [videoLanguage, videoName, videoDisposition] = await Promise.all([
      videoTrack.getLanguageCode().catch(() => 'und'),
      videoTrack.getName().catch(() => null),
      videoTrack.getDisposition().catch(() => ({})),
    ]);
    output.addVideoTrack(videoSource, {
      languageCode: videoLanguage,
      name: videoName || undefined,
      disposition: videoDisposition,
      maximumPacketCount: maxVideoPackets,
    });

    // Preserve normalized + raw file metadata when supported by the output muxer.
    try {
      const tags = await input.getMetadataTags();
      if (tags && Object.keys(tags).length > 0) output.setMetadataTags(tags);
    } catch (metadataError) {
      console.warn('[BrowserWorker] Metadata tags could not be preserved:', metadataError);
    }

    const audioTracks = await input.getAudioTracks();
    const primaryAudio = settings.preserve_audio === false ? null : (audioTracks[0] || null);
    let audioPassthroughSource: EncodedAudioPacketSource | null = null;
    let audioTranscodeSource: AudioSampleSource | null = null;
    let audioMode: 'none' | 'passthrough' | 'transcode-aac' | 'unsupported' = primaryAudio ? 'unsupported' : 'none';

    if (primaryAudio) {
      const sourceCodec = await primaryAudio.getCodec().catch(() => null);
      const [audioLanguage, audioName, audioDisposition] = await Promise.all([
        primaryAudio.getLanguageCode().catch(() => 'und'),
        primaryAudio.getName().catch(() => null),
        primaryAudio.getDisposition().catch(() => ({})),
      ]);
      const audioMetadata = {
        languageCode: audioLanguage,
        name: audioName || undefined,
        disposition: audioDisposition,
        maximumPacketCount: maxAudioPackets,
      };
      const outputSupportedCodecs = outputFormat.getSupportedCodecs();
      const target = settings.playback_target || 'maximum_compatibility';
      const copyPreferred = sourceCodec === 'aac' ||
        (target === 'modern_4k_tv' && sourceCodec !== null && ['mp3', 'ac3', 'eac3', 'alac'].includes(sourceCodec));

      if (sourceCodec && copyPreferred && outputSupportedCodecs.includes(sourceCodec)) {
        audioPassthroughSource = new EncodedAudioPacketSource(sourceCodec);
        output.addAudioTrack(audioPassthroughSource, audioMetadata);
        audioMode = 'passthrough';
      } else if (
        typeof AudioDecoder !== 'undefined' &&
        typeof AudioEncoder !== 'undefined' &&
        await primaryAudio.canDecode().catch(() => false)
      ) {
        const sourceRate = await primaryAudio.getSampleRate().catch(() => 48_000);
        const sourceChannels = await primaryAudio.getNumberOfChannels().catch(() => 2);
        const targetRate = sourceRate > 0 ? sourceRate : 48_000;
        const targetChannels = Math.max(1, Math.min(2, sourceChannels || 2));
        let canEncodeAac = false;
        try {
          const support = await AudioEncoder.isConfigSupported({
            codec: 'mp4a.40.2',
            sampleRate: targetRate,
            numberOfChannels: targetChannels,
            bitrate: targetChannels === 1 ? 128_000 : 192_000,
          });
          canEncodeAac = Boolean(support.supported);
        } catch {
          canEncodeAac = false;
        }
        if (canEncodeAac) {
          audioTranscodeSource = new AudioSampleSource({
            codec: 'aac',
            bitrate: targetChannels === 1 ? 128_000 : 192_000,
            transform: { sampleRate: targetRate, numberOfChannels: targetChannels },
          });
          output.addAudioTrack(audioTranscodeSource, audioMetadata);
          audioMode = 'transcode-aac';
        }
      }
    }

    await output.start();

    // 5. Smart browser audio policy: exact AAC packet copy where possible,
    // otherwise decode + WebCodecs AAC re-encode when the browser supports it.
    const tAudioStart = performance.now();
    if (audioPassthroughSource && primaryAudio) {
      const audioSink = new EncodedPacketSink(primaryAudio);
      const audioDecoderConfig = await primaryAudio.getDecoderConfig();
      let firstAudioPkt = true;
      for await (const pkt of audioSink.packets()) {
        if (firstAudioPkt && audioDecoderConfig) {
          await audioPassthroughSource.add(pkt, { decoderConfig: audioDecoderConfig as AudioDecoderConfig });
          firstAudioPkt = false;
        } else {
          await audioPassthroughSource.add(pkt);
        }
      }
      audioPassthroughSource.close();
    } else if (audioTranscodeSource && primaryAudio) {
      const sampleSink = new AudioSampleSink(primaryAudio);
      for await (const sample of sampleSink.samples()) {
        try {
          await audioTranscodeSource.add(sample);
        } finally {
          sample.close();
        }
      }
      audioTranscodeSource.close();
    }
    audio_passthrough_ms += performance.now() - tAudioStart;

    if (primaryAudio && audioMode === 'unsupported') {
      console.warn('[BrowserWorker] Source audio codec cannot be copied or transcoded by this browser; output will be silent.');
    }

    // 6. WebCodecs VideoEncoder Setup
    let processedFrameCount = 0;
    const startTime = performance.now();

    const muxPendingWrites: Promise<void>[] = [];
    let encoderChunksEmitted = 0;
    let muxAddsStarted = 0;
    let muxAddsCompleted = 0;
    let videoEncoderError: string | null = null;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        const tEmit = performance.now();
        encoderChunksEmitted++;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const packet = new EncodedPacket(
          data,
          chunk.type === 'key' ? 'key' : 'delta',
          chunk.timestamp / 1e6,
          (chunk.duration || 33333) / 1e6
        );

        muxAddsStarted++;
        const tMuxStart = performance.now();
        const writePromise = videoSource.add(packet, meta).then(() => {
          muxAddsCompleted++;
          mux_add_ms += performance.now() - tMuxStart;
        });
        muxPendingWrites.push(writePromise);
        encode_emit_ms += performance.now() - tEmit;
      },
      error: (err) => {
        videoEncoderError = err?.message || String(err);
        console.error('WebCodecs VideoEncoder Error:', err);
      },
    });

    videoEncoder.configure({
      codec: videoCodecChoice.codecString,
      width: targetWidth,
      height: targetHeight,
      bitrate: targetBitrate,
      framerate: Math.max(1, Math.round(estimatedFps)),
      hardwareAcceleration: videoCodecChoice.hardwareAcceleration || 'no-preference',
    });

    // 7. Ordered Frame Queue & WebCodecs VideoDecoder Loop
    let incomingFrameCount = 0;
    let nextFrameToProcess = 0;
    const frameQueue = new Map<number, { frame: VideoFrame; timestamp: number; duration: number; decodeQueued: number; decodeCompleted: number }>();
    let isProcessingQueue = false;
    let decodeFinished = false;
    const inpaintLookahead = isInpaintMode ? 2 : 0;

    let passesExecuted = { reverseAlpha: 0, inpaintTemporal: 0, inpaintDiffusion: 0, opticalFlowInit: 0, opticalFlowRefine: 0, opticalWarp: 0, enhance: 0, lanczosH: 0, lanczosV: 0 };

    async function processFrameQueue() {
      if (isProcessingQueue) return;
      isProcessingQueue = true;

      while (frameQueue.has(nextFrameToProcess) && (!isInpaintMode || decodeFinished || frameQueue.has(nextFrameToProcess + inpaintLookahead))) {
        const frameIdx = nextFrameToProcess;
        const item = frameQueue.get(frameIdx)!;
        frameQueue.delete(frameIdx);

        const { frame, timestamp, duration, decodeQueued, decodeCompleted } = item;

        if (frameIdx < trimStartFrame) {
          frame.close();
          nextFrameToProcess++;
          continue;
        }
        if (frameIdx > trimEndFrame) {
          frame.close();
          nextFrameToProcess++;
          continue;
        }

        const gpuStarted = performance.now();
        const traceItem: Partial<FrameTraceItem> = {
          frameIndex: frameIdx,
          sourceTimestamp: timestamp,
          decodeQueued,
          decodeCompleted,
          gpuStarted,
        };

        try {
          if (highBitProcessor) {
            const tHighBitStart = performance.now();
            const outFrame = await highBitProcessor.process(frame);
            processedFrameCount++;
            frame_construct_ms += performance.now() - tHighBitStart;

            const tEncQueueStart = performance.now();
            const isKey = processedFrameCount % 30 === 1;
            if (videoEncoderError || videoEncoder.state !== 'configured') {
              throw new Error(videoEncoderError || `VideoEncoder entered state '${videoEncoder.state}'`);
            }
            videoEncoder.encode(outFrame, { keyFrame: isKey });
            encode_enqueue_ms += performance.now() - tEncQueueStart;
            outFrame.close();
            frame.close();
            nextFrameToProcess++;

            if (isDebugTrace) {
              frameTrace.push({
                frameIndex: frameIdx,
                sourceTimestamp: timestamp,
                decodeQueued: decodeQueued || 0,
                decodeCompleted: decodeCompleted || 0,
                gpuStarted,
                gpuSubmittedAt: performance.now(),
                encodeSubmitted: tEncQueueStart,
                encodedChunkEmitted: performance.now(),
                muxCompleted: performance.now(),
              });
            }

            const elapsedSec = (performance.now() - startTime) / 1000;
            const fps = elapsedSec > 0 ? processedFrameCount / elapsedSec : 0;
            const pct = Math.min(99, Math.round((processedFrameCount / targetFramesToProcess) * 100));
            postProgress(processedFrameCount, targetFramesToProcess, pct, fps, `10-bit HDR frame ${processedFrameCount} (${fps.toFixed(1)} FPS)`, outputSink.report.sinkType);
            continue;
          }

          // Stage 5: VideoFrame -> GPU copy
          const tImportStart = performance.now();
          device.queue.copyExternalImageToTexture(
            { source: frame },
            { texture: inputTexture },
            [srcWidth, srcHeight]
          );
          gpu_import_ms += performance.now() - tImportStart;

          const commandEncoder = device.createCommandEncoder();

          if (
            isInpaintMode &&
            inpaintTemporalPipeline &&
            inpaintNsPipeline &&
            inpaintMaskTexture &&
            inpaintDonorTexture &&
            inpaintDonorBTexture &&
            inpaintDonorCTexture &&
            inpaintOutputTexture &&
            inpaintPingTexture &&
            inpaintPongTexture &&
            opticalFlowInitPipeline &&
            opticalFlowRefinePipeline &&
            flowPastPing &&
            flowPastPong &&
            flowFuturePing &&
            flowFuturePong
          ) {
            // Dense optical flow uses a past and future donor, with a farther
            // temporal neighbour retained as a low-confidence fallback.
            const future1 = frameQueue.get(frameIdx + 1)?.frame;
            const future2 = frameQueue.get(frameIdx + 2)?.frame;
            const pastOldest = donorRing[0];
            const pastNewest = donorRing.length > 0 ? donorRing[donorRing.length - 1] : undefined;
            const donorA = pastNewest || pastOldest || future1 || frame;
            const donorB = future1 || pastOldest || donorA;
            const donorC = future2 || pastOldest || donorB;

            device.queue.copyExternalImageToTexture({ source: donorA }, { texture: inpaintDonorTexture }, [srcWidth, srcHeight]);
            device.queue.copyExternalImageToTexture({ source: donorB }, { texture: inpaintDonorBTexture }, [srcWidth, srcHeight]);
            device.queue.copyExternalImageToTexture({ source: donorC }, { texture: inpaintDonorCTexture }, [srcWidth, srcHeight]);

            const currentClone = frame.clone();
            donorRing.push(currentClone);
            if (donorRing.length > donorRingMax) {
              const expired = donorRing.shift();
              if (expired) expired.close();
            }

            const flowWgX = Math.ceil(opticalFlowWidth / 8);
            const flowWgY = Math.ceil(opticalFlowHeight / 8);
            const runFlowInit = (donor: GPUTexture, out: GPUTexture) => {
              const pass = commandEncoder.beginComputePass();
              pass.setPipeline(opticalFlowInitPipeline!);
              pass.setBindGroup(0, device.createBindGroup({
                layout: opticalFlowInitPipeline!.getBindGroupLayout(0),
                entries: [
                  { binding: 0, resource: inputTextureView },
                  { binding: 1, resource: donor.createView() },
                  { binding: 2, resource: out.createView() },
                ],
              }));
              pass.dispatchWorkgroups(flowWgX, flowWgY);
              pass.end();
            };
            runFlowInit(inpaintDonorTexture, flowPastPing);
            runFlowInit(inpaintDonorBTexture, flowFuturePing);
            passesExecuted.opticalFlowInit += 2;

            let pastIn = flowPastPing;
            let pastOut = flowPastPong;
            let futureIn = flowFuturePing;
            let futureOut = flowFuturePong;
            const runFlowRefine = (donor: GPUTexture, inputFlow: GPUTexture, outputFlow: GPUTexture) => {
              const pass = commandEncoder.beginComputePass();
              pass.setPipeline(opticalFlowRefinePipeline!);
              pass.setBindGroup(0, device.createBindGroup({
                layout: opticalFlowRefinePipeline!.getBindGroupLayout(0),
                entries: [
                  { binding: 0, resource: inputTextureView },
                  { binding: 1, resource: donor.createView() },
                  { binding: 2, resource: inputFlow.createView() },
                  { binding: 3, resource: outputFlow.createView() },
                ],
              }));
              pass.dispatchWorkgroups(flowWgX, flowWgY);
              pass.end();
            };
            for (let flowIter = 0; flowIter < opticalFlowIters; flowIter++) {
              runFlowRefine(inpaintDonorTexture, pastIn, pastOut);
              runFlowRefine(inpaintDonorBTexture, futureIn, futureOut);
              [pastIn, pastOut] = [pastOut, pastIn];
              [futureIn, futureOut] = [futureOut, futureIn];
              passesExecuted.opticalFlowRefine += 2;
            }

            const wgX = Math.ceil(srcWidth / 8);
            const wgY = Math.ceil(srcHeight / 8);
            const warpPass = commandEncoder.beginComputePass();
            warpPass.setPipeline(inpaintTemporalPipeline);
            warpPass.setBindGroup(0, device.createBindGroup({
              layout: inpaintTemporalPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: inputTextureView },
                { binding: 1, resource: inpaintDonorTexture.createView() },
                { binding: 2, resource: inpaintDonorBTexture.createView() },
                { binding: 3, resource: inpaintDonorCTexture.createView() },
                { binding: 4, resource: pastIn.createView() },
                { binding: 5, resource: futureIn.createView() },
                { binding: 6, resource: inpaintMaskTexture.createView() },
                { binding: 7, resource: inpaintOutputTexture.createView() },
              ],
            }));
            warpPass.dispatchWorkgroups(wgX, wgY);
            warpPass.end();
            passesExecuted.opticalWarp++;
            passesExecuted.inpaintTemporal++;

            commandEncoder.copyTextureToTexture(
              { texture: inpaintOutputTexture },
              { texture: inpaintPingTexture },
              [srcWidth, srcHeight, 1],
            );

            for (let iter = 0; iter < nsDiffusionIters; iter++) {
              const even = iter % 2 === 0;
              const inTex = even ? inpaintPingTexture : inpaintPongTexture;
              const outTex = even ? inpaintPongTexture : inpaintPingTexture;
              const nsPass = commandEncoder.beginComputePass();
              nsPass.setPipeline(inpaintNsPipeline);
              nsPass.setBindGroup(0, makeNsBindGroup(inpaintNsPipeline, inTex, inpaintMaskTexture, outTex));
              nsPass.dispatchWorkgroups(wgX, wgY);
              nsPass.end();
              passesExecuted.inpaintDiffusion++;
            }

            const finalDiffusionTex = nsDiffusionIters % 2 === 0 ? inpaintPingTexture : inpaintPongTexture;

            if (isEnhancementEnabled && enhancePipeline && enhanceInputTexture && enhanceUniformBuffer) {
              commandEncoder.copyTextureToTexture(
                { texture: finalDiffusionTex },
                { texture: enhanceInputTexture },
                [srcWidth, srcHeight, 1],
              );
              const enhanceTarget = isScalingRequired ? tempTexture1 : enhanceOutputTexture;
              if (!enhanceTarget) throw new Error('WebGPU enhancement output texture is unavailable.');
              const enhanceTargetView = enhanceTarget === tempTexture1 ? tempTexture1View! : enhanceOutputTexture!.createView();
              const enhancePass = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: enhanceTargetView,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              enhancePass.setPipeline(enhancePipeline);
              enhancePass.setBindGroup(0, device.createBindGroup({
                layout: enhancePipeline.getBindGroupLayout(0),
                entries: [
                  { binding: 0, resource: enhanceInputTexture.createView() },
                  { binding: 1, resource: { buffer: enhanceUniformBuffer } },
                ],
              }));
              enhancePass.draw(6, 1, 0, 0);
              enhancePass.end();
              passesExecuted.enhance++;

              if (!isScalingRequired && enhanceOutputTexture) {
                commandEncoder.copyTextureToTexture(
                  { texture: enhanceOutputTexture },
                  { texture: gpuContext.getCurrentTexture() },
                  [srcWidth, srcHeight, 1],
                );
              }
            } else if (isScalingRequired && tempTexture1) {
              commandEncoder.copyTextureToTexture(
                { texture: finalDiffusionTex },
                { texture: tempTexture1 },
                [srcWidth, srcHeight, 1],
              );
            } else {
              commandEncoder.copyTextureToTexture(
                { texture: finalDiffusionTex },
                { texture: gpuContext.getCurrentTexture() },
                [srcWidth, srcHeight, 1],
              );
            }

            if (isScalingRequired && hBindGroup && vBindGroup) {
              const tLhStart = performance.now();
              const hPass = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: tempTexture2View!,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              hPass.setPipeline(lanczosPipeline);
              hPass.setBindGroup(0, hBindGroup);
              hPass.draw(6, 1, 0, 0);
              hPass.end();
              passesExecuted.lanczosH++;
              lanczos_h_record_ms += performance.now() - tLhStart;

              const tLvStart = performance.now();
              const vPass = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: gpuContext.getCurrentTexture().createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              vPass.setPipeline(lanczosPipeline);
              vPass.setBindGroup(0, vBindGroup);
              vPass.draw(6, 1, 0, 0);
              vPass.end();
              passesExecuted.lanczosV++;
              lanczos_v_record_ms += performance.now() - tLvStart;
            }
          } else if (!isScalingRequired) {
            // Reverse-alpha source-resolution pass
            const tRaStart = performance.now();
            const renderPass = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: isEnhancementEnabled && enhanceInputView ? enhanceInputView : gpuContext.getCurrentTexture().createView(),
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              }],
            });
            renderPass.setPipeline(reverseAlphaPipeline);
            renderPass.setBindGroup(0, reverseAlphaBindGroup);
            renderPass.draw(6, 1, 0, 0);
            renderPass.end();
            passesExecuted.reverseAlpha++;
            reverse_alpha_record_ms += performance.now() - tRaStart;
          } else {
            // 3-Pass 4K Pipeline: CPU command recording timers
            const tRaStart = performance.now();
            const pass1 = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: isEnhancementEnabled && enhanceInputView ? enhanceInputView : tempTexture1View!,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              }],
            });
            pass1.setPipeline(reverseAlphaPipeline);
            pass1.setBindGroup(0, reverseAlphaBindGroup);
            pass1.draw(6, 1, 0, 0);
            pass1.end();
            passesExecuted.reverseAlpha++;
            reverse_alpha_record_ms += performance.now() - tRaStart;

            if (!isEnhancementEnabled) {
              const tLhStart = performance.now();
              const pass2 = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: tempTexture2View!,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              pass2.setPipeline(lanczosPipeline);
              pass2.setBindGroup(0, hBindGroup!);
              pass2.draw(6, 1, 0, 0);
              pass2.end();
              passesExecuted.lanczosH++;
              lanczos_h_record_ms += performance.now() - tLhStart;

              const tLvStart = performance.now();
              const pass3 = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: gpuContext.getCurrentTexture().createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              pass3.setPipeline(lanczosPipeline);
              pass3.setBindGroup(0, vBindGroup!);
              pass3.draw(6, 1, 0, 0);
              pass3.end();
              passesExecuted.lanczosV++;
              lanczos_v_record_ms += performance.now() - tLvStart;
            }
          }

          // Run browser TV enhancement after reverse-alpha processing. Inpainting
          // executes the same enhancement step inside its branch before scaling.
          if (!isInpaintMode && isEnhancementEnabled && enhancePipeline && enhanceInputTexture && enhanceUniformBuffer) {
            const enhanceTarget = isScalingRequired ? tempTexture1 : enhanceOutputTexture;
            if (!enhanceTarget) throw new Error('WebGPU enhancement output texture is unavailable.');
            const enhanceTargetView = enhanceTarget === tempTexture1 ? tempTexture1View! : enhanceOutputTexture!.createView();
            const enhancePass = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: enhanceTargetView,
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              }],
            });
            enhancePass.setPipeline(enhancePipeline);
            enhancePass.setBindGroup(0, device.createBindGroup({
              layout: enhancePipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: enhanceInputTexture.createView() },
                { binding: 1, resource: { buffer: enhanceUniformBuffer } },
              ],
            }));
            enhancePass.draw(6, 1, 0, 0);
            enhancePass.end();
            passesExecuted.enhance++;

            if (!isScalingRequired && enhanceOutputTexture) {
              commandEncoder.copyTextureToTexture(
                { texture: enhanceOutputTexture },
                { texture: gpuContext.getCurrentTexture() },
                [srcWidth, srcHeight, 1],
              );
            } else if (isScalingRequired && hBindGroup && vBindGroup) {
              const tLhStart = performance.now();
              const pass2 = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: tempTexture2View!,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              pass2.setPipeline(lanczosPipeline);
              pass2.setBindGroup(0, hBindGroup);
              pass2.draw(6, 1, 0, 0);
              pass2.end();
              passesExecuted.lanczosH++;
              lanczos_h_record_ms += performance.now() - tLhStart;

              const tLvStart = performance.now();
              const pass3 = commandEncoder.beginRenderPass({
                colorAttachments: [{
                  view: gpuContext.getCurrentTexture().createView(),
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                }],
              });
              pass3.setPipeline(lanczosPipeline);
              pass3.setBindGroup(0, vBindGroup);
              pass3.draw(6, 1, 0, 0);
              pass3.end();
              passesExecuted.lanczosV++;
              lanczos_v_record_ms += performance.now() - tLvStart;
            }
          }

          if (lutBindGroup && lutPipeline && lutInterTexture) {
            commandEncoder.copyTextureToTexture(
              { texture: gpuContext.getCurrentTexture() },
              { texture: lutInterTexture },
              [targetWidth, targetHeight, 1]
            );
            const lutPass = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: gpuContext.getCurrentTexture().createView(),
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                loadOp: 'clear',
                storeOp: 'store',
              }],
            });
            lutPass.setPipeline(lutPipeline);
            lutPass.setBindGroup(0, lutBindGroup);
            lutPass.draw(6, 1, 0, 0);
            lutPass.end();
          }

          const tSubmitStart = performance.now();
          device.queue.submit([commandEncoder.finish()]);
          gpu_submit_ms += performance.now() - tSubmitStart;
          traceItem.gpuSubmittedAt = performance.now();

          // Stage 10: Pipelined GPU sync — await onSubmittedWorkDone every 8 frames
          if (processedFrameCount % 8 === 0) {
            const tSyncStart = performance.now();
            await device.queue.onSubmittedWorkDone();
            gpu_explicit_sync_wait_ms += performance.now() - tSyncStart;
            traceItem.gpuExplicitSyncCompletedAt = performance.now();
            if (uncapturedGpuError !== null) {
              throw new Error(`WebGPU processing failed: ${uncapturedGpuError}`);
            }
          }

          // Stage 11: processed VideoFrame construction
          const tConstructStart = performance.now();
          const outFrame = new VideoFrame(canvas, { timestamp, duration });
          processedFrameCount++;
          frame_construct_ms += performance.now() - tConstructStart;

          // Stage 12: VideoEncoder enqueue time
          const tEncQueueStart = performance.now();
          const isKey = processedFrameCount % 30 === 1;
          traceItem.encodeSubmitted = tEncQueueStart;
          if (videoEncoderError || videoEncoder.state !== 'configured') {
            throw new Error(videoEncoderError || `VideoEncoder entered state '${videoEncoder.state}'`);
          }
          videoEncoder.encode(outFrame, { keyFrame: isKey });
          encode_enqueue_ms += performance.now() - tEncQueueStart;

          outFrame.close();
          frame.close();

          if (isDebugTrace) {
            frameTrace.push({
              frameIndex: frameIdx,
              sourceTimestamp: timestamp,
              decodeQueued: decodeQueued || 0,
              decodeCompleted: decodeCompleted || 0,
              gpuStarted: traceItem.gpuStarted || 0,
              gpuSubmittedAt: traceItem.gpuSubmittedAt || 0,
              gpuExplicitSyncCompletedAt: traceItem.gpuExplicitSyncCompletedAt,
              encodeSubmitted: traceItem.encodeSubmitted || 0,
              encodedChunkEmitted: performance.now(),
              muxCompleted: performance.now(),
            });
          }

          nextFrameToProcess++;

          const elapsedSec = (performance.now() - startTime) / 1000;
          const fps = elapsedSec > 0 ? processedFrameCount / elapsedSec : 0;
          const pct = Math.min(99, Math.round((processedFrameCount / targetFramesToProcess) * 100));

          postProgress(
            processedFrameCount,
            targetFramesToProcess,
            pct,
            fps,
            `Processing frame ${processedFrameCount} (${fps.toFixed(1)} FPS)`,
            outputSink.report.sinkType
          );
        } catch (err: any) {
          console.error('Frame processing error:', err);
          frame.close();
          nextFrameToProcess++;
          if (videoEncoderError || videoEncoder.state === 'closed' || /closed codec/i.test(err?.message || '')) {
            throw new Error(videoEncoderError || err?.message || 'VideoEncoder entered closed state during frame encoding.');
          }
        }
      }

      isProcessingQueue = false;
    }

    const tDecodeStart = performance.now();
    let sampleIdx = 0;
    let lastSampleTimestamp: number | null = null;
    let decoderRecoveries = 0;
    const maxDecoderRecoveries = 4;
    let hardwarePref: 'no-preference' | 'prefer-hardware' | 'prefer-software' = 'no-preference';

    // Proactively check if hardware acceleration is supported for this stream's decoder config
    try {
      const trackConfig = await videoTrack.getDecoderConfig();
      if (trackConfig && typeof VideoDecoder !== 'undefined' && typeof VideoDecoder.isConfigSupported === 'function') {
        const hwSupport = await VideoDecoder.isConfigSupported({
          ...trackConfig,
          hardwareAcceleration: 'prefer-hardware',
        });
        if (!hwSupport.supported) {
          console.warn('[Worker] VideoDecoder hardware acceleration not supported for this track; initializing directly with prefer-software');
          hardwarePref = 'prefer-software';
        }
      }
    } catch (probeErr) {
      console.warn('[Worker] Decoder config probe skipped:', probeErr);
    }

    while (true) {
      const videoSampleSink = new VideoSampleSink(videoTrack, { hardwareAcceleration: hardwarePref });
      try {
        for await (const sample of videoSampleSink.samples(lastSampleTimestamp ?? undefined)) {
          if (lastSampleTimestamp !== null && sample.timestamp <= lastSampleTimestamp) {
            sample.close();
            continue;
          }
          lastSampleTimestamp = sample.timestamp;
          const frame = sample.toVideoFrame();
          const frameIdx = incomingFrameCount++;
          const decodeCompleted = performance.now();
          active_video_frames_peak = Math.max(active_video_frames_peak, frameQueue.size + 1);

          frameQueue.set(frameIdx, {
            frame,
            timestamp: frame.timestamp,
            duration: frame.duration || Math.round(1000000 / estimatedFps),
            decodeQueued: performance.now(),
            decodeCompleted,
          });

          if (sampleIdx === 0) {
            console.log('[Worker] First decoded frame from VideoSampleSink:', frame.codedWidth, 'x', frame.codedHeight, 'ts:', frame.timestamp, 'accel:', hardwarePref);
          }
          sampleIdx++;

          peak_encode_queue_size = Math.max(peak_encode_queue_size, videoEncoder.encodeQueueSize);
          peak_in_flight_frames = Math.max(peak_in_flight_frames, frameQueue.size);
          peak_pending_mux_writes = Math.max(peak_pending_mux_writes, muxPendingWrites.length - muxAddsCompleted);

          sample.close();
          await processFrameQueue();

          while (frameQueue.size > 4 || videoEncoder.encodeQueueSize > 4) {
            await new Promise(r => setTimeout(r, 5));
          }
        }
        break; // All samples decoded successfully
      } catch (decodeErr: any) {
        const isRecoverable = decodeErr && (
          /\bdecod/i.test(String(decodeErr.message || '')) ||
          decodeErr.name === 'EncodingError' ||
          decodeErr.name === 'NotSupportedError'
        );
        if (!isRecoverable || decoderRecoveries >= maxDecoderRecoveries) {
          console.error('[Worker] Fatal decoding error encountered:', decodeErr);
          throw decodeErr;
        }
        decoderRecoveries++;
        await processFrameQueue().catch(() => {});

        // Switch to software decoding on failure
        if (hardwarePref !== 'prefer-software') {
          console.warn(`[Worker] Decode error with '${hardwarePref}' (${decodeErr.message}). Switching to 'prefer-software' decoder (attempt ${decoderRecoveries}/${maxDecoderRecoveries})...`);
          hardwarePref = 'prefer-software';
        } else {
          console.warn(`[Worker] Decode error in software decoder (${decodeErr.message}). Retrying (attempt ${decoderRecoveries}/${maxDecoderRecoveries})...`);
          if (lastSampleTimestamp !== null) {
            lastSampleTimestamp = lastSampleTimestamp + (1 / estimatedFps) * 0.5;
          }
        }
        await new Promise(r => setTimeout(r, 150));
      }
    }

    const tDecodeWait = performance.now();
    decodeFinished = true;
    await processFrameQueue();
    while (nextFrameToProcess < incomingFrameCount) {
      await processFrameQueue();
      await new Promise(r => setTimeout(r, 5));
    }
    decode_wait_ms = performance.now() - tDecodeWait;

    // Requirement 13: Explicit Final GPU Drain before videoEncoder.flush()
    const tFinalGpuSync = performance.now();
    await device.queue.onSubmittedWorkDone();
    gpu_explicit_sync_wait_ms += performance.now() - tFinalGpuSync;
    if (uncapturedGpuError !== null) {
      throw new Error(`WebGPU processing failed: ${uncapturedGpuError}`);
    }

    if (videoEncoderError) {
      throw new Error(`WebCodecs VideoEncoder failed during encoding: ${videoEncoderError}`);
    }

    try {
      if (videoEncoder.state === 'configured') {
        await videoEncoder.flush();
      } else {
        console.warn(`[Worker] VideoEncoder state is '${videoEncoder.state}' instead of 'configured', skipping flush.`);
        if (videoEncoder.state === 'closed') {
          throw new Error(videoEncoderError || 'VideoEncoder was closed unexpectedly during processing.');
        }
      }
    } catch (flushErr: any) {
      console.warn('[Worker] VideoEncoder flush call failed:', flushErr);
      throw new Error(videoEncoderError || flushErr?.message || 'VideoEncoder flush failed.');
    }

    // Ensure all pending encoded packet writes are fully flushed/muxed
    await Promise.all(muxPendingWrites);

    const muxCounters = { encoderChunksEmitted, muxAddsStarted, muxAddsCompleted };
    if (encoderChunksEmitted !== muxAddsStarted || muxAddsStarted !== muxAddsCompleted) {
      throw new Error(`Worker Mux Invariant Failure: emitted=${encoderChunksEmitted}, started=${muxAddsStarted}, completed=${muxAddsCompleted}`);
    }

    const tMuxFin = performance.now();
    videoSource.close();
    await output.finalize();
    mux_finalize_ms = performance.now() - tMuxFin;

    // Get output blob from output sink
    const tSinkStart = performance.now();
    const cleanBlob = await outputSink.getOutputBlob();
    if (!cleanBlob || cleanBlob.size === 0) {
      throw new Error('Local MP4 muxing generated empty output blob.');
    }
    sink_write_ms = performance.now() - tSinkStart;

    const wall_time_ms = performance.now() - wallStart;

    const accounted_time_ms =
      demux_ms +
      gpu_import_ms +
      reverse_alpha_record_ms +
      lanczos_h_record_ms +
      lanczos_v_record_ms +
      gpu_submit_ms +
      gpu_explicit_sync_wait_ms +
      frame_construct_ms +
      encode_enqueue_ms +
      encode_emit_ms +
      audio_passthrough_ms +
      mux_add_ms +
      mux_finalize_ms +
      sink_write_ms +
      decode_wait_ms;

    const unattributed_async_wait_ms = Math.max(0, wall_time_ms - accounted_time_ms);

    postProgress(processedFrameCount, processedFrameCount, 100, 0, 'Watermark removal complete!', outputSink.report.sinkType);

    // Teardown per-job GPU resources
    try {
      inputTexture.destroy();
      alphaTexture.destroy();
      reverseAlphaUniformBuffer.destroy();
      if (tempTexture1) tempTexture1.destroy();
      if (tempTexture2) tempTexture2.destroy();
      if (hScalerUniformBuffer) hScalerUniformBuffer.destroy();
      if (vScalerUniformBuffer) vScalerUniformBuffer.destroy();
      if (enhanceInputTexture) enhanceInputTexture.destroy();
      if (enhanceOutputTexture) enhanceOutputTexture.destroy();
      if (enhanceUniformBuffer) enhanceUniformBuffer.destroy();
      if (inpaintMaskTexture) inpaintMaskTexture.destroy();
      if (inpaintDonorTexture) inpaintDonorTexture.destroy();
      if (inpaintDonorBTexture) inpaintDonorBTexture.destroy();
      if (inpaintDonorCTexture) inpaintDonorCTexture.destroy();
      if (inpaintOutputTexture) inpaintOutputTexture.destroy();
      if (inpaintPingTexture) inpaintPingTexture.destroy();
      if (inpaintPongTexture) inpaintPongTexture.destroy();
      if (flowPastPing) flowPastPing.destroy();
      if (flowPastPong) flowPastPong.destroy();
      if (flowFuturePing) flowFuturePing.destroy();
      if (flowFuturePong) flowFuturePong.destroy();
      if (lut3dTexture) lut3dTexture.destroy();
      if (lutInterTexture) lutInterTexture.destroy();
      highBitProcessor?.destroy();
      for (const donorFrame of donorRing) {
        try { donorFrame.close(); } catch (_) { /* no-op */ }
      }
    } catch (e) {
      // Ignore resource teardown warnings
    }

    const stageProfiling: StageProfilingMetrics = {
      demux_ms: Math.round(demux_ms * 100) / 100,
      decode_queue_ms: Math.round(decode_queue_ms * 100) / 100,
      decode_wait_ms: Math.round(decode_wait_ms * 100) / 100,
      gpu_import_ms: Math.round(gpu_import_ms * 100) / 100,
      reverse_alpha_record_ms: Math.round(reverse_alpha_record_ms * 100) / 100,
      lanczos_h_record_ms: Math.round(lanczos_h_record_ms * 100) / 100,
      lanczos_v_record_ms: Math.round(lanczos_v_record_ms * 100) / 100,
      gpu_submit_ms: Math.round(gpu_submit_ms * 100) / 100,
      gpu_explicit_sync_wait_ms: Math.round(gpu_explicit_sync_wait_ms * 100) / 100,
      frame_construct_ms: Math.round(frame_construct_ms * 100) / 100,
      encode_enqueue_ms: Math.round(encode_enqueue_ms * 100) / 100,
      encode_emit_ms: Math.round(encode_emit_ms * 100) / 100,
      audio_passthrough_ms: Math.round(audio_passthrough_ms * 100) / 100,
      mux_add_ms: Math.round(mux_add_ms * 100) / 100,
      mux_finalize_ms: Math.round(mux_finalize_ms * 100) / 100,
      sink_write_ms: Math.round(sink_write_ms * 100) / 100,
      unattributed_async_wait_ms: Math.round(unattributed_async_wait_ms * 100) / 100,
      wall_time_ms: Math.round(wall_time_ms * 100) / 100,
      gpu_timestamp_queries_supported,
    };

    const queueMetrics: QueueMetrics = {
      peak_decode_queue_size,
      peak_encode_queue_size,
      peak_in_flight_frames,
      peak_pending_mux_writes,
    };

    const memoryMetrics: MemoryMetrics = {
      reusable_textures_count: reusableTexturesCount,
      active_video_frames_peak,
      js_heap_used_bytes: (performance as any).memory ? (performance as any).memory.usedJSHeapSize : undefined,
      output_sink_type: outputSink.report.sinkType,
    };

    const successMsg: WorkerSuccessMessage = {
      type: 'completed',
      blob: cleanBlob,
      output_sink: outputSink.report.sinkType,
      passesExecuted,
      muxCounters,
      stageProfiling,
      queueMetrics,
      memoryMetrics,
      frameTrace: isDebugTrace ? frameTrace : undefined,
    };
    self.postMessage(successMsg);

  } catch (err: any) {
    console.error('[Worker] Fatal error in worker:', err, err?.stack);
    let errMsg = err?.message || 'Worker WebGPU processing error.';
    if (/\bdecod/i.test(errMsg)) {
      errMsg = `Decoding error: Browser WebCodecs decoder rejected this stream profile. Switch to Native Reference.`;
    } else if (/\bencod/i.test(errMsg) || /closed codec/i.test(errMsg)) {
      errMsg = `Encoding error: Browser WebCodecs encoder failed (${errMsg}). Switch to Native Reference.`;
    }
    const errorMsg: WorkerErrorMessage = {
      type: 'failed',
      error: errMsg,
    };
    self.postMessage(errorMsg);
  }
};

function postProgress(current: number, total: number, percentage: number, fps: number, message: string, output_sink: OutputSinkType = 'blob') {
  const msg: WorkerProgressMessage = {
    type: 'progress',
    current_frame: current,
    total_frames: total,
    percentage,
    fps,
    message,
    output_sink,
  };
  self.postMessage(msg);
}

async function selectBrowserVideoCodec(
  requested: string,
  width: number,
  height: number,
  bitrate: number,
  fps: number,
): Promise<{ mediaCodec: 'avc' | 'hevc'; codecString: string; hardwareAcceleration: 'no-preference' | 'prefer-hardware' | 'prefer-software' }> {
  const req = (requested || 'auto').toLowerCase();
  const framerate = Math.max(1, Math.round(fps));
  const accelCandidates: ('no-preference' | 'prefer-hardware' | 'prefer-software')[] = [
    'no-preference',
    'prefer-hardware',
    'prefer-software',
  ];

  if (req === 'hevc' || req === 'h265') {
    const level = width * height > 1920 * 1080 ? 'L153' : 'L120';
    const hevcCandidates = [
      `hvc1.1.6.${level}.B0`,
      `hev1.1.6.${level}.B0`,
      'hvc1.1.6.L93.B0',
    ];
    for (const accel of accelCandidates) {
      for (const codec of hevcCandidates) {
        try {
          const support = await VideoEncoder.isConfigSupported({
            codec, width, height, bitrate, framerate,
            hardwareAcceleration: accel,
          });
          if (support.supported) return { mediaCodec: 'hevc', codecString: codec, hardwareAcceleration: accel };
        } catch { /* continue */ }
      }
    }
    throw new Error(`HEVC/H.265 WebCodecs encoding is not supported for ${width}x${height} in this browser.`);
  }

  const h264Candidates = getH264CodecCandidates(width, height);
  for (const accel of accelCandidates) {
    for (const codec of h264Candidates) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec, width, height, bitrate, framerate,
          hardwareAcceleration: accel,
        });
        if (support.supported) return { mediaCodec: 'avc', codecString: codec, hardwareAcceleration: accel };
      } catch { /* continue */ }
    }
  }
  throw new Error(`WebCodecs H.264 encoding is not supported for ${width}x${height} in this browser.`);
}

function getH264CodecCandidates(width: number, height: number): string[] {
  const maxDim = Math.max(width, height);
  const pixels = width * height;
  if (pixels > 1920 * 1080 || maxDim > 1920) {
    return ['avc1.4d4033', 'avc1.640033', 'avc1.42e033', 'avc1.4d4032', 'avc1.640032']; // Level 5.1 / 5.0 for 4K+
  } else if (pixels >= 1280 * 720 || maxDim >= 1280) {
    // For 1080p landscape (1920x1080) and portrait (1080x1920)
    return [
      'avc1.4d4032', // Level 5.0 Main
      'avc1.640032', // Level 5.0 High
      'avc1.4d402a', // Level 4.2 Main
      'avc1.64002a', // Level 4.2 High
      'avc1.4d4029', // Level 4.1 Main
      'avc1.640029', // Level 4.1 High
      'avc1.4d4028', // Level 4.0 Main
      'avc1.640028', // Level 4.0 High
      'avc1.42e028', // Level 4.0 Baseline
      'avc1.4d401f', // Level 3.1 Main
    ];
  } else {
    return ['avc1.4d401f', 'avc1.42e01f', 'avc1.4d4028']; // Level 3.1 for 720p
  }
}
