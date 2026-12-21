import { AppError } from '../utils/AppError.js';

export function notFoundHandler(_req, _res, next) {
  next(new AppError(404, 'Route not found'));
}

export function errorHandler(err, req, res, _next) {
  let statusCode = err?.statusCode || 500;
  let message = err?.message || 'Internal server error';
  let details = err?.details;

  if (err?.type === 'entity.parse.failed' && err instanceof SyntaxError) {
    statusCode = 400;
    message = 'Invalid JSON request body';
    details = undefined;
  } else if (err?.code === 11000) {
    statusCode = 409;
    message = 'Duplicate resource conflict';
    details = undefined;
  } else if (err?.name === 'ValidationError' && err?.errors) {
    statusCode = 400;
    message = 'Validation failed';
    details = Object.entries(err.errors).map(([field, fieldErr]) => ({
      field,
      message: fieldErr.message,
    }));
  } else if (err?.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Token has expired';
    details = undefined;
  } else if (
    err?.name === 'JsonWebTokenError' ||
    err?.name === 'NotBeforeError'
  ) {
    statusCode = 401;
    message = 'Invalid authentication token';
    details = undefined;
  } else if (!err?.isOperational) {
    statusCode = 500;
    message = 'Internal server error';
    details = undefined;
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        event: 'unhandled_request_error',
        method: req.method,
        path: req.originalUrl,
        name: err?.name,
        code: err?.code,
        message: err?.message,
      })
    );
  }

  const response = {
    error: {
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };

  res.status(statusCode).json(response);
}
