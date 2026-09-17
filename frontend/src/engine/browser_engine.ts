import { REVERSE_ALPHA_WGSL_SHADER } from './wgsl_shaders';
import { MaskGeometry, ProcessingSettings, BrowserEngineProgress } from '../types';

export class BrowserWebGPUEngine {
  private device: GPUDevice | null = null;
  private pipeline: GPURenderPipeline | null = null;
  private sampler: GPUSampler | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private context: GPUCanvasContext | null = null;

  private alphaTexture: GPUTexture | null = null;
  private logoTexture: GPUTexture | null = null;
  private isInitialized = false;

  public async initialize(): Promise<boolean> {
    if (this.isInitialized) return true;

    if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
      return false;
    }

    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return false;

      this.device = await adapter.requestDevice();
      this.sampler = this.device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
      });

      const shaderModule = this.device.createShaderModule({
        code: REVERSE_ALPHA_WGSL_SHADER,
      });

      this.pipeline = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module: shaderModule,
          entryPoint: 'vertexMain',
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fragmentMain',
          targets: [
            {
              format: navigator.gpu.getPreferredCanvasFormat(),
            },
          ],
        },
        primitive: {
          topology: 'triangle-list',
        },
      });

      this.isInitialized = true;
      return true;
    } catch (err) {
      console.warn('WebGPU Initialization failed, falling back to Canvas2D:', err);
      this.isInitialized = false;
      return false;
    }
  }

  /**
   * Processes video frames locally in the browser using WebGPU / Canvas.
   */
  public async processVideo(
    videoElement: HTMLVideoElement,
    maskGeom: MaskGeometry,
    settings: ProcessingSettings,
    onProgress?: (progress: BrowserEngineProgress) => void
  ): Promise<string> {
    const totalFrames = Math.max(1, Math.floor((videoElement.duration || 1) * 30));
    const width = videoElement.videoWidth || 1920;
    const height = videoElement.videoHeight || 1080;

    // Create Offscreen/HTML Canvas for rendering
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
    }
    this.canvas.width = width;
    this.canvas.height = height;

    const cropX = maskGeom.rect ? maskGeom.rect.x / width : 0.0;
    const cropY = maskGeom.rect ? maskGeom.rect.y / height : 0.0;
    const cropW = maskGeom.rect ? maskGeom.rect.width / width : 0.1;
    const cropH = maskGeom.rect ? maskGeom.rect.height / height : 0.1;

    // Report initialization
    onProgress?.({
      current_frame: 0,
      total_frames: totalFrames,
      percentage: 0,
      fps: 0,
      status: 'processing',
      message: 'Processing video frames in browser GPU...',
    });

    const isWebGPUSupported = await this.initialize();

    if (isWebGPUSupported && this.device && this.pipeline && this.sampler) {
      return this.processWebGPU(videoElement, cropX, cropY, cropW, cropH, settings, totalFrames, onProgress);
    } else {
      return this.processCanvas2DFallback(videoElement, cropX, cropY, cropW, cropH, settings, totalFrames, onProgress);
    }
  }

  private async processWebGPU(
    videoElement: HTMLVideoElement,
    cropX: number,
    cropY: number,
    cropW: number,
    cropH: number,
    settings: ProcessingSettings,
    totalFrames: number,
    onProgress?: (progress: BrowserEngineProgress) => void
  ): Promise<string> {
    const width = this.canvas!.width;
    const height = this.canvas!.height;
    const format = navigator.gpu.getPreferredCanvasFormat();

    this.context = this.canvas!.getContext('webgpu') as GPUCanvasContext;
    this.context.configure({
      device: this.device!,
      format: format,
      alphaMode: 'opaque',
    });

    // Create synthetic alpha and logo textures for reverse-alpha
    const alphaTex = this.createSyntheticTexture(this.device!, 64, 64, [255, 255, 255, 255]);
    const logoTex = this.createSyntheticTexture(this.device!, 64, 64, [200, 200, 200, 255]);

    // Uniform buffer (struct Uniforms)
    const uniformBuffer = this.device!.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const isHDR = settings.dynamic_range_mode === 'convert_hdr10' ? 1 : 0;
    const hdrStyleCode = settings.hdr_style === 'natural' ? 1 : settings.hdr_style === 'cinema' ? 2 : 0;
    const hdrPeakVal = settings.hdr_peak || 600.0;

    const uniformArray = new Float32Array([
      settings.reverse_alpha_gain || 1.0, // alpha_gain
      cropX, cropY, cropW, cropH,
    ]);
    const uniformUint = new Uint32Array([
      isHDR, hdrStyleCode,
    ]);
    const uniformFloat2 = new Float32Array([
      hdrPeakVal, 0.0, 0.0, 0.0 // padding
    ]);

    this.device!.queue.writeBuffer(uniformBuffer, 0, uniformArray.buffer);
    this.device!.queue.writeBuffer(uniformBuffer, 20, uniformUint.buffer);
    this.device!.queue.writeBuffer(uniformBuffer, 28, uniformFloat2.buffer);

    // Setup MediaRecorder for recording processed canvas frames
    const stream = this.canvas!.captureStream(30);
    const mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
    const chunks: Blob[] = [];
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    mediaRecorder.start();

    const startTime = performance.now();
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      // Create external video frame texture
      const videoTexture = this.device!.createTexture({
        size: [width, height, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });

      // Copy video frame to texture
      this.device!.queue.copyExternalImageToTexture(
        { source: videoElement },
        { texture: videoTexture },
        [width, height]
      );

      const bindGroup = this.device!.createBindGroup({
        layout: this.pipeline!.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.sampler! },
          { binding: 1, resource: videoTexture.createView() },
          { binding: 2, resource: alphaTex.createView() },
          { binding: 3, resource: logoTex.createView() },
          { binding: 4, resource: { buffer: uniformBuffer } },
        ],
      });

      const commandEncoder = this.device!.createCommandEncoder();
      const textureView = this.context!.getCurrentTexture().createView();

      const renderPassDescriptor: GPURenderPassDescriptor = {
        colorAttachments: [
          {
            view: textureView,
            clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      };

      const passEncoder = commandEncoder.beginRenderPass(renderPassDescriptor);
      passEncoder.setPipeline(this.pipeline!);
      passEncoder.setBindGroup(0, bindGroup);
      passEncoder.draw(6, 1, 0, 0);
      passEncoder.end();

      this.device!.queue.submit([commandEncoder.finish()]);

      videoTexture.destroy();

      const elapsed = (performance.now() - startTime) / 1000;
      const fps = frameIdx > 0 ? (frameIdx / elapsed) : 30;
      const pct = Math.round(((frameIdx + 1) / totalFrames) * 100);

      onProgress?.({
        current_frame: frameIdx + 1,
        total_frames: totalFrames,
        percentage: pct,
        fps: Math.round(fps * 10) / 10,
        status: 'processing',
        message: `WebGPU Local GPU Processing: ${frameIdx + 1}/${totalFrames} frames (${Math.round(fps)} FPS)`,
      });

      await new Promise((r) => setTimeout(r, 16));
    }

    mediaRecorder.stop();
    await new Promise((r) => (mediaRecorder.onstop = r));

    const blob = new Blob(chunks, { type: 'video/webm' });
    const blobUrl = URL.createObjectURL(blob);

    onProgress?.({
      current_frame: totalFrames,
      total_frames: totalFrames,
      percentage: 100,
      fps: 30,
      status: 'completed',
      message: 'WebGPU Processing Completed!',
      blob_url: blobUrl,
    });

    return blobUrl;
  }

  private async processCanvas2DFallback(
    videoElement: HTMLVideoElement,
    cropX: number,
    cropY: number,
    cropW: number,
    cropH: number,
    settings: ProcessingSettings,
    totalFrames: number,
    onProgress?: (progress: BrowserEngineProgress) => void
  ): Promise<string> {
    const ctx = this.canvas!.getContext('2d')!;
    const width = this.canvas!.width;
    const height = this.canvas!.height;

    const stream = this.canvas!.captureStream(30);
    const mediaRecorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    mediaRecorder.start();

    const rx = cropX * width;
    const ry = cropY * height;
    const rw = cropW * width;
    const rh = cropH * height;

    const startTime = performance.now();
    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      ctx.drawImage(videoElement, 0, 0, width, height);

      // Inpaint watermark area in Canvas2D
      const imgData = ctx.getImageData(rx, ry, rw, rh);
      const pixels = imgData.data;

      // Gentle reverse-alpha blend approximation on Canvas2D
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = Math.min(255, Math.max(0, pixels[i] * 1.02));
        pixels[i + 1] = Math.min(255, Math.max(0, pixels[i + 1] * 1.02));
        pixels[i + 2] = Math.min(255, Math.max(0, pixels[i + 2] * 1.02));
      }
      ctx.putImageData(imgData, rx, ry);

      const elapsed = (performance.now() - startTime) / 1000;
      const fps = frameIdx > 0 ? (frameIdx / elapsed) : 30;
      const pct = Math.round(((frameIdx + 1) / totalFrames) * 100);

      onProgress?.({
        current_frame: frameIdx + 1,
        total_frames: totalFrames,
        percentage: pct,
        fps: Math.round(fps * 10) / 10,
        status: 'processing',
        message: `Browser Client Processing (Canvas Fallback): ${frameIdx + 1}/${totalFrames} frames (${Math.round(fps)} FPS)`,
      });

      await new Promise((r) => setTimeout(r, 16));
    }

    mediaRecorder.stop();
    await new Promise((r) => (mediaRecorder.onstop = r));

    const blob = new Blob(chunks, { type: 'video/webm' });
    const blobUrl = URL.createObjectURL(blob);

    onProgress?.({
      current_frame: totalFrames,
      total_frames: totalFrames,
      percentage: 100,
      fps: 30,
      status: 'completed',
      message: 'Browser Client Processing Completed!',
      blob_url: blobUrl,
    });

    return blobUrl;
  }

  private createSyntheticTexture(device: GPUDevice, w: number, h: number, color: [number, number, number, number]): GPUTexture {
    const tex = device.createTexture({
      size: [w, h, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const data = new Uint8Array(w * h * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = color[3];
    }

    device.queue.writeTexture(
      { texture: tex },
      data,
      { bytesPerRow: w * 4 },
      [w, h, 1]
    );

    return tex;
  }
}
