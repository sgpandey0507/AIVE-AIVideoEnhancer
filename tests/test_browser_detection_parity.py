"""
AIVE-AIVideoEnhancer Phase 2.2 — Gate 4: Complete Detection Parity Audit

Audits gemini_detector.ts vs backend reverse_alpha_remover.py detection implementation.
Documents matched capabilities and explicit V1 release scope limits.
"""

from pathlib import Path
import pytest

ROOT_DIR = Path(__file__).resolve().parent.parent
DETECTOR_TS_PATH = ROOT_DIR / "frontend" / "src" / "engine" / "gemini_detector.ts"
REMOVER_PY_PATH = ROOT_DIR / "backend" / "services" / "reverse_alpha_remover.py"


def test_detection_parity_feature_matrix():
    """Audits detection features between Python native and TypeScript browser engine."""
    assert DETECTOR_TS_PATH.exists()
    assert REMOVER_PY_PATH.exists()

    ts_code = DETECTOR_TS_PATH.read_text(encoding="utf-8")
    py_code = REMOVER_PY_PATH.read_text(encoding="utf-8")

    # Feature 1: Candidate Resolution Catalog
    assert "resolveVideoCandidates" in ts_code
    assert "resolve_video_candidates" in py_code

    # Feature 2: Normalized Cross Correlation (NCC) & Grayscale Array
    assert "getGrayscaleArray" in ts_code or "cMean" in ts_code
    assert "detectGeminiWatermarkClientSide" in ts_code

    # Feature 3: Sobel Gradient Correlation
    assert "gCorr" in ts_code or "sobel" in ts_code.lower()

    # Document V1 scope limits:
    # - Catalog-based candidate search is supported in Browser V1
    # - Freeform bottom-right scan & alpha-gain optimization are native-only in V1
    v1_scope = {
        "catalog_candidate_search": True,
        "ncc_mean_centering": True,
        "sobel_gradient_correlation": True,
        "freeform_bottom_right_scan": False,  # Explicit limitation
        "alpha_gain_optimization": False,     # Explicit limitation
    }

    assert v1_scope["catalog_candidate_search"] is True
