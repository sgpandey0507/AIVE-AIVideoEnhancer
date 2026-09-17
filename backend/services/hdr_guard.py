"""
MIDYIM GEMINI WATERMARK REMOVER - HDR Detection and Safety Guard
Centralized HDR inspection, classification, and hard-block policy.

ARCHITECTURE CONTRACT:
- PQ (SMPTE ST 2084) / HDR10: BLOCKED — no tone mapping implemented
- HLG (ARIB STD-B67): BLOCKED — no tone mapping implemented
- Dolby Vision: BLOCKED — dynamic HDR metadata cannot be preserved
- HDR_UNCERTAIN (BT.2020 with unknown transfer): BLOCKED
- SDR_HIGH_BIT_DEPTH (10-bit BT.709): ALLOWED with precision-loss disclosure
- SDR_8BIT (standard 8-bit BT.709): ALLOWED

Native HDR → SDR tone mapping is NOT implemented.
No colour-managed conversion (PQ decode, BT.2020 → BT.709 gamut mapping,
BT.709 transfer encode) is performed anywhere in the current pipeline.
The future interface is reserved as ColorPipeline.convert_hdr_to_sdr()
but is currently unsupported.

DO NOT add an acknowledgement bypass for true HDR classifications.
"""

import logging
from typing import Optional, List
from backend.models.job_models import HDRStatusInfo

logger = logging.getLogger("hdr_guard")


# ---------------------------------------------------------------------------
# Classification constants (stable string identifiers)
# ---------------------------------------------------------------------------
class HDRClassification:
    SDR_8BIT            = "SDR_8BIT"              # 8-bit BT.709 — fully safe
    SDR_HIGH_BIT_DEPTH  = "SDR_HIGH_BIT_DEPTH"   # 10-bit BT.709 — safe, precision warning
    HDR_PQ              = "HDR_PQ"                # SMPTE ST 2084 — BLOCKED
    HDR_HLG             = "HDR_HLG"               # ARIB STD-B67  — BLOCKED
    DOLBY_VISION        = "DOLBY_VISION"           # Dolby Vision  — BLOCKED
    HDR_UNCERTAIN       = "HDR_UNCERTAIN"          # Ambiguous HDR — BLOCKED


# Backwards-compatible aliases used by existing tests
_LEGACY_MAP = {
    "SDR_SAFE": HDRClassification.SDR_8BIT,
    "HDR_UNSUPPORTED": HDRClassification.HDR_PQ,
    "HDR_METADATA_UNCERTAIN": HDRClassification.HDR_UNCERTAIN,
}

# Codes emitted to API consumers
ERROR_CODE_HDR_BLOCKED      = "HDR_PROCESSING_UNSUPPORTED"
ERROR_CODE_HDR_ACKNOWLEDGED = "HDR_REQUIRES_ACKNOWLEDGEMENT"  # kept for error handling compat


def _is_truly_blocked(classification: str) -> bool:
    """Return True for HDR classifications that must be hard-blocked."""
    return classification in {
        HDRClassification.HDR_PQ,
        HDRClassification.HDR_HLG,
        HDRClassification.DOLBY_VISION,
        HDRClassification.HDR_UNCERTAIN,
    }


