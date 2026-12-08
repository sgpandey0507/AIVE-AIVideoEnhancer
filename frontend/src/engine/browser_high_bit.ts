import { WGSL_SHADERS } from './wgsl_shaders';

export interface HighBitFrameProcessorOptions {
  srcWidth: number;
  srcHeight: number;
  targetWidth: number;
  targetHeight: number;
  rect: { x: number; y: number; width: number; height: number };
  alpha: number[];
  alphaWidth: number;
  alphaHeight: number;
  alphaGain: number;
  /** Input/source color characteristics used when unpacking into linear light. */
  transfer: string;
  primaries: string;
  matrix: string;
  fullRange: boolean;
  /** Output characteristics. Omitted values preserve the source characteristics. */
  outputTransfer?: string;
  outputPrimaries?: string;
  outputMatrix?: string;
  outputFullRange?: boolean;
  dynamicRangeMode?: 'preserve' | 'enhanced_sdr' | 'convert_hdr10';
  hdrStyle?: 'natural' | 'bright' | 'cinema';
  hdrPeakNits?: number;
}

const HIGH_BIT_UNPACK_WGSL = /* wgsl */ `
struct Params {
  srcW: f32, srcH: f32, targetW: f32, targetH: f32,
  chromaW: f32, chromaH: f32, matrixId: f32, transferId: f32,
  fullRange: f32, alphaW: f32, alphaH: f32, pad0: f32,
  rectX: f32, rectY: f32, rectW: f32, rectH: f32,
  alphaGain: f32, outputMatrixId: f32, outputTransferId: f32, outputFullRange: f32,
  dynamicRangeMode: f32, hdrStyleId: f32, hdrPeakNits: f32, outputPrimariesId: f32,
};
@group(0) @binding(0) var<storage, read> samples: array<u32>;
@group(0) @binding(1) var alphaTex: texture_2d<f32>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> p: Params;

fn pqEotf(v: f32) -> f32 {
  let m1 = 0.1593017578125;
  let m2 = 78.84375;
  let c1 = 0.8359375;
  let c2 = 18.8515625;
  let c3 = 18.6875;
  let vp = pow(max(v, 0.0), 1.0 / m2);
  return pow(max(vp - c1, 0.0) / max(c2 - c3 * vp, 0.000001), 1.0 / m1);
}
fn hlgEotf(v: f32) -> f32 {
  let a = 0.17883277;
  let b = 0.28466892;
  let c = 0.55991073;
  if (v <= 0.5) { return (v * v) / 3.0; }
  return (exp((v - c) / a) + b) / 12.0;
}
fn bt709Eotf(v: f32) -> f32 {
  if (v < 0.081) { return v / 4.5; }
  return pow((v + 0.099) / 1.099, 1.0 / 0.45);
}
fn toLinear(v: vec3<f32>) -> vec3<f32> {
  if (p.transferId < 1.5) {
    return vec3<f32>(pqEotf(v.r), pqEotf(v.g), pqEotf(v.b));
  }
  if (p.transferId < 2.5) {
    return vec3<f32>(hlgEotf(v.r), hlgEotf(v.g), hlgEotf(v.b));
  }
  return vec3<f32>(bt709Eotf(v.r), bt709Eotf(v.g), bt709Eotf(v.b));
}
fn yuvToRgb(y: f32, cb: f32, cr: f32) -> vec3<f32> {
  if (p.matrixId < 1.5) {
    return vec3<f32>(
      y + 1.4746 * cr,
      y - 0.164553 * cb - 0.571353 * cr,
      y + 1.8814 * cb
    );
  }
  return vec3<f32>(
    y + 1.5748 * cr,
    y - 0.187324 * cb - 0.468124 * cr,
    y + 1.8556 * cb
  );
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = u32(p.srcW);
  let h = u32(p.srcH);
  if (gid.x >= w || gid.y >= h) { return; }
  let cw = u32(p.chromaW);
  let ch = u32(p.chromaH);
  let yi = gid.y * w + gid.x;
  let ci = (gid.y / 2u) * cw + (gid.x / 2u);
  let uOff = w * h;
  let vOff = uOff + cw * ch;
  let yCode = f32(samples[yi] & 65535u);
  let uCode = f32(samples[uOff + ci] & 65535u);
  let vCode = f32(samples[vOff + ci] & 65535u);

  var yy: f32;
  var cb: f32;
  var cr: f32;
  if (p.fullRange > 0.5) {
    yy = yCode / 1023.0;
    cb = (uCode - 512.0) / 1023.0;
    cr = (vCode - 512.0) / 1023.0;
  } else {
    yy = (yCode - 64.0) / 876.0;
    cb = (uCode - 512.0) / 896.0;
    cr = (vCode - 512.0) / 896.0;
  }
  var encoded = clamp(yuvToRgb(yy, cb, cr), vec3<f32>(0.0), vec3<f32>(1.0));
  let x = f32(gid.x);
  let y = f32(gid.y);
  if (x >= p.rectX && x < p.rectX + p.rectW &&
      y >= p.rectY && y < p.rectY + p.rectH) {
    let ax = clamp(
      i32((x - p.rectX) / max(p.rectW, 1.0) * p.alphaW),
      0,
      i32(p.alphaW) - 1
    );
    let ay = clamp(
      i32((y - p.rectY) / max(p.rectH, 1.0) * p.alphaH),
      0,
      i32(p.alphaH) - 1
    );
    let aRaw = textureLoad(alphaTex, vec2<i32>(ax, ay), 0).r;
    let signal = max(0.0, aRaw - 1.0 / 255.0) * p.alphaGain;
    if (signal >= 0.0005) {
      let a = min(aRaw * p.alphaGain, 0.99);
      encoded = clamp(
        (encoded - vec3<f32>(a)) / max(1.0 - a, 0.01),
        vec3<f32>(0.0),
        vec3<f32>(1.0)
      );
    }
  }
  textureStore(outputTex, vec2<i32>(gid.xy), vec4<f32>(toLinear(encoded), 1.0));
}
`;
const HIGH_BIT_PACK_WGSL = /* wgsl */ `
struct Params {
  srcW: f32, srcH: f32, targetW: f32, targetH: f32,
  chromaW: f32, chromaH: f32, matrixId: f32, transferId: f32,
  fullRange: f32, alphaW: f32, alphaH: f32, pad0: f32,
  rectX: f32, rectY: f32, rectW: f32, rectH: f32,
  alphaGain: f32, outputMatrixId: f32, outputTransferId: f32, outputFullRange: f32,
  dynamicRangeMode: f32, hdrStyleId: f32, hdrPeakNits: f32, outputPrimariesId: f32,
};
@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> samples: array<u32>;
@group(0) @binding(2) var<uniform> p: Params;

fn pqOetf(l: f32) -> f32 {
  let m1 = 0.1593017578125;
  let m2 = 78.84375;
  let c1 = 0.8359375;
  let c2 = 18.8515625;
  let c3 = 18.6875;
  let lm = pow(max(l, 0.0), m1);
  return pow((c1 + c2 * lm) / max(1.0 + c3 * lm, 0.000001), m2);
}
fn hlgOetf(l: f32) -> f32 {
  let a = 0.17883277;
  let b = 0.28466892;
  let c = 0.55991073;
  if (l <= 1.0 / 12.0) { return sqrt(max(3.0 * l, 0.0)); }
  return a * log(12.0 * l - b) + c;
}
fn bt709Oetf(l: f32) -> f32 {
  if (l < 0.018) { return 4.5 * l; }
  return 1.099 * pow(max(l, 0.0), 0.45) - 0.099;
}
fn encodeTransfer(v: vec3<f32>) -> vec3<f32> {
  if (p.outputTransferId < 1.5) {
    return vec3<f32>(pqOetf(v.r), pqOetf(v.g), pqOetf(v.b));
  }
  if (p.outputTransferId < 2.5) {
    return vec3<f32>(hlgOetf(v.r), hlgOetf(v.g), hlgOetf(v.b));
  }
  return vec3<f32>(bt709Oetf(v.r), bt709Oetf(v.g), bt709Oetf(v.b));
}
fn rgbToYuv(rgb: vec3<f32>) -> vec3<f32> {
  if (p.outputMatrixId < 1.5) {
    let y = dot(rgb, vec3<f32>(0.2627, 0.6780, 0.0593));
    return vec3<f32>(y, (rgb.b - y) / 1.8814, (rgb.r - y) / 1.4746);
  }
  let y = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
  return vec3<f32>(y, (rgb.b - y) / 1.8556, (rgb.r - y) / 1.5748);
}
fn bt709ToBt2020(rgb: vec3<f32>) -> vec3<f32> {
  return max(vec3<f32>(
    0.6274040 * rgb.r + 0.3292820 * rgb.g + 0.0433140 * rgb.b,
    0.0690970 * rgb.r + 0.9195400 * rgb.g + 0.0113630 * rgb.b,
    0.0163600 * rgb.r + 0.0880130 * rgb.g + 0.8956270 * rgb.b
  ), vec3<f32>(0.0));
}
fn smooth01(x: f32) -> f32 {
  let t = clamp(x, 0.0, 1.0);
  return 3.0 * t * t - 2.0 * t * t * t;
}
fn sdrToHdr10(linear709: vec3<f32>) -> vec3<f32> {
  let rgb2020 = bt709ToBt2020(linear709);
  let ySdr = max(dot(rgb2020, vec3<f32>(0.2627, 0.6780, 0.0593)), 0.0);
  var diffuseWhite = 210.0;
  var midtoneGamma = 1.0;
  if (p.hdrStyleId < 0.5) { // bright
    diffuseWhite = 245.0;
  } else if (p.hdrStyleId > 1.5) { // cinema
    diffuseWhite = 160.0;
    midtoneGamma = 1.02;
  }
  let peak = clamp(p.hdrPeakNits, 100.0, 10000.0);
  let yClamped = clamp(ySdr, 0.0, 1.0);
  let nitsBase = pow(yClamped, midtoneGamma) * diffuseWhite;
  let hFrac = max((yClamped - 0.85) / 0.15, 0.0);
  let hExpand = smooth01(hFrac) * max(peak - diffuseWhite, 0.0) * 0.11;
  let yHdrNits = clamp(nitsBase + hExpand, 0.0, peak);
  let scale = yHdrNits / max(ySdr, 0.000001);
  var rgbHdrNits = rgb2020 * scale;
  let satMask = clamp((yHdrNits - diffuseWhite) / max(1.0, peak - diffuseWhite), 0.0, 0.15);
  rgbHdrNits = mix(rgbHdrNits, vec3<f32>(yHdrNits), satMask);
  // PQ EOTF/OETF in this pipeline use 1.0 == 10,000 nits.
  return clamp(rgbHdrNits / 10000.0, vec3<f32>(0.0), vec3<f32>(1.0));
}
fn prepareOutputLinear(rgb: vec3<f32>) -> vec3<f32> {
  if (p.dynamicRangeMode > 1.5) {
    return sdrToHdr10(rgb);
  }
  return clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
}
fn loadEncoded(c: vec2<i32>, dims: vec2<u32>) -> vec3<f32> {
  let cc = clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x)-1, i32(dims.y)-1));
  let linear = prepareOutputLinear(textureLoad(inputTex, cc, 0).rgb);
  return clamp(encodeTransfer(linear), vec3<f32>(0.0), vec3<f32>(1.0));
}
fn yCode(y: f32) -> u32 {
  if (p.outputFullRange > 0.5) { return u32(round(clamp(y, 0.0, 1.0) * 1023.0)); }
  return u32(round(clamp(y, 0.0, 1.0) * 876.0 + 64.0));
}
fn cCode(c: f32) -> u32 {
  if (p.outputFullRange > 0.5) { return u32(round(clamp(c, -0.5, 0.5) * 1023.0 + 512.0)); }
  return u32(round(clamp(c, -0.5, 0.5) * 896.0 + 512.0));
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(inputTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let w = dims.x;
  let h = dims.y;
  let cw = (w + 1u) / 2u;
  let ch = (h + 1u) / 2u;
  let c = vec2<i32>(gid.xy);
  let encoded = loadEncoded(c, dims);
  let yuv = rgbToYuv(encoded);
  samples[gid.y * w + gid.x] = yCode(yuv.x);

  if ((gid.x % 2u) == 0u && (gid.y % 2u) == 0u) {
    let e0 = rgbToYuv(loadEncoded(c, dims));
    let e1 = rgbToYuv(loadEncoded(c + vec2<i32>(1,0), dims));
    let e2 = rgbToYuv(loadEncoded(c + vec2<i32>(0,1), dims));
    let e3 = rgbToYuv(loadEncoded(c + vec2<i32>(1,1), dims));
    let avgCb = (e0.y + e1.y + e2.y + e3.y) * 0.25;
    let avgCr = (e0.z + e1.z + e2.z + e3.z) * 0.25;
    let ci = (gid.y / 2u) * cw + (gid.x / 2u);
    let uOff = w * h;
    let vOff = uOff + cw * ch;
    samples[uOff + ci] = cCode(avgCb);
    samples[vOff + ci] = cCode(avgCr);
  }
}
`;
function transferId(transfer: string): number {
  if (transfer === 'pq') return 1;
  if (transfer === 'hlg') return 2;
  return 3;
}
function matrixId(matrix: string, primaries: string): number {
  return matrix === 'bt2020-ncl' || primaries === 'bt2020' ? 1 : 2;
}

