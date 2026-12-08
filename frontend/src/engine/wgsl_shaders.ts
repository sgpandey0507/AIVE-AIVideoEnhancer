/**
 * AIVE-AIVideoEnhancer - WebGPU WGSL Shaders
 * 1. ROI-Oriented Reverse Alpha Watermark Restoration (H.264 8-bit SDR)
 *    Matching Native Python ReverseAlphaRemover math with 100% numerical precision.
 * 2. Separable 2-Pass Lanczos3 Scaler with Anti-Ringing and Fractional Sampling Weights for 1080p -> 4K
 */

export const REVERSE_ALPHA_WGSL_SHADER = /* wgsl */ `
struct Uniforms {
  crop_x: f32,
  crop_y: f32,
  crop_w: f32,
  crop_h: f32,
  alpha_gain: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
  src_width: f32,
  src_height: f32,
  target_width: f32,
  target_height: f32,
};

@group(0) @binding(0) var videoSampler: sampler;
@group(0) @binding(1) var inputTexture: texture_2d<f32>;
@group(0) @binding(2) var alphaTexture: texture_2d<f32>;
@group(0) @binding(3) var<uniform> params: Uniforms;

struct VertexOutput {
  @builtin(position) Position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) VertexIndex: u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );

  var uv = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );

  var output: VertexOutput;
  output.Position = vec4<f32>(pos[VertexIndex], 0.0, 1.0);
  output.uv = uv[VertexIndex];
  return output;
}

const ALPHA_NOISE_FLOOR: f32 = 0.011764705882352941; // 3.0 / 255.0
const ALPHA_THRESHOLD: f32 = 0.002;
const MAX_ALPHA: f32 = 0.99;
const LOGO_VALUE: f32 = 1.0; // 255.0 / 255.0 in [0.0, 1.0] scale

@fragment
fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let srcColor = textureSample(inputTexture, videoSampler, uv);

  // ROI Bounding Box Evaluation (0% GPU math outside ROI)
  if (uv.x >= params.crop_x && uv.x <= (params.crop_x + params.crop_w) &&
      uv.y >= params.crop_y && uv.y <= (params.crop_y + params.crop_h)) {

    let roi_u = (uv.x - params.crop_x) / params.crop_w;
    let roi_v = (uv.y - params.crop_y) / params.crop_h;
    let roi_uv = vec2<f32>(roi_u, roi_v);

    let alphaRaw = abs(textureSampleLevel(alphaTexture, videoSampler, roi_uv, 0.0).r);
    let signalAlpha = max(0.0, alphaRaw - ALPHA_NOISE_FLOOR) * params.alpha_gain;

    if (signalAlpha >= ALPHA_THRESHOLD) {
      let effectiveAlpha = min(alphaRaw * params.alpha_gain, MAX_ALPHA);
      let denom = max(1.0 - effectiveAlpha, 0.01);
      let restoredRgb = clamp((srcColor.rgb - vec3<f32>(effectiveAlpha * LOGO_VALUE)) / denom, vec3<f32>(0.0), vec3<f32>(1.0));
      return vec4<f32>(restoredRgb, srcColor.a);
    }
  }

  return srcColor;
}
`;

