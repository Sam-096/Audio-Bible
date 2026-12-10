import { HttpErrorResponse } from '@angular/common/http';

import { ApiError, toApiError } from './api-client.service';

describe('toApiError', () => {
  it('maps network failures to offline', () => {
    expect(toApiError(new HttpErrorResponse({ status: 0 })).kind).toBe('offline');
  });

  it('surfaces the backend error envelope on 404', () => {
    const err = toApiError(
      new HttpErrorResponse({
        status: 404,
        error: { error: { code: 'not_found', message: 'Chapter not found' } },
      }),
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err.kind).toBe('not_found');
    expect(err.message).toBe('Chapter not found');
  });

  it('hides server internals on 5xx', () => {
    const err = toApiError(new HttpErrorResponse({ status: 503, error: 'stack trace...' }));
    expect(err.kind).toBe('server');
    expect(err.message).not.toContain('stack');
  });
});
