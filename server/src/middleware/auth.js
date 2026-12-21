import mongoose from 'mongoose';
import User from '../models/User.js';
import { formatUser, verifyAccessToken } from '../services/authService.js';
import { AppError } from '../utils/AppError.js';

export async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (typeof authHeader !== 'string') {
      throw new AppError(401, 'Authorization header is required');
    }

    const parts = authHeader.trim().split(' ');
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
      throw new AppError(
        401,
        'Authorization header must use Bearer token format'
      );
    }

    const payload = verifyAccessToken(parts[1]);
    if (
      typeof payload?.sub !== 'string' ||
      !mongoose.Types.ObjectId.isValid(payload.sub)
    ) {
      throw new AppError(401, 'Invalid authentication token');
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      throw new AppError(401, 'Invalid authentication token');
    }

    req.user = formatUser(user);
    next();
  } catch (error) {
    next(error);
  }
}

export function authorizeRoles(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required'));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'Forbidden: insufficient permissions'));
    }

    return next();
  };
}

export const requireAdmin = authorizeRoles('admin');
