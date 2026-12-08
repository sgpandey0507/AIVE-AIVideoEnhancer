"""
Pytest configuration and global test environment fixtures.
"""

import json
import pytest
from pathlib import Path
import backend.config as config


@pytest.fixture(autouse=True)
def isolate_test_output_dir(tmp_path):
    """
    Redirects backend.config.OUTPUT_DIR to a temporary directory for test runs.
    Prevents synthetic video test artifacts from populating the user's main /output directory.
    """
    original_output_dir = config.OUTPUT_DIR
    test_output_dir = tmp_path / "test_output"
    test_output_dir.mkdir(parents=True, exist_ok=True)
    config.OUTPUT_DIR = test_output_dir
    yield
    config.OUTPUT_DIR = original_output_dir


@pytest.fixture(scope='session')
def wgsl_production_shaders():
    """Loads the generated wgsl_shaders_export.json. Must be up-to-date with wgsl_shaders.ts."""
    export_path = Path(__file__).resolve().parent.parent / 'frontend' / 'src' / 'engine' / 'wgsl_shaders_export.json'
    assert export_path.exists(), f'wgsl_shaders_export.json not found at {export_path}. Run backend/tools/export_wgsl_shaders.py first.'
    return json.loads(export_path.read_text())
