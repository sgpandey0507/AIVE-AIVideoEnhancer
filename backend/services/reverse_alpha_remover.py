import math
import logging
from pathlib import Path
from typing import Optional, Dict, Tuple, List, Any
import cv2
import numpy as np

logger = logging.getLogger("reverse_alpha_remover")

ALPHA_NOISE_FLOOR = 3.0 / 255.0  # 0.0117647 - matching GargantuaX / Allenk standard
ALPHA_THRESHOLD = 0.002
MAX_ALPHA = 0.99
LOGO_VALUE = 255.0
FREEFORM_MIN_CONFIDENCE = 0.22
FREEFORM_MIN_PATCH_VARIANCE = 1e-5

class ReverseAlphaRemover:
    _instance = None

    def __init__(self):
        self._templates: Dict[str, np.ndarray] = {}
        self._ort_session = None
        self._load_all_templates()

    def _load_all_templates(self):
        """Loads all base alpha templates (96, 48, 36, 96-20260520, star, Veo text) from assets."""
        assets_dir = Path(__file__).parent.parent / "assets"

        template_files = {
            "96": "bg_96.npy",
            "96-20260520": "bg_96_20260520.npy",
            "48": "bg_48.npy",
            "36": "bg_36.npy",
            "gemini_star_alpha_96": "gemini_star_alpha_96.npy",
            "gemini_logo_alpha": "gemini_logo_alpha.npy",
            "veo_text_23x10": "veo_text_23x10.npy",
            "veo_text_68x30": "veo_text_68x30.npy",
            "veo_text_99x43": "veo_text_99x43.npy",
        }

        for key, fname in template_files.items():
            fpath = assets_dir / fname
            if fpath.exists():
                try:
                    arr = np.load(str(fpath)).astype(np.float32)
                    self._templates[key] = arr
                except Exception as e:
                    logger.warning(f"Failed to load {fname}: {e}")

        # Ensure fallback for 96 if missing
        if "96-20260520" not in self._templates and "96" in self._templates:
            self._templates["96-20260520"] = self._templates["96"] * (0.3647 / 0.5098)

    def _get_fdncnn_session(self):
        """Loads and caches Allenk FDnCNN ONNX model session with CoreML / CPU acceleration."""
        if self._ort_session is not None:
            return self._ort_session
        try:
            import onnxruntime as ort
            model_path = Path(__file__).parent.parent / "assets" / "models" / "allenk-fdncnn" / "model_core_fp32_200.onnx"
            if model_path.exists():
                providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]
                self._ort_session = ort.InferenceSession(str(model_path), providers=providers)
                logger.info(f"Initialized Allenk FDnCNN ONNX model with providers: {self._ort_session.get_providers()}")
                return self._ort_session
        except Exception as e:
            logger.warning(f"Could not initialize FDnCNN ONNX model: {e}")
        return None

    def enhance_video_alpha_edges(self, alpha_map: np.ndarray, strength: float = 0.01) -> np.ndarray:
        """
        Boosts the alpha map at the boundary edges of the watermark to counteract
        the H.264 / H.265 DCT block compression blurring on sharp alpha transitions.
        """
        gx = cv2.Sobel(alpha_map, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(alpha_map, cv2.CV_32F, 0, 1, ksize=3)
        grad = np.sqrt(gx**2 + gy**2)
        edge = np.sqrt(grad / (grad.max() + 1e-6))
        return np.clip(alpha_map + edge * strength, 0.0, 0.99)

    def get_alpha_map(self, width: int, height: Optional[int] = None, profile: str = "auto") -> np.ndarray:
        """Returns the scaled alpha map for the requested size and profile."""
        width = int(width)
        if height is None:
            height = width
        else:
            height = int(height)

        if not self._templates:
            self._load_all_templates()

        if profile in self._templates:
            base = self._templates[profile]
        elif profile == "veo_text" or "veo_text" in profile:
            base = self._templates.get(profile, self._templates.get("veo_text_23x10"))
        elif width <= 36:
            base = self._templates.get("36", self._templates.get("48", self._templates.get("96-20260520")))
        elif width <= 56:
            base = self._templates.get("48", self._templates.get("96-20260520"))
        else:
            # Default to video profile (peak ~0.3647) rather than still-image profile
            base = self._templates.get("96-20260520", self._templates.get("96"))

        if base is None:
            base = np.ones((height, width), dtype=np.float32) * 0.3647

        if base.shape[0] == height and base.shape[1] == width:
            return base.copy()

        return cv2.resize(base, (width, height), interpolation=cv2.INTER_AREA)

    def resolve_video_candidates(self, width: int, height: int) -> List[Dict[str, Any]]:
        """
        Projects reference Gemini / Veo video watermark candidate positions and sizes
        for the given video resolution using the canonical catalog.
        Supports both landscape (16:9) and vertical/portrait (9:16) video resolutions.
        """
        cands = []
        is_portrait = height > width

        if is_portrait:
            scale = min(width / 1080.0, height / 1920.0)
            cands.extend([
                {'id': 'veo-portrait-72-v2', 'size': int(round(72 * scale)), 'mr': int(round(144 * scale)), 'mb': int(round(144 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-portrait-72-inset-v2', 'size': int(round(72 * scale)), 'mr': int(round(108 * scale)), 'mb': int(round(108 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-portrait-96-v2', 'size': int(round(96 * scale)), 'mr': int(round(96 * scale)), 'mb': int(round(96 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-portrait-96-inset-v2', 'size': int(round(96 * scale)), 'mr': int(round(144 * scale)), 'mb': int(round(144 * scale)), 'profile': '96-20260520'},
            ])
            if width <= 720 or height <= 1280:
                cands.extend([
                    {'id': 'veo-portrait-48-48', 'size': int(round(48 * scale)), 'mr': int(round(72 * scale)), 'mb': int(round(72 * scale)), 'profile': '48'},
                    {'id': 'veo-portrait-48-inset', 'size': int(round(48 * scale)), 'mr': int(round(96 * scale)), 'mb': int(round(96 * scale)), 'profile': '48'},
                    {'id': 'veo-portrait-compact-44', 'size': int(round(44 * scale)), 'mr': int(round(29 * scale)), 'mb': int(round(40 * scale)), 'profile': '48'},
                ])
            if width >= 1800 and height >= 3200:
                for sz in [144, 148, 152]:
                    for mr in [280, 284, 288]:
                        for mb in [280, 284, 288]:
                            cands.append({
                                'id': f'veo-4k-portrait-{sz}-{mr}',
                                'size': sz,
                                'mr': mr,
                                'mb': mb,
                                'profile': '96-20260520'
                            })
        else:
            scale = min(width / 1920.0, height / 1080.0)
            ref_candidates = [
                {'id': 'veo-1080p-standard-v2', 'size': int(round(72 * scale)), 'mr': int(round(108 * scale)), 'mb': int(round(108 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-1080p-inset-v2', 'size': int(round(72 * scale)), 'mr': int(round(144 * scale)), 'mb': int(round(144 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-1080p-large-v2', 'size': int(round(96 * scale)), 'mr': int(round(96 * scale)), 'mb': int(round(96 * scale)), 'profile': '96-20260520'},
                {'id': 'veo-1080p-large-inset-v2', 'size': int(round(96 * scale)), 'mr': int(round(144 * scale)), 'mb': int(round(144 * scale)), 'profile': '96-20260520'},
            ]

            if width == 1280 and height == 720:
                cands.extend([
                    {'id': 'veo-720p-large-96', 'size': 96, 'mr': 64, 'mb': 64, 'profile': '96-20260520'},
                    {'id': 'veo-720p-3-inset-48', 'size': 48, 'mr': 96, 'mb': 96, 'profile': '48'},
                    {'id': 'veo-720p-1-standard-48', 'size': 48, 'mr': 72, 'mb': 72, 'profile': '48'},
                    {'id': 'veo-720p-2-compact-48', 'size': 44, 'mr': 29, 'mb': 40, 'profile': '48'},
                ])
            else:
                cands.extend(ref_candidates)

        if width <= 1280 or height <= 720:
            cands.extend([
                {'id': 'veo-text-23x10', 'width': 23, 'height': 10, 'mr': 15, 'mb': 16, 'profile': 'veo_text_23x10', 'type': 'veo_text'},
                {'id': 'veo-text-68x30', 'width': 68, 'height': 30, 'mr': 44, 'mb': 48, 'profile': 'veo_text_68x30', 'type': 'veo_text'},
                {'id': 'veo-text-99x43', 'width': 99, 'height': 43, 'mr': 64, 'mb': 68, 'profile': 'veo_text_99x43', 'type': 'veo_text'},
            ])

        # Fill absolute pixel coordinates
        for c in cands:
            w = c.get('width', c.get('size', 48))
            h = c.get('height', c.get('size', 48))
            c['x'] = max(0, width - c['mr'] - w)
            c['y'] = max(0, height - c['mb'] - h)
            c['width'] = w
            c['height'] = h

        return cands

    def detect_watermark(
        self,
        image: np.ndarray,
        min_confidence: float = 0.12
    ) -> Optional[Dict[str, Any]]:
        """
        Auto-detects Gemini star or Veo watermark by scanning catalog geometry candidates
        and running high-speed normalized cross correlation (NCC) and gradient matching.
        """
        h, w = image.shape[:2]
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0

        candidates = self.resolve_video_candidates(w, h)
        best_cand = None
        best_score = -1.0

        for c in candidates:
            cw, ch = c['width'], c['height']
            base_x, base_y = c['x'], c['y']
            deltas = [(0, 0, 0), (-2, -2, 0), (2, 2, 0), (-2, 0, 0), (0, -2, 0), (2, 0, 0), (0, 2, 0)]
            for dx, dy, ds in deltas:
                cx = base_x + dx
                cy = base_y + dy
                sw = cw + ds
                sh = ch + ds
                if cx + sw > w or cy + sh > h or cx < 0 or cy < 0:
                    continue

                crop = gray[cy:cy+sh, cx:cx+sw]
                alpha_templ = self.get_alpha_map(sw, sh, profile=c['profile'])
                # Enhance edges for correlation matching
                alpha_templ = self.enhance_video_alpha_edges(alpha_templ, strength=0.045)

                active_mask = alpha_templ > 0.02
                if np.sum(active_mask) < 4:
                    continue

                c_vals = crop[active_mask]
                a_vals = alpha_templ[active_mask]

                c_dev = c_vals - np.mean(c_vals)
                a_dev = a_vals - np.mean(a_vals)
                num = np.sum(c_dev * a_dev)
                denom = np.sqrt(np.sum(c_dev**2) * np.sum(a_dev**2)) + 1e-7
                ncc = float(num / denom)

                # Gradient correlation check
                c_gx = cv2.Sobel(crop, cv2.CV_32F, 1, 0, ksize=3)
                c_gy = cv2.Sobel(crop, cv2.CV_32F, 0, 1, ksize=3)
                c_grad = cv2.magnitude(c_gx, c_gy)

                a_gx = cv2.Sobel(alpha_templ, cv2.CV_32F, 1, 0, ksize=3)
                a_gy = cv2.Sobel(alpha_templ, cv2.CV_32F, 0, 1, ksize=3)
                a_grad = cv2.magnitude(a_gx, a_gy)

                cg_dev = c_grad - np.mean(c_grad)
                ag_dev = a_grad - np.mean(a_grad)
                g_num = np.sum(cg_dev * ag_dev)
                g_denom = np.sqrt(np.sum(cg_dev**2) * np.sum(ag_dev**2)) + 1e-7
                g_corr = float(g_num / g_denom)

                score = max(ncc, ncc * 0.4 + g_corr * 0.6)

                if c['id'].startswith('veo-text-') and ncc < 0.25:
                    continue

                if score > best_score:
                    best_score = score
                    best_cand = {
                        "x": int(cx),
                        "y": int(cy),
                        "width": int(sw),
                        "height": int(sh),
                        "candidate_id": c['id'],
                        "profile": c['profile'],
                        "confidence": round(score, 4),
                        "margin_right": int(w - cx - sw),
                        "margin_bottom": int(h - cy - sh),
                        "alpha_gain": 1.0
                    }

        # Fallback: Freeform scan only if catalog candidates yield insufficient match (< 0.12)
        if best_score < 0.12:
            roi_w = min(w, 280)
            roi_h = min(h, 280)
            roi_x, roi_y = w - roi_w, h - roi_h
            roi_gray = gray[roi_y:h, roi_x:w]

            scan_configs = (
                [(36, "36"), (44, "48"), (48, "48")]
                if w <= 1280 or h <= 720
                else [(48, "48"), (96, "96"), (72, "96"), (44, "48")]
            )
            centered_roi = roi_gray - float(np.mean(roi_gray))
            for size, profile in scan_configs:
                if size > min(roi_w, roi_h) - 10:
                    continue
                templ = self.get_alpha_map(size, size, profile)
                templ = self.enhance_video_alpha_edges(templ, strength=0.045)
                active_mask = (templ > 0.02).astype(np.float32)
                active_count = float(np.sum(active_mask))
                if active_count < 4:
                    continue

                active_mean = float(np.sum(templ * active_mask) / active_count)
                centered_templ = (templ - active_mean) * active_mask
                templ_variance = float(np.sum(centered_templ * centered_templ))
                if templ_variance <= 1e-7:
                    continue

                image_sum = cv2.matchTemplate(centered_roi, active_mask, cv2.TM_CCORR)
                image_square_sum = cv2.matchTemplate(
                    centered_roi * centered_roi,
                    active_mask,
                    cv2.TM_CCORR,
                )
                cross_sum = cv2.matchTemplate(centered_roi, centered_templ, cv2.TM_CCORR)
                image_variance = np.maximum(
                    image_square_sum - image_sum * image_sum / active_count,
                    0.0,
                )
                valid_variance = image_variance >= active_count * FREEFORM_MIN_PATCH_VARIANCE
                scores = np.full(image_variance.shape, -1.0, dtype=np.float32)
                denominator = np.sqrt(image_variance * templ_variance)
                np.divide(
                    cross_sum,
                    denominator,
                    out=scores,
                    where=valid_variance & (denominator > 1e-7),
                )
                np.clip(scores, -1.0, 1.0, out=scores)

                score_height, score_width = scores.shape
                x_coords = roi_x + np.arange(score_width)[None, :]
                y_coords = roi_y + np.arange(score_height)[:, None]
                margin_right = w - x_coords - size
                margin_bottom = h - y_coords - size
                valid_position = (
                    (margin_right >= 30)
                    & (margin_right <= 250)
                    & (margin_bottom >= 30)
                    & (margin_bottom <= 250)
                )
                scores[~valid_position] = -1.0
                _, max_val, _, max_loc = cv2.minMaxLoc(scores)

                if max_val >= FREEFORM_MIN_CONFIDENCE and max_val > best_score:
                    ax = roi_x + max_loc[0]
                    ay = roi_y + max_loc[1]
                    mr = w - ax - size
                    mb = h - ay - size
                    best_score = float(max_val)
                    best_cand = {
                        "x": int(ax),
                        "y": int(ay),
                        "width": int(size),
                        "height": int(size),
                        "candidate_id": f"freeform-{size}-{profile}",
                        "profile": profile,
                        "confidence": round(float(max_val), 4),
                        "margin_right": int(mr),
                        "margin_bottom": int(mb),
                        "alpha_gain": 1.0
                    }

        if best_cand and best_cand["confidence"] >= min_confidence:
            best_cand["alpha_gain"] = 1.0
            return best_cand

        return None

    def apply_reverse_alpha(
        self,
        crop: np.ndarray,
        alpha_map: np.ndarray,
        alpha_gain: float = 1.0,
        logo_value: float = LOGO_VALUE,
        apply_polish: bool = False
    ) -> np.ndarray:
        """
        Exact Reverse Alpha Blending mathematical formula:
        signalAlpha = max(0, |alpha| - ALPHA_NOISE_FLOOR) * alpha_gain
        if signalAlpha >= ALPHA_THRESHOLD:
            original = (watermarked - alpha * logo_value) / (1 - alpha)
        """
        if alpha_map.shape[:2] != crop.shape[:2]:
            alpha_map = cv2.resize(alpha_map, (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_AREA)

        alpha_mag = np.abs(alpha_map)
        signal_alpha = np.maximum(0.0, alpha_mag - ALPHA_NOISE_FLOOR) * alpha_gain
        effective_alpha = np.minimum(alpha_mag * alpha_gain, MAX_ALPHA)

        denom = 1.0 - effective_alpha
        denom = np.maximum(denom, 0.01)

        result = crop.astype(np.float32).copy()
        mask = signal_alpha >= ALPHA_THRESHOLD

        for c in range(3):
            eff_c = effective_alpha[:, :, c] if effective_alpha.ndim == 3 else effective_alpha
            denom_c = denom[:, :, c] if denom.ndim == 3 else denom
            mask_c = mask[:, :, c] if mask.ndim == 3 else mask
            val = (crop[:, :, c].astype(np.float32) - eff_c * logo_value) / denom_c
            result[:, :, c] = np.where(mask_c, np.clip(np.round(val), 0, 255), crop[:, :, c])

        res_uint8 = result.astype(np.uint8)

        # Bilateral Footprint Polish fallback if FDnCNN is not used
        if apply_polish and np.any(mask):
            smoothed = cv2.bilateralFilter(res_uint8, d=5, sigmaColor=32, sigmaSpace=5)
            footprint_weight = np.clip(alpha_mag * alpha_gain * 1.5, 0.0, 0.65)[:, :, None]
            polished = np.clip(
                res_uint8.astype(np.float32) * (1.0 - footprint_weight) + smoothed.astype(np.float32) * footprint_weight,
                0, 255
            ).round().astype(np.uint8)
            return polished

        return res_uint8

    def apply_fdncnn_denoise(
        self,
        frame: np.ndarray,
        wx: int,
        wy: int,
        ws: int,
        alpha_raw: np.ndarray,
        sigma: float = 40.0
    ) -> np.ndarray:
        """
        Cleans codec ringing and compression artifacts around the reverse-alpha reconstructed ROI
        using the Allenk FDnCNN ONNX model (matching GargantuaX / geminiwatermarkremover.in).
        """
        sess = self._get_fdncnn_session()
        if sess is None:
            return frame

        h, w = frame.shape[:2]
        cx, cy = wx + ws // 2, wy + ws // 2
        x0 = max(0, min(w - 200, cx - 100))
        y0 = max(0, min(h - 200, cy - 100))

        if x0 + 200 > w or y0 + 200 > h or x0 < 0 or y0 < 0:
            return frame

        # Prepare gradient blend mask (5x5 ellipse dilated)
        gx = cv2.Sobel(alpha_raw, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(alpha_raw, cv2.CV_32F, 0, 1, ksize=3)
        grad = np.sqrt(gx**2 + gy**2)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        dilated = cv2.dilate(np.sqrt(np.clip((grad - grad.min()) / (grad.max() - grad.min() + 1e-6), 0, 1)), kernel)
        blurred = cv2.GaussianBlur(dilated, (5, 5), 2.0)
        weights_roi = np.clip(blurred * 1.8, 0, 1)
        weights_roi = cv2.GaussianBlur(weights_roi, (3, 3), 1.0)

        offset_x = wx - x0
        offset_y = wy - y0
        if offset_x < 0 or offset_y < 0 or offset_x + ws > 200 or offset_y + ws > 200:
            return frame

        weights_200 = np.zeros((200, 200), dtype=np.float32)
        weights_200[offset_y:offset_y+ws, offset_x:offset_x+ws] = weights_roi
        weights_200 = weights_200[:, :, None]

        crop = frame[y0:y0+200, x0:x0+200]
        crop_rgb = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0

        inp = np.zeros((1, 4, 200, 200), dtype=np.float32)
        inp[0, 0] = crop_rgb[:, :, 0]
        inp[0, 1] = crop_rgb[:, :, 1]
        inp[0, 2] = crop_rgb[:, :, 2]
        inp[0, 3] = sigma / 255.0

        out_ort = sess.run(["fdncnn_output"], {"fdncnn_input": inp})[0]
        denoised_rgb = np.zeros((200, 200, 3), dtype=np.float32)
        denoised_rgb[:, :, 0] = out_ort[0, 0]
        denoised_rgb[:, :, 1] = out_ort[0, 1]
        denoised_rgb[:, :, 2] = out_ort[0, 2]
        denoised_bgr = cv2.cvtColor(np.clip(denoised_rgb * 255.0, 0, 255).astype(np.uint8), cv2.COLOR_RGB2BGR)

        blended = np.clip(crop.astype(np.float32) * (1 - weights_200) + denoised_bgr.astype(np.float32) * weights_200, 0, 255).astype(np.uint8)
        frame[y0:y0+200, x0:x0+200] = blended
        return frame

    def remove_watermark_from_frame(
        self,
        frame: np.ndarray,
        position: Optional[Dict[str, Any]] = None,
        alpha_gain: float = 1.0
    ) -> Tuple[np.ndarray, Optional[Dict[str, Any]]]:
        """
        Detects and removes Gemini / Veo watermark from a single frame using Reverse Alpha Blending
        combined with Allenk FDnCNN codec ringing cleanup.
        Returns: (cleaned_frame, detection_info)
        """
        h, w = frame.shape[:2]

        if position is None:
            position = self.detect_watermark(frame)
            if position is None:
                return frame.copy(), None

        x = position["x"]
        y = position["y"]
        sw = position["width"]
        sh = position["height"]
        gain = position.get("alpha_gain", alpha_gain)
        profile = position.get("profile") or "auto"

        # Boundary checks
        x = max(0, min(w - 1, x))
        y = max(0, min(h - 1, y))
        sw = max(1, min(w - x, sw))
        sh = max(1, min(h - y, sh))

        alpha_map = self.get_alpha_map(sw, sh, profile=profile)
        # Apply Edge Boost for video compression
        alpha_enhanced = self.enhance_video_alpha_edges(alpha_map, strength=0.01)

        crop = frame[y:y+sh, x:x+sw]
        restored_crop = self.apply_reverse_alpha(crop, alpha_enhanced, alpha_gain=gain, apply_polish=False)

        output_frame = frame.copy()
        output_frame[y:y+sh, x:x+sw] = restored_crop

        # Clean codec ringing with FDnCNN ONNX denoiser (or fallback to footprint polish)
        if self._get_fdncnn_session() is not None:
            output_frame = self.apply_fdncnn_denoise(output_frame, x, y, sw, alpha_map)
        else:
            output_frame[y:y+sh, x:x+sw] = self.apply_reverse_alpha(crop, alpha_enhanced, alpha_gain=gain, apply_polish=True)

        return output_frame, position

reverse_alpha_remover = ReverseAlphaRemover()
