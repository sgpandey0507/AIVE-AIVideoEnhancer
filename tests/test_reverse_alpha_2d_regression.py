"""
AIVE-AIVideoEnhancer Phase 2.2 — Gate 9: Native Reference Change Audit & Regression Test

Audit Finding:
Commit 3c63d26 modified apply_reverse_alpha() in backend/services/reverse_alpha_remover.py
to slice effective_alpha, denom, and mask per-channel when effective_alpha.ndim == 3:
    eff_c = effective_alpha[:, :, c] if effective_alpha.ndim == 3 else effective_alpha
    denom_c = denom[:, :, c] if denom.ndim == 3 else denom
    mask_c = mask[:, :, c] if mask.ndim == 3 else mask

This test verifies that:
1. All canonical 2D profiles ('96', '48', '36', '96-20260520') produce 2D alpha maps from get_alpha_map().
2. The 3D slicing logic produces pixel-for-pixel IDENTICAL output for 2D inputs when compared against a 3D-broadcasted input.
3. Zero output regression for all existing canonical 2D profiles.
"""

import numpy as np
import pytest
from backend.services.reverse_alpha_remover import reverse_alpha_remover

CANONICAL_PROFILES = [
    ('96', 96),
    ('48', 48),
    ('36', 36),
    ('96-20260520', 96),
]


@pytest.mark.parametrize("profile_key, size", CANONICAL_PROFILES)
def test_canonical_profiles_2d_alpha_map(profile_key, size):
    """Verify all canonical profiles return 2D alpha maps from get_alpha_map()."""
    alpha_map = reverse_alpha_remover.get_alpha_map(size, size, profile=profile_key)
    assert alpha_map.ndim == 2, f"Profile {profile_key} alpha map must be 2D, got shape {alpha_map.shape}"
    assert alpha_map.shape == (size, size), f"Profile {profile_key} shape mismatch"


@pytest.mark.parametrize("profile_key, size", CANONICAL_PROFILES)
def test_reverse_alpha_2d_vs_3d_identical_output(profile_key, size):
    """Verify apply_reverse_alpha gives identical uint8 output for 2D vs stacked 3D alpha maps."""
    alpha_map_2d = reverse_alpha_remover.get_alpha_map(size, size, profile=profile_key)
    alpha_map_3d = np.stack([alpha_map_2d] * 3, axis=-1)

    rng = np.random.default_rng(seed=12345)
    crop_frame = rng.integers(30, 220, (size, size, 3), dtype=np.uint8)

    res_2d = reverse_alpha_remover.apply_reverse_alpha(crop_frame, alpha_map_2d, alpha_gain=1.0, apply_polish=False)
    res_3d = reverse_alpha_remover.apply_reverse_alpha(crop_frame, alpha_map_3d, alpha_gain=1.0, apply_polish=False)

    assert res_2d.dtype == np.uint8
    assert res_3d.dtype == np.uint8
    assert np.array_equal(res_2d, res_3d), f"Output mismatch between 2D and 3D alpha map for profile {profile_key}"