export const LANCZOS3_SCALER_WGSL_SHADER = /* wgsl */ `
struct ScalerUniforms {
  src_width: f32,
  src_height: f32,
  target_width: f32,
  target_height: f32,
  is_vertical: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var imgSampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var<uniform> params: ScalerUniforms;

fn sinc(x: f32) -> f32 {
  let pi = 3.14159265358979323846;
  if (abs(x) < 1e-5) {
    return 1.0;
  }
  let px = pi * x;
  return sin(px) / px;
}

fn lanczos3(x: f32) -> f32 {
  let ax = abs(x);
  if (ax < 3.0) {
    return sinc(ax) * sinc(ax / 3.0);
  }
  return 0.0;
}

struct VertexOutput {
  @builtin(position) Position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) VertexIndex: u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );

  var uv = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );

  var output: VertexOutput;
  output.Position = vec4<f32>(pos[VertexIndex], 0.0, 1.0);
  output.uv = uv[VertexIndex];
  return output;
}

@fragment
fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  var col = vec4<f32>(0.0);
  var sumWeight: f32 = 0.0;

  var minCol = vec3<f32>(1.0);
  var maxCol = vec3<f32>(0.0);

  if (params.is_vertical == 0u) {
    // 1D Horizontal Lanczos3 Pass with Fractional Sample Weights
    let dst_x = uv.x * params.target_width;
    let src_x = (dst_x + 0.5) * (params.src_width / params.target_width) - 0.5;
    let base_i = i32(floor(src_x + 0.5));
    let delta = src_x - f32(base_i);

    for (var k = -3; k <= 3; k++) {
      let sample_i = clamp(base_i + k, 0, i32(params.src_width) - 1);
      let d = f32(k) - delta;
      let weight = lanczos3(d);
      let sampleUv = vec2<f32>((f32(sample_i) + 0.5) / params.src_width, uv.y);
      let sampleCol = textureSampleLevel(inputTex, imgSampler, sampleUv, 0.0);

      col += sampleCol * weight;
      sumWeight += weight;
      minCol = min(minCol, sampleCol.rgb);
      maxCol = max(maxCol, sampleCol.rgb);
    }
  } else {
    // 1D Vertical Lanczos3 Pass with Fractional Sample Weights
    let dst_y = uv.y * params.target_height;
    let src_y = (dst_y + 0.5) * (params.src_height / params.target_height) - 0.5;
    let base_i = i32(floor(src_y + 0.5));
    let delta = src_y - f32(base_i);

    for (var k = -3; k <= 3; k++) {
      let sample_i = clamp(base_i + k, 0, i32(params.src_height) - 1);
      let d = f32(k) - delta;
      let weight = lanczos3(d);
      let sampleUv = vec2<f32>(uv.x, (f32(sample_i) + 0.5) / params.src_height);
      let sampleCol = textureSampleLevel(inputTex, imgSampler, sampleUv, 0.0);

      col += sampleCol * weight;
      sumWeight += weight;
      minCol = min(minCol, sampleCol.rgb);
      maxCol = max(maxCol, sampleCol.rgb);
    }
  }

  if (sumWeight > 0.0) {
    col = col / sumWeight;
  }

  // Anti-Ringing Local Window Clamp
  col = vec4<f32>(clamp(col.rgb, minCol, maxCol), col.a);
  return col;
}
`;

/**
 * INPAINT_TEMPORAL_BLEND — WebGPU Compute Shader
 * Blends donor-frame pixels into the masked region with per-pixel feather weighting.
 * The mask texture (r8unorm) encodes the blend weight: 0=untouched, 1=full donor replacement.
 * Feathering is pre-baked into the mask texture on the CPU side.
 *
 * Bindings:
 *   0 — inputTex  (texture_2d<f32>)  current frame
 *   1 — donorTex  (texture_2d<f32>)  clean background donor frame
 *   2 — maskTex   (texture_2d<f32>)  r8unorm mask (0=keep, 1=fill)
 *   3 — outputTex (texture_storage_2d<rgba8unorm, write>)
 */
export const INPAINT_TEMPORAL_BLEND_WGSL = /* wgsl */ `
@group(0) @binding(0) var inputTex:  texture_2d<f32>;
@group(0) @binding(1) var donorTex:  texture_2d<f32>;
@group(0) @binding(2) var maskTex:   texture_2d<f32>;
@group(0) @binding(3) var outputTex: texture_storage_2d<rgba8unorm, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(inputTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let coord = vec2<i32>(i32(gid.x), i32(gid.y));

  let srcPx   = textureLoad(inputTex, coord, 0);
  let donorPx = textureLoad(donorTex, coord, 0);
  let weight  = textureLoad(maskTex,  coord, 0).r;  // pre-baked feather weight [0,1]

  // Blend: fully masked pixel → donor; edge pixels → soft mix
  let outPx = mix(srcPx, donorPx, weight);
  textureStore(outputTex, coord, outPx);
}
`;

