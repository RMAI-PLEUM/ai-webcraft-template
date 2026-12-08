import type { ApiErrorBody, ErrorCategory } from '@lms/contracts';
import type { Context } from 'hono';

export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503,
    readonly category: ErrorCategory,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorBody(
  category: ErrorCategory,
  code: string,
  message: string,
  requestId: string,
): ApiErrorBody {
  return {
    error: {
      category,
      code,
      message,
      requestId,
    },
  };
}

export function jsonError(
  context: Context,
  category: ErrorCategory,
  code: string,
  message: string,
  requestId: string,
  status: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503,
): Response {
  return context.json(errorBody(category, code, message, requestId), status);
}
