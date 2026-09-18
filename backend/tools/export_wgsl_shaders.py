#!/usr/bin/env python3
"""
Exports WGSL shader strings from frontend/src/engine/wgsl_shaders.ts
into frontend/src/engine/wgsl_shaders_export.json so Python tests can load
the EXACT production WGSL shader without maintaining duplicate code.
"""

import json
import hashlib
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
WGSL_TS_PATH = ROOT_DIR / "frontend" / "src" / "engine" / "wgsl_shaders.ts"
OUTPUT_JSON_PATH = ROOT_DIR / "frontend" / "src" / "engine" / "wgsl_shaders_export.json"

def extract_template_literal(content: str, const_name: str) -> str:
    start_marker = f"export const {const_name} = /* wgsl */ `"
    idx = content.find(start_marker)
    if idx == -1:
        raise ValueError(f"Could not find start marker for {const_name}")
    start_pos = idx + len(start_marker)
    end_pos = content.find("`;", start_pos)
    if end_pos == -1:
        raise ValueError(f"Could not find end marker for {const_name}")
    return content[start_pos:end_pos].strip()

def main():
    if not WGSL_TS_PATH.exists():
        raise FileNotFoundError(f"Missing {WGSL_TS_PATH}")

    content = WGSL_TS_PATH.read_text(encoding="utf-8")
    
    reverse_alpha = extract_template_literal(content, "REVERSE_ALPHA_WGSL_SHADER")
    lanczos3 = extract_template_literal(content, "LANCZOS3_SCALER_WGSL_SHADER")

    shaders = {
        "reverseAlpha": reverse_alpha,
        "lanczos3Scaler": lanczos3
    }

    OUTPUT_JSON_PATH.write_text(json.dumps(shaders, indent=2), encoding="utf-8")
    
    ra_sha = hashlib.sha256(reverse_alpha.encode("utf-8")).hexdigest()[:12]
    l3_sha = hashlib.sha256(lanczos3.encode("utf-8")).hexdigest()[:12]
    
    print(f"Successfully exported WGSL shaders to {OUTPUT_JSON_PATH}")
    print(f"reverseAlpha SHA256: {ra_sha}")
    print(f"lanczos3Scaler SHA256: {l3_sha}")

if __name__ == "__main__":
    main()
