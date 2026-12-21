import { HttpException } from '@nestjs/common';

/**
 * Failures of the hub logs proxy. Every message is a fixed, sanitized token: the upstream token,
 * URL and raw body never reach the client through an error.
 */
export class LogsError extends Error {
  readonly status: number;
  readonly code: string;
  readonly safeMessage?: string;

  constructor(status: number, code: string, safeMessage?: string) {
    super(code);
    this.name = 'LogsError';
    this.status = status;
    this.code = code;
    if (safeMessage !== undefined) this.safeMessage = safeMessage;
  }

  body(): { error: string; message?: string } {
    return this.safeMessage === undefined
      ? { error: this.code }
      : { error: this.code, message: this.safeMessage };
  }

  toHttpException(): HttpException {
    return new HttpException(this.body(), this.status);
  }
}

/** Hub 400 errors carry a stable snake_case token; anything else becomes `invalid_request`. */
export const sanitizeHubError = (value: unknown): string => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'invalid_request';
  const raw = (value as Record<string, unknown>)['error'];
  if (typeof raw !== 'string') return 'invalid_request';
  const trimmed = raw.trim();
  return /^[a-z0-9_]{1,64}$/.test(trimmed) ? trimmed : 'invalid_request';
};

export const logsUnavailable = (): LogsError =>
  new LogsError(503, 'logs_unavailable', 'Logs are not configured on this api');

export const logsTransportFailure = (): LogsError => new LogsError(503, 'logs_unavailable');
