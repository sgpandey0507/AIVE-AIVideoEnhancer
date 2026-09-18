/**
 * MIDYIM GEMINI WATERMARK REMOVER - Dedicated WebGPU + WebCodecs Processing Worker
 * Runs 100% off the main thread: Mediabunny MP4 demuxing, WebCodecs VideoDecoder,
 * WGSL ROI Reverse-Alpha + 2-Pass Lanczos3 4K upscaler, WebCodecs VideoEncoder (H.264),
 * AAC passthrough, and local MP4 muxing.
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

export interface WorkerSuccessMessage {
  type: 'completed';
  blob: Blob;
  output_sink: 'blob' | 'opfs' | 'filesystem';
  passesExecuted: { reverseAlpha: number; lanczosH: number; lanczosV: number };
  muxCounters: { encoderChunksEmitted: number; muxAddsStarted: number; muxAddsCompleted: number };
}

export interface WorkerErrorMessage {
  type: 'failed';
  error: string;
}

self.onmessage = async (e: MessageEvent<WorkerProcessRequest>) => {
  const { file, maskGeometry, settings } = e.data;

  try {
    postProgress(0, 100, 0, 0, 'Initializing WebCodecs & WebGPU Worker pipeline...');

    // 1. WebGPU Device Initialization
    if (!navigator.gpu) {
      throw new Error('WebGPU is not supported in this browser environment.');
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('No suitable GPUAdapter found for WebGPU processing.');
    }
    const device = await adapter.requestDevice();

    // 2. Mediabunny MP4 Demuxer & Real Source Metadata Probing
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

    // Compile WGSL Shader Modules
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

    // Reusable Texture Pools
    const inputTexture = device.createTexture({
      size: [srcWidth, srcHeight, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });

    let tempTexture1: GPUTexture | null = null;
    let tempTexture2: GPUTexture | null = null;
    let hScalerUniformBuffer: GPUBuffer | null = null;
    let vScalerUniformBuffer: GPUBuffer | null = null;

    if (isScalingRequired) {
      tempTexture1 = device.createTexture({
        size: [srcWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });

      tempTexture2 = device.createTexture({
        size: [targetWidth, srcHeight, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });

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
    }

    const sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });

    const reverseAlphaBindGroup = device.createBindGroup({
      layout: reverseAlphaPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: sampler },
        { binding: 1, resource: inputTexture.createView() },
        { binding: 2, resource: alphaTexture.createView() },
        { binding: 3, resource: { buffer: reverseAlphaUniformBuffer } },
      ],
    });

    // 4. Mediabunny MP4 Output & Muxer Setup — Gate 8: tiered output sink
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

    // 6. WebCodecs VideoEncoder Setup
    let processedFrameCount = 0;
    const startTime = performance.now();

    // Gate 7: collect all async mux writes so we can drain them before closing the source.
    const muxPendingWrites: Promise<void>[] = [];
    let encoderChunksEmitted = 0;
    let muxAddsStarted = 0;
    let muxAddsCompleted = 0;

    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        encoderChunksEmitted++;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const packet = new EncodedPacket(
          data,
          chunk.type === 'key' ? 'key' : 'delta',
          chunk.timestamp / 1e6,
          (chunk.duration || 33333) / 1e6
        );
        // Push async write so encoder callbacks stay synchronous.
        muxAddsStarted++;
        const writePromise = videoSource.add(packet, meta).then(() => {
          muxAddsCompleted++;
        });
        muxPendingWrites.push(writePromise);
      },
      error: (err) => {
        console.error('WebCodecs VideoEncoder Error:', err);
      },
    });

    // Dynamic H.264 Level Selection based on resolution (Level 4.0 for 1080p, 5.1 for 4K)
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
    });

    // 7. Ordered Frame Queue & WebCodecs VideoDecoder Loop
    let incomingFrameCount = 0;
    let nextFrameToProcess = 0;
    const frameQueue = new Map<number, { frame: VideoFrame; timestamp: number; duration: number }>();
    let isProcessingQueue = false;

    // Gate 7: GPU render-pass execution counters (for Gate 11 telemetry)
    let passesExecuted = { reverseAlpha: 0, lanczosH: 0, lanczosV: 0 };

    async function processFrameQueue() {
      if (isProcessingQueue) return;
      isProcessingQueue = true;

      while (frameQueue.has(nextFrameToProcess)) {
        const item = frameQueue.get(nextFrameToProcess)!;
        frameQueue.delete(nextFrameToProcess);

        const { frame, timestamp, duration } = item;
        try {
          // Copy VideoFrame to WebGPU Input Texture
          device.queue.copyExternalImageToTexture(
            { source: frame },
            { texture: inputTexture },
            [srcWidth, srcHeight]
          );

          const commandEncoder = device.createCommandEncoder();

          if (!isScalingRequired) {
            // Source-Resolution Pass: Render Reverse-Alpha directly to OffscreenCanvas Context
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
          } else {
            // 3-Pass 4K Pipeline: Pass 1 (Reverse-Alpha) -> Pass 2 (Lanczos H) -> Pass 3 (Lanczos V)
            const pass1 = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: tempTexture1!.createView(),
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

            const hBindGroup = device.createBindGroup({
              layout: lanczosPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: sampler },
                { binding: 1, resource: tempTexture1!.createView() },
                { binding: 2, resource: { buffer: hScalerUniformBuffer! } },
              ],
            });

            const pass2 = commandEncoder.beginRenderPass({
              colorAttachments: [{
                view: tempTexture2!.createView(),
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

            const vBindGroup = device.createBindGroup({
              layout: lanczosPipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: sampler },
                { binding: 1, resource: tempTexture2!.createView() },
                { binding: 2, resource: { buffer: vScalerUniformBuffer! } },
              ],
            });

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
          }

          device.queue.submit([commandEncoder.finish()]);
          await device.queue.onSubmittedWorkDone();

          // Capture ACTUAL WebGPU rendered pixels directly from OffscreenCanvas
          const outFrame = new VideoFrame(canvas, { timestamp, duration });
          processedFrameCount++;

          const isKey = processedFrameCount % 30 === 1;
          videoEncoder.encode(outFrame, { keyFrame: isKey });

          outFrame.close();
          frame.close();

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
        frameQueue.set(frameIdx, {
          frame,
          timestamp: frame.timestamp,
          duration: frame.duration || Math.round(1000000 / estimatedFps),
        });
        processFrameQueue();
      },
      error: (err) => {
        console.error('WebCodecs VideoDecoder Error:', err);
      },
    });

    const inputDecoderConfig = await videoTrack.getDecoderConfig();
    if (inputDecoderConfig) {
      videoDecoder.configure(inputDecoderConfig as VideoDecoderConfig);
    } else {
      videoDecoder.configure({
        codec: codecStr,
        codedWidth: srcWidth,
        codedHeight: srcHeight,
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

      // Bounded Queue Backpressure Control
      while (videoDecoder.decodeQueueSize > 4 || videoEncoder.encodeQueueSize > 4) {
        await new Promise(r => setTimeout(r, 10));
      }
    }

    await videoDecoder.flush();
    while (nextFrameToProcess < incomingFrameCount) {
      await new Promise(r => setTimeout(r, 10));
    }
    await videoEncoder.flush();

    // Gate 7 & 11: Ensure all pending encoded packet writes are fully flushed/muxed
    await Promise.all(muxPendingWrites);

    const muxCounters = { encoderChunksEmitted, muxAddsStarted, muxAddsCompleted };
    if (encoderChunksEmitted !== muxAddsStarted || muxAddsStarted !== muxAddsCompleted) {
      throw new Error(`Worker Mux Invariant Failure: emitted=${encoderChunksEmitted}, started=${muxAddsStarted}, completed=${muxAddsCompleted}`);
    }

    videoSource.close();
    await output.finalize();

    // Gate 8: Get output blob from output sink
    const cleanBlob = await outputSink.getOutputBlob();
    if (!cleanBlob || cleanBlob.size === 0) {
      throw new Error('Local MP4 muxing generated empty output blob.');
    }

    postProgress(processedFrameCount, processedFrameCount, 100, 0, 'Watermark removal complete!', outputSink.report.sinkType);

    const successMsg: WorkerSuccessMessage = {
      type: 'completed',
      blob: cleanBlob,
      output_sink: outputSink.report.sinkType,
      passesExecuted,
      muxCounters,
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
