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


from backend.services.color_pipeline import HDRClassification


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
        Analyses video stream color characteristics using ColorPipeline.
        """
        from backend.services.color_pipeline import ColorPipeline, HDRClassification

        color = ColorPipeline.classify_source(
            color_primaries=color_primaries,
            color_transfer=color_transfer,
            matrix_coefficients=matrix_coefficients,
            bit_depth=bit_depth,
            pixel_format=pixel_format,
            side_data_list=side_data_list,
        )

        is_supported = ColorPipeline.is_path_supported(color.classification)
        is_hdr = color.classification in (
            HDRClassification.HDR10_PQ,
            HDRClassification.HDR_HLG,
            HDRClassification.DOLBY_VISION_UNSUPPORTED,
            HDRClassification.HDR10_PLUS_UNSUPPORTED,
            HDRClassification.HDR_UNCERTAIN,
        )

        warning_msg = None
        if color.classification == HDRClassification.DOLBY_VISION_UNSUPPORTED:
            warning_msg = "Dolby Vision HDR detected. Dynamic metadata cannot be preserved. Processing is blocked."
        elif color.classification == HDRClassification.HDR10_PLUS_UNSUPPORTED:
            warning_msg = "HDR10+ detected. Dynamic metadata cannot be preserved. Processing is blocked."
        elif color.classification == HDRClassification.HDR_UNCERTAIN:
            warning_msg = "High-bit depth / wide-gamut media with ambiguous transfer tags detected. Processing is blocked."
        elif color.classification == HDRClassification.SDR_HIGH_BIT_DEPTH:
            warning_msg = f"Source is {color.bit_depth}-bit SDR (BT.709). Processed with 16-bit precision pipeline."
        elif is_hdr and not is_supported:
            warning_msg = f"{color.hdr_type or 'HDR'} source detected. Native HDR pipeline is disabled."

        return HDRStatusInfo(
            is_hdr=is_hdr,
            classification=color.classification,
            hdr_type=color.hdr_type,
            bit_depth=color.bit_depth,
            primaries=color.color_primaries,
            transfer=color.color_transfer,
            matrix=color.color_space,
            safe_for_current_pipeline=is_supported,
            warning_message=warning_msg,
        )

    @staticmethod
    def is_hard_blocked(hdr_status: Optional[HDRStatusInfo]) -> bool:
        """
        Returns True if the source must be unconditionally blocked.
        """
        if hdr_status is None:
            return False
        return not hdr_status.safe_for_current_pipeline

    @staticmethod
    def build_block_error(hdr_status: HDRStatusInfo) -> dict:
        """
        Builds the structured API error dict for a blocked HDR source.
        """
        return {
            "code": ERROR_CODE_HDR_BLOCKED,
            "classification": hdr_status.classification,
            "hdr_type": hdr_status.hdr_type,
            "bit_depth": hdr_status.bit_depth,
            "message": (
                "HDR SOURCE DETECTED\n\n"
                f"This source uses unsupported HDR format ({hdr_status.hdr_type or hdr_status.classification}).\n\n"
                "Dolby Vision, HDR10+, and ambiguous HDR sources are currently blocked "
                "to prevent dynamic metadata loss or color damage."
            ),
            "warning": hdr_status.warning_message,
            "hdr_info": hdr_status.model_dump(),
        }


from backend.services.color_pipeline import ColorPipeline

# Module-level alias for convenient importing (backward compat)
detect_hdr = HDRGuard.detect_hdr
