"""
MIDYIM Phase 2 Final Freeze — Native Detector Regression Test

Locks the exact output of the frozen Native detector (backend/services/reverse_alpha_remover.py)
on controlled reference fixtures to prevent any unintended regression or unauthorized modification.
"""

from pathlib import Path
import cv2
import pytest
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from tests.fixtures.generate_e2e_fixture import generate_1080p_watermarked_fixture

ROOT_DIR = Path(__file__).resolve().parent.parent


def test_native_detector_frozen_baseline():
    """Validates that Native detector output on controlled 1080p fixture matches the frozen baseline."""
    fixture_path = generate_1080p_watermarked_fixture()
    assert fixture_path.exists()

    cap = cv2.VideoCapture(str(fixture_path))
    cap.set(cv2.CAP_PROP_POS_MSEC, 3500)
    ret, frame = cap.read()
    cap.release()
    assert ret, "Failed to decode frame at 3.5s from fixture"

    det = reverse_alpha_remover.detect_watermark(frame)
    assert det is not None, "Native detector returned None"

    # Locked frozen Native baseline attributes
    assert det["candidate_id"] == "freeform-36-48"
    assert det["profile"] == "48"
    assert det["x"] == 1782
    assert det["y"] == 948
    assert det["width"] == 36
    assert det["height"] == 36
    assert abs(det["confidence"] - 0.5495) <= 0.05
    assert det["margin_right"] == 102
    assert det["margin_bottom"] == 96
    assert 0.50 <= det["alpha_gain"] <= 1.35
    assert det["alpha_gain"] == 0.65
