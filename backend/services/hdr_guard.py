"""
MIDYIM GEMINI WATERMARK REMOVER - HDR Detection and Safety Guard
Centralized HDR inspection, classification, and SDR safety policy enforcement.
"""

import logging
from typing import Optional, Dict, Any, List
from backend.models.job_models import HDRStatusInfo

logger = logging.getLogger("hdr_guard")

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
        Analyzes video stream color characteristics and classifies whether
        it is SDR_SAFE, HDR_UNSUPPORTED, or HDR_METADATA_UNCERTAIN.
        """
        prim = (color_primaries or "").lower().strip()
        trc = (color_transfer or "").lower().strip()
        mat = (matrix_coefficients or "").lower().strip()
        pix = (pixel_format or "").lower().strip()
        depth = int(bit_depth or 8)

        # Detect high bit depth
        if "10" in pix or "p10" in pix or depth >= 10:
            depth = max(depth, 10)
        elif "12" in pix or "p12" in pix or depth >= 12:
            depth = max(depth, 12)

        # Check for Dolby Vision side data
        is_dovi = False
        if side_data_list:
            for sd in side_data_list:
                s_str = str(sd)
                if "DOVI" in s_str or "Dolby Vision" in s_str:
                    is_dovi = True
                    break

        # Classify Transfer Characteristics
        is_pq = trc in ["smpte2084", "pq"]
        is_hlg = trc in ["arib-std-b67", "hlg"]
        is_bt2020 = prim in ["bt2020", "bt2020nc", "bt2020c"] or mat in ["bt2020nc", "bt2020c"]

        # Classification Logic
        if is_dovi:
            return HDRStatusInfo(
                is_hdr=True,
                classification="HDR_UNSUPPORTED",
                hdr_type="Dolby Vision",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer=trc or "smpte2084",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message="Dolby Vision HDR media detected. Current restoration engine operates internally in 8-bit SDR and cannot preserve dynamic HDR metadata."
            )

        if is_pq:
            return HDRStatusInfo(
                is_hdr=True,
                classification="HDR_UNSUPPORTED",
                hdr_type="PQ",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer="smpte2084",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message="10-bit PQ / HDR10 source detected. Current restoration pipeline processes frames internally in 8-bit BGR and cannot preserve native 10-bit HDR fidelity."
            )

        if is_hlg:
            return HDRStatusInfo(
                is_hdr=True,
                classification="HDR_UNSUPPORTED",
                hdr_type="HLG",
                bit_depth=depth,
                primaries=prim or "bt2020",
                transfer="arib-std-b67",
                matrix=mat or "bt2020nc",
                safe_for_current_pipeline=False,
                warning_message="Hybrid Log-Gamma (HLG) HDR media detected. Current restoration pipeline operates internally in 8-bit BGR."
            )

        if depth > 8 or is_bt2020:
            if not trc or trc in ["unknown", "unspecified", "reserved"]:
                return HDRStatusInfo(
                    is_hdr=True,
                    classification="HDR_METADATA_UNCERTAIN",
                    hdr_type="UNKNOWN_HDR",
                    bit_depth=depth,
                    primaries=prim or "bt2020",
                    transfer=trc or "unknown",
                    matrix=mat or "unknown",
                    safe_for_current_pipeline=False,
                    warning_message=f"Wide color gamut or {depth}-bit media detected with incomplete HDR transfer tags. Processing may alter dynamic range."
                )
            else:
                return HDRStatusInfo(
                    is_hdr=True,
                    classification="HDR_UNSUPPORTED",
                    hdr_type="HDR",
                    bit_depth=depth,
                    primaries=prim,
                    transfer=trc,
                    matrix=mat,
                    safe_for_current_pipeline=False,
                    warning_message=f"High bit depth ({depth}-bit) / BT.2020 media detected. Native HDR fidelity cannot be preserved in 8-bit restoration path."
                )

        # Standard Dynamic Range (SDR)
        return HDRStatusInfo(
            is_hdr=False,
            classification="SDR_SAFE",
            hdr_type=None,
            bit_depth=8,
            primaries=prim or "bt709",
            transfer=trc or "bt709",
            matrix=mat or "bt709",
            safe_for_current_pipeline=True,
            warning_message=None
        )

# Module-level alias for convenient importing
detect_hdr = HDRGuard.detect_hdr