/**
 * INPAINT_NS_DIFFUSION — WebGPU Compute Shader
 * One Navier-Stokes style diffusion iteration.
 * For each masked pixel: replace with weighted average of its 8 unmasked (or less-masked) neighbors.
 * Run multiple dispatch rounds (32–64) for good fill quality.
 *
 * Bindings:
 *   0 — inputTex   (texture_2d<f32>)  previous diffusion state (ping-pong)
 *   1 — maskTex    (texture_2d<f32>)  r8unorm static mask (1=region to fill)
 *   2 — outputTex  (texture_storage_2d<rgba8unorm, write>) next diffusion state
 */
export const INPAINT_NS_DIFFUSION_WGSL = /* wgsl */ `
@group(0) @binding(0) var inputTex:  texture_2d<f32>;
@group(0) @binding(1) var maskTex:   texture_2d<f32>;
@group(0) @binding(2) var outputTex: texture_storage_2d<rgba8unorm, write>;

// 3×3 Laplacian weights (excludes center)
const OFFSETS = array<vec2<i32>, 8>(
  vec2<i32>(-1, -1), vec2<i32>(0, -1), vec2<i32>(1, -1),
  vec2<i32>(-1,  0),                   vec2<i32>(1,  0),
  vec2<i32>(-1,  1), vec2<i32>(0,  1), vec2<i32>(1,  1)
);
// Corner neighbours have slightly less weight than cardinal ones
const WEIGHTS = array<f32, 8>(
  0.707, 1.0, 0.707,
  1.0,        1.0,
  0.707, 1.0, 0.707
);

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(inputTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }

  let coord = vec2<i32>(i32(gid.x), i32(gid.y));
  let maskVal = textureLoad(maskTex, coord, 0).r;

  // Outside mask: pass through unchanged
  if (maskVal < 0.01) {
    textureStore(outputTex, coord, textureLoad(inputTex, coord, 0));
    return;
  }

  // Inside mask: diffuse from neighbors
  var colorSum = vec4<f32>(0.0);
  var weightSum: f32 = 0.0;

  for (var i = 0; i < 8; i++) {
    let nc = coord + OFFSETS[i];
    // Clamp to texture bounds
    let sc = clamp(nc, vec2<i32>(0), vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1));
    let neighborMask = textureLoad(maskTex, sc, 0).r;
    // Prefer pixels that are less masked (cleaner background signal)
    let w = WEIGHTS[i] * (1.0 - neighborMask * 0.5);
    colorSum  += textureLoad(inputTex, sc, 0) * w;
    weightSum += w;
  }

  var outColor: vec4<f32>;
  if (weightSum > 0.001) {
    outColor = colorSum / weightSum;
  } else {
    outColor = textureLoad(inputTex, coord, 0);
  }

  textureStore(outputTex, coord, outColor);
}
`;



/**
 * INPAINT_MOTION_TEMPORAL_WGSL — motion-compensated multi-neighbour donor recovery.
 * For each masked pixel, evaluates three temporal donors over a small displacement
 * search and selects the donor/offset whose surrounding *unmasked* context best
 * matches the current frame. This is deterministic block-motion compensation,
 * not a neural model, and runs entirely on WebGPU.
 */
