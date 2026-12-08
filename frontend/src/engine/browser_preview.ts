/**
 * AIVE-AIVideoEnhancer - Browser Local Frame Preview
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


interface PreviewEnhancementConfig {
  enabled: boolean;
  deblock_strength: number;
  denoise_strength: number;
  deband_strength: number;
  sharpen_strength: number;
  grain_protection: boolean;
}

function appendEnhancementPass(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  input: GPUTexture,
  width: number,
  height: number,
  config?: PreviewEnhancementConfig,
): { texture: GPUTexture; cleanup: () => void } | null {
  if (!config?.enabled) return null;
  const sum = config.deblock_strength + config.denoise_strength + config.deband_strength + config.sharpen_strength;
  if (sum <= 0.001) return null;

  try {
    const output = device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
    const uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uniform, 0, new Float32Array([
      config.deblock_strength || 0,
      config.denoise_strength || 0,
      config.deband_strength || 0,
      config.sharpen_strength || 0,
      config.grain_protection ? 1 : 0,
      width,
      height,
      0,
    ]));
    const module = device.createShaderModule({ code: WGSL_SHADERS.videoEnhance });
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{ format: 'rgba8unorm' }],
      },
      primitive: { topology: 'triangle-list' },
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: output.createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: input.createView() },
        { binding: 1, resource: { buffer: uniform } },
      ],
    }));
    pass.draw(6, 1, 0, 0);
    pass.end();
    return { texture: output, cleanup: () => { output.destroy(); uniform.destroy(); } };
  } catch (err) {
    console.warn('[BrowserPreview] appendEnhancementPass skipped:', err);
    return null;
  }
}

interface PreviewSettings {
  reverse_alpha_gain?: number;
  reverse_alpha_profile?: string;
  browser_enhancement?: PreviewEnhancementConfig;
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
  const profileKey = settings.reverse_alpha_profile && settings.reverse_alpha_profile !== 'auto'
    ? settings.reverse_alpha_profile
    : (maskRect.width <= 40 ? '36' : maskRect.width <= 56 ? '48' : '96-20260520');
  const profileData: WatermarkProfileData =
    CANONICAL_WATERMARK_PROFILES[profileKey] || CANONICAL_WATERMARK_PROFILES['96-20260520'] || CANONICAL_WATERMARK_PROFILES['96'];
  const profWidth = profileData.width;
  const profHeight = profileData.height;

  const alphaTexture = device.createTexture({
    size: [profWidth, profHeight, 1],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });

  // Apply edge boost for video compression (matching Allenk / GargantuaX standard)
  const rawAlpha = new Uint8Array(profWidth * profHeight);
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
    rawAlpha[i] = Math.max(0, Math.min(255, Math.round(boosted * 255)));
  }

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
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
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
  const enhancementPass = appendEnhancementPass(device, commandEncoder, outputTexture, W, H, settings.browser_enhancement);
  const finalPreviewTexture = enhancementPass?.texture || outputTexture;

  // 8. Readback from GPU
  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readBuffer = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  commandEncoder.copyTextureToBuffer(
    { texture: finalPreviewTexture },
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
  enhancementPass?.cleanup();
  readBuffer.destroy();
  outputTexture.destroy();
  inputTexture.destroy();
  alphaTexture.destroy();
  uniformBuffer.destroy();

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


interface InpaintPreviewSettings {
  dilation_px?: number;
  feather_px?: number;
  quality_mode?: 'FAST' | 'BALANCED' | 'HIGH_QUALITY';
  temporal_recovery_window?: number;
  is_gemini_watermark?: boolean;
  reverse_alpha_profile?: string;
  browser_enhancement?: PreviewEnhancementConfig;
}

/**
 * Generate a browser-local custom-region inpainting preview.
 * Uses the same temporal-blend + diffusion WGSL shaders as the full WebGPU worker.
 */
