/**
 * Release browser policy.
 *
 * Release 1: Google Chrome only.
 * Release 2: Microsoft Edge planned.
 * Release 3: Safari planned.
 *
 * Keep this separate from raw feature probing: Chromium-family browsers may
 * expose WebGPU/WebCodecs today, but product support is intentionally narrower.
 */

export type BrowserFamily = 'chrome' | 'edge' | 'safari' | 'firefox' | 'opera' | 'brave' | 'other';

export interface BrowserReleasePolicy {
  family: BrowserFamily;
  displayName: string;
  release1_supported: boolean;
  plannedRelease?: 2 | 3;
  isMobile: boolean;
  reason?: string;
}

export const CHROME_DOWNLOAD_URL = 'https://www.google.com/chrome/';

interface NavigatorLike {
  userAgent?: string;
  vendor?: string;
  userAgentData?: {
    brands?: Array<{ brand: string; version?: string }>;
    mobile?: boolean;
  };
  brave?: unknown;
}

function includesBrand(brands: string[], token: string) {
  return brands.some((brand) => brand.toLowerCase().includes(token.toLowerCase()));
}

export function detectBrowserReleasePolicy(nav?: NavigatorLike): BrowserReleasePolicy {
  const source = nav || (typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorLike) : undefined);
  if (!source) {
    return {
      family: 'other',
      displayName: 'Unknown browser',
      release1_supported: false,
      isMobile: false,
      reason: 'Release 1 requires Google Chrome.',
    };
  }

  const ua = source.userAgent || '';
  const brands = source.userAgentData?.brands?.map((entry) => entry.brand) || [];
  const isMobile = Boolean(source.userAgentData?.mobile || /Android|iPhone|iPad|iPod|Mobile/i.test(ua));

  // Identify forks/other Chromium browsers before generic Chrome matching.
  if (/EdgA?\/|EdgiOS\//i.test(ua) || includesBrand(brands, 'Microsoft Edge')) {
    return {
      family: 'edge',
      displayName: 'Microsoft Edge',
      release1_supported: false,
      plannedRelease: 2,
      isMobile,
      reason: 'Microsoft Edge support is planned for Release 2. Release 1 is verified for Google Chrome only.',
    };
  }

  if (/OPR\/|Opera Mini|Opera Mobi/i.test(ua) || includesBrand(brands, 'Opera')) {
    return {
      family: 'opera',
      displayName: 'Opera',
      release1_supported: false,
      isMobile,
      reason: 'Release 1 is verified for Google Chrome only.',
    };
  }

  if (Boolean(source.brave) || includesBrand(brands, 'Brave')) {
    return {
      family: 'brave',
      displayName: 'Brave',
      release1_supported: false,
      isMobile,
      reason: 'Release 1 is verified for Google Chrome only.',
    };
  }

  if (/Firefox\/|FxiOS\//i.test(ua)) {
    return {
      family: 'firefox',
      displayName: 'Firefox',
      release1_supported: false,
      isMobile,
      reason: 'Release 1 is verified for Google Chrome only.',
    };
  }

  const isSafari = /Safari\//i.test(ua) && !/Chrome\/|Chromium\/|CriOS\//i.test(ua);
  if (isSafari) {
    return {
      family: 'safari',
      displayName: 'Safari',
      release1_supported: false,
      plannedRelease: 3,
      isMobile,
      reason: 'Safari support is planned for Release 3. Release 1 requires Google Chrome.',
    };
  }

  const brandedChrome = includesBrand(brands, 'Google Chrome');
  const uaChrome = /Chrome\/|CriOS\//i.test(ua) && !/Chromium\//i.test(ua);
  if (brandedChrome || uaChrome) {
    return {
      family: 'chrome',
      displayName: 'Google Chrome',
      release1_supported: true,
      isMobile,
    };
  }

  return {
    family: 'other',
    displayName: 'This browser',
    release1_supported: false,
    isMobile,
    reason: 'Release 1 is verified for Google Chrome only.',
  };
}

/**
 * Stable Chrome registers a direct-launch URL scheme on supported desktop
 * platforms. Safari may hand this external protocol to Chrome when installed.
 * This is an attempt only: normal webpages cannot query installed applications.
 */
export function chromeDirectLaunchUrl(pageUrl: string): string {
  return `google-chrome://${pageUrl}`;
}
