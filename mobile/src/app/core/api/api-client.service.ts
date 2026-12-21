import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom, retry, timeout, timer } from 'rxjs';

import { SettingsService } from '../settings/settings.service';

export type ApiErrorKind = 'offline' | 'timeout' | 'not_found' | 'server' | 'client';

/** Normalised error. `message` is safe to show to users. */
export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status = 0,
    /** Server error code from the JSON envelope, e.g. "speech_service_error". */
    readonly code = '',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

/** Thin typed wrapper around HttpClient for the FastAPI backend. */
@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);
  private readonly settings = inject(SettingsService);

  get baseUrl(): string {
    return this.settings.apiBaseUrl();
  }

  async get<T>(path: string, params?: Record<string, string | number | boolean>): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    try {
      return await firstValueFrom(
        this.http
          .get<T>(url, { params: params ? new HttpParams({ fromObject: params }) : undefined })
          .pipe(
            timeout(REQUEST_TIMEOUT_MS),
            // Retry idempotent GETs on network errors / 5xx with backoff; never on 4xx.
            retry({
              count: 3,
              delay: (err, attempt) => {
                if (!isRetryable(err)) throw err;
                return timer(retryDelayMs(err, attempt));
              },
            }),
          ),
      );
    } catch (err) {
      throw toApiError(err);
    }
  }

  /** multipart/form-data POST. Never retried: each call may cost a paid API request. */
  async postForm<T>(path: string, form: FormData, timeoutMs = 45_000): Promise<T> {
    try {
      return await firstValueFrom(
        this.http.post<T>(`${this.baseUrl}${path}`, form).pipe(timeout(timeoutMs)),
      );
    } catch (err) {
      throw toApiError(err);
    }
  }
}

/** Network errors, timeouts, 5xx, and the 4xx that mean "try again later". */
export function isRetryable(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse)) return true; // timeout or network failure
  if (err.status === 0 || err.status >= 500) return true;
  return err.status === 408 || err.status === 425 || err.status === 429;
}

/** Exponential backoff with jitter; honours a short Retry-After from the server. */
export function retryDelayMs(err: unknown, attempt: number): number {
  const after = err instanceof HttpErrorResponse ? Number(err.headers?.get('Retry-After')) : NaN;
  if (Number.isFinite(after) && after > 0) return Math.min(after * 1000, 5_000);
  const base = 500 * 2 ** (attempt - 1);
  return base + Math.random() * base * 0.3;
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof Error && err.name === 'TimeoutError') {
    return new ApiError('timeout', 'The connection is slow. Try again in a moment.');
  }
  if (err instanceof HttpErrorResponse) {
    if (err.status === 0) {
      return new ApiError('offline', 'No internet connection. Saved chapters still open.');
    }
    const envelope = (err.error as { error?: { code?: string; message?: string } } | null)?.error;
    const serverMessage = envelope?.message;
    const code = envelope?.code ?? '';
    // Speech-service failures carry a user-actionable message (not configured, quota...).
    if (envelope?.code?.startsWith('speech_') && serverMessage) {
      return new ApiError('server', serverMessage, err.status, code);
    }
    if (err.status === 404)
      return new ApiError('not_found', serverMessage ?? 'Not found.', 404, code);
    if (err.status === 503 || err.status === 502 || err.status === 504)
      return new ApiError(
        'server',
        'The service is busy or briefly unavailable. Try again in a minute.',
        err.status,
        code,
      );
    if (err.status === 429)
      return new ApiError('server', 'Too many requests. Wait a moment and try again.', 429, code);
    if (err.status >= 500)
      return new ApiError(
        'server',
        'Something went wrong on our side. Try again shortly.',
        err.status,
        code,
      );
    return new ApiError(
      'client',
      serverMessage ?? `Request failed (${err.status}).`,
      err.status,
      code,
    );
  }
  return new ApiError('client', err instanceof Error ? err.message : 'Unexpected error.');
}
