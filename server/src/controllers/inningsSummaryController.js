import { listInningsSummaries } from '../services/inningsSummaryService.js';

export async function getInningsSummaries(req, res, next) {
  try {
    const result = await listInningsSummaries(req.params.id, {
      limit: req.query.limit,
      cycleStartSeq: req.query.cycleStartSeq,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
