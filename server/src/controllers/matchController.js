import {
  getMatchBallsSince,
  getMatchById,
  listMatches,
} from '../services/matchService.js';
import { startSimulator } from '../services/simulatorService.js';

export async function getMatches(req, res, next) {
  try {
    const result = await listMatches({
      page: req.query.page,
      limit: req.query.limit,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getMatch(req, res, next) {
  try {
    const result = await getMatchById(req.params.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function getMatchBalls(req, res, next) {
  try {
    const result = await getMatchBallsSince(req.params.id, req.query.since, {
      before: req.query.before,
      limit: req.query.limit,
      cycleOnly: req.query.cycleOnly,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}

export async function startMatchSimulation(req, res, next) {
  try {
    const result = await startSimulator(req.params.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