export async function browserLocalInpaintPreview(
  file: File,
  maskRect: MaskRect,
  settings: InpaintPreviewSettings,
  timeFraction = 0.5,
): Promise<string | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();

  const objectUrl = URL.createObjectURL(file);
  const tempVideo = document.createElement('video');
  tempVideo.src = objectUrl;
  tempVideo.muted = true;
  tempVideo.preload = 'metadata';

  let duration = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Preview metadata timed out')), 5000);
      tempVideo.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      tempVideo.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Cannot load video for inpainting preview'));
      };
    });
    duration = tempVideo.duration;
  } finally {
    tempVideo.removeAttribute('src');
    tempVideo.load();
    URL.revokeObjectURL(objectUrl);
  }

  if (!Number.isFinite(duration) || duration <= 0) return null;
  const sourceTime = Math.min(Math.max(timeFraction * duration, 0), Math.max(0, duration - 0.05));
  const donorOffset = Math.min(1.0, Math.max(0.25, (settings.temporal_recovery_window || 15) / 30));
  const maxTime = Math.max(0, duration - 0.05);
  const donorBefore = Math.max(0, sourceTime - donorOffset);
  const donorAfter = Math.min(maxTime, sourceTime + donorOffset);
  const donorFar = sourceTime >= donorOffset * 2
    ? Math.max(0, sourceTime - donorOffset * 2)
    : Math.min(maxTime, sourceTime + donorOffset * 2);

  const [sourceImage, donorAImage, donorBImage, donorCImage] = await Promise.all([
    sampleFrameAtTimestamp(file, sourceTime),
    sampleFrameAtTimestamp(file, donorBefore),
    sampleFrameAtTimestamp(file, donorAfter),
    sampleFrameAtTimestamp(file, donorFar),
  ]);
  const W = sourceImage.width;
  const H = sourceImage.height;
  for (const donor of [donorAImage, donorBImage, donorCImage]) {
    if (donor.width !== W || donor.height !== H) {
      throw new Error('Donor frame dimensions do not match source frame.');
    }
  }

  const makeRgbaTexture = (image: ImageData) => {
    const texture = device.createTexture({
      size: [W, H, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture },
      image.data,
      { bytesPerRow: W * 4 },
      [W, H, 1],
    );
    return texture;
  };

  const inputTexture = makeRgbaTexture(sourceImage);
  const donorTexture = makeRgbaTexture(donorAImage);
  const donorBTexture = makeRgbaTexture(donorBImage);
  const donorCTexture = makeRgbaTexture(donorCImage);
  const maskTexture = device.createTexture({
    size: [W, H, 1],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const blendTexture = device.createTexture({
    size: [W, H, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });
  const pingTexture = device.createTexture({
    size: [W, H, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC,
  });
  const pongTexture = device.createTexture({
    size: [W, H, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
  });

  const dilation = Math.max(0, Math.round(settings.dilation_px || 4));
  const feather = Math.max(0, Math.round(settings.feather_px || 2));
  const maskBpr = Math.ceil(W / 256) * 256;
  const mask = new Uint8Array(maskBpr * H);
  const x0 = Math.max(0, Math.round(maskRect.x) - dilation);
  const y0 = Math.max(0, Math.round(maskRect.y) - dilation);
  const x1 = Math.min(W - 1, Math.round(maskRect.x + maskRect.width) + dilation);
  const y1 = Math.min(H - 1, Math.round(maskRect.y + maskRect.height) + dilation);
  if (settings.is_gemini_watermark) {
    const profile = CANONICAL_WATERMARK_PROFILES[settings.reverse_alpha_profile || '96']
      || CANONICAL_WATERMARK_PROFILES['96'];
    const baseMask = new Uint8Array(mask.length);
    const rx0 = Math.max(0, Math.floor(maskRect.x));
    const ry0 = Math.max(0, Math.floor(maskRect.y));
    const rx1 = Math.min(W - 1, Math.ceil(maskRect.x + maskRect.width) - 1);
    const ry1 = Math.min(H - 1, Math.ceil(maskRect.y + maskRect.height) - 1);
    for (let y = ry0; y <= ry1; y++) {
      const profileY = Math.min(profile.height - 1, Math.max(
        0,
        Math.floor(((y + 0.5 - maskRect.y) / maskRect.height) * profile.height),
      ));
      for (let x = rx0; x <= rx1; x++) {
        const profileX = Math.min(profile.width - 1, Math.max(
          0,
          Math.floor(((x + 0.5 - maskRect.x) / maskRect.width) * profile.width),
        ));
        if (profile.alpha[profileY * profile.width + profileX] >= 0.04) {
          baseMask[y * maskBpr + x] = 255;
        }
      }
    }
    const silhouetteDilation = Math.min(2, dilation);
    for (let y = ry0; y <= ry1; y++) {
      for (let x = rx0; x <= rx1; x++) {
        if (baseMask[y * maskBpr + x] === 0) continue;
        for (let dy = -silhouetteDilation; dy <= silhouetteDilation; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          for (let dx = -silhouetteDilation; dx <= silhouetteDilation; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            mask[yy * maskBpr + xx] = 255;
          }
        }
      }
    }
  } else {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const edge = Math.min(x - x0, x1 - x, y - y0, y1 - y);
        const alpha = feather > 0 ? Math.min(1, edge / feather) : 1;
        mask[y * maskBpr + x] = Math.round(alpha * 255);
      }
    }
  }
  device.queue.writeTexture({ texture: maskTexture }, mask, { bytesPerRow: maskBpr }, [W, H, 1]);

  const blendModule = device.createShaderModule({ code: WGSL_SHADERS.inpaintOpticalWarp });
  const diffusionModule = device.createShaderModule({ code: WGSL_SHADERS.inpaintNsDiffusion });
  const flowInitModule = device.createShaderModule({ code: WGSL_SHADERS.opticalFlowInit });
  const flowRefineModule = device.createShaderModule({ code: WGSL_SHADERS.opticalFlowRefine });
  const blendPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: blendModule, entryPoint: 'main' },
  });
  const diffusionPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: diffusionModule, entryPoint: 'main' },
  });
  const flowInitPipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: flowInitModule, entryPoint: 'main' },
  });
  const flowRefinePipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: flowRefineModule, entryPoint: 'main' },
  });
  const makeDiffusionBindGroup = (input: GPUTexture, output: GPUTexture) => device.createBindGroup({
    layout: diffusionPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: input.createView() },
      { binding: 1, resource: maskTexture.createView() },
      { binding: 2, resource: output.createView() },
    ],
  });

  const flowScale = settings.quality_mode === 'FAST' ? 4 : settings.quality_mode === 'HIGH_QUALITY' ? 2 : 3;
  const flowIterations = settings.quality_mode === 'FAST' ? 2 : settings.quality_mode === 'HIGH_QUALITY' ? 6 : 4;
  const flowW = Math.max(1, Math.ceil(W / flowScale));
  const flowH = Math.max(1, Math.ceil(H / flowScale));
  const makeFlowTexture = () => device.createTexture({
    size: [flowW, flowH, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING,
  });
  const pastPing = makeFlowTexture();
  const pastPong = makeFlowTexture();
  const futurePing = makeFlowTexture();
  const futurePong = makeFlowTexture();

  const encoder = device.createCommandEncoder();
  const runFlowInit = (donor: GPUTexture, output: GPUTexture) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(flowInitPipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: flowInitPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: inputTexture.createView() },
        { binding: 1, resource: donor.createView() },
        { binding: 2, resource: output.createView() },
      ],
    }));
    pass.dispatchWorkgroups(Math.ceil(flowW / 8), Math.ceil(flowH / 8));
    pass.end();
  };
  runFlowInit(donorTexture, pastPing);
  runFlowInit(donorBTexture, futurePing);

  let pastIn = pastPing;
  let pastOut = pastPong;
  let futureIn = futurePing;
  let futureOut = futurePong;
  const runFlowRefine = (donor: GPUTexture, inputFlow: GPUTexture, outputFlow: GPUTexture) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(flowRefinePipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: flowRefinePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: inputTexture.createView() },
        { binding: 1, resource: donor.createView() },
        { binding: 2, resource: inputFlow.createView() },
        { binding: 3, resource: outputFlow.createView() },
      ],
    }));
    pass.dispatchWorkgroups(Math.ceil(flowW / 8), Math.ceil(flowH / 8));
    pass.end();
  };
  for (let i = 0; i < flowIterations; i++) {
    runFlowRefine(donorTexture, pastIn, pastOut);
    runFlowRefine(donorBTexture, futureIn, futureOut);
    [pastIn, pastOut] = [pastOut, pastIn];
    [futureIn, futureOut] = [futureOut, futureIn];
  }

  const blendPass = encoder.beginComputePass();
  blendPass.setPipeline(blendPipeline);
  blendPass.setBindGroup(0, device.createBindGroup({
    layout: blendPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: inputTexture.createView() },
      { binding: 1, resource: donorTexture.createView() },
      { binding: 2, resource: donorBTexture.createView() },
      { binding: 3, resource: donorCTexture.createView() },
      { binding: 4, resource: pastIn.createView() },
      { binding: 5, resource: futureIn.createView() },
      { binding: 6, resource: maskTexture.createView() },
      { binding: 7, resource: blendTexture.createView() },
    ],
  }));
  const workgroupsX = Math.ceil(W / 8);
  const workgroupsY = Math.ceil(H / 8);
  blendPass.dispatchWorkgroups(workgroupsX, workgroupsY);
  blendPass.end();
  encoder.copyTextureToTexture({ texture: blendTexture }, { texture: pingTexture }, [W, H, 1]);

  const iterations = settings.quality_mode === 'FAST' ? 8 : settings.quality_mode === 'HIGH_QUALITY' ? 48 : 24;
  for (let i = 0; i < iterations; i++) {
    const even = i % 2 === 0;
    const pass = encoder.beginComputePass();
    pass.setPipeline(diffusionPipeline);
    pass.setBindGroup(0, makeDiffusionBindGroup(even ? pingTexture : pongTexture, even ? pongTexture : pingTexture));
    pass.dispatchWorkgroups(workgroupsX, workgroupsY);
    pass.end();
  }
  const finalTexture = iterations % 2 === 0 ? pingTexture : pongTexture;
  const enhancementPass = appendEnhancementPass(device, encoder, finalTexture, W, H, settings.browser_enhancement);
  const finalPreviewTexture = enhancementPass?.texture || finalTexture;

  const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
  const readBuffer = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  encoder.copyTextureToBuffer({ texture: finalPreviewTexture }, { buffer: readBuffer, bytesPerRow }, [W, H, 1]);
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();
  await readBuffer.mapAsync(GPUMapMode.READ);
  const raw = new Uint8Array(readBuffer.getMappedRange());
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    pixels.set(raw.subarray(y * bytesPerRow, y * bytesPerRow + W * 4), y * W * 4);
  }
  readBuffer.unmap();

  enhancementPass?.cleanup();
  inputTexture.destroy();
  donorTexture.destroy();
  donorBTexture.destroy();
  donorCTexture.destroy();
  maskTexture.destroy();
  blendTexture.destroy();
  pingTexture.destroy();
  pongTexture.destroy();
  pastPing.destroy();
  pastPong.destroy();
  futurePing.destroy();
  futurePong.destroy();
  readBuffer.destroy();

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.putImageData(new ImageData(pixels, W, H), 0, 0);
  return await new Promise<string | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : null), 'image/jpeg', 0.9);
  });
}
