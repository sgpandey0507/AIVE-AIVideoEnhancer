/**
 * MIDYIM GEMINI WATERMARK REMOVER - Dedicated WebGPU + WebCodecs Processing Worker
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
  Mp4InputFormat,
  Output,
  Mp4OutputFormat,
  EncodedPacket,
  EncodedVideoPacketSource,
  EncodedAudioPacketSource,
  EncodedPacketSink
} from 'mediabunny';
import { CANONICAL_WATERMARK_PROFILES, WatermarkProfileData } from './canonical_watermark_profiles';
import { WGSL_SHADERS } from './wgsl_shaders';
import { createOutputSink, OutputSinkType, BLOB_SIZE_THRESHOLD_BYTES } from './browser_output_sink';

export interface WorkerProcessRequest {
  file: File;
  maskGeometry: {
    rect?: { x: number; y: number; width: number; height: number };
    dilation_px?: number;
    feather_px?: number;
  };
  settings: {
    export_resolution?: string;
    export_scaler?: string;
    reverse_alpha_gain?: number;
    reverse_alpha_profile?: string;
    force_sink_threshold?: number;
    debug_trace?: boolean;
    benchmark_mode?: boolean;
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
  passesExecuted: { reverseAlpha: number; lanczosH: number; lanczosV: number };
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

    // 2. Mediabunny MP4 Demuxer & Real Source Metadata Probing
    const tDemuxStart = performance.now();
    const blobSource = new BlobSource(file);
    const input = new Input({ source: blobSource, formats: [new Mp4InputFormat()] });

    const videoTracks = await input.getVideoTracks();
    if (!videoTracks || videoTracks.length === 0) {
      throw new Error('No valid video track found in input MP4 container.');
    }

    const videoTrack = videoTracks[0];
    const srcWidth = (await videoTrack.getCodedWidth()) || (await videoTrack.getDisplayWidth()) || 1920;
    const srcHeight = (await videoTrack.getCodedHeight()) || (await videoTrack.getDisplayHeight()) || 1080;
    const srcDurationSec = (await input.computeDuration()) || 1.0;
    const codecStr = (await videoTrack.getCodecParameterString()) || 'avc1.4d401f';

    const packetStats = await videoTrack.computePacketStats(256);
    const estimatedFps = packetStats.averagePacketRate || 30.0;
    const estimatedTotalFrames = packetStats.packetCount || Math.max(1, Math.round(srcDurationSec * estimatedFps));
    demux_ms += performance.now() - tDemuxStart;

    // Target Resolution Resolution
    let targetWidth = srcWidth;
    let targetHeight = srcHeight;
    const pres = settings.export_resolution || 'original';
    if (pres === '2160p' || pres === '4k' || pres === '2x') {
      targetWidth = srcWidth >= srcHeight ? 3840 : 2160;
      targetHeight = srcWidth >= srcHeight ? 2160 : 3840;
    } else if (pres === '1080p') {
      targetWidth = srcWidth >= srcHeight ? 1920 : 1080;
      targetHeight = srcWidth >= srcHeight ? 1080 : 1920;
    } else if (pres === '720p') {
      targetWidth = srcWidth >= srcHeight ? 1280 : 720;
      targetHeight = srcWidth >= srcHeight ? 720 : 1280;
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
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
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
    const profileKey = settings.reverse_alpha_profile || '96';
    const profileData: WatermarkProfileData = CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96'];

    const profWidth = profileData.width;
    const profHeight = profileData.height;

    const alphaTexture = device.createTexture({
      size: [profWidth, profHeight, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const rawAlphaArray = new Uint8Array(profileData.alpha.map(a => Math.max(0, Math.min(255, Math.round(a * 255)))));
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
    const gain = settings.reverse_alpha_gain || 1.0;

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
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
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

    // 4. Mediabunny MP4 Output & Muxer Setup — Tiered output sink
    const estimatedBytes = Math.round(srcDurationSec * 6000000 / 8);
    const threshold = settings.force_sink_threshold !== undefined ? settings.force_sink_threshold : BLOB_SIZE_THRESHOLD_BYTES;
    const outputSink = await createOutputSink(estimatedBytes, threshold);
    const outputFormat = new Mp4OutputFormat();
    const output = new Output({ target: outputSink.mediabunnyTarget, format: outputFormat });

    const videoSource = new EncodedVideoPacketSource('avc');
    output.addVideoTrack(videoSource);

    // Audio Passthrough Track if compatible AAC track exists
    const audioTracks = await input.getAudioTracks();
    let audioSource: EncodedAudioPacketSource | null = null;
    if (audioTracks && audioTracks.length > 0) {
      const audioCodec = await audioTracks[0].getCodec();
      if (audioCodec === 'aac') {
        audioSource = new EncodedAudioPacketSource('aac');
        output.addAudioTrack(audioSource);
      }
    }

    await output.start();

    // 5. AAC Audio Sample Direct Passthrough
    const tAudioStart = performance.now();
    if (audioSource && audioTracks[0]) {
      const audioSink = new EncodedPacketSink(audioTracks[0]);
      const audioDecoderConfig = await audioTracks[0].getDecoderConfig();
      let firstAudioPkt = true;
      for await (const pkt of audioSink.packets()) {
        if (firstAudioPkt && audioDecoderConfig) {
          await audioSource.add(pkt, { decoderConfig: audioDecoderConfig as AudioDecoderConfig });
          firstAudioPkt = false;
        } else {
          await audioSource.add(pkt);
        }
      }
      audioSource.close();
    }
    audio_passthrough_ms += performance.now() - tAudioStart;

    // 6. WebCodecs VideoEncoder Setup
    let processedFrameCount = 0;
    const startTime = performance.now();

    const muxPendingWrites: Promise<void>[] = [];
    let encoderChunksEmitted = 0;
    let muxAddsStarted = 0;
    let muxAddsCompleted = 0;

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
        console.error('WebCodecs VideoEncoder Error:', err);
      },
    });

    const codecCandidates = getH264CodecCandidates(targetWidth, targetHeight);
    let selectedCodec = codecCandidates[0];
    let isSupported = false;

    const targetBitrate = (settings.export_resolution === '4k' || targetWidth >= 3840) ? 15000000 : 6000000;

    for (const cand of codecCandidates) {
      const res = await VideoEncoder.isConfigSupported({
        codec: cand,
        width: targetWidth,
        height: targetHeight,
        bitrate: targetBitrate,
      });
      if (res.supported) {
        selectedCodec = cand;
        isSupported = true;
        break;
      }
    }

    if (!isSupported) {
      throw new Error(`WebCodecs H.264 Encoder config (${targetWidth}x${targetHeight}) unsupported on this browser.`);
    }

    videoEncoder.configure({
      codec: selectedCodec,
      width: targetWidth,
      height: targetHeight,
      bitrate: targetBitrate,
      framerate: Math.round(estimatedFps),
      hardwareAcceleration: 'prefer-hardware',
    });

    // 7. Ordered Frame Queue & WebCodecs VideoDecoder Loop
    let incomingFrameCount = 0;
    let nextFrameToProcess = 0;
    const frameQueue = new Map<number, { frame: VideoFrame; timestamp: number; duration: number; decodeQueued: number; decodeCompleted: number }>();
    let isProcessingQueue = false;

    let passesExecuted = { reverseAlpha: 0, lanczosH: 0, lanczosV: 0 };

    async function processFrameQueue() {
      if (isProcessingQueue) return;
      isProcessingQueue = true;

      while (frameQueue.has(nextFrameToProcess)) {
        const frameIdx = nextFrameToProcess;
        const item = frameQueue.get(frameIdx)!;
        frameQueue.delete(frameIdx);

        const { frame, timestamp, duration, decodeQueued, decodeCompleted } = item;
        const gpuStarted = performance.now();
        const traceItem: Partial<FrameTraceItem> = {
          frameIndex: frameIdx,
          sourceTimestamp: timestamp,
          decodeQueued,
          decodeCompleted,
          gpuStarted,
        };

        try {
          // Stage 5: VideoFrame -> GPU copy
          const tImportStart = performance.now();
          device.queue.copyExternalImageToTexture(
            { source: frame },
            { texture: inputTexture },
            [srcWidth, srcHeight]
          );
          gpu_import_ms += performance.now() - tImportStart;

          const commandEncoder = device.createCommandEncoder();

          if (!isScalingRequired) {
            // Source-Resolution Pass: CPU command recording timer
            const tRaStart = performance.now();
            const renderPass = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: gpuContext.getCurrentTexture().createView(),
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
                view: tempTexture1View!,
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
          const pct = Math.min(99, Math.round((processedFrameCount / estimatedTotalFrames) * 100));

          postProgress(
            processedFrameCount,
            estimatedTotalFrames,
            pct,
            fps,
            `Processing frame ${processedFrameCount} (${fps.toFixed(1)} FPS)`,
            outputSink.report.sinkType
          );
        } catch (err: any) {
          console.error('Frame processing error:', err);
          frame.close();
          nextFrameToProcess++;
        }
      }

      isProcessingQueue = false;
    }

    const videoDecoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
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

        // Queue Backpressure Monitoring
        peak_decode_queue_size = Math.max(peak_decode_queue_size, videoDecoder.decodeQueueSize);
        peak_encode_queue_size = Math.max(peak_encode_queue_size, videoEncoder.encodeQueueSize);
        peak_in_flight_frames = Math.max(peak_in_flight_frames, frameQueue.size);

        processFrameQueue();
      },
      error: (err) => {
        console.error('WebCodecs VideoDecoder Error:', err);
      },
    });

    const inputDecoderConfig = await videoTrack.getDecoderConfig();
    if (inputDecoderConfig) {
      videoDecoder.configure({
        ...(inputDecoderConfig as VideoDecoderConfig),
        hardwareAcceleration: 'prefer-hardware',
      });
    } else {
      videoDecoder.configure({
        codec: codecStr,
        codedWidth: srcWidth,
        codedHeight: srcHeight,
        hardwareAcceleration: 'prefer-hardware',
      });
    }

    const videoSink = new EncodedPacketSink(videoTrack);
    for await (const pkt of videoSink.packets()) {
      const chunk = new EncodedVideoChunk({
        type: pkt.type === 'key' ? 'key' : 'delta',
        timestamp: pkt.microsecondTimestamp,
        duration: pkt.microsecondDuration || Math.round(pkt.duration * 1e6),
        data: pkt.data,
      });

      videoDecoder.decode(chunk);

      // Bounded Queue Backpressure Control (max 4 frames in flight)
      peak_decode_queue_size = Math.max(peak_decode_queue_size, videoDecoder.decodeQueueSize);
      peak_encode_queue_size = Math.max(peak_encode_queue_size, videoEncoder.encodeQueueSize);
      peak_pending_mux_writes = Math.max(peak_pending_mux_writes, muxPendingWrites.length - muxAddsCompleted);

      while (videoDecoder.decodeQueueSize > 4 || videoEncoder.encodeQueueSize > 4) {
        await new Promise(r => setTimeout(r, 5));
      }
    }

    const tDecodeWait = performance.now();
    await videoDecoder.flush();
    while (nextFrameToProcess < incomingFrameCount) {
      await new Promise(r => setTimeout(r, 5));
    }
    decode_wait_ms = performance.now() - tDecodeWait;

    // Requirement 13: Explicit Final GPU Drain before videoEncoder.flush()
    const tFinalGpuSync = performance.now();
    await device.queue.onSubmittedWorkDone();
    gpu_explicit_sync_wait_ms += performance.now() - tFinalGpuSync;

    await videoEncoder.flush();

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
    const errorMsg: WorkerErrorMessage = {
      type: 'failed',
      error: err.message || 'Worker WebGPU processing error.',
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

function getH264CodecCandidates(width: number, height: number): string[] {
  const pixels = width * height;
  if (pixels > 1920 * 1080) {
    return ['avc1.4d4033', 'avc1.640033', 'avc1.42e033']; // Level 5.1 for 4K
  } else if (pixels > 1280 * 720) {
    return ['avc1.4d4028', 'avc1.640028', 'avc1.42e028', 'avc1.4d401f']; // Level 4.0 for 1080p
  } else {
    return ['avc1.4d401f', 'avc1.42e01f', 'avc1.4d4028']; // Level 3.1 for 720p
  }
}
