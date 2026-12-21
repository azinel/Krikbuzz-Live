import { loginUser, signupUser } from '../services/authService.js';

function getBodyObject(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

export async function signup(req, res, next) {
  try {
    const { name, email, password } = getBodyObject(req);
    const result = await signupUser({ name, email, password });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
}

export async function login(req, res, next) {
  try {
    const { email, password } = getBodyObject(req);
    const result = await loginUser({ email, password });
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