export const INPAINT_MOTION_TEMPORAL_WGSL = /* wgsl */ `
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var donorATex: texture_2d<f32>;
@group(0) @binding(2) var donorBTex: texture_2d<f32>;
@group(0) @binding(3) var donorCTex: texture_2d<f32>;
@group(0) @binding(4) var maskTex: texture_2d<f32>;
@group(0) @binding(5) var outputTex: texture_storage_2d<rgba8unorm, write>;

fn clampCoord(c: vec2<i32>, dims: vec2<u32>) -> vec2<i32> {
  return clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x)-1, i32(dims.y)-1));
}
fn lum(c: vec3<f32>) -> f32 { return dot(c, vec3<f32>(0.2126,0.7152,0.0722)); }

fn donorPx(which: i32, c: vec2<i32>, dims: vec2<u32>) -> vec4<f32> {
  let cc = clampCoord(c, dims);
  if (which == 0) { return textureLoad(donorATex, cc, 0); }
  if (which == 1) { return textureLoad(donorBTex, cc, 0); }
  return textureLoad(donorCTex, cc, 0);
}

fn contextError(which: i32, c: vec2<i32>, off: vec2<i32>, dims: vec2<u32>) -> f32 {
  // Context taps are deliberately farther from the center so a small selected
  // object does not dominate the motion estimate. Masked taps are ignored.
  let taps = array<vec2<i32>, 8>(
    vec2<i32>(-8,0), vec2<i32>(8,0), vec2<i32>(0,-8), vec2<i32>(0,8),
    vec2<i32>(-6,-6), vec2<i32>(6,-6), vec2<i32>(-6,6), vec2<i32>(6,6)
  );
  var err = 0.0;
  var weight = 0.0;
  for (var i = 0; i < 8; i++) {
    let srcC = clampCoord(c + taps[i], dims);
    let m = textureLoad(maskTex, srcC, 0).r;
    if (m < 0.25) {
      let dstC = clampCoord(c + taps[i] + off, dims);
      let a = textureLoad(currentTex, srcC, 0).rgb;
      let b = donorPx(which, dstC, dims).rgb;
      err += abs(lum(a) - lum(b)) + 0.20 * length(a - b);
      weight += 1.0;
    }
  }
  if (weight < 1.0) { return 9999.0; }
  return err / weight;
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(currentTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let c = vec2<i32>(i32(gid.x), i32(gid.y));
  let src = textureLoad(currentTex, c, 0);
  let mask = textureLoad(maskTex, c, 0).r;
  if (mask < 0.01) {
    textureStore(outputTex, c, src);
    return;
  }

  var bestErr = 99999.0;
  var bestDonor = 0;
  var bestOff = vec2<i32>(0,0);
  // ±4 px search in 2 px increments. This is intentionally bounded for 4K use.
  for (var donor = 0; donor < 3; donor++) {
    for (var oy = -4; oy <= 4; oy += 2) {
      for (var ox = -4; ox <= 4; ox += 2) {
        let off = vec2<i32>(ox, oy);
        let err = contextError(donor, c, off, dims);
        if (err < bestErr) {
          bestErr = err;
          bestDonor = donor;
          bestOff = off;
        }
      }
    }
  }

  let recovered = donorPx(bestDonor, c + bestOff, dims);
  // When context matching is weak, reduce donor authority and let diffusion
  // handle more of the fill instead of copying a clearly unrelated region.
  let confidence = clamp(1.0 - bestErr / 0.35, 0.20, 1.0);
  let blendWeight = mask * confidence;
  textureStore(outputTex, c, mix(src, recovered, blendWeight));
}
`;

/**
 * VIDEO_ENHANCE_WGSL — deterministic local WebGPU cleanup pass.
 * One compute pass combines conservative deblock, denoise, deband/dither,
 * grain protection and unsharp-mask style sharpening. Strengths are resolved
 * by browser_quality.ts from measured source quality plus explicit user modes.
 */