function outputTransfer(options: HighBitFrameProcessorOptions) {
  return options.outputTransfer || options.transfer;
}
function outputPrimaries(options: HighBitFrameProcessorOptions) {
  return options.outputPrimaries || options.primaries;
}
function outputMatrix(options: HighBitFrameProcessorOptions) {
  return options.outputMatrix || options.matrix;
}
function outputFullRange(options: HighBitFrameProcessorOptions) {
  return options.outputFullRange ?? options.fullRange;
}
function dynamicRangeId(mode?: HighBitFrameProcessorOptions['dynamicRangeMode']): number {
  if (mode === 'enhanced_sdr') return 1;
  if (mode === 'convert_hdr10') return 2;
  return 0;
}
function hdrStyleId(style?: HighBitFrameProcessorOptions['hdrStyle']): number {
  if (style === 'bright') return 0;
  if (style === 'cinema') return 2;
  return 1;
}
function primariesId(primaries: string): number {
  return primaries === 'bt2020' ? 1 : 2;
}

function createParams(options: HighBitFrameProcessorOptions): ArrayBuffer {
  const cw = Math.ceil(options.srcWidth / 2);
  const ch = Math.ceil(options.srcHeight / 2);
  const values = new Float32Array([
    options.srcWidth, options.srcHeight,
    options.targetWidth, options.targetHeight,
    cw, ch,
    matrixId(options.matrix, options.primaries),
    transferId(options.transfer),
    options.fullRange ? 1 : 0,
    options.alphaWidth, options.alphaHeight, 0,
    options.rect.x, options.rect.y, options.rect.width, options.rect.height,
    options.alphaGain,
    matrixId(outputMatrix(options), outputPrimaries(options)),
    transferId(outputTransfer(options)),
    outputFullRange(options) ? 1 : 0,
    dynamicRangeId(options.dynamicRangeMode),
    hdrStyleId(options.hdrStyle),
    Math.max(100, options.hdrPeakNits || 600),
    primariesId(outputPrimaries(options)),
  ]);
  return values.buffer;
}

