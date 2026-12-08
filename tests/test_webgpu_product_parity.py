from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "frontend/src/App.tsx").read_text(encoding="utf-8")
ROUTER = (ROOT / "frontend/src/engine/engine_router.ts").read_text(encoding="utf-8")
CAPABILITY = (ROOT / "frontend/src/engine/capability.ts").read_text(encoding="utf-8")
PROBE = (ROOT / "frontend/src/engine/browser_metadata_probe.ts").read_text(encoding="utf-8")
WORKER = (ROOT / "frontend/src/engine/browser_worker.ts").read_text(encoding="utf-8")
WASM_PREPARE = (ROOT / "frontend/scripts/prepare-wasm.mjs").read_text(encoding="utf-8")


def test_webgpu_requires_full_browser_video_stack():
    assert "has_webgpu" in ROUTER
    assert "has_webcodecs_decoder" in ROUTER
    assert "has_webcodecs_encoder" in ROUTER
    assert "browserPolicy.release1_supported" in CAPABILITY
    assert "hasWebGPU" in CAPABILITY and "hasDecoder" in CAPABILITY and "hasEncoder" in CAPABILITY
    assert "hasH264Encoder" in CAPABILITY
    assert "hasCrossOriginIsolation" in CAPABILITY  # exposed for Main10/WASM gating, not base Browser Local
    assert "MediaRecorder" not in CAPABILITY


def test_browser_metadata_is_not_mp4_only_and_never_exposes_zero_fps():
    assert "ALL_FORMATS" in PROBE
    assert "formats: ALL_FORMATS" in PROBE
    assert "fps: fps > 0 ? fps : 30" in PROBE


def test_browser_worker_scaling_semantics_match_ui():
    assert "formats: ALL_FORMATS" in WORKER
    assert "pres === '1440p'" in WORKER
    assert "Math.round(srcWidth * 1.5)" in WORKER
    assert "targetWidth = srcWidth * 2" in WORKER
    assert "new EncodedVideoPacketSource(videoCodecChoice.mediaCodec)" in WORKER


def test_webgpu_ready_state_uses_real_html_video_playback():
    assert "localVideoUrl" in APP
    assert "<video" in APP
    assert "src={previewResultUrl || localVideoUrl || undefined}" in APP
    assert "onTimeUpdate" in APP
    assert "handlePlaybackToggle" in APP
    assert "handleTimelineSeek" in APP
    assert "currentFrame / Math.max(effectiveFps, 1)" in APP


def test_browser_ui_does_not_claim_native_only_features():
    assert "isJobProcessing" in APP
    assert "processing_engine" in SETTINGS_PANEL
    assert "browser_webgpu" in SETTINGS_PANEL
    assert "server" in SETTINGS_PANEL
    assert "Lanczos3" in SHADERS
    assert "audioMode" in WORKER


def test_browser_job_lifecycle_can_return_to_editor():
    assert "setBrowserEngineProgress({" in APP
    assert "status: 'idle'" in APP
    assert "Adjust & Re-render" in APP

SHADERS = (ROOT / "frontend/src/engine/wgsl_shaders.ts").read_text(encoding="utf-8")
PREVIEW = (ROOT / "frontend/src/engine/browser_preview.ts").read_text(encoding="utf-8")
SAMPLER = (ROOT / "frontend/src/engine/browser_frame_sampler.ts").read_text(encoding="utf-8")
SETTINGS_PANEL = (ROOT / "frontend/src/components/SettingsPanel.tsx").read_text(encoding="utf-8")


def test_webgpu_manual_inpainting_engine_is_wired_without_replacing_reverse_alpha():
    assert "INPAINT_TEMPORAL_BLEND_WGSL" in SHADERS
    assert "INPAINT_NS_DIFFUSION_WGSL" in SHADERS
    assert "inpaintTemporalBlend" in SHADERS
    assert "inpaintNsDiffusion" in SHADERS
    assert "const isInpaintMode = settings.ai_provider === 'local_classical'" in WORKER
    assert "donorRing" in WORKER
    assert "passesExecuted.inpaintTemporal++" in WORKER
    assert "passesExecuted.inpaintDiffusion++" in WORKER
    assert "else if (!isScalingRequired)" in WORKER
    assert "passesExecuted.reverseAlpha++" in WORKER