export const VIDEO_ENHANCE_WGSL = /* wgsl */ `
struct VertexOutput {
  @builtin(position) Position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) VertexIndex: u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );
  var uv = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );
  var output: VertexOutput;
  output.Position = vec4<f32>(pos[VertexIndex], 0.0, 1.0);
  output.uv = uv[VertexIndex];
  return output;
}

struct EnhanceParams {
  deblock: f32,
  denoise: f32,
  deband: f32,
  sharpen: f32,
  grainProtection: f32,
  width: f32,
  height: f32,
  _pad: f32,
};

@group(0) @binding(0) var inputTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> p: EnhanceParams;

fn clampCoord(c: vec2<i32>, dims: vec2<u32>) -> vec2<i32> {
  return clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x) - 1, i32(dims.y) - 1));
}

fn px(c: vec2<i32>, dims: vec2<u32>) -> vec4<f32> {
  return textureLoad(inputTex, clampCoord(c, dims), 0);
}

fn luma(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn hashNoise(c: vec2<i32>) -> f32 {
  let f = fract(sin(dot(vec2<f32>(f32(c.x), f32(c.y)), vec2<f32>(12.9898, 78.233))) * 43758.5453);
  return f - 0.5;
}

@fragment
fn fragmentMain(@builtin(position) fragCoord: vec4<f32>) -> @location(0) vec4<f32> {
  let dims = textureDimensions(inputTex);
  let c = vec2<i32>(fragCoord.xy);
  if (c.x >= i32(dims.x) || c.y >= i32(dims.y)) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }
  let center = px(c, dims);
  let n = px(c + vec2<i32>(0, -1), dims);
  let s = px(c + vec2<i32>(0, 1), dims);
  let e = px(c + vec2<i32>(1, 0), dims);
  let w = px(c + vec2<i32>(-1, 0), dims);
  let ne = px(c + vec2<i32>(1, -1), dims);
  let nw = px(c + vec2<i32>(-1, -1), dims);
  let se = px(c + vec2<i32>(1, 1), dims);
  let sw = px(c + vec2<i32>(-1, 1), dims);

  let avg4 = (n + s + e + w) * 0.25;
  let avg8 = (n + s + e + w + ne + nw + se + sw) * 0.125;
  let localVar = (
    abs(luma(n.rgb) - luma(center.rgb)) + abs(luma(s.rgb) - luma(center.rgb)) +
    abs(luma(e.rgb) - luma(center.rgb)) + abs(luma(w.rgb) - luma(center.rgb))
  ) * 0.25;

  // Preserve likely texture/grain by reducing smoothing where local variance is high.
  let grainGate = clamp(1.0 - p.grainProtection * smoothstep(0.025, 0.10, localVar), 0.08, 1.0);

  var col = center;

  // Deblock: only act strongly near common 8x8 coding-block boundaries.
  let bx = select(0.0, 1.0, (u32(c.x) % 8u) == 0u || (u32(c.x) % 8u) == 7u);
  let by = select(0.0, 1.0, (u32(c.y) % 8u) == 0u || (u32(c.y) % 8u) == 7u);
  let blockGate = max(bx, by);
  let blockDelta = abs(luma(center.rgb) - luma(avg4.rgb));
  let deblockGate = blockGate * smoothstep(0.01, 0.12, blockDelta);
  col = mix(col, avg4, clamp(p.deblock * deblockGate * 0.8, 0.0, 0.8));

  // Denoise: conservative neighborhood average, automatically attenuated on grain/texture.
  let denoiseMix = clamp(p.denoise * grainGate * (1.0 - smoothstep(0.10, 0.30, localVar)), 0.0, 0.75);
  col = mix(col, avg8, denoiseMix);

  // Deband: smooth only very low-gradient regions, then add tiny deterministic dither
  // so 8-bit output does not re-quantize into the same visible contour.
  let flatGate = 1.0 - smoothstep(0.005, 0.035, localVar);
  col = mix(col, avg8, clamp(p.deband * flatGate * 0.55, 0.0, 0.55));
  let dither = hashNoise(c) * (p.deband * flatGate) / 255.0;
  col = vec4<f32>(col.rgb + vec3<f32>(dither), col.a);

  // Post-cleanup unsharp mask. Limit overshoot to avoid ringing around text edges.
  let detail = col.rgb - avg4.rgb;
  col = vec4<f32>(clamp(col.rgb + detail * clamp(p.sharpen, 0.0, 0.8), vec3<f32>(0.0), vec3<f32>(1.0)), col.a);

  return col;
}
`;

/**
 * OPTICAL_FLOW_INIT_WGSL — dense Lucas-Kanade flow initialization.
 * Flow is computed on a reduced-resolution field but stored in full-resolution
 * pixel units. z carries confidence for later temporal reconstruction.
 */
