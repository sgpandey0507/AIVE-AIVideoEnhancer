import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import type { BrowserHDRPipelineStatus } from '../types';

const MAIN10_CODEC_CANDIDATES = [
  'hvc1.2.4.L60.90',
  'hev1.2.4.L60.90',
  'hvc1.2.4.L93.B0',
  'hev1.2.4.L93.B0',
  'hvc1.2.4.L120.B0',
  'hev1.2.4.L120.B0',
  'hvc1.2.4.L153.B0',
  'hev1.2.4.L153.B0',
];

function normalizeColorSpace(cs: VideoColorSpaceInit | VideoColorSpace | null | undefined): { primaries?: string; transfer?: string; matrix?: string; fullRange?: boolean } {
  if (!cs) return {};
  return {
    primaries: cs.primaries ? String(cs.primaries) : undefined,
    transfer: cs.transfer ? String(cs.transfer) : undefined,
    matrix: cs.matrix ? String(cs.matrix) : undefined,
    fullRange: cs.fullRange ?? undefined,
  };
}
function inferBitDepth(codec: string | undefined, frameFormat: string | null): number {
  if (frameFormat?.includes('P12')) return 12;
  if (frameFormat?.includes('P10')) return 10;
  const c = (codec || '').toLowerCase();
  if (/^(hev1|hvc1)\.2\./.test(c)) return 10;
  if (/^av01\.[^.]+\.[^.]+\.10/.test(c)) return 10;
  if (/^vp09\.02\./.test(c)) return 10;
  return 8;
}

async function probeRgba16Float(): Promise<boolean> {
  if (!navigator.gpu) return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    device.pushErrorScope('validation');
    const tex = device.createTexture({
      size: [4, 4, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.STORAGE_BINDING |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST,
    });
    tex.destroy();
    const err = await device.popErrorScope();
    device.destroy();
    return !err;
  } catch {
    return false;
  }
}

async function probeMain10Encoder(
  width: number,
  height: number,
  fps: number,
  sourceCodec?: string,
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  const fromSource = sourceCodec
    ? [
        sourceCodec.replace(/^hev1/i, 'hvc1'),
        sourceCodec.replace(/^hvc1/i, 'hev1'),
      ]
    : [];

  for (const codec of [...new Set([...fromSource, ...MAIN10_CODEC_CANDIDATES])]) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec,
        width: Math.max(2, width - (width % 2)),
        height: Math.max(2, height - (height % 2)),
        bitrate: Math.max(
          2_000_000,
          Math.round(width * height * Math.max(1, fps) * 0.15),
        ),
        framerate: Math.max(1, Math.round(fps || 30)),
        hardwareAcceleration: 'prefer-hardware',
      });
      if (support.supported) return true;
    } catch {
      // Keep probing exact Main10 codec strings.
    }
  }
  return false;
}

type FrameProbe = {
  format: string | null;
  colorSpace: ReturnType<typeof normalizeColorSpace>;
  rawAccessible: boolean;
};

async function decodeOneFrame(
  track: any,
  decoderConfig: VideoDecoderConfig,
): Promise<FrameProbe> {
  return await new Promise(async (resolve, reject) => {
    let settled = false;
    let decoder: VideoDecoder | null = null;
    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { decoder?.close(); } catch { /* noop */ }
        reject(new Error('10-bit decoder probe timed out.'));
      }
    }, 6000);

    try {
      decoder = new VideoDecoder({
        output: async (frame) => {
          if (settled) {
            frame.close();
            return;
          }
          let rawAccessible = false;
          if (frame.format) {
            try {
              const size = frame.allocationSize();
              const scratch = new Uint8Array(size);
              await frame.copyTo(scratch);
              rawAccessible = true;
            } catch {
              rawAccessible = false;
            }
          }
          settled = true;
          clearTimeout(timeout);
          const result: FrameProbe = {
            format: frame.format,
            colorSpace: normalizeColorSpace(frame.colorSpace),
            rawAccessible,
          };
          frame.close();
          try { decoder?.close(); } catch { /* noop */ }
          resolve(result);
        },
        error: (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          reject(err);
        },
      });

      decoder.configure({
        ...decoderConfig,
        hardwareAcceleration: 'prefer-hardware',
      });
      const sink = new EncodedPacketSink(track);
      let fed = 0;
      for await (const pkt of sink.packets()) {
        if (settled) break;
        decoder.decode(new EncodedVideoChunk({
          type: pkt.type === 'key' ? 'key' : 'delta',
          timestamp: pkt.microsecondTimestamp,
          duration: pkt.microsecondDuration || undefined,
          data: pkt.data,
        }));
        fed++;
        if (fed >= 16) break;
      }
      if (!settled) await decoder.flush();
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(err);
      }
    }
  });
}

