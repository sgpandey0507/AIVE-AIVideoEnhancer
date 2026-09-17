import sys
import base64
from pathlib import Path
ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

import asyncio
import http.server
import socketserver
import threading
import numpy as np
import cv2
from playwright.async_api import async_playwright

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args): pass

async def run_gpu_shader_test():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(('127.0.0.1', 0), QuietHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever)
    t.daemon = True
    t.start()

    # Synthetic test ROI (256x256 frame for instant Base64 transfer)
    h_img, w_img = 256, 256
    np.random.seed(42)
    clean_frame = np.random.randint(30, 220, (h_img, w_img, 3), dtype=np.uint8)
    wx, wy, ww, wh = w_img - 48, h_img - 48, 48, 48

    from backend.services.reverse_alpha_remover import reverse_alpha_remover
    alpha_map = reverse_alpha_remover.get_alpha_map(ww, wh, profile="48")
    if alpha_map.ndim == 2:
        alpha_map = np.stack([alpha_map] * 3, axis=-1)

    effective_alpha = np.minimum(np.abs(alpha_map) * 1.0, 0.99)
    watermarked_roi = (1.0 - effective_alpha) * clean_frame[wy:wy+wh, wx:wx+ww].astype(np.float32) + effective_alpha * 255.0
    watermarked_frame = clean_frame.copy()
    watermarked_frame[wy:wy+wh, wx:wx+ww] = np.clip(watermarked_roi, 0, 255).astype(np.uint8)

    input_rgba = cv2.cvtColor(watermarked_frame, cv2.COLOR_BGR2RGBA)
    alpha_u8 = np.clip(alpha_map[:, :, 0] * 255.0, 0, 255).astype(np.uint8)

    input_b64 = base64.b64encode(input_rgba.tobytes()).decode('ascii')
    alpha_b64 = base64.b64encode(alpha_u8.tobytes()).decode('ascii')

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            headless=True,
            args=['--headless=new', '--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal']
        )
        page = await browser.new_page()

        await page.goto(f'http://127.0.0.1:{port}')

        js_script = """async (args) => {
            const { srcW, srcH, cropX, cropY, cropW, cropH, inputB64, alphaB64 } = args;

            if (!navigator.gpu) return { error: 'No WebGPU' };
            const adapter = await navigator.gpu.requestAdapter();
            if (!adapter) return { error: 'No GPUAdapter' };
            const device = await adapter.requestDevice();

            device.pushErrorScope('validation');

            const inputBytes = Uint8Array.from(atob(inputB64), c => c.charCodeAt(0));
            const alphaBytes = Uint8Array.from(atob(alphaB64), c => c.charCodeAt(0));

            const wgslCode = `
            struct Uniforms {
              crop_x: f32, crop_y: f32, crop_w: f32, crop_h: f32,
              alpha_gain: f32, pad0: f32, pad1: f32, pad2: f32,
              src_width: f32, src_height: f32, target_width: f32, target_height: f32,
            };
            @group(0) @binding(0) var videoSampler: sampler;
            @group(0) @binding(1) var inputTexture: texture_2d<f32>;
            @group(0) @binding(2) var alphaTexture: texture_2d<f32>;
            @group(0) @binding(3) var<uniform> params: Uniforms;

            struct VertexOutput { @builtin(position) Position: vec4<f32>, @location(0) uv: vec2<f32> };

            @vertex fn vertexMain(@builtin(vertex_index) idx: u32) -> VertexOutput {
              var pos = array<vec2<f32>, 6>(vec2<f32>(-1,-1), vec2<f32>(1,-1), vec2<f32>(-1,1), vec2<f32>(-1,1), vec2<f32>(1,-1), vec2<f32>(1,1));
              var uv = array<vec2<f32>, 6>(vec2<f32>(0,1), vec2<f32>(1,1), vec2<f32>(0,0), vec2<f32>(0,0), vec2<f32>(1,1), vec2<f32>(1,0));
              var out: VertexOutput;
              out.Position = vec4<f32>(pos[idx], 0.0, 1.0);
              out.uv = uv[idx];
              return out;
            }

            const ALPHA_NOISE_FLOOR: f32 = 0.00392156862745098;
            const ALPHA_THRESHOLD: f32 = 0.0005;
            const MAX_ALPHA: f32 = 0.99;
            const LOGO_VALUE: f32 = 1.0;

            @fragment fn fragmentMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
              let srcColor = textureSample(inputTexture, videoSampler, uv);
              if (uv.x >= params.crop_x && uv.x <= (params.crop_x + params.crop_w) &&
                  uv.y >= params.crop_y && uv.y <= (params.crop_y + params.crop_h)) {
                let roi_u = (uv.x - params.crop_x) / params.crop_w;
                let roi_v = (uv.y - params.crop_y) / params.crop_h;
                let alphaRaw = abs(textureSampleLevel(alphaTexture, videoSampler, vec2<f32>(roi_u, roi_v), 0.0).r);
                let signalAlpha = max(0.0, alphaRaw - ALPHA_NOISE_FLOOR) * params.alpha_gain;
                if (signalAlpha >= ALPHA_THRESHOLD) {
                  let effectiveAlpha = min(alphaRaw * params.alpha_gain, MAX_ALPHA);
                  let denom = max(1.0 - effectiveAlpha, 0.01);
                  let restored = clamp((srcColor.rgb - vec3<f32>(effectiveAlpha * LOGO_VALUE)) / denom, vec3<f32>(0.0), vec3<f32>(1.0));
                  return vec4<f32>(restored, srcColor.a);
                }
              }
              return srcColor;
            }
            `;

            const module = device.createShaderModule({ code: wgslCode });
            const pipeline = device.createRenderPipeline({
              layout: 'auto',
              vertex: { module, entryPoint: 'vertexMain' },
              fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'rgba8unorm' }] },
              primitive: { topology: 'triangle-list' },
            });

            const inputTex = device.createTexture({ size: [srcW, srcH, 1], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
            device.queue.writeTexture({ texture: inputTex }, inputBytes, { bytesPerRow: srcW * 4 }, [srcW, srcH, 1]);

            const alphaTex = device.createTexture({ size: [cropW, cropH, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
            const bytesPerRowAlpha = Math.ceil(cropW / 256) * 256;
            const paddedAlpha = new Uint8Array(bytesPerRowAlpha * cropH);
            for (let y = 0; y < cropH; y++) {
              paddedAlpha.set(alphaBytes.subarray(y * cropW, (y + 1) * cropW), y * bytesPerRowAlpha);
            }
            device.queue.writeTexture({ texture: alphaTex }, paddedAlpha, { bytesPerRow: bytesPerRowAlpha }, [cropW, cropH, 1]);

            const ub = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            const uData = new Float32Array([cropX/srcW, cropY/srcH, cropW/srcW, cropH/srcH, 1.0, 0,0,0, srcW, srcH, srcW, srcH]);
            device.queue.writeBuffer(ub, 0, uData);

            const outTex = device.createTexture({ size: [srcW, srcH, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
            const readBuffer = device.createBuffer({ size: srcW * srcH * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

            const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
            const bg = device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: sampler },
                { binding: 1, resource: inputTex.createView() },
                { binding: 2, resource: alphaTex.createView() },
                { binding: 3, resource: { buffer: ub } }
              ]
            });

            const enc = device.createCommandEncoder();
            const pass = enc.beginRenderPass({
              colorAttachments: [{ view: outTex.createView(), loadOp: 'clear', storeOp: 'store' }]
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bg);
            pass.draw(6);
            pass.end();

            enc.copyTextureToBuffer({ texture: outTex }, { buffer: readBuffer, bytesPerRow: srcW * 4 }, [srcW, srcH, 1]);
            device.queue.submit([enc.finish()]);

            await readBuffer.mapAsync(GPUMapMode.READ);
            const arrayBuffer = readBuffer.getMappedRange();
            const resArr = new Uint8Array(arrayBuffer);
            let b64Out = '';
            for (let i = 0; i < resArr.length; i++) {
              b64Out += String.fromCharCode(resArr[i]);
            }
            const gpuErr = await device.popErrorScope();
            if (gpuErr) return { error: gpuErr.message };
            return { ok: true, resultB64: btoa(b64Out) };
        }"""

        payload = {
            "srcW": w_img, "srcH": h_img,
            "cropX": wx, "cropY": wy, "cropW": ww, "cropH": wh,
            "inputB64": input_b64,
            "alphaB64": alpha_b64,
        }

        res = await page.evaluate(js_script, payload)
        print('JS Result:', res)
        if "resultB64" in res:
            res_bytes = base64.b64decode(res["resultB64"])
            gpu_rgba = np.frombuffer(res_bytes, dtype=np.uint8).reshape((h_img, w_img, 4))
            gpu_bgr = cv2.cvtColor(gpu_rgba, cv2.COLOR_RGBA2BGR)
            diff = np.abs(clean_frame[wy:wy+wh, wx:wx+ww].astype(np.float32) - gpu_bgr[wy:wy+wh, wx:wx+ww].astype(np.float32))
            print(f"Empirical MAE: {np.mean(diff):.6f}, PSNR: {20 * np.log10(255.0 / (np.sqrt(np.mean(diff**2)) + 1e-6)):.2f} dB")
        await browser.close()

    httpd.shutdown()

if __name__ == "__main__":
    asyncio.run(run_gpu_shader_test())