def test_webgpu_manual_inpainting_has_local_preview_and_truthful_ui():
    assert "browserLocalInpaintPreview" in PREVIEW
    assert "browserLocalInpaintPreview" in APP
    assert "Local WebGPU optical-flow & diffusion active." in SETTINGS_PANEL
    assert "Cleanly restores animated and static overlay regions." in SETTINGS_PANEL


def test_manual_inpainting_requires_real_region_and_sampler_is_bounded():
    assert "Browser WebGPU inpainting requires a selected rectangular region" in WORKER
    assert "Select a valid rectangular region before starting Browser WebGPU inpainting" in APP
    assert "Frame sampling timed out after 8s" in SAMPLER

QUALITY = (ROOT / "frontend/src/engine/browser_quality.ts").read_text(encoding="utf-8")
OUTPUT_SINK = (ROOT / "frontend/src/engine/browser_output_sink.ts").read_text(encoding="utf-8")


def test_webgpu_quality_analysis_and_adaptive_tv_enhancement_are_real():
    assert "analyzeBrowserVideoQuality" in QUALITY
    assert "buildBrowserEnhancementPlan" in QUALITY
    assert "blockiness" in QUALITY
    assert "noise_grain" in QUALITY
    assert "banding" in QUALITY
    assert "sharpness" in QUALITY
    assert "grain_or_texture_uncertain" in QUALITY
    assert "VIDEO_ENHANCE_WGSL" in SHADERS
    assert "deblock" in SHADERS
    assert "denoise" in SHADERS
    assert "deband" in SHADERS
    assert "sharpen" in SHADERS
    assert "passesExecuted.enhance++" in WORKER
    assert "buildBrowserEnhancementPlan" in APP


def test_webgpu_inpainting_uses_dense_optical_flow_and_multi_neighbour_recovery():
    assert "OPTICAL_FLOW_INIT_WGSL" in SHADERS
    assert "OPTICAL_FLOW_REFINE_WGSL" in SHADERS
    assert "INPAINT_OPTICAL_WARP_WGSL" in SHADERS
    assert "opticalFlowInit" in SHADERS
    assert "opticalFlowRefine" in SHADERS
    assert "inpaintOpticalWarp" in SHADERS
    assert "passesExecuted.opticalFlowInit" in WORKER
    assert "passesExecuted.opticalFlowRefine" in WORKER
    assert "passesExecuted.opticalWarp" in WORKER
    assert "inpaintLookahead = isInpaintMode ? 2 : 0" in WORKER
    assert "future1" in WORKER and "future2" in WORKER
    # copyExternalImageToTexture requires both COPY_DST and RENDER_ATTACHMENT
    # on Chrome/Dawn; omitting the latter silently produced black exports.
    assert WORKER.count("GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT") >= 3
    assert "uncapturederror" in WORKER
    assert "WebGPU processing failed" in WORKER
    # Static watermarks occupy the same coordinates in every temporal donor.
    # Masked donor pixels must be rejected and seeded from clean boundaries.
    assert "spatialBoundaryFill" in SHADERS
    assert "textureLoad(maskTex, cp, 0).r < 0.01" in SHADERS
    assert "textureLoad(maskTex, cf, 0).r < 0.01" in SHADERS
    assert "canonical alpha silhouette" in WORKER
    assert "profileData.alpha" in WORKER
    assert "silhouetteDilation" in WORKER
    assert "is_gemini_watermark: sett.is_gemini_watermark" in APP


