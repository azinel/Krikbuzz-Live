import {
  getPublicVapidKeyResponse,
  getUserPushStatus,
  registerPushSubscription,
  removePushSubscription,
} from '../services/pushService.js';

export function getVapidPublicKey(_req, res) {
  res.status(200).json(getPublicVapidKeyResponse());
}

export async function getPushStatus(req, res, next) {
  try {
    const result = await getUserPushStatus(req.user.id, req.params.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function subscribeToPush(req, res, next) {
  try {
    const result = await registerPushSubscription({
      userId: req.user.id,
      matchId: req.params.id,
      body: req.body,
      userAgent: req.headers['user-agent'] || '',
    });
    res
      .status(result.created ? 201 : 200)
      .json({ subscription: result.subscription });
  } catch (error) {
    next(error);
  }
}

export async function unsubscribeFromPush(req, res, next) {
  try {
    const endpoint = req.body?.endpoint ?? req.query?.endpoint;
    const result = await removePushSubscription({
      userId: req.user.id,
      matchId: req.params.id,
      endpoint,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