function sampleCounts(width: number, height: number) {
  const chromaW = Math.ceil(width / 2);
  const chromaH = Math.ceil(height / 2);
  const y = width * height;
  const c = chromaW * chromaH;
  return { chromaW, chromaH, y, c, total: y + c * 2 };
}

export class HighBitFrameProcessor {
  private readonly inputBuffer: GPUBuffer;
  private readonly outputBuffer: GPUBuffer;
  private readonly readBuffer: GPUBuffer;
  private readonly uniformBuffer: GPUBuffer;
  private readonly alphaTexture: GPUTexture;
  private readonly linearSource: GPUTexture;
  private readonly linearTarget: GPUTexture;
  private readonly scaleTemp: GPUTexture | null;
  private readonly unpackPipeline: GPUComputePipeline;
  private readonly packPipeline: GPUComputePipeline;
  private readonly lanczosPipeline: GPURenderPipeline | null;
  private readonly sampler: GPUSampler;
  private readonly hUniform: GPUBuffer | null;
  private readonly vUniform: GPUBuffer | null;
  private readonly sourceCounts: ReturnType<typeof sampleCounts>;
  private readonly targetCounts: ReturnType<typeof sampleCounts>;

  constructor(
    private readonly device: GPUDevice,
    private readonly options: HighBitFrameProcessorOptions,
  ) {
    this.sourceCounts = sampleCounts(options.srcWidth, options.srcHeight);
    this.targetCounts = sampleCounts(options.targetWidth, options.targetHeight);
    this.inputBuffer = device.createBuffer({
      size: this.sourceCounts.total * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.outputBuffer = device.createBuffer({
      size: this.targetCounts.total * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.readBuffer = device.createBuffer({
      size: this.targetCounts.total * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.uniformBuffer = device.createBuffer({
      size: 96,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.uniformBuffer, 0, createParams(options));

    this.alphaTexture = device.createTexture({
      size: [options.alphaWidth, options.alphaHeight, 1],
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const alphaBpr = Math.ceil(options.alphaWidth / 256) * 256;
    const alpha = new Uint8Array(alphaBpr * options.alphaHeight);
    for (let y = 0; y < options.alphaHeight; y++) {
      for (let x = 0; x < options.alphaWidth; x++) {
        const v = options.alpha[y * options.alphaWidth + x] || 0;
        alpha[y * alphaBpr + x] = Math.max(0, Math.min(255, Math.round(v * 255)));
      }
    }
    device.queue.writeTexture(
      { texture: this.alphaTexture },
      alpha,
      { bytesPerRow: alphaBpr },
      [options.alphaWidth, options.alphaHeight, 1],
    );

    this.linearSource = device.createTexture({
      size: [options.srcWidth, options.srcHeight, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.linearTarget = device.createTexture({
      size: [options.targetWidth, options.targetHeight, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const scaling = options.srcWidth !== options.targetWidth ||
      options.srcHeight !== options.targetHeight;
    this.scaleTemp = scaling ? device.createTexture({
      size: [options.targetWidth, options.srcHeight, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }) : null;

    this.unpackPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: HIGH_BIT_UNPACK_WGSL }),
        entryPoint: 'main',
      },
    });
    this.packPipeline = device.createComputePipeline({
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: HIGH_BIT_PACK_WGSL }),
        entryPoint: 'main',
      },
    });
    this.sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });

    if (scaling) {
      const module = device.createShaderModule({ code: WGSL_SHADERS.lanczos3Scaler });
      this.lanczosPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: {
          module,
          entryPoint: 'fragmentMain',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: { topology: 'triangle-list' },
      });
      this.hUniform = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.vUniform = device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(
        this.hUniform,
        0,
        new Float32Array([
          options.srcWidth, options.srcHeight,
          options.targetWidth, options.srcHeight,
        ]),
      );
      device.queue.writeBuffer(this.hUniform, 16, new Uint32Array([0,0,0,0]));
      device.queue.writeBuffer(
        this.vUniform,
        0,
        new Float32Array([
          options.targetWidth, options.srcHeight,
          options.targetWidth, options.targetHeight,
        ]),
      );
      device.queue.writeBuffer(this.vUniform, 16, new Uint32Array([1,0,0,0]));
    } else {
      this.lanczosPipeline = null;
      this.hUniform = null;
      this.vUniform = null;
    }
  }

  private async unpackFrame(frame: VideoFrame): Promise<Uint32Array> {
    const frameFormat = frame.format as string | null;
    if (frameFormat !== 'I420P10') {
      throw new Error(
        'High-bit WebGPU preservation requires an accessible I420P10 VideoFrame; ' +
        `received ${String(frameFormat)}.`,
      );
    }
    const size = frame.allocationSize();
    const raw = new Uint8Array(size);
    const layout = await frame.copyTo(raw);
    if (layout.length < 3) throw new Error('I420P10 frame did not expose three planes.');

    const out = new Uint32Array(this.sourceCounts.total);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const copyPlane = (
      plane: number,
      width: number,
      height: number,
      dstOffset: number,
    ) => {
      const { offset, stride } = layout[plane];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          out[dstOffset + y * width + x] =
            view.getUint16(offset + y * stride + x * 2, true) & 0x3ff;
        }
      }
    };
    copyPlane(0, this.options.srcWidth, this.options.srcHeight, 0);
    copyPlane(
      1,
      this.sourceCounts.chromaW,
      this.sourceCounts.chromaH,
      this.sourceCounts.y,
    );
    copyPlane(
      2,
      this.sourceCounts.chromaW,
      this.sourceCounts.chromaH,
      this.sourceCounts.y + this.sourceCounts.c,
    );
    return out;
  }

  async process(frame: VideoFrame): Promise<VideoFrame> {
    const samples = await this.unpackFrame(frame);
    this.device.queue.writeBuffer(
      this.inputBuffer,
      0,
      samples.buffer as ArrayBuffer,
      samples.byteOffset,
      samples.byteLength,
    );

    const encoder = this.device.createCommandEncoder();
    const unpack = encoder.beginComputePass();
    unpack.setPipeline(this.unpackPipeline);
    unpack.setBindGroup(0, this.device.createBindGroup({
      layout: this.unpackPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.inputBuffer } },
        { binding: 1, resource: this.alphaTexture.createView() },
        { binding: 2, resource: this.linearSource.createView() },
        { binding: 3, resource: { buffer: this.uniformBuffer } },
      ],
    }));
    unpack.dispatchWorkgroups(
      Math.ceil(this.options.srcWidth / 8),
      Math.ceil(this.options.srcHeight / 8),
    );
    unpack.end();

    let finalTexture = this.linearSource;
    if (
      this.lanczosPipeline &&
      this.scaleTemp &&
      this.hUniform &&
      this.vUniform
    ) {
      const hPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: this.scaleTemp.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      hPass.setPipeline(this.lanczosPipeline);
      hPass.setBindGroup(0, this.device.createBindGroup({
        layout: this.lanczosPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: this.linearSource.createView() },
          { binding: 2, resource: { buffer: this.hUniform } },
        ],
      }));
      hPass.draw(6);
      hPass.end();

