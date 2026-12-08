"""
AIVE-AIVideoEnhancer Phase 2.2 — Gate 7: Encoder Output Promise Drain Test

Verifies that the browser worker's videoEncoder output callbacks (which invoke videoSource.add)
are completely drained and awaited via Promise.all(muxPendingWrites) prior to closing
videoSource and finalizing output.
"""

import json
import pytest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
WORKER_TS_PATH = ROOT_DIR / "frontend" / "src" / "engine" / "browser_worker.ts"


def test_worker_mux_pending_writes_drain_audit():
    """Audit browser_worker.ts to ensure muxPendingWrites array is collected and awaited."""
    assert WORKER_TS_PATH.exists()
    content = WORKER_TS_PATH.read_text(encoding="utf-8")

    assert "muxPendingWrites" in content, "muxPendingWrites array must be declared"
    assert "muxPendingWrites.push" in content, "videoSource.add promise must be pushed to muxPendingWrites"
    assert "Promise.all(muxPendingWrites)" in content, "muxPendingWrites must be drained with Promise.all before videoSource.close()"

    # Verify ordering: Promise.all(muxPendingWrites) must appear BEFORE videoSource.close()
    drain_idx = content.find("Promise.all(muxPendingWrites)")
    close_idx = content.find("videoSource.close()", drain_idx)
    assert drain_idx != -1 and close_idx != -1 and drain_idx < close_idx, \
        "Promise.all(muxPendingWrites) must occur BEFORE videoSource.close()"
