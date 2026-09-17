/**
 * MIDYIM GEMINI WATERMARK REMOVER - WebGPU WGSL Shaders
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

const ALPHA_NOISE_FLOOR: f32 = 0.00392156862745098; // 1.0 / 255.0
const ALPHA_THRESHOLD: f32 = 0.0005;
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

export const WGSL_SHADERS = {
  reverseAlpha: REVERSE_ALPHA_WGSL_SHADER,
  lanczos3Scaler: LANCZOS3_SCALER_WGSL_SHADER,
};
