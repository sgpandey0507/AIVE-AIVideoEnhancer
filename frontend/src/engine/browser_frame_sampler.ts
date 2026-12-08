/**
 * AIVE-AIVideoEnhancer - Browser Frame Sampler
 * Gate 3: Samples actual video frames at specified timestamps for client-side detection.
 * Uses HTMLVideoElement seek + OffscreenCanvas capture. Zero network requests.
 */

/**
 * Sample a video frame at a given timestamp using HTMLVideoElement seek.
 * Returns ImageData (RGBA, full frame).
 */
export async function sampleFrameAtTimestamp(
  file: File,
  timeSec: number,
): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.src = objectUrl;
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';

    const cleanup = () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {}
      URL.revokeObjectURL(objectUrl);
    };

    // Timeout guard — prevent hanging forever if canplay never fires
    const timeoutId = setTimeout(() => {
      cleanup();
      reject(new Error('Frame sampling timed out after 8s'));
    }, 8000);

    let seekStarted = false;
    const doSeek = () => {
      if (seekStarted) return;
      seekStarted = true;
      const dur = video.duration;
      if (!isFinite(dur) || dur <= 0) {
        clearTimeout(timeoutId);
        cleanup();
        reject(new Error('Invalid video duration'));
        return;
      }
      const t = Math.min(Math.max(timeSec, 0), dur - 0.01);
      video.currentTime = t;
    };

    video.onseeked = () => {
      clearTimeout(timeoutId);
      try {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w === 0 || h === 0) {
          cleanup();
          reject(new Error('Video has zero dimensions.'));
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanup();
          reject(new Error('Could not get 2D canvas context.'));
          return;
        }
        ctx.drawImage(video, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        cleanup();
        resolve(imageData);
      } catch (e) {
        cleanup();
        reject(e);
      }
    };

    // Use canplay (fired when browser can start playback) for seek — more reliable
    // than loadedmetadata in Safari, where seeking before canplay may silently fail.
    video.oncanplay = doSeek;

    // Fallback: some browsers fire loadedmetadata but not canplay for certain formats
    video.onloadedmetadata = () => {
      if (video.readyState >= 3) {
        // HAVE_FUTURE_DATA — safe to seek immediately
        doSeek();
      }
    };

    video.onerror = () => {
      clearTimeout(timeoutId);
      cleanup();
      reject(new Error(`Could not load video for frame sampling: ${file.name}`));
    };

    video.load();
  });
}

/**
 * Sample a video frame at a given timestamp and return a blob Object URL.
 */
export async function sampleFrameUrlAtTimestamp(
  file: File,
  timeSec: number,
): Promise<string> {
  const imageData = await sampleFrameAtTimestamp(file, timeSec);
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get 2d context for frame sampling');
  ctx.putImageData(imageData, 0, 0);
  return new Promise<string>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(URL.createObjectURL(blob));
      else reject(new Error('Failed to create blob from sampled frame'));
    }, 'image/jpeg', 0.92);
  });
}

/**
 * Sample multiple frames at fractional timestamps (e.g. [0.10, 0.35, 0.50, 0.80]).
 * fractions: array of values in [0, 1] representing position in video duration.
 * Returns an array of ImageData (may be shorter if duration is too short).
 */
export async function sampleFramesAtFractions(
  file: File,
  fractions: number[],
): Promise<ImageData[]> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.src = objectUrl;
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';

    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    const results: ImageData[] = [];
    let currentIndex = 0;
    let isCleanedUp = false;

    const cleanup = () => {
      if (isCleanedUp) return;
      isCleanedUp = true;
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {}
      URL.revokeObjectURL(objectUrl);
    };

    const timeoutId = setTimeout(() => {
      cleanup();
      resolve(results);
    }, 6000);

    const seekNext = () => {
      if (isCleanedUp) return;
      if (currentIndex >= fractions.length) {
        clearTimeout(timeoutId);
        cleanup();
        resolve(results);
        return;
      }
      const dur = video.duration;
      if (!isFinite(dur) || dur <= 0) {
        clearTimeout(timeoutId);
        cleanup();
        resolve(results);
        return;
      }
      const frac = fractions[currentIndex];
      const targetTime = Math.min(Math.max(frac * dur, 0), Math.max(0, dur - 0.05));
      video.currentTime = targetTime;
    };

    video.onseeked = () => {
      if (isCleanedUp) return;
      try {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w > 0 && h > 0) {
          if (!canvas) {
            canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            ctx = canvas.getContext('2d');
          }
          if (ctx) {
            ctx.drawImage(video, 0, 0, w, h);
            results.push(ctx.getImageData(0, 0, w, h));
          }
        }
      } catch (e) {
        console.warn('[sampleFramesAtFractions] Frame capture error:', e);
      }
      currentIndex++;
      seekNext();
    };

    video.oncanplay = () => {
      if (currentIndex === 0) {
        seekNext();
      }
    };

    video.onloadedmetadata = () => {
      if (video.readyState >= 2 && currentIndex === 0) {
        seekNext();
      }
    };

    video.onerror = () => {
      clearTimeout(timeoutId);
      cleanup();
      resolve(results);
    };

    video.load();
  });
}

export async function sampleThumbnail(file: File, timeSec = 0.5): Promise<string | null> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.src = objectUrl;
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';

    const cleanup = () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {}
      URL.revokeObjectURL(objectUrl);
    };

    const timeout = setTimeout(() => {
      cleanup();
      resolve(null);
    }, 4000);

    video.onloadedmetadata = () => {
      video.currentTime = Math.min(Math.max(timeSec, 0), Math.max(0, video.duration - 0.05));
    };

    video.onseeked = () => {
      clearTimeout(timeout);
      try {
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const scale = Math.min(120 / vw, 120 / vh, 1.0);
        const w = Math.max(32, Math.round(vw * scale));
        const h = Math.max(32, Math.round(vh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          cleanup();
          resolve(dataUrl);
          return;
        }
      } catch {}
      cleanup();
      resolve(null);
    };

    video.onerror = () => {
      clearTimeout(timeout);
      cleanup();
      resolve(null);
    };
  });
}

if (typeof window !== 'undefined') {
  (window as any).sampleFrameAtTimestamp = sampleFrameAtTimestamp;
  (window as any).sampleFramesAtFractions = sampleFramesAtFractions;
  (window as any).sampleThumbnail = sampleThumbnail;
}


