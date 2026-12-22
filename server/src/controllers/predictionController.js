import {
  getMatchLeaderboard,
  submitPrediction,
} from '../services/predictionService.js';

function getBodyObject(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export async function createPrediction(req, res, next) {
  try {
    const { innings, over, bucket } = getBodyObject(req);
    const result = await submitPrediction({
      userId: req.user.id,
      matchId: req.params.id,
      input: { innings, over, bucket },
    });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getLeaderboard(req, res, next) {
  try {
    const result = await getMatchLeaderboard(req.params.id, {
      page: req.query.page,
      limit: req.query.limit,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
