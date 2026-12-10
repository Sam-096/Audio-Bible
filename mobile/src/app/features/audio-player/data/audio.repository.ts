import { Injectable, inject } from '@angular/core';

import { ApiClient } from '../../../core/api/api-client.service';
import { ChapterAudio } from '../../../core/models/api.models';

@Injectable({ providedIn: 'root' })
export class AudioRepository {
  private readonly api = inject(ApiClient);

  /**
   * Verse playlist for a chapter. With generate=true the server queues synthesis for missing or
   * stale verses; poll until the verses you need are 'ready'. Ready verses carry presigned URLs
   * valid for url_expires_in seconds.
   */
  chapterAudio(
    book: string,
    chapter: number,
    voice: string,
    retryFailed = false,
  ): Promise<ChapterAudio> {
    // Empty voice = the server's default (sarvam-te when SARVAM_API_KEY is set, else te-espeak).
    const params: Record<string, string | boolean> = { generate: true, retry_failed: retryFailed };
    if (voice) params['voice'] = voice;
    return this.api.get<ChapterAudio>(
      `/api/v1/audio/${encodeURIComponent(book)}/${chapter}`,
      params,
    );
  }
}