export const OPTICAL_FLOW_INIT_WGSL = /* wgsl */ `
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var donorTex: texture_2d<f32>;
@group(0) @binding(2) var flowOut: texture_storage_2d<rgba16float, write>;

fn clampCoord(c: vec2<i32>, dims: vec2<u32>) -> vec2<i32> {
  return clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x)-1, i32(dims.y)-1));
}
fn lum(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}
fn y(tex: texture_2d<f32>, c: vec2<i32>, dims: vec2<u32>) -> f32 {
  return lum(textureLoad(tex, clampCoord(c, dims), 0).rgb);
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let fd = textureDimensions(flowOut);
  if (gid.x >= fd.x || gid.y >= fd.y) { return; }
  let sd = textureDimensions(currentTex);
  let scale = vec2<f32>(f32(sd.x) / f32(fd.x), f32(sd.y) / f32(fd.y));
  let center = vec2<i32>(
    i32((f32(gid.x) + 0.5) * scale.x),
    i32((f32(gid.y) + 0.5) * scale.y)
  );

  var a00 = 0.0;
  var a01 = 0.0;
  var a11 = 0.0;
  var b0 = 0.0;
  var b1 = 0.0;

  for (var oy = -2; oy <= 2; oy++) {
    for (var ox = -2; ox <= 2; ox++) {
      let c = center + vec2<i32>(ox, oy);
      let ix = 0.25 * (
        y(currentTex, c + vec2<i32>(1,0), sd) - y(currentTex, c - vec2<i32>(1,0), sd) +
        y(donorTex, c + vec2<i32>(1,0), sd) - y(donorTex, c - vec2<i32>(1,0), sd)
      );
      let iy = 0.25 * (
        y(currentTex, c + vec2<i32>(0,1), sd) - y(currentTex, c - vec2<i32>(0,1), sd) +
        y(donorTex, c + vec2<i32>(0,1), sd) - y(donorTex, c - vec2<i32>(0,1), sd)
      );
      let it = y(donorTex, c, sd) - y(currentTex, c, sd);
      a00 += ix * ix;
      a01 += ix * iy;
      a11 += iy * iy;
      b0 += ix * it;
      b1 += iy * it;
    }
  }

  let det = a00 * a11 - a01 * a01;
  var flow = vec2<f32>(0.0);
  var confidence = 0.0;
  if (det > 0.000001) {
    flow.x = (-a11 * b0 + a01 * b1) / det;
    flow.y = ( a01 * b0 - a00 * b1) / det;
    flow = clamp(flow, vec2<f32>(-32.0), vec2<f32>(32.0));
    let trace = a00 + a11;
    confidence = clamp(det / max(trace * trace, 0.000001) * 16.0, 0.0, 1.0);
  }

  textureStore(flowOut, vec2<i32>(gid.xy), vec4<f32>(flow, confidence, 1.0));
}
`;

/**
 * OPTICAL_FLOW_REFINE_WGSL — iterative Horn-Schunck refinement over the
 * Lucas-Kanade seed field. This creates a real dense flow field rather than
 * independently searching candidate offsets for each masked pixel.
 */
