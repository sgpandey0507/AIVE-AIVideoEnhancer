/**
 * WebGPU WGSL Shaders for Reverse Alpha Watermark Removal & SDR -> HDR10 Tone Mapping.
 * Matches reference native math from backend/services/color_pipeline.py and reverse_alpha_remover.py.
 */

export const REVERSE_ALPHA_WGSL_SHADER = /* wgsl */ `
struct Uniforms {
  alpha_gain: f32,
  crop_x: f32,
  crop_y: f32,
  crop_w: f32,
  crop_h: f32,
  is_hdr_mode: u32,
  hdr_style: u32,  // 0: bright, 1: natural, 2: cinema
  hdr_peak: f32,   // 600.0 or 1000.0
};

@group(0) @binding(0) var videoSampler: sampler;
@group(0) @binding(1) var inputTexture: texture_2d<f32>;
@group(0) @binding(2) var alphaTexture: texture_2d<f32>;
@group(0) @binding(3) var logoTexture: texture_2d<f32>;
@group(0) @binding(4) var<uniform> params: Uniforms;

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

// BT.709 EOTF (non-linear signal in [0, 1] to linear light L in [0, 1])
fn bt709_eotf(signal: vec3<f32>) -> vec3<f32> {
  var low = signal / 4.5;
  var high = pow(max(signal + vec3<f32>(0.099), vec3<f32>(1e-10)) / 1.099, vec3<f32>(1.0 / 0.45));
  return select(high, low, signal < vec3<f32>(0.081));
}

// BT.709 to BT.2020 matrix conversion
fn bt709_to_bt2020(rgb709: vec3<f32>) -> vec3<f32> {
  let m0 = vec3<f32>(0.627404, 0.329282, 0.043314);
  let m1 = vec3<f32>(0.069097, 0.919540, 0.011362);
  let m2 = vec3<f32>(0.016391, 0.088013, 0.895595);
  
  let r = dot(rgb709, m0);
  let g = dot(rgb709, m1);
  let b = dot(rgb709, m2);
  return max(vec3<f32>(r, g, b), vec3<f32>(0.0));
}

// PQ Inverse EOTF (linear light L in [0, 1] to non-linear PQ code N in [0, 1])
fn pq_inverse_eotf(L: vec3<f32>) -> vec3<f32> {
  let m1 = 0.1593017578125;
  let m2 = 78.84375;
  let c1 = 0.8359375;
  let c2 = 18.8515625;
  let c3 = 18.6875;

  let L_clamped = clamp(L, vec3<f32>(0.0), vec3<f32>(1.0));
  let Lm = pow(L_clamped, vec3<f32>(m1));
  let num = vec3<f32>(c1) + c2 * Lm;
  let den = vec3<f32>(1.0) + c3 * Lm;
  return pow(num / den, vec3<f32>(m2));
}

@fragment
fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let srcColor = textureSample(inputTexture, videoSampler, uv);
  
  // Check if pixel is within watermark ROI bounding box
  if (uv.x >= params.crop_x && uv.x <= (params.crop_x + params.crop_w) &&
      uv.y >= params.crop_y && uv.y <= (params.crop_y + params.crop_h)) {
      
    let roi_u = (uv.x - params.crop_x) / params.crop_w;
    let roi_v = (uv.y - params.crop_y) / params.crop_h;
    let roi_uv = vec2<f32>(roi_u, roi_v);

    let alphaSample = textureSample(alphaTexture, videoSampler, roi_uv).r * params.alpha_gain;
    let logoSample = textureSample(logoTexture, videoSampler, roi_uv).rgb;
    
    let alphaClamped = clamp(alphaSample, 0.0, 0.999);
    let denom = max(1.0 - alphaClamped, 0.001);
    
    let restoredRgb = clamp((srcColor.rgb - alphaClamped * logoSample) / denom, vec3<f32>(0.0), vec3<f32>(1.0));
    
    if (params.is_hdr_mode == 1u) {
      // Linearize BT.709 SDR signal
      let linear709 = bt709_eotf(restoredRgb);
      let rgb2020 = bt709_to_bt2020(linear709);
      
      let Y_sdr = 0.2627 * rgb2020.r + 0.6780 * rgb2020.g + 0.0593 * rgb2020.b;
      
      var diffuse_white_nits = 245.0;
      if (params.hdr_style == 1u) {
        diffuse_white_nits = 210.0;
      } else if (params.hdr_style == 2u) {
        diffuse_white_nits = 160.0;
      }

      let Y_clamped = clamp(Y_sdr, 0.0, 1.0);
      let nits_base = Y_clamped * diffuse_white_nits;
      
      let headroom = max(0.0, params.hdr_peak - diffuse_white_nits);
      let h_frac = max((Y_clamped - 0.85) / 0.15, 0.0);
      let h_expand = (3.0 * h_frac * h_frac - 2.0 * h_frac * h_frac * h_frac) * (headroom * 0.11);
      
      let Y_hdr_nits = clamp(nits_base + h_expand, 0.0, params.hdr_peak);
      let denom_lum = max(Y_sdr, 1e-6);
      let scale_factor = Y_hdr_nits / denom_lum;
      
      let rgb_hdr_nits = rgb2020 * scale_factor;
      let L_pq_norm = clamp(rgb_hdr_nits / 10000.0, vec3<f32>(0.0), vec3<f32>(1.0));
      let pq_out = pq_inverse_eotf(L_pq_norm);
      
      return vec4<f32>(pq_out, srcColor.a);
    }

    return vec4<f32>(restoredRgb, srcColor.a);
  }
  
  if (params.is_hdr_mode == 1u) {
    let linear709 = bt709_eotf(srcColor.rgb);
    let rgb2020 = bt709_to_bt2020(linear709);
    let Y_sdr = 0.2627 * rgb2020.r + 0.6780 * rgb2020.g + 0.0593 * rgb2020.b;
    var diffuse_white_nits = 245.0;
    if (params.hdr_style == 1u) {
      diffuse_white_nits = 210.0;
    } else if (params.hdr_style == 2u) {
      diffuse_white_nits = 160.0;
    }

    let Y_clamped = clamp(Y_sdr, 0.0, 1.0);
    let nits_base = Y_clamped * diffuse_white_nits;
    let headroom = max(0.0, params.hdr_peak - diffuse_white_nits);
    let h_frac = max((Y_clamped - 0.85) / 0.15, 0.0);
    let h_expand = (3.0 * h_frac * h_frac - 2.0 * h_frac * h_frac * h_frac) * (headroom * 0.11);
    let Y_hdr_nits = clamp(nits_base + h_expand, 0.0, params.hdr_peak);
    let scale_factor = Y_hdr_nits / max(Y_sdr, 1e-6);
    let rgb_hdr_nits = rgb2020 * scale_factor;
    let L_pq_norm = clamp(rgb_hdr_nits / 10000.0, vec3<f32>(0.0), vec3<f32>(1.0));
    let pq_out = pq_inverse_eotf(L_pq_norm);
    return vec4<f32>(pq_out, srcColor.a);
  }

  return srcColor;
}
`;
