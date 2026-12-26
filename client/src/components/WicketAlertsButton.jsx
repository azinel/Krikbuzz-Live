import { memo, useEffect, useState } from 'react';
import { api } from '../services/api.js';
import {
  getNotificationPermission,
  isPushSupported,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
} from '../services/pushNotifications.js';

function WicketAlertsButton({
  matchId,
  token,
  isAuthenticated,
  isOnline = true,
  onOpenAuth,
}) {
  const [supported] = useState(() => isPushSupported());
  const [subscribed, setSubscribed] = useState(false);
  const [endpoint, setEndpoint] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeTone, setNoticeTone] = useState('muted');

  useEffect(() => {
    if (!supported) {
      setNotice('Wicket push notifications are not supported in this browser.');
      setNoticeTone('muted');
      return;
    }

    if (getNotificationPermission() === 'denied') {
      setSubscribed(false);
      setNotice(
        'Notifications are blocked in browser settings. Allow notifications to enable wicket alerts.'
      );
      setNoticeTone('warn');
    }

    if (!isAuthenticated || !token || !matchId || !isOnline) {
      if (!isAuthenticated) {
        setSubscribed(false);
        setEndpoint('');
      }
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const status = await api.getPushStatus(matchId, token);
        if (cancelled) return;
        setSubscribed(Boolean(status?.subscribed));
        setEndpoint(status?.subscriptions?.[0]?.endpoint || '');
        if (!status?.enabled && !status?.subscribed) {
          setNotice('Wicket push notifications are not configured on this server.');
          setNoticeTone('muted');
        } else if (getNotificationPermission() !== 'denied') {
          setNotice('');
        }
      } catch {
        // Keep silent on background status check failure.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [supported, isAuthenticated, token, matchId, isOnline]);

  const handleClick = async () => {
    if (!isOnline) {
      setNotice('Notification preferences cannot be updated while offline.');
      setNoticeTone('warn');
      return;
    }
    if (!isAuthenticated) {
      onOpenAuth?.('login');
      return;
    }
    if (!supported) {
      setNotice('Wicket push notifications are not supported in this browser.');
      setNoticeTone('warn');
      return;
    }

    setBusy(true);
    setNotice('');

    try {
      if (subscribed) {
        const result = await unsubscribeFromWicketPush({
          matchId,
          token,
          knownEndpoint: endpoint,
        });
        if (result.ok) {
          setSubscribed(false);
          setEndpoint('');
          setNotice(result.message);
          setNoticeTone('muted');
        } else {
          setNotice(result.message);
          setNoticeTone('error');
        }
      } else {
        const result = await subscribeToWicketPush({ matchId, token });
        if (result.ok) {
          setSubscribed(true);
          setEndpoint(result.endpoint || '');
          setNotice(result.message);
          setNoticeTone('live');
        } else {
          setNotice(result.message);
          setNoticeTone(result.state === 'denied' ? 'warn' : 'error');
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wicket-alerts-control">
      <button
        type="button"
        className={`btn btn-xs ${subscribed ? 'btn-ghost alerts-active' : 'btn-primary'}`}
        onClick={handleClick}
        disabled={busy || !isOnline || (!supported && isAuthenticated)}
        aria-pressed={subscribed}
      >
        {busy
          ? 'Updating…'
          : subscribed
            ? 'Disable Wicket Alerts'
            : 'Enable Wicket Notifications'}
      </button>
      {notice && (
        <span className={`alerts-notice tone-${noticeTone}`} role="status">
          {notice}
        </span>
      )}
    </div>
  );
}

export default memo(WicketAlertsButton);
