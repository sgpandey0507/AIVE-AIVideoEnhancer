/**
 * MIDYIM - Browser Frame Sampler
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

    const cleanup = () => URL.revokeObjectURL(objectUrl);

    video.onloadedmetadata = () => {
      // Clamp to valid range
      const t = Math.min(Math.max(timeSec, 0), video.duration - 0.01);
      video.currentTime = t;
    };

    video.onseeked = () => {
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

    video.onerror = () => {
      cleanup();
      reject(new Error(`Could not load video for frame sampling: ${file.name}`));
    };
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
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.src = objectUrl;
  video.muted = true;
  video.playsInline = true;

  // Wait for metadata
  await new Promise<void>((res, rej) => {
    video.onloadedmetadata = () => res();
    video.onerror = () => rej(new Error('Cannot load video metadata'));
  });

  const duration = video.duration;
  URL.revokeObjectURL(objectUrl);

  const results: ImageData[] = [];
  for (const frac of fractions) {
    const t = Math.min(Math.max(frac * duration, 0), duration - 0.05);
    try {
      const imgData = await sampleFrameAtTimestamp(file, t);
      results.push(imgData);
    } catch {
      // Skip failed frames silently — detection will aggregate available data
    }
  }
  return results;
}

if (typeof window !== 'undefined') {
  (window as any).sampleFrameAtTimestamp = sampleFrameAtTimestamp;
  (window as any).sampleFramesAtFractions = sampleFramesAtFractions;
}