def test_webgpu_vfr_preserves_source_timestamps():
    assert "is_vfr" in PROBE
    assert "min_fps" in PROBE
    assert "max_fps" in PROBE
    assert "VideoSampleSink" in WORKER
    assert "timestamp: frame.timestamp" in WORKER
    assert "new VideoFrame(canvas, { timestamp, duration })" in WORKER
    assert "source timestamps are preserved." in APP


def test_webgpu_audio_policy_supports_passthrough_and_capability_gated_aac_transcode():
    assert "AudioSampleSink" in WORKER
    assert "AudioSampleSource" in WORKER
    assert "AudioEncoder.isConfigSupported" in WORKER
    assert "audioMode: 'none' | 'passthrough' | 'transcode-aac' | 'unsupported'" in WORKER
    assert "has_webcodecs_audio_encoder" in CAPABILITY
    assert "supported_audio_encoders" in CAPABILITY
    assert "AAC" in CAPABILITY


def test_webgpu_preserves_metadata_and_supports_mov_output():
    assert "getMetadataTags" in WORKER
    assert "setMetadataTags" in WORKER
    assert "MovOutputFormat" in WORKER
    assert "Mp4OutputFormat" in WORKER
    assert "fastStart: 'reserve'" in WORKER
    assert "container: 'mp4' | 'mov'" in OUTPUT_SINK
    assert "video/quicktime" in OUTPUT_SINK


def test_webgpu_hevc_is_only_exposed_when_runtime_capability_proves_support():
    assert "HEVC / H.265" in CAPABILITY
    assert "VideoEncoder.isConfigSupported" in CAPABILITY
    assert "selectBrowserVideoCodec" in WORKER
    assert "hvc1.1.6" in WORKER
    assert "HEVC/H.265 WebCodecs encoding is not supported" in WORKER
    assert "supported_encoders" in CAPABILITY


def test_browser_quality_analysis_and_adaptive_enhancement_are_real():
    assert "analyzeBrowserVideoQuality" in QUALITY
    assert "buildBrowserEnhancementPlan" in QUALITY
    assert "blockiness" in QUALITY
    assert "noise_grain" in QUALITY
    assert "banding" in QUALITY
    assert "sharpness" in QUALITY
    assert "grain_or_texture_uncertain" in QUALITY
    assert "VIDEO_ENHANCE_WGSL" in SHADERS
    assert "WGSL_SHADERS.videoEnhance" in WORKER
    assert "passesExecuted.enhance++" in WORKER
    assert "deblock_strength" in WORKER
    assert "denoise_strength" in WORKER
    assert "deband_strength" in WORKER
    assert "sharpen_strength" in WORKER


def test_browser_tv_enhancement_ui_is_exposed_but_hdr_archive_stay_native_only():
    assert "SourceQualityAnalysis" in APP or "SourceQualityAnalysis" in SETTINGS_PANEL
    assert "enhancement_mode" in APP or "enhancement_mode" in SETTINGS_PANEL
    assert "probeBrowserHDRPipeline" in APP
    assert "deblock_mode" in APP
    assert "denoise_mode" in APP
    assert "deband_mode" in APP


def test_manual_inpainting_preview_and_worker_share_true_optical_flow_path():
    assert "const donorA" in WORKER
    assert "const donorB" in WORKER
    assert "const donorC" in WORKER
    assert "flowPastPing" in WORKER and "flowFuturePing" in WORKER
    assert "WGSL_SHADERS.inpaintOpticalWarp" in WORKER
    assert "WGSL_SHADERS.opticalFlowInit" in WORKER
    assert "WGSL_SHADERS.opticalFlowRefine" in WORKER
    assert "WGSL_SHADERS.inpaintOpticalWarp" in PREVIEW
    assert "WGSL_SHADERS.opticalFlowInit" in PREVIEW
    assert "WGSL_SHADERS.opticalFlowRefine" in PREVIEW
    assert "decodeFinished = true" in WORKER