export async function probeBrowserHDRPipeline(
  file: File,
  fpsHint = 30,
): Promise<BrowserHDRPipelineStatus> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });
  const tracks = await input.getVideoTracks();
  const track = tracks[0];
  const reasons: string[] = [];

  if (!track) {
    return {
      source_is_hdr: false,
      source_bit_depth: 8,
      raw_high_bit_planes_accessible: false,
      rgba16float_webgpu: false,
      hevc_main10_encoder: false,
      preserve_supported: false,
      wasm_main10_fallback_available: false,
      browser_preserve_supported: false,
      preservation_route: 'native-required',
      browser_color_managed_preview: false,
      status: 'unknown',
      reasons: ['No video track was available for HDR capability probing.'],
    };
  }

  const [
    decoderConfig,
    trackColor,
    hasHdr,
    width,
    height,
    float16,
  ] = await Promise.all([
    track.getDecoderConfig().catch(() => null),
    track.getColorSpace().catch(() => ({} as VideoColorSpaceInit)),
    track.hasHighDynamicRange().catch(() => false),
    track.getDisplayWidth().catch(() => 0),
    track.getDisplayHeight().catch(() => 0),
    probeRgba16Float(),
  ]);

  const trackCs = normalizeColorSpace(trackColor);
  let decodedFrameFormat: string | null = null;
  let decodedCs = trackCs;
  let rawAccessible = false;

  if (decoderConfig && typeof VideoDecoder !== 'undefined') {
    try {
      const probe = await decodeOneFrame(track, decoderConfig);
      decodedFrameFormat = probe.format;
      decodedCs = { ...trackCs, ...probe.colorSpace };
      rawAccessible = probe.rawAccessible;
    } catch (err: any) {
      reasons.push(
        'The browser could not expose a decodable high-bit frame for inspection: ' +
        (err?.message || String(err)),
      );
    }
  }

  const bitDepth = inferBitDepth(decoderConfig?.codec, decodedFrameFormat);
  const transfer = decodedCs.transfer || trackCs.transfer;
  const primaries = decodedCs.primaries || trackCs.primaries;
  const matrix = decodedCs.matrix || trackCs.matrix;
  const fullRange = decodedCs.fullRange ?? trackCs.fullRange ?? null;
  const sourceHdr = Boolean(
    hasHdr ||
    transfer === 'pq' ||
    transfer === 'hlg',
  );

  const main10 = bitDepth >= 10
    ? await probeMain10Encoder(
        width || 1920,
        height || 1080,
        fpsHint,
        decoderConfig?.codec,
      )
    : false;

  let status: BrowserHDRPipelineStatus['status'] = 'sdr';
  if (sourceHdr && transfer === 'pq') status = 'hdr10_pq';
  else if (sourceHdr && transfer === 'hlg') status = 'hlg';
  else if (sourceHdr) status = 'unsupported_hdr';
  else if (bitDepth >= 10) status = 'high_bit_sdr';
  if (sourceHdr || bitDepth >= 10) {
    if (!rawAccessible) {
      reasons.push(
        'Decoded high-bit frames are opaque hardware surfaces; raw 10-bit planes are unavailable to copyTo().',
      );
    }
    if (!float16) {
      reasons.push(
        'rgba16float WebGPU storage is unavailable for high-precision processing.',
      );
    }
    if (!main10) {
      reasons.push(
        'HEVC Main10 encoding is not exposed by VideoEncoder for this device/source configuration.',
      );
    }
  }

  const colorSupported =
    !sourceHdr ||
    transfer === 'pq' ||
    transfer === 'hlg';

  const preserveSupported =
    bitDepth >= 10 &&
    rawAccessible &&
    float16 &&
    main10 &&
    colorSupported;

  // Local WASM fallback is intentionally narrower than FFmpeg generally:
  // HEVC Main10 CFR sources only, with WebGPU handling all pixel processing.
  // VFR is checked again at execution time and fails closed to Native.
  const sourceCodec = (decoderConfig?.codec || '').toLowerCase();
  const sourceIsHevc = sourceCodec.startsWith('hvc1') || sourceCodec.startsWith('hev1');
  const wasmRuntimeAvailable = Boolean(
    float16 &&
    colorSupported &&
    typeof WebAssembly !== 'undefined' &&
    crossOriginIsolated &&
    typeof SharedArrayBuffer !== 'undefined'
  );
  // High-bit preservation is currently scoped to HEVC Main10 sources. For an
  // ordinary SDR source the same local codec layer can still promote decoded
  // BT.709 into I420P10 for Enhanced SDR / SDR→HDR10 output.
  const wasmFallbackAvailable = Boolean(
    wasmRuntimeAvailable && (bitDepth < 10 || sourceIsHevc)
  );
  const browserPreserveSupported = bitDepth < 10
    ? true
    : preserveSupported || wasmFallbackAvailable;
  const preservationRoute = bitDepth < 10
    ? 'native-required' as const
    : preserveSupported
      ? 'webcodecs-main10' as const
      : wasmFallbackAvailable
        ? 'wasm-main10' as const
        : 'native-required' as const;

  if (preserveSupported) {
    reasons.push(
      'High-bit planes, rgba16float WebGPU processing, and HEVC Main10 encoding are all available.',
    );
  } else if (wasmFallbackAvailable) {
    reasons.push(
      'Native WebCodecs Main10 round-trip is incomplete; bundled local multithread x265/FFmpeg.wasm fallback is available.',
    );
  } else if (bitDepth >= 10 && float16 && sourceIsHevc && colorSupported && !crossOriginIsolated) {
    reasons.push(
      'The local x265 Main10 fallback needs SharedArrayBuffer. Cross-origin isolation headers are not active for this page.',
    );
  }

  return {
    source_is_hdr: sourceHdr,
    source_bit_depth: bitDepth,
    source_transfer: transfer || undefined,
    source_primaries: primaries || undefined,
    source_matrix: matrix || undefined,
    source_full_range: fullRange,
    decoder_codec: decoderConfig?.codec,
    decoded_frame_format: decodedFrameFormat,
    raw_high_bit_planes_accessible: rawAccessible,
    rgba16float_webgpu: float16,
    hevc_main10_encoder: main10,
    preserve_supported: preserveSupported,
    wasm_main10_fallback_available: wasmFallbackAvailable,
    browser_preserve_supported: browserPreserveSupported,
    preservation_route: preservationRoute,
    browser_color_managed_preview: sourceHdr,
    status,
    reasons,
  };
}
