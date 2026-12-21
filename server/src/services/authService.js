import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { AppError } from '../utils/AppError.js';

const SALT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 72; // bcryptjs input byte safety limit
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';

function getJwtConfig() {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        event: 'jwt_config_error',
        message: 'JWT_SECRET environment variable is not set',
      })
    );
    throw new AppError(500, 'Authentication configuration error');
  }

  const expiresIn = process.env.JWT_EXPIRES_IN?.trim() || '7d';
  return { secret, expiresIn };
}

export function formatUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function signToken(user) {
  const { secret, expiresIn } = getJwtConfig();
  return jwt.sign(
    {
      sub: user._id.toString(),
      role: user.role,
    },
    secret,
    {
      algorithm: 'HS256',
      expiresIn,
    }
  );
}

export function verifyAccessToken(token) {
  const { secret } = getJwtConfig();
  try {
    return jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (error) {
    if (error?.name === 'TokenExpiredError') {
      throw new AppError(401, 'Token has expired');
    }
    throw new AppError(401, 'Invalid authentication token');
  }
}

function validateSignupInput({ name, email, password }) {
  const details = [];

  const normalizedName = typeof name === 'string' ? name.trim() : '';
  if (!normalizedName) {
    details.push({ field: 'name', message: 'Name is required' });
  } else if (normalizedName.length < 2 || normalizedName.length > 100) {
    details.push({
      field: 'name',
      message: 'Name must be between 2 and 100 characters',
    });
  }

  const normalizedEmail =
    typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    details.push({ field: 'email', message: 'Email is required' });
  } else if (!EMAIL_REGEX.test(normalizedEmail)) {
    details.push({
      field: 'email',
      message: 'Please provide a valid email address',
    });
  }

  if (typeof password !== 'string' || password.length === 0) {
    details.push({ field: 'password', message: 'Password is required' });
  } else if (password.length < MIN_PASSWORD_LENGTH) {
    details.push({
      field: 'password',
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
    });
  } else if (password.length > MAX_PASSWORD_LENGTH) {
    details.push({
      field: 'password',
      message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
    });
  }

  if (details.length > 0) {
    throw new AppError(400, 'Validation failed', details);
  }

  return {
    name: normalizedName,
    email: normalizedEmail,
    password,
  };
}

function validateLoginInput({ email, password }) {
  const details = [];

  const normalizedEmail =
    typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    details.push({ field: 'email', message: 'Email is required' });
  } else if (!EMAIL_REGEX.test(normalizedEmail)) {
    details.push({
      field: 'email',
      message: 'Please provide a valid email address',
    });
  }

  if (typeof password !== 'string' || password.length === 0) {
    details.push({ field: 'password', message: 'Password is required' });
  }

  if (details.length > 0) {
    throw new AppError(400, 'Validation failed', details);
  }

  return {
    email: normalizedEmail,
    password,
  };
}

export async function signupUser(input) {
  const { name, email, password } = validateSignupInput(input);

  const existingUser = await User.findOne({ email }).select('_id').lean();
  if (existingUser) {
    throw new AppError(409, 'Email is already registered');
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  let user;
  try {
    // Public signup always enforces role 'fan'.
    user = await User.create({
      name,
      email,
      passwordHash,
      role: 'fan',
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new AppError(409, 'Email is already registered');
    }
    throw error;
  }

  const token = signToken(user);
  return {
    token,
    user: formatUser(user),
  };
}

export async function loginUser(input) {
  const { email, password } = validateLoginInput(input);

  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user) {
    throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
  }

  const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
  if (!isPasswordValid) {
    throw new AppError(401, INVALID_CREDENTIALS_MESSAGE);
  }

  const token = signToken(user);
  return {
    token,
    user: formatUser(user),
  };
}