class HDRGuard:
    @staticmethod
    def detect_hdr(
        color_primaries: Optional[str] = None,
        color_transfer: Optional[str] = None,
        matrix_coefficients: Optional[str] = None,
        bit_depth: int = 8,
        pixel_format: Optional[str] = None,
        side_data_list: Optional[list] = None
    ) -> HDRStatusInfo:
        """
        Analyses video stream colour characteristics and classifies the source.

        Returns HDRStatusInfo with one of:
          SDR_8BIT            — standard processing path
          SDR_HIGH_BIT_DEPTH  — 8-bit precision loss disclosed; processing allowed
          HDR_PQ              — BLOCKED (no tone mapping)
          HDR_HLG             — BLOCKED (no tone mapping)
          DOLBY_VISION        — BLOCKED (dynamic HDR metadata)
          HDR_UNCERTAIN       — BLOCKED (ambiguous high-bit-depth HDR)

        IMPORTANT: 10-bit BT.709 SDR is classified as SDR_HIGH_BIT_DEPTH,
        NOT as HDR. True HDR requires PQ/HLG transfer or Dolby Vision metadata.
        """
        prim = (color_primaries or "").lower().strip()
        trc  = (color_transfer or "").lower().strip()
        mat  = (matrix_coefficients or "").lower().strip()
        pix  = (pixel_format or "").lower().strip()
        depth = int(bit_depth or 8)

        # Normalise bit depth from pixel format string
        if "p10" in pix or "10le" in pix or "10be" in pix or depth >= 10:
            depth = max(depth, 10)
        if "p12" in pix or "12le" in pix or "12be" in pix or depth >= 12:
            depth = max(depth, 12)

        # ── Dolby Vision (check side data first — highest priority) ──────────
        is_dovi = False
        if side_data_list:
            for sd in side_data_list:
                s_str = str(sd)
                if "DOVI" in s_str or "Dolby Vision" in s_str or "dovi" in s_str.lower():
                    is_dovi = True
                    break

        if is_dovi:
            return HDRStatusInfo(
                is_hdr=True,
                classification=HDRClassification.DOLBY_VISION,
                hdr_type="Dolby Vision",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer=trc or "smpte2084",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message=(
                    "Dolby Vision HDR detected. Native HDR processing is not implemented. "
                    "No dynamic HDR metadata can be preserved. "
                    "This source cannot be processed by the current pipeline."
                )
            )

        # ── Classify transfer characteristics ────────────────────────────────
        is_pq  = trc in ("smpte2084", "pq", "smpte st 2084")
        is_hlg = trc in ("arib-std-b67", "hlg", "arib_std_b67")
        is_bt2020_primaries = prim in ("bt2020", "bt2020nc", "bt2020c")
        is_bt2020_matrix    = mat  in ("bt2020nc", "bt2020c")
        is_bt709_transfer   = trc  in ("bt709", "bt470bg", "smpte170m", "smpte240m", "gamma22", "gamma28", "iec61966-2-1", "")

        # ── PQ / HDR10 ───────────────────────────────────────────────────────
        if is_pq:
            return HDRStatusInfo(
                is_hdr=True,
                classification=HDRClassification.HDR_PQ,
                hdr_type="PQ",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer="smpte2084",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message=(
                    f"PQ / HDR10 source detected ({depth}-bit SMPTE ST 2084). "
                    "The current watermark-restoration engine operates internally in 8-bit BGR "
                    "and cannot perform PQ decoding, BT.2020 gamut conversion, "
                    "or HDR tone mapping. This source cannot be processed."
                )
            )

        # ── HLG ──────────────────────────────────────────────────────────────
        if is_hlg:
            return HDRStatusInfo(
                is_hdr=True,
                classification=HDRClassification.HDR_HLG,
                hdr_type="HLG",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer="arib-std-b67",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message=(
                    f"HLG (Hybrid Log-Gamma) source detected ({depth}-bit ARIB STD-B67). "
                    "The current pipeline cannot perform HLG decoding or scene-referred "
                    "tone mapping. This source cannot be processed."
                )
            )

        # ── High bit depth with BT.2020 gamut (ambiguous HDR) ────────────────
        if (depth > 8 or is_bt2020_primaries or is_bt2020_matrix) and not is_bt709_transfer:
            if not trc or trc in ("unknown", "unspecified", "reserved", "none"):
                # No transfer tag — could be HDR mastered without proper tags
                return HDRStatusInfo(
                    is_hdr=True,
                    classification=HDRClassification.HDR_UNCERTAIN,
                    hdr_type="UNKNOWN_HDR",
                    bit_depth=depth,
                    primaries=prim or "bt2020",
                    transfer=trc or "unknown",
                    matrix=mat or "unknown",
                    safe_for_current_pipeline=False,
                    warning_message=(
                        f"Wide-gamut or {depth}-bit media detected with missing/incomplete "
                        "HDR transfer tags. Cannot determine safe processing path. "
                        "This source is blocked to prevent colour damage."
                    )
                )
            else:
                # Has a non-BT.709 transfer — treat as generic HDR
                return HDRStatusInfo(
                    is_hdr=True,
                    classification=HDRClassification.HDR_UNCERTAIN,
                    hdr_type="HDR",
                    bit_depth=depth,
                    primaries=prim,
                    transfer=trc,
                    matrix=mat,
                    safe_for_current_pipeline=False,
                    warning_message=(
                        f"High bit depth ({depth}-bit) / BT.2020 media with transfer '{trc}' detected. "
                        "Native HDR fidelity cannot be preserved in the 8-bit restoration path. "
                        "This source cannot be processed."
                    )
                )

        # ── High-bit-depth SDR (10/12-bit BT.709) ────────────────────────────
        # Key distinction: BT.709 transfer + BT.709 primaries at >8-bit = SDR_HIGH_BIT_DEPTH
        # This is NOT HDR. Processing is allowed with a precision-loss disclosure.
        if depth > 8:
            return HDRStatusInfo(
                is_hdr=False,
                classification=HDRClassification.SDR_HIGH_BIT_DEPTH,
                hdr_type=None,
                bit_depth=depth,
                primaries=prim or "bt709",
                transfer=trc or "bt709",
                matrix=mat or "bt709",
                safe_for_current_pipeline=True,
                warning_message=(
                    f"Source is {depth}-bit SDR (BT.709). The 8-bit restoration engine will "
                    f"reduce precision from {depth}-bit to 8-bit. Banding may be introduced "
                    "in smooth gradients. For maximum fidelity, use a 8-bit SDR source."
                )
            )

        # ── Standard 8-bit SDR ────────────────────────────────────────────────
        return HDRStatusInfo(
            is_hdr=False,
            classification=HDRClassification.SDR_8BIT,
            hdr_type=None,
            bit_depth=8,
            primaries=prim or "bt709",
            transfer=trc or "bt709",
            matrix=mat or "bt709",
            safe_for_current_pipeline=True,
            warning_message=None
        )

    @staticmethod
    def is_hard_blocked(hdr_status: Optional[HDRStatusInfo]) -> bool:
        """
        Returns True if the source must be unconditionally blocked.
        SDR_HIGH_BIT_DEPTH is NOT blocked — it only carries a warning.
        There is no bypass mechanism for true HDR sources.
        """
        if hdr_status is None:
            return False
        return not hdr_status.safe_for_current_pipeline

    @staticmethod
    def build_block_error(hdr_status: HDRStatusInfo) -> dict:
        """
        Builds the structured API error dict for a blocked HDR source.
        Code is always HDR_PROCESSING_UNSUPPORTED — no acknowledgement path.
        """
        return {
            "code": ERROR_CODE_HDR_BLOCKED,
            "classification": hdr_status.classification,
            "hdr_type": hdr_status.hdr_type,
            "bit_depth": hdr_status.bit_depth,
            "message": (
                "HDR SOURCE DETECTED\n\n"
                f"This source uses HDR / high-bit-depth color ({hdr_status.hdr_type or hdr_status.classification}).\n\n"
                "The current watermark-restoration engine operates internally in 8-bit BGR "
                "and cannot safely preserve or convert native HDR footage.\n\n"
                "For maximum image fidelity, this file cannot currently be processed.\n"
                "Native HDR support is planned for a future color-managed pipeline."
            ),
            "warning": hdr_status.warning_message,
            "hdr_info": hdr_status.model_dump(),
        }


