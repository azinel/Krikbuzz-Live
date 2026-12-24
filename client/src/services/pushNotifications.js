import { api } from './api.js';

export function isPushSupported(win = typeof window !== 'undefined' ? window : null, nav = typeof navigator !== 'undefined' ? navigator : null) {
  return Boolean(
    win &&
      nav &&
      'serviceWorker' in nav &&
      'PushManager' in win &&
      'Notification' in win
  );
}

export function getNotificationPermission(win = typeof window !== 'undefined' ? window : null) {
  if (!win || !('Notification' in win)) {
    return 'unsupported';
  }
  return win.Notification.permission;
}

export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData =
    typeof atob === 'function'
      ? atob(base64)
      : Buffer.from(base64, 'base64').toString('binary');
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function serializePushSubscription(sub) {
  if (!sub) return null;
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  return {
    endpoint: json.endpoint,
    expirationTime: json.expirationTime ?? null,
    keys: {
      p256dh: json.keys?.p256dh || '',
      auth: json.keys?.auth || '',
    },
  };
}

export async function subscribeToWicketPush({ matchId, token }) {
  if (!isPushSupported()) {
    return {
      ok: false,
      state: 'unsupported',
      message: 'This browser does not support Web Push notifications.',
    };
  }

  let vapid;
  try {
    vapid = await api.getVapidPublicKey();
  } catch (err) {
    return {
      ok: false,
      state: 'error',
      message: err?.message || 'Could not reach notification service.',
    };
  }

  if (!vapid?.enabled || !vapid?.publicKey) {
    return {
      ok: false,
      state: 'unconfigured',
      message: 'Wicket push notifications are not configured on this server.',
    };
  }

  // Must only be called in response to an explicit user click.
  const permission = await window.Notification.requestPermission();
  if (permission === 'denied') {
    return {
      ok: false,
      state: 'denied',
      message:
        'Notification permission is blocked in your browser. Enable it in site settings to get wicket alerts.',
    };
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      state: 'disabled',
      message: 'Notification permission was dismissed.',
    };
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapid.publicKey),
      });
    }

    const serialized = serializePushSubscription(subscription);
    await api.subscribePush(matchId, serialized, token);

    return {
      ok: true,
      state: 'enabled',
      endpoint: serialized.endpoint,
      message: 'Wicket notifications enabled for this match.',
    };
  } catch (err) {
    return {
      ok: false,
      state: 'error',
      message: err?.message || 'Failed to enable wicket notifications.',
    };
  }
}

export async function unsubscribeFromWicketPush({ matchId, token, knownEndpoint = '' }) {
  let endpoint = knownEndpoint;
  if (isPushSupported()) {
    try {
      const registration = await navigator.serviceWorker.getRegistration('/sw.js');
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        endpoint = endpoint || subscription.endpoint;
      }
    } catch {
      // Proceed with server-side removal using knownEndpoint if available.
    }
  }

  if (!endpoint) {
    return {
      ok: true,
      state: 'disabled',
      message: 'Wicket notifications disabled.',
    };
  }

  try {
    const res = await api.unsubscribePush(matchId, endpoint, token);
    if (res?.remainingForEndpoint === 0 && isPushSupported()) {
      try {
        const registration = await navigator.serviceWorker.getRegistration('/sw.js');
        const subscription = await registration?.pushManager?.getSubscription();
        if (subscription && subscription.endpoint === endpoint) {
          await subscription.unsubscribe();
        }
      } catch {
        // Server-side record is already removed.
      }
    }
    return {
      ok: true,
      state: 'disabled',
      message: 'Wicket notifications disabled for this match.',
    };
  } catch (err) {
    // Treat already-removed subscription as disabled cleanly.
    if (err?.status === 404) {
      return {
        ok: true,
        state: 'disabled',
        message: 'Wicket notifications disabled for this match.',
      };
    }
    return {
      ok: false,
      state: 'error',
      message: err?.message || 'Failed to disable wicket notifications.',
    };
  }
}
