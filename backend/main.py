import logging
import os
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.config import BASE_DIR, HOST, PORT
from backend.api.routes import router
from backend.api.auth import auth_router
from backend.api.billing import billing_router

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("main")

app = FastAPI(
    title="AIVE-AIVideoEnhancer",
    version="2.0.0",
    description="AIVE (AI Video Enhancer) — Professional local video restoration, tracking, and watermark removal with Apple Silicon and WebGPU acceleration. aivideoenhancer.in"
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_cross_origin_isolation_headers(request, call_next):
    """Enable SharedArrayBuffer for the local multithread Main10 WASM fallback."""
    response = await call_next(request)
    response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    response.headers["Cross-Origin-Embedder-Policy"] = "credentialless"
    response.headers["Cross-Origin-Resource-Policy"] = "same-origin"

    path = request.url.path
    if path == "/" or path.endswith(".html"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

# Include API routers
app.include_router(router)
app.include_router(auth_router)
app.include_router(billing_router)

# Mount outputs and static frontend if built
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
else:
    logger.info("Frontend dist directory not yet found. Serving API endpoints only.")

if __name__ == "__main__":
    import uvicorn
    logger.info(f"Starting Local Video Inpainter on http://localhost:{PORT}")
    uvicorn.run("backend.main:app", host=HOST, port=PORT, reload=True)

