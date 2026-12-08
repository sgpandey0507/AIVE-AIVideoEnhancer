"""Regression test for localizing the encoded synthetic watermark fixture."""

import sys
import cv2
import pytest
from backend.services.reverse_alpha_remover import reverse_alpha_remover
from tests.fixtures.generate_e2e_fixture import (
    FIXTURE_CLEAN_PATH,
    TRUTH_DATA,
    generate_1080p_watermarked_fixture,
)


@pytest.mark.skipif(sys.platform != "darwin", reason="fixture behavior is frozen against the macOS codec stack")
def test_native_detector_localizes_fixture_watermark():
    """Checks that the detector localizes the known watermark after video encoding."""
    fixture_path = generate_1080p_watermarked_fixture()
    assert fixture_path.exists()

    cap = cv2.VideoCapture(str(fixture_path))
    cap.set(cv2.CAP_PROP_POS_MSEC, 3500)
    ret, frame = cap.read()
    cap.release()
    assert ret, "Failed to decode frame at 3.5s from fixture"

    det = reverse_alpha_remover.detect_watermark(frame)
    assert det is not None, "Native detector returned None"
    assert det["profile"] == TRUTH_DATA["profile"], det

    truth_x = TRUTH_DATA["x"]
    truth_y = TRUTH_DATA["y"]
    truth_width = TRUTH_DATA["width"]
    truth_height = TRUTH_DATA["height"]
    intersection_width = max(
        0,
        min(det["x"] + det["width"], truth_x + truth_width) - max(det["x"], truth_x),
    )
    intersection_height = max(
        0,
        min(det["y"] + det["height"], truth_y + truth_height) - max(det["y"], truth_y),
    )
    intersection = intersection_width * intersection_height
    union = det["width"] * det["height"] + truth_width * truth_height - intersection

    assert union > 0
    assert intersection / union >= 0.5, f"Detected region missed the fixture watermark: {det}"
    assert det["confidence"] >= 0.22, det
    assert det["alpha_gain"] == 1.0

    clean_cap = cv2.VideoCapture(str(FIXTURE_CLEAN_PATH))
    clean_cap.set(cv2.CAP_PROP_POS_MSEC, 3500)
    clean_ret, clean_frame = clean_cap.read()
    clean_cap.release()
    assert clean_ret, "Failed to decode frame at 3.5s from clean fixture"
    clean_det = reverse_alpha_remover.detect_watermark(clean_frame)
    assert clean_det is None, f"Detected a watermark in the clean fixture: {clean_det}"