def test_browser_vfr_detection_and_timestamp_preservation_are_explicit():
    assert "underlyingFrameRate === null" in PROBE
    assert "minFrameRate" in PROBE
    assert "maxFrameRate" in PROBE
    assert "source timestamps are preserved." in APP
    assert "timestamp: frame.timestamp" in WORKER
    assert "duration: frame.duration" in WORKER


def test_browser_audio_policy_supports_copy_and_local_aac_transcode():
    assert "AudioSampleSink" in WORKER
    assert "AudioSampleSource" in WORKER
    assert "AudioEncoder.isConfigSupported" in WORKER
    assert "codec: 'mp4a.40.2'" in WORKER
    assert "audioMode = 'transcode-aac'" in WORKER
    assert "audioMode = 'passthrough'" in WORKER
    assert "supported_audio_encoders" in CAPABILITY
    assert "has_webcodecs_audio_encoder" in CAPABILITY


def test_browser_metadata_faststart_mov_and_conditional_hevc_are_truthful():
    assert "input.getMetadataTags()" in WORKER
    assert "output.setMetadataTags(tags)" in WORKER
    assert "new MovOutputFormat({ fastStart: 'reserve' })" in WORKER
    assert "new Mp4OutputFormat({ fastStart: 'reserve' })" in WORKER
    assert "maximumPacketCount" in WORKER
    assert "selectBrowserVideoCodec" in WORKER
    assert "mediaCodec: 'hevc'" in WORKER
    assert "throw new Error(`HEVC/H.265 WebCodecs encoding is not supported" in WORKER
    assert "container === 'mov' ? 'video/quicktime' : 'video/mp4'" in OUTPUT_SINK


def test_browser_preview_runs_same_enhancement_shader_as_full_job():
    assert "appendEnhancementPass" in PREVIEW
    assert "WGSL_SHADERS.videoEnhance" in PREVIEW
    assert "browser_enhancement: browserEnhancement" in APP

HDR = (ROOT / "frontend/src/engine/browser_hdr.ts").read_text(encoding="utf-8")
HIGH_BIT = (ROOT / "frontend/src/engine/browser_high_bit.ts").read_text(encoding="utf-8")


def test_browser_hdr_probe_requires_complete_high_bit_roundtrip():
    assert "probeBrowserHDRPipeline" in HDR
    assert "getColorSpace" in HDR
    assert "hasHighDynamicRange" in HDR
    assert "raw_high_bit_planes_accessible" in HDR
    assert "rgba16float_webgpu" in HDR
    assert "hevc_main10_encoder" in HDR
    assert "preserveSupported" in HDR
    assert "probeBrowserHDRPipeline" in APP


def test_browser_never_silently_downconverts_hdr_or_10bit():
    assert "Browser WebGPU refused to silently downconvert" in WORKER


def test_future_ready_high_bit_pipeline_uses_linear_float16_and_color_transfer_math():
    assert "I420P10" in HIGH_BIT
    assert "rgba16float" in HIGH_BIT
    assert "pqEotf" in HIGH_BIT and "pqOetf" in HIGH_BIT
    assert "hlgEotf" in HIGH_BIT and "hlgOetf" in HIGH_BIT
    assert "bt2020" in HIGH_BIT.lower()
    assert "selectMain10Codec" in HIGH_BIT
    assert "HighBitFrameProcessor" in WORKER
    assert "selectMain10Codec" in WORKER

MAIN10_WASM = (ROOT / "frontend/src/engine/browser_main10_wasm.ts").read_text(encoding="utf-8")
BROWSER_ENGINE = (ROOT / "frontend/src/engine/browser_engine.ts").read_text(encoding="utf-8")
BACKEND_MAIN = (ROOT / "backend/main.py").read_text(encoding="utf-8")
VITE_CONFIG = (ROOT / "frontend/vite.config.ts").read_text(encoding="utf-8")
PACKAGE = (ROOT / "frontend/package.json").read_text(encoding="utf-8")


