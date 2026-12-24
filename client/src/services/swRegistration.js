export async function registerServiceWorker(
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  if (!nav || !('serviceWorker' in nav)) {
    return { registered: false, reason: 'unsupported' };
  }

  try {
    const registration = await nav.serviceWorker.register('/sw.js');
    return { registered: true, registration };
  } catch (error) {
    // Service worker failures must never break app startup or online experience.
    return {
      registered: false,
      reason: 'failed',
      message: error?.message || 'Service worker registration failed',
    };
  }
}