export const OPTICAL_FLOW_REFINE_WGSL = /* wgsl */ `
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var donorTex: texture_2d<f32>;
@group(0) @binding(2) var flowIn: texture_2d<f32>;
@group(0) @binding(3) var flowOut: texture_storage_2d<rgba16float, write>;

fn clampCoord(c: vec2<i32>, dims: vec2<u32>) -> vec2<i32> {
  return clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x)-1, i32(dims.y)-1));
}
fn lum(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}
fn srcY(tex: texture_2d<f32>, c: vec2<i32>, dims: vec2<u32>) -> f32 {
  return lum(textureLoad(tex, clampCoord(c, dims), 0).rgb);
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let fd = textureDimensions(flowIn);
  if (gid.x >= fd.x || gid.y >= fd.y) { return; }
  let sd = textureDimensions(currentTex);
  let fc = vec2<i32>(gid.xy);
  let l = textureLoad(flowIn, clampCoord(fc + vec2<i32>(-1,0), fd), 0);
  let r = textureLoad(flowIn, clampCoord(fc + vec2<i32>(1,0), fd), 0);
  let u = textureLoad(flowIn, clampCoord(fc + vec2<i32>(0,-1), fd), 0);
  let d = textureLoad(flowIn, clampCoord(fc + vec2<i32>(0,1), fd), 0);
  let avg = (l.xy + r.xy + u.xy + d.xy) * 0.25;
  let scale = vec2<f32>(f32(sd.x) / f32(fd.x), f32(sd.y) / f32(fd.y));
  let c = vec2<i32>(
    i32((f32(gid.x) + 0.5) * scale.x),
    i32((f32(gid.y) + 0.5) * scale.y)
  );
  let wc = vec2<i32>(
    i32(round(f32(c.x) + avg.x)),
    i32(round(f32(c.y) + avg.y))
  );

  let cur = srcY(currentTex, c, sd);
  let dst = srcY(donorTex, wc, sd);
  let ix = 0.5 * (
    srcY(donorTex, wc + vec2<i32>(1,0), sd) -
    srcY(donorTex, wc - vec2<i32>(1,0), sd)
  );
  let iy = 0.5 * (
    srcY(donorTex, wc + vec2<i32>(0,1), sd) -
    srcY(donorTex, wc - vec2<i32>(0,1), sd)
  );
  let it = dst - cur;
  let alpha2 = 0.0025;
  let corr = (ix * avg.x + iy * avg.y + it) /
    max(alpha2 + ix * ix + iy * iy, 0.00001);
  var flow = avg - vec2<f32>(ix, iy) * corr;
  flow = clamp(flow, vec2<f32>(-48.0), vec2<f32>(48.0));
  let residual = abs(
    srcY(donorTex, vec2<i32>(
      i32(round(f32(c.x) + flow.x)),
      i32(round(f32(c.y) + flow.y))
    ), sd) - cur
  );
  let confidence = clamp(1.0 - residual / 0.20, 0.0, 1.0);
  textureStore(flowOut, fc, vec4<f32>(flow, confidence, 1.0));
}
`;

/**
 * INPAINT_OPTICAL_WARP_WGSL — warp past/future temporal donors with dense flow.
 * The far donor remains a conservative fallback when both flow fields are weak.
 */
export const INPAINT_OPTICAL_WARP_WGSL = /* wgsl */ `
@group(0) @binding(0) var currentTex: texture_2d<f32>;
@group(0) @binding(1) var donorPastTex: texture_2d<f32>;
@group(0) @binding(2) var donorFutureTex: texture_2d<f32>;
@group(0) @binding(3) var donorFarTex: texture_2d<f32>;
@group(0) @binding(4) var flowPastTex: texture_2d<f32>;
@group(0) @binding(5) var flowFutureTex: texture_2d<f32>;
@group(0) @binding(6) var maskTex: texture_2d<f32>;
@group(0) @binding(7) var outputTex: texture_storage_2d<rgba8unorm, write>;

fn clampCoord(c: vec2<i32>, dims: vec2<u32>) -> vec2<i32> {
  return clamp(c, vec2<i32>(0), vec2<i32>(i32(dims.x)-1, i32(dims.y)-1));
}
fn lum(c: vec3<f32>) -> f32 {
  return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}
fn flowAt(tex: texture_2d<f32>, c: vec2<i32>, sd: vec2<u32>) -> vec4<f32> {
  let fd = textureDimensions(tex);
  let fc = vec2<i32>(
    i32(f32(c.x) * f32(fd.x) / f32(sd.x)),
    i32(f32(c.y) * f32(fd.y) / f32(sd.y))
  );
  return textureLoad(tex, clampCoord(fc, fd), 0);
}

fn spatialBoundaryFill(c: vec2<i32>, dims: vec2<u32>) -> vec4<f32> {
  let directions = array<vec2<i32>, 8>(
    vec2<i32>(-1, 0), vec2<i32>(1, 0), vec2<i32>(0, -1), vec2<i32>(0, 1),
    vec2<i32>(-1, -1), vec2<i32>(1, -1), vec2<i32>(-1, 1), vec2<i32>(1, 1)
  );
  var color = vec4<f32>(0.0);
  var weightSum = 0.0;
  for (var d = 0; d < 8; d++) {
    for (var distance = 1; distance <= 128; distance++) {
      let sampleCoord = clampCoord(c + directions[d] * distance, dims);
      if (textureLoad(maskTex, sampleCoord, 0).r < 0.01) {
        let weight = 1.0 / f32(distance);
        color += textureLoad(donorFarTex, sampleCoord, 0) * weight;
        weightSum += weight;
        break;
      }
    }
  }
  if (weightSum > 0.0) {
    return color / weightSum;
  }
  return textureLoad(donorFarTex, c, 0);
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let sd = textureDimensions(currentTex);
  if (gid.x >= sd.x || gid.y >= sd.y) { return; }
  let c = vec2<i32>(gid.xy);
  let src = textureLoad(currentTex, c, 0);
  let mask = textureLoad(maskTex, c, 0).r;
  if (mask < 0.01) {
    textureStore(outputTex, c, src);
    return;
  }

  let fp = flowAt(flowPastTex, c, sd);
  let ff = flowAt(flowFutureTex, c, sd);
  let cp = clampCoord(c + vec2<i32>(i32(round(fp.x)), i32(round(fp.y))), sd);
  let cf = clampCoord(c + vec2<i32>(i32(round(ff.x)), i32(round(ff.y))), sd);
  let past = textureLoad(donorPastTex, cp, 0);
  let future = textureLoad(donorFutureTex, cf, 0);
  // A static watermark exists at the same coordinates in every temporal
  // donor, so seed the fill from its nearest clean boundary pixels.
  let spatial = spatialBoundaryFill(c, sd);

  let context = lum(src.rgb);
  let errPast = abs(lum(past.rgb) - context);
  let errFuture = abs(lum(future.rgb) - context);
  var wp = 0.0;
  var wf = 0.0;
  if (textureLoad(maskTex, cp, 0).r < 0.01) {
    wp = fp.z / max(0.02 + errPast, 0.02);
  }
  if (textureLoad(maskTex, cf, 0).r < 0.01) {
    wf = ff.z / max(0.02 + errFuture, 0.02);
  }
  let wsum = wp + wf;

  var recovered = spatial;
  var confidence = 1.0;
  if (wsum > 0.001) {
    recovered = (past * wp + future * wf) / wsum;
    confidence = clamp(max(fp.z, ff.z), 0.20, 1.0);
  }

  textureStore(
    outputTex,
    c,
    mix(src, recovered, clamp(mask * confidence, 0.0, 1.0))
  );
}
`;

