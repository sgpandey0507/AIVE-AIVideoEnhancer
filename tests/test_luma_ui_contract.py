from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = (ROOT / "frontend/src/App.tsx").read_text(encoding="utf-8")
INDEX = (ROOT / "frontend/index.html").read_text(encoding="utf-8")
LUMA_CSS = (ROOT / "frontend/src/styles/luma.css").read_text(encoding="utf-8")
THEME = (ROOT / "frontend/src/components/ThemeControl.tsx").read_text(encoding="utf-8")
AD_SLOT = (ROOT / "frontend/src/components/AdSlot.tsx").read_text(encoding="utf-8")
SETTINGS = (ROOT / "frontend/src/components/SettingsPanel.tsx").read_text(encoding="utf-8")
PREVIEW = (ROOT / "frontend/src/components/BrowserEnginePreview.tsx").read_text(encoding="utf-8")


def test_luma_brand_and_marketing_contract():
    public_branding = APP + INDEX
    assert "AIVE" in APP
    assert "AI Video Enhancer" in APP
    assert "Enhance AI-generated videos from" in public_branding
    assert "720p to 4K" in public_branding
    assert "HDR10" in public_branding
    assert "Clean & Enhance Video" in APP
    assert "AI-powered" not in APP
    assert "/logo_dark_mode.png" in APP
    assert "/logo_light_mode.png" in APP


def test_public_ui_no_longer_uses_removal_positioning():
    forbidden = [
        "Upload video to remove watermark",
        "Remove Watermark from Full Video",
        "Watermark Removed Successfully!",
        "Auto Gemini Watermark",
        "Ready for 1-Click Removal",
        "Analyzing Watermark",
        "watermark_removed_webgpu",
    ]
    public_surfaces = APP + INDEX + SETTINGS + PREVIEW
    for phrase in forbidden:
        assert phrase not in public_surfaces


def test_theme_and_ad_shell_are_present_without_network_fonts_or_ad_scripts():
    assert "aive-theme" in INDEX
    assert "fonts.googleapis.com" not in INDEX
    assert "fonts.gstatic.com" not in INDEX
    assert "ThemeControl" in APP
    theme_hook = (ROOT / "frontend/src/hooks/useTheme.ts").read_text(encoding="utf-8")
    assert "system" in theme_hook and "light" in theme_hook and "dark" in theme_hook
    assert '--canvas: #070B12' in LUMA_CSS
    assert ':root[data-theme="light"]' in LUMA_CSS
    assert "prefers-reduced-motion" in LUMA_CSS
    assert "AdSlot" in APP
    assert "Reserved advertising space" in AD_SLOT
    assert "googlesyndication" not in AD_SLOT.lower()


def test_stage_inspector_responsive_contract_is_present():
    assert "luma-studio-card" in APP
    assert "luma-inspector-column" in APP
    assert "luma-media-stage" in APP
    assert "luma-primary-action" in APP
    assert "luma-preflight" in APP
    assert "Export preflight summary" in APP
    assert "luma-inspector-advanced" in APP
    assert "luma-inspector-compact" in APP
    assert "grid-template-columns: 260px minmax(0, 1fr) 280px" in LUMA_CSS
    assert "height: 100dvh" in LUMA_CSS
    assert "overflow: hidden" in LUMA_CSS
    assert "@media (max-height: 760px)" in LUMA_CSS


def test_processing_copy_does_not_imply_ai_engine():
    assert "AI & Engine" not in SETTINGS
    assert "AI Calls:" not in SETTINGS
    assert "Processing & Engine" in SETTINGS


def test_header_logo_navigates_to_home():
    assert "handleGoHome" in APP
    assert 'aria-label="AIVE — Return to Home"' in APP

