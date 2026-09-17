import logging
import os
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.config import HOST, PORT, TEMP_DIR, OUTPUT_DIR, BASE_DIR
from backend.api.routes import router

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
)
logger = logging.getLogger("main")

app = FastAPI(
    title="Midyim Gemini Watermark Remover",
    version="1.0.0",
    description="Professional local video inpainting, tracking, and watermark removal with Google Gemini and Apple Silicon acceleration."
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include API router
app.include_router(router)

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