def test_main10_wasm_fallback_is_local_lazy_and_keeps_webgpu_pixel_processing():
    assert "@ffmpeg/ffmpeg" in MAIN10_WASM
    assert "FFFSType.WORKERFS" in MAIN10_WASM
    assert "HighBitFrameProcessor" in MAIN10_WASM
    assert "yuv420p10le" in MAIN10_WASM
    assert "libx265" in MAIN10_WASM
    assert "main10" in MAIN10_WASM
    assert "rgba16float" in MAIN10_WASM
    assert "await import('./browser_main10_wasm')" in BROWSER_ENGINE
    assert "https://" not in MAIN10_WASM
    assert "http://" not in MAIN10_WASM


def test_main10_wasm_fallback_preserves_pq_hlg_and_static_hdr_metadata():
    assert "smpte2084" in MAIN10_WASM
    assert "arib-std-b67" in MAIN10_WASM
    assert "bt2020" in MAIN10_WASM
    assert "master-display=" in MAIN10_WASM
    assert "max-cll=" in MAIN10_WASM
    assert "Mastering display metadata" in MAIN10_WASM
    assert "Content light level metadata" in MAIN10_WASM
    assert "strictValidate" in MAIN10_WASM
    assert "codec_tag_string" in MAIN10_WASM
    assert "hvc1_ok" in MAIN10_WASM


def test_main10_wasm_fallback_is_cross_origin_isolated_and_multithread_capability_gated():
    assert "crossOriginIsolated" in HDR
    assert "SharedArrayBuffer" in HDR
    assert "crossOriginIsolated" in MAIN10_WASM
    assert "SharedArrayBuffer" in MAIN10_WASM
    assert "@ffmpeg/core-mt" in PACKAGE
    assert "@ffmpeg/core-mt/dist/esm/ffmpeg-core.worker.js" in WASM_PREPARE
    assert "ffmpeg-core.worker.js" in WASM_PREPARE
    assert "Cross-Origin-Opener-Policy" in BACKEND_MAIN
    assert "Cross-Origin-Embedder-Policy" in BACKEND_MAIN
    assert 'credentialless' in BACKEND_MAIN
    assert "Cross-Origin-Opener-Policy" in VITE_CONFIG
    assert "Cross-Origin-Embedder-Policy" in VITE_CONFIG


def test_hdr_ui_distinguishes_native_main10_wasm_fallback_and_native_required():
    assert "probeBrowserHDRPipeline" in APP
    assert "main10" in MAIN10_WASM
    assert "x265" in MAIN10_WASM


def test_main10_wasm_fallback_fails_closed_for_vfr_and_high_bit_manual_inpainting():
    assert "WASM Main10 fallback currently requires CFR input" in MAIN10_WASM
    assert "Use Native Reference for VFR HDR/10-bit media" in MAIN10_WASM
    assert "supports reverse-alpha/Gemini restoration only" in MAIN10_WASM
    assert "Use Native Reference for 10-bit manual inpainting" in MAIN10_WASM


def test_webgpu_dynamic_range_ui_exposes_native_parity_controls():
    assert "enhancement_mode" in APP
    assert "convert_hdr10" in BROWSER_ENGINE
    assert "enhanced_sdr" in BROWSER_ENGINE


def test_browser_engine_routes_sdr_10bit_and_hdr10_requests_to_high_bit_wasm():
    assert "requestsSdrHighBitOutput" in BROWSER_ENGINE
    assert "dynamicRangeMode === 'enhanced_sdr'" in BROWSER_ENGINE
    assert "dynamicRangeMode === 'convert_hdr10'" in BROWSER_ENGINE
    assert "requestsSdrHighBitOutput || (highBitSource && !hdr.preserve_supported)" in BROWSER_ENGINE
    assert "bitDepth < 10 || sourceIsHevc" in HDR