      const vPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: this.linearTarget.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      });
      vPass.setPipeline(this.lanczosPipeline);
      vPass.setBindGroup(0, this.device.createBindGroup({
        layout: this.lanczosPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.sampler },
          { binding: 1, resource: this.scaleTemp.createView() },
          { binding: 2, resource: { buffer: this.vUniform } },
        ],
      }));
      vPass.draw(6);
      vPass.end();
      finalTexture = this.linearTarget;
    }

    const pack = encoder.beginComputePass();
    pack.setPipeline(this.packPipeline);
    pack.setBindGroup(0, this.device.createBindGroup({
      layout: this.packPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: finalTexture.createView() },
        { binding: 1, resource: { buffer: this.outputBuffer } },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
      ],
    }));
    pack.dispatchWorkgroups(
      Math.ceil(this.options.targetWidth / 8),
      Math.ceil(this.options.targetHeight / 8),
    );
    pack.end();

    encoder.copyBufferToBuffer(
      this.outputBuffer,
      0,
      this.readBuffer,
      0,
      this.targetCounts.total * 4,
    );
    this.device.queue.submit([encoder.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    await this.readBuffer.mapAsync(GPUMapMode.READ);
    const values = new Uint32Array(this.readBuffer.getMappedRange());
    const packed = new Uint8Array(this.targetCounts.total * 2);
    const packedView = new DataView(packed.buffer);
    for (let i = 0; i < this.targetCounts.total; i++) {
      packedView.setUint16(i * 2, values[i] & 0x3ff, true);
    }
    this.readBuffer.unmap();

    const yBytes = this.targetCounts.y * 2;
    const cBytes = this.targetCounts.c * 2;
    return new VideoFrame(packed, {
      format: 'I420P10' as any,
      codedWidth: this.options.targetWidth,
      codedHeight: this.options.targetHeight,
      timestamp: frame.timestamp,
      duration: frame.duration || undefined,
      colorSpace: {
        primaries: outputPrimaries(this.options) as any,
        transfer: outputTransfer(this.options) as any,
        matrix: outputMatrix(this.options) as any,
        fullRange: outputFullRange(this.options),
      },
      layout: [
        { offset: 0, stride: this.options.targetWidth * 2 },
        { offset: yBytes, stride: this.targetCounts.chromaW * 2 },
        { offset: yBytes + cBytes, stride: this.targetCounts.chromaW * 2 },
      ],
    });
  }

  destroy() {
    this.inputBuffer.destroy();
    this.outputBuffer.destroy();
    this.readBuffer.destroy();
    this.uniformBuffer.destroy();
    this.alphaTexture.destroy();
    this.linearSource.destroy();
    this.linearTarget.destroy();
    this.scaleTemp?.destroy();
    this.hUniform?.destroy();
    this.vUniform?.destroy();
  }
}

export async function selectMain10Codec(
  width: number,
  height: number,
  bitrate: number,
  fps: number,
  sourceCodec?: string,
): Promise<string> {
  const candidates = [
    sourceCodec?.replace(/^hev1/i, 'hvc1'),
    'hvc1.2.4.L60.90',
    'hvc1.2.4.L93.B0',
    'hvc1.2.4.L120.B0',
    'hvc1.2.4.L153.B0',
  ].filter(Boolean) as string[];

  for (const codec of [...new Set(candidates)]) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: Math.max(1, Math.round(fps)),
        hardwareAcceleration: 'prefer-hardware',
      });
      if (support.supported) return codec;
    } catch {
      // Continue probing.
    }
  }
  throw new Error(
    'HEVC Main10 encoding is not available through WebCodecs for this browser/device.',
  );
}
