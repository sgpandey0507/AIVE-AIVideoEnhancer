"""
Pytest configuration and global test environment fixtures.
"""

import pytest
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

