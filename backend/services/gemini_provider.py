import asyncio
import io
import logging
import time
from typing import Optional, Dict, Any
import cv2
import numpy as np
from PIL import Image

from backend.config import GEMINI_API_KEY, GEMINI_MODEL, MAX_PARALLEL_AI_REQUESTS

logger = logging.getLogger("gemini_provider")

class GeminiProvider:
    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key or GEMINI_API_KEY
        self.model = model or GEMINI_MODEL
        self._client = None
        self._semaphore = asyncio.Semaphore(MAX_PARALLEL_AI_REQUESTS)

    def _get_client(self):
        if self._client is None:
            if not self.api_key:
                raise ValueError("GEMINI_API_KEY is not configured in .env or settings.")
            from google import genai
            self._client = genai.Client(api_key=self.api_key)
        return self._client

    async def inpaint_crop_async(
        self,
        crop_frame: np.ndarray,   # BGR crop
        crop_mask: np.ndarray,    # uint8 mask (255 = hole)
        context: Optional[Dict[str, Any]] = None
    ) -> np.ndarray:
        """
        Calls Gemini to reconstruct ONLY the masked area inside the crop.
        Returns reconstructed BGR crop.
        """
        async with self._semaphore:
            # Run blocking SDK call in threadpool with exponential backoff
            return await asyncio.to_thread(self._inpaint_sync, crop_frame, crop_mask, context)

    def _inpaint_sync(
        self,
        crop_frame: np.ndarray,
        crop_mask: np.ndarray,
        context: Optional[Dict[str, Any]] = None
    ) -> np.ndarray:
        client = self._get_client()

        # Convert crop to RGB PIL Image
        rgb_crop = cv2.cvtColor(crop_frame, cv2.COLOR_BGR2RGB)
        crop_pil = Image.fromarray(rgb_crop)

        # Create visual mask representation (white mask on black background or highlighted)
        mask_pil = Image.fromarray(crop_mask)

        prompt = (
            "Reconstruct ONLY the masked region using the surrounding visual information. "
            "Preserve all pixels, geometry, lighting, texture, camera perspective and objects "
            "outside the masked region. Do not introduce text, logos, new objects or stylistic changes. "
            "The reconstructed region must look like the natural continuation of the surrounding scene."
        )

        max_retries = 3
        backoff = 2.0

        for attempt in range(max_retries):
            try:
                # Use generate_content with image input and edit instruction
                response = client.models.generate_content(
                    model=self.model,
                    contents=[crop_pil, mask_pil, prompt],
                )

                # Inspect response for returned image
                if response and response.parts:
                    for part in response.parts:
                        if hasattr(part, "inline_data") and part.inline_data:
                            img = part.as_image()
                            reconstructed_rgb = np.array(img)
                            # Resize back to exact original crop dimensions if needed
                            if reconstructed_rgb.shape[:2] != crop_frame.shape[:2]:
                                reconstructed_rgb = cv2.resize(
                                    reconstructed_rgb,
                                    (crop_frame.shape[1], crop_frame.shape[0]),
                                    interpolation=cv2.INTER_LANCZOS4
                                )
                            return cv2.cvtColor(reconstructed_rgb, cv2.COLOR_RGB2BGR)

                # If model returned text only or no inline image, fall back to classical inpaint
                logger.warning(f"Gemini did not return an image part on attempt {attempt + 1}. Falling back to OpenCV.")
                break

            except Exception as e:
                err_str = str(e)
                logger.warning(f"Gemini API request error (attempt {attempt + 1}/{max_retries}): {err_str}")
                if "429" in err_str or "RESOURCE_EXHAUSTED" in err_str or "quota" in err_str.lower():
                    time.sleep(backoff)
                    backoff *= 2.0
                elif attempt < max_retries - 1:
                    time.sleep(backoff)
                else:
                    logger.error(f"Gemini API failed after {max_retries} attempts: {e}")

        # Fallback to Telea inpainting if API fails
        return cv2.inpaint(crop_frame, crop_mask, 3, cv2.INPAINT_TELEA)