export const LUT_3D_WGSL = /* wgsl */ `
@group(0) @binding(0) var lutSampler: sampler;
@group(0) @binding(1) var inputTex: texture_2d<f32>;
@group(0) @binding(2) var lut3dTex: texture_3d<f32>;

struct VertexOutput {
  @builtin(position) Position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertexMain(@builtin(vertex_index) VertexIndex: u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0)
  );

  var uv = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 1.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(0.0, 0.0),
    vec2<f32>(1.0, 1.0),
    vec2<f32>(1.0, 0.0)
  );

  var output: VertexOutput;
  output.Position = vec4<f32>(pos[VertexIndex], 0.0, 1.0);
  output.uv = uv[VertexIndex];
  return output;
}

@fragment
fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let color = textureSample(inputTex, lutSampler, uv);
  let lutCoord = color.rgb * (32.0 / 33.0) + (0.5 / 33.0);
  let graded = textureSampleLevel(lut3dTex, lutSampler, lutCoord, 0.0);
  return vec4<f32>(graded.rgb, color.a);
}
`;

export const WGSL_SHADERS = {
  reverseAlpha: REVERSE_ALPHA_WGSL_SHADER,
  lanczos3Scaler: LANCZOS3_SCALER_WGSL_SHADER,
  inpaintTemporalBlend: INPAINT_TEMPORAL_BLEND_WGSL,
  inpaintNsDiffusion: INPAINT_NS_DIFFUSION_WGSL,
  inpaintMotionTemporal: INPAINT_MOTION_TEMPORAL_WGSL,
  opticalFlowInit: OPTICAL_FLOW_INIT_WGSL,
  opticalFlowRefine: OPTICAL_FLOW_REFINE_WGSL,
  inpaintOpticalWarp: INPAINT_OPTICAL_WARP_WGSL,
  videoEnhance: VIDEO_ENHANCE_WGSL,
  lut3d: LUT_3D_WGSL,
};