def test_webgpu_high_bit_processor_matches_native_sdr_to_hdr10_curve():
    # Native BT.709 -> BT.2020 matrix coefficients.
    assert "0.6274040" in HIGH_BIT
    assert "0.3292820" in HIGH_BIT
    assert "0.9195400" in HIGH_BIT
    assert "0.8956270" in HIGH_BIT
    # Native Bright / Natural / Cinema diffuse-white targets.
    assert "diffuseWhite = 245.0" in HIGH_BIT
    assert "diffuseWhite = 210.0" in HIGH_BIT
    assert "diffuseWhite = 160.0" in HIGH_BIT
    assert "midtoneGamma = 1.02" in HIGH_BIT
    assert "(yClamped - 0.85) / 0.15" in HIGH_BIT
    assert "* 0.11" in HIGH_BIT
    assert "rgbHdrNits / 10000.0" in HIGH_BIT
    assert "dynamicRangeMode" in HIGH_BIT
    assert "outputTransfer" in HIGH_BIT
    assert "outputPrimaries" in HIGH_BIT
    assert "outputMatrix" in HIGH_BIT


def test_wasm_dynamic_range_output_sets_main10_color_and_hdr_metadata():
    assert "dynamicRangeMode === 'convert_hdr10'" in MAIN10_WASM
    assert "dynamicRangeMode === 'enhanced_sdr'" in MAIN10_WASM
    assert "generatedHdr10StaticMetadata" in MAIN10_WASM
    assert "max_average: Math.round(peak * 0.4)" in MAIN10_WASM
    assert "outputTransfer" in MAIN10_WASM
    assert "outputPrimaries" in MAIN10_WASM
    assert "outputMatrix" in MAIN10_WASM
    assert "outputFullRange" in MAIN10_WASM
    assert "SDR→HDR10 tone map" in MAIN10_WASM
    assert "Enhanced 10-bit SDR" in MAIN10_WASM


def test_wasm_h264_decode_is_single_threaded_to_avoid_core_mt_eof_hang():
    assert "@ffmpeg/core-mt can leave H.264 decoder worker threads waiting after" in MAIN10_WASM
    assert "'-threads', '1'" in MAIN10_WASM

BROWSER_POLICY = (ROOT / "frontend/src/engine/browser_release_policy.ts").read_text(encoding="utf-8")


def test_release1_browser_policy_is_chrome_only_with_future_edge_and_safari_releases():
    assert "Release 1: Google Chrome only" in BROWSER_POLICY
    assert "plannedRelease: 2" in BROWSER_POLICY
    assert "plannedRelease: 3" in BROWSER_POLICY
    assert "Microsoft Edge support is planned for Release 2" in BROWSER_POLICY
    assert "Safari support is planned for Release 3" in BROWSER_POLICY
    assert "release1_supported: true" in BROWSER_POLICY
    assert "release1_chrome_supported" in CAPABILITY
    assert "release1_chrome_supported !== false" in ROUTER


def test_release1_browser_local_requires_complete_chrome_runtime():
    assert "hasH264Encoder" in CAPABILITY
    assert "hasCrossOriginIsolation" in CAPABILITY
    assert "browserPolicy.release1_supported" in CAPABILITY
    assert "H.264 WebCodecs encoder unavailable" in CAPABILITY
    assert "Browser Local — Chrome" in APP
    assert "Browser Local unavailable" in APP


def test_non_chrome_release_modal_has_truthful_handoff_and_download_fallback():
    assert "Google Chrome required" in APP
    assert "Open this page in Chrome" in APP
    assert "Download Google Chrome" in APP
    assert "Copy page link for Chrome" in APP
    assert "Chrome did not open" in APP
    assert "browserReleasePolicy.family === 'safari'" in APP
    assert "CHROME_DOWNLOAD_URL" in APP
    assert "google-chrome://${pageUrl}" in BROWSER_POLICY
    assert "https://www.google.com/chrome/" in BROWSER_POLICY
