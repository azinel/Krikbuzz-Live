import { askAboutMatch } from '../services/askMatchService.js';

function getBodyObject(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export async function askMatch(req, res, next) {
  try {
    const { question } = getBodyObject(req);
    const result = await askAboutMatch({
      matchId: req.params.id,
      question,
    });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
