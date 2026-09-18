/**
 * MIDYIM - Browser Local Frame Preview
 * Gate 5: Renders a single cleaned frame preview locally using WebGPU.
 * Decodes one frame from the local file, applies the production reverse-alpha WGSL shader,
 * reads back GPU pixels, returns a blob: URL. Zero /api requests.
 */

import { CANONICAL_WATERMARK_PROFILES, WatermarkProfileData } from './canonical_watermark_profiles';
import { WGSL_SHADERS } from './wgsl_shaders';
import { sampleFrameAtTimestamp } from './browser_frame_sampler';

interface MaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PreviewSettings {
  reverse_alpha_gain?: number;
  reverse_alpha_profile?: string;
}

/**
 * Generate a local browser preview of the watermark-removed frame.
 * Uses the EXACT production WGSL_SHADERS.reverseAlpha shader.
 *
 * @param file - the local video File
 * @param maskRect - the watermark bounding rect in source pixels
 * @param settings - processing settings (gain, profile)
 * @param timeFraction - fractional position in video to sample (0–1), default 0.5
 * @returns Object URL of a PNG preview image, or null if WebGPU unavailable
 */
export async function browserLocalPreview(
  file: File,
  maskRect: MaskRect,
  settings: PreviewSettings,
  timeFraction = 0.5,
): Promise<string | null> {
  // 1. Check WebGPU availability
  if (!navigator.gpu) {
    console.warn('[BrowserPreview] WebGPU not available.');
    return null;
  }

  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    console.warn('[BrowserPreview] No GPUAdapter found.');
    return null;
  }
  const device = await adapter.requestDevice();

  // 2. Sample a frame from the local file
  let imageData: ImageData;
  try {
    // Estimate timestamp from video duration using temporary video element
    const objectUrl = URL.createObjectURL(file);
    const tempVideo = document.createElement('video');
    tempVideo.src = objectUrl;
    tempVideo.muted = true;
    await new Promise<void>((res, rej) => {
      tempVideo.onloadedmetadata = () => res();
      tempVideo.onerror = () => rej(new Error('Cannot load video for preview'));
    });
    const duration = tempVideo.duration;
    URL.revokeObjectURL(objectUrl);

    const t = Math.min(Math.max(timeFraction * duration, 0), duration - 0.05);
    imageData = await sampleFrameAtTimestamp(file, t);
  } catch (e) {
    console.warn('[BrowserPreview] Frame sampling failed:', e);
    return null;
  }

  const { width: W, height: H } = imageData;

  // 3. Upload input frame to GPU texture
  const inputTexture = device.createTexture({
    size: [W, H, 1],
    format: 'rgba8unorm',
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.writeTexture(
    { texture: inputTexture },
    imageData.data,
    { bytesPerRow: W * 4 },
    [W, H, 1],
  );

  // 4. Load profile alpha texture
  const profileKey = settings.reverse_alpha_profile || '96';
  const profileData: WatermarkProfileData =
    CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96'];
  const profWidth = profileData.width;
  const profHeight = profileData.height;

  const alphaTexture = device.createTexture({
    size: [profWidth, profHeight, 1],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const rawAlpha = new Uint8Array(
    profileData.alpha.map((a) => Math.max(0, Math.min(255, Math.round(a * 255)))),
  );
  const paddedBPR = Math.ceil(profWidth / 256) * 256;
  const paddedAlpha = new Uint8Array(paddedBPR * profHeight);
  for (let y = 0; y < profHeight; y++) {
    paddedAlpha.set(rawAlpha.subarray(y * profWidth, (y + 1) * profWidth), y * paddedBPR);
  }
  device.queue.writeTexture(
    { texture: alphaTexture },
    paddedAlpha,
    { bytesPerRow: paddedBPR },
    [profWidth, profHeight, 1],
  );

  // 5. Uniform buffer for reverse-alpha pass
  const gain = settings.reverse_alpha_gain ?? 1.0;
  const uniformBuffer = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uniforms = new Float32Array([
    maskRect.x / W,
    maskRect.y / H,
    maskRect.width / W,
    maskRect.height / H,
    gain,
    0.0,
    0.0,
    0.0,
    W,
    H,
    W,
    H,
  ]);
  device.queue.writeBuffer(uniformBuffer, 0, uniforms);

  // 6. Compile production shader (EXACT WGSL_SHADERS.reverseAlpha)
  const shaderModule = device.createShaderModule({ code: WGSL_SHADERS.reverseAlpha });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: shaderModule, entryPoint: 'vertexMain' },
    fragment: {
      module: shaderModule,
      entryPoint: 'fragmentMain',
      targets: [{ format: 'rgba8unorm' }],
    },
    primitive: { topology: 'triangle-list' },
  });

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

  // 7. Render to an offscreen texture
  const outputTexture = device.createTexture({
    size: [W, H, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: sampler },
      { binding: 1, resource: inputTexture.createView() },
      { binding: 2, resource: alphaTexture.createView() },
      { binding: 3, resource: { buffer: uniformBuffer } },
    ],
  });

  const commandEncoder = device.createCommandEncoder();
  const renderPass = commandEncoder.beginRenderPass({
    colorAttachments: [
      {
        view: outputTexture.createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      },
    ],
  });
  renderPass.setPipeline(pipeline);
  renderPass.setBindGroup(0, bindGroup);
  renderPass.draw(6, 1, 0, 0);
  renderPass.end();

  // 8. Readback from GPU
  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readBuffer = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  commandEncoder.copyTextureToBuffer(
    { texture: outputTexture },
    { buffer: readBuffer, bytesPerRow },
    [W, H, 1],
  );
  device.queue.submit([commandEncoder.finish()]);
  await device.queue.onSubmittedWorkDone();

  await readBuffer.mapAsync(GPUMapMode.READ);
  const rawOutput = new Uint8Array(readBuffer.getMappedRange());

  // De-pad rows (bytesPerRow may be larger than W*4)
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    pixels.set(rawOutput.subarray(y * bytesPerRow, y * bytesPerRow + W * 4), y * W * 4);
  }
  readBuffer.unmap();

  // 9. Draw to canvas and return blob URL
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.putImageData(new ImageData(pixels, W, H), 0, 0);

  return new Promise<string | null>((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, 'image/jpeg', 0.90);
  });
}

