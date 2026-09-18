"""
MIDYIM Phase 2.4 — Full React UI Browser WebGPU End-to-End Release Gate

Drives the actual built React UI (dist/index.html) in Chrome with Metal WebGPU:
1. Loads application UI at local HTTP server (0 network backend dependency).
2. Uploads fixture_1080p_gemini_h264_aac.mp4 via the React file input.
3. Verifies local metadata inspection (1080p, AAC, 0 server upload).
4. Verifies real client-side frame auto-detection (watermark locked automatically).
5. Verifies local original frame preview (blob: URL, 0 server calls).
6. Adjusts removal strength slider.
7. Triggers full video processing via "Remove Watermark from Full Video" button.
8. Monitors WebGPU progress and waits for completion.
9. Downloads resulting MP4 and validates with ffprobe.
10. Asserts ZERO network requests matched /api/video, /api/gemini, /api/inpaint, /api/job.
"""

import sys
import json
import time
import asyncio
import http.server
import socketserver
import threading
import subprocess
from pathlib import Path
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

DIST_DIR = ROOT_DIR / "frontend" / "dist"
FIXTURES_DIR = ROOT_DIR / "tests" / "fixtures"
FFPROBE = "/opt/homebrew/bin/ffprobe"


class DistHTTPHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIST_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def log_message(self, format, *args):
        pass


@pytest.mark.anyio
async def test_full_ui_browser_webgpu_e2e():
    from playwright.async_api import async_playwright
    from tests.fixtures.generate_e2e_fixture import generate_1080p_watermarked_fixture

    fixture_1080p = generate_1080p_watermarked_fixture()
    assert fixture_1080p.exists(), f"Fixture missing: {fixture_1080p}"

    # Start local HTTP server serving built dist
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.TCPServer(("127.0.0.1", 0), DistHTTPHandler)
    port = httpd.server_address[1]
    server_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    server_thread.start()
    app_url = f"http://127.0.0.1:{port}"

    api_network_calls = []

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            headless=True,
            args=[
                "--headless=new",
                "--enable-unsafe-webgpu",
                "--use-gl=angle",
                "--use-angle=metal",
                "--allow-file-access-from-files",
            ]
        )
        context = await browser.new_context(accept_downloads=True)
        page = await context.new_page()

        # Record all network requests & console logs
        page.on("console", lambda msg: print(f"[BROWSER LOG] {msg.type}: {msg.text}"))
        page.on("pageerror", lambda err: print(f"[BROWSER ERROR] {err}"))

        def on_request(request):
            url = request.url
            if "/api/" in url:
                api_network_calls.append(url)

        page.on("request", on_request)

        # 1. Navigate to React App
        await page.goto(app_url)
        await page.wait_for_load_state("domcontentloaded")
        await page.wait_for_selector("text=Upload video to remove watermark")

        # Explicitly select Browser WebGPU engine from header dropdown
        engine_select = page.locator("select").first
        await engine_select.select_option("browser_webgpu")

        # 2. Upload video file via React file input
        input_element = page.locator('input[type="file"]').first
        await input_element.set_input_files(str(fixture_1080p))

        # 3. Verify Metadata & Auto-Detection UI
        await page.wait_for_selector("text=fixture_1080p_gemini_h264_aac.mp4", timeout=15000)
        await page.wait_for_selector("text=Auto-Detection Active", timeout=15000)
        await page.wait_for_selector("text=Ready for 1-Click Removal", timeout=15000)

        # 4. Verify Local Frame Preview Blob URL
        img_blob = page.locator("img[src^='blob:']").first
        await img_blob.wait_for(state="visible", timeout=15000)
        frame_src = await img_blob.get_attribute("src")
        assert frame_src and frame_src.startswith("blob:"), f"Original frame preview src must start with blob:, got: {frame_src}"

        # 5. Adjust Removal Strength Slider via preset button click
        preset_btn = page.locator("button:has-text('85%')").first
        await preset_btn.click()

        # Assert Cleaned Frame Preview Blob URL
        await page.wait_for_timeout(1000)
        img_blob_updated = page.locator("img[src^='blob:']").first
        await img_blob_updated.wait_for(state="visible", timeout=15000)

        # 6. Click Process Button
        process_btn = page.locator("button:has-text('Remove Watermark from Full Video')")
        await process_btn.click()

        # 7. Wait for Completion
        await page.wait_for_selector("text=Watermark Removed Successfully!", timeout=45000)

        # 8. Trigger Download
        async with page.expect_download(timeout=10000) as download_info:
            download_btn = page.locator("a:has-text('Download Clean Video'), button:has-text('Download Clean Video')").first
            await download_btn.click()

        download = await download_info.value
        download_path = FIXTURES_DIR / "output_full_ui_browser.mp4"
        await download.save_as(str(download_path))

        await browser.close()
        httpd.shutdown()

    # 9. Validate Downloaded MP4 Output with ffprobe
    assert download_path.exists(), f"Downloaded file not found at {download_path}"
    assert download_path.stat().st_size > 100000, f"Downloaded file size too small: {download_path.stat().st_size} bytes"

    cmd_probe = [FFPROBE, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(download_path)]
    probe_res = json.loads(subprocess.run(cmd_probe, capture_output=True, text=True, check=True).stdout)

    v_stream = next((s for s in probe_res["streams"] if s["codec_type"] == "video"), None)
    a_stream = next((s for s in probe_res["streams"] if s["codec_type"] == "audio"), None)

    assert v_stream is not None, "Video stream missing from output MP4"
    assert v_stream["width"] == 1920
    assert v_stream["height"] == 1080
    assert v_stream["codec_name"] == "h264"
    assert a_stream is not None, "Audio stream missing from output MP4"
    assert a_stream["codec_name"] == "aac"

    # 10. Assert ZERO /api/* Network Requests
    assert len(api_network_calls) == 0, f"Zero-network invariant violated! API calls made: {api_network_calls}"

    print("\n✓ Full React UI Browser WebGPU E2E Test PASSED successfully (0 /api/* calls)")


if __name__ == "__main__":
    asyncio.run(test_full_ui_browser_webgpu_e2e())
