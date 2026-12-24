import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getNotificationPermission,
  isPushSupported,
  serializePushSubscription,
  urlBase64ToUint8Array,
} from '../src/services/pushNotifications.js';

test('isPushSupported accurately checks required browser Web Push APIs', () => {
  assert.equal(isPushSupported(null, null), false);
  assert.equal(isPushSupported({ Notification: {}, PushManager: {} }, {}), false);
  assert.equal(isPushSupported({ Notification: {} }, { serviceWorker: {} }), false);
  assert.equal(
    isPushSupported({ Notification: {}, PushManager: {} }, { serviceWorker: {} }),
    true
  );
});

test('getNotificationPermission returns unsupported or browser permission state', () => {
  assert.equal(getNotificationPermission(null), 'unsupported');
  assert.equal(getNotificationPermission({}), 'unsupported');
  assert.equal(getNotificationPermission({ Notification: { permission: 'denied' } }), 'denied');
  assert.equal(getNotificationPermission({ Notification: { permission: 'granted' } }), 'granted');
  assert.equal(getNotificationPermission({ Notification: { permission: 'default' } }), 'default');
});

test('urlBase64ToUint8Array decodes URL-safe base64 VAPID keys cleanly', () => {
  const original = new Uint8Array([4, 255, 1, 2, 128, 63]);
  const b64url = Buffer.from(original).toString('base64url');
  const decoded = urlBase64ToUint8Array(b64url);
  assert.deepEqual(Array.from(decoded), Array.from(original));
});

test('serializePushSubscription extracts standard Web Push fields safely', () => {
  const sub = {
    toJSON: () => ({
      endpoint: 'https://push.example.com/abc',
      expirationTime: null,
      keys: { p256dh: 'key-p256', auth: 'key-auth' },
    }),
  };
  assert.deepEqual(serializePushSubscription(sub), {
    endpoint: 'https://push.example.com/abc',
    expirationTime: null,
    keys: { p256dh: 'key-p256', auth: 'key-auth' },
  });
  assert.equal(serializePushSubscription(null), null);
});