# Future HDR pipeline interface — NOT YET IMPLEMENTED
class ColorPipeline:
    """
    Reserved interface for future deterministic HDR → SDR colour conversion.
    Currently unsupported. Do NOT add approximation implementations.
    """

    @staticmethod
    def convert_hdr_to_sdr(
        input_path: str,
        output_path: str,
        hdr_classification: str,
    ) -> None:
        """
        Future: Perform colour-managed HDR → SDR conversion including:
          - PQ / HLG transfer decode
          - BT.2020 → BT.709 gamut conversion
          - Scene-referred tone mapping
          - BT.709 transfer encode
        Current state: NOT IMPLEMENTED.
        """
        raise NotImplementedError(
            "HDR → SDR colour-managed conversion is not yet implemented. "
            f"Source classification: {hdr_classification}. "
            "This placeholder is intentional — see ColorPipeline.convert_hdr_to_sdr()."
        )

    @staticmethod
    def process_hdr_native(
        input_path: str,
        output_path: str,
        hdr_classification: str,
    ) -> None:
        """
        Future: Process HDR footage natively without converting to SDR.
        Current state: NOT IMPLEMENTED.
        """
        raise NotImplementedError(
            "Native HDR processing is not yet implemented. "
            f"Source classification: {hdr_classification}."
        )


# Module-level alias for convenient importing (backward compat)
detect_hdr = HDRGuard.detect_hdr
