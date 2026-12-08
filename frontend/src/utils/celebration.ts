import confetti from 'canvas-confetti';

/**
 * Fires a joyful celebratory confetti burst when a video or batch finishes.
 */
export function fireCompletionConfetti(type: 'single' | 'batch' = 'single') {
  if (typeof window === 'undefined') return;

  if (type === 'batch') {
    // Grand celebration for completing an entire batch queue
    const duration = 2.5 * 1000;
    const end = Date.now() + duration;

    const interval: any = setInterval(() => {
      if (Date.now() > end) {
        return clearInterval(interval);
      }

      confetti({
        startVelocity: 30,
        spread: 360,
        ticks: 60,
        origin: { x: Math.random(), y: Math.random() - 0.2 },
        colors: ['#38bdf8', '#34d399', '#818cf8', '#f59e0b', '#ec4899'],
        particleCount: 40,
        disableForReducedMotion: true,
      });
    }, 250);
  } else {
    // Refined celebratory dual-cannon pop for single video completion
    confetti({
      particleCount: 50,
      spread: 60,
      origin: { x: 0.2, y: 0.8 },
      colors: ['#38bdf8', '#34d399', '#60a5fa'],
      disableForReducedMotion: true,
    });
    confetti({
      particleCount: 50,
      spread: 60,
      origin: { x: 0.8, y: 0.8 },
      colors: ['#38bdf8', '#34d399', '#60a5fa'],
      disableForReducedMotion: true,
    });
  }
}

