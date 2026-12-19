import { Injectable, signal } from '@angular/core';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

import { ChapterFile, VerseAudio } from '../../../core/models/api.models';

const ROOT = 'audio';
const DOWNLOAD_ATTEMPTS = 2;
const RETRY_DELAY_MS = 800;
/** Bytes per request; the API answers at most 4 MB per response, so ask for less. */
const CHUNK_BYTES = 3_500_000;

/**
 * Saves verse and whole-chapter MP3s to the device (Directory.Data) so repeat listens play from disk, offline.
 *
 * Layout: audio/<object key without .mp3>/<content hash>.mp3, e.g.
 *   audio/telugu-bible/PSA/23/1_te-espeak/3f9c2a1b7d0e4c55.mp3
 * The hash comes from the backend's cache_key, which changes whenever the verse text or the TTS
 * pipeline changes; older versions in the same folder are deleted after a new download.
 *
 * In the browser preview there is nothing to cache into, so the presigned URL is streamed.
 */
@Injectable({ providedIn: 'root' })
export class AudioCacheService {
  readonly enabled = Capacitor.isNativePlatform();
  /** Bytes on disk; refreshed by refreshUsage(). */
  readonly usageBytes = signal(0);

  private readonly inFlight = new Map<string, Promise<string>>();

  /** Playable URI for a ready verse: file:// when cached (or now downloaded), else its remote URL. */
  async resolve(audio: VerseAudio): Promise<string> {
    if (!audio.url) throw new Error(`Verse ${audio.verse} audio is not ready`);
    return this.resolveFile(audio.url, audio.cache_key);
  }

  /** Same for the whole-chapter recording (downloaded in ranges when it is large). */
  resolveChapter(file: ChapterFile): Promise<string> {
    return this.resolveFile(file.url, file.cache_key, file.size);
  }

  private async resolveFile(url: string, cacheKey: string, expectedSize?: number): Promise<string> {
    if (!this.enabled) return url;

    const { dir, path } = this.locate(cacheKey);
    const cached = await this.uriIfExists(path);
    if (cached) return cached;

    let pending = this.inFlight.get(path);
    if (!pending) {
      pending = this.download(url, dir, path, expectedSize).finally(() =>
        this.inFlight.delete(path),
      );
      this.inFlight.set(path, pending);
    }
    return pending;
  }

  /** Cached file URI, or null. Never touches the network. */
  async cachedUri(cacheKey: string): Promise<string | null> {
    if (!this.enabled) return null;
    return this.uriIfExists(this.locate(cacheKey).path);
  }

  /** Background download (e.g. the next verse); errors are swallowed. */
  prefetch(audio: VerseAudio): void {
    if (this.enabled && audio.status === 'ready' && audio.url) {
      this.resolve(audio).catch((err) =>
        console.warn('[audio-cache] prefetch failed', audio.verse, err),
      );
    }
  }

  async clear(): Promise<void> {
    if (!this.enabled) return;
    await Filesystem.rmdir({ path: ROOT, directory: Directory.Data, recursive: true }).catch(
      () => undefined,
    );
    this.usageBytes.set(0);
  }

  async refreshUsage(): Promise<number> {
    if (!this.enabled) return 0;
    const total = await this.dirSize(ROOT).catch(() => 0);
    this.usageBytes.set(total);
    return total;
  }

  // --- internals ---------------------------------------------------------------------------

  private locate(cacheKey: string): { dir: string; path: string } {
    const [objectKey, hash = 'v0'] = cacheKey.split('#');
    const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');
    const segments = objectKey
      .replace(/\.mp3$/i, '')
      .split('/')
      .filter(Boolean)
      .map(safe);
    const dir = [ROOT, ...segments].join('/');
    return { dir, path: `${dir}/${safe(hash)}.mp3` };
  }

  private async uriIfExists(path: string): Promise<string | null> {
    try {
      const stat = await Filesystem.stat({ path, directory: Directory.Data });
      return stat.size > 0 ? stat.uri : null;
    } catch {
      return null;
    }
  }

  /**
   * Downloads in byte ranges of CHUNK_BYTES, appending to a temp file that is renamed into place
   * only when complete, so an interrupted download never looks like a cached file.
   */
  private async download(
    url: string,
    dir: string,
    path: string,
    expectedSize?: number,
  ): Promise<string> {
    const tmp = `${path}.part`;
    let offset = 0;
    let total = expectedSize ?? Number.POSITIVE_INFINITY;
    while (offset < total) {
      const chunk = await this.fetchWithRetry(url, offset, offset + CHUNK_BYTES - 1);
      // Keep the plugin as the call receiver (no detached method references).
      if (offset === 0) {
        await Filesystem.writeFile({
          path: tmp,
          directory: Directory.Data,
          data: chunk.data,
          recursive: true,
        });
      } else {
        await Filesystem.appendFile({ path: tmp, directory: Directory.Data, data: chunk.data });
      }
      offset += chunk.bytes;
      total = chunk.total;
    }
    if (expectedSize !== undefined && offset !== expectedSize) {
      await Filesystem.deleteFile({ path: tmp, directory: Directory.Data }).catch(() => undefined);
      throw new Error(`Audio download incomplete (${offset} of ${expectedSize} bytes)`);
    }
    await Filesystem.rename({
      from: tmp,
      to: path,
      directory: Directory.Data,
      toDirectory: Directory.Data,
    });
    await this.pruneSiblings(dir, path);
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Data });
    return uri;
  }

  /**
   * One byte range over native HTTP (no CORS; works for plain-HTTP LAN MinIO). On device, blob
   * bodies arrive base64-encoded. A 200 means the server sent the whole file.
   * Mobile data drops packets: a network error or a 5xx/429 is retried once after a short pause.
   * A 4xx is final (gone or expired link), so the player can refresh its playlist instead.
   */
  private async fetchWithRetry(
    url: string,
    start: number,
    end: number,
    attempt = 1,
  ): Promise<{ data: string; bytes: number; total: number }> {
    let status = 0;
    try {
      const res = await CapacitorHttp.get({
        url,
        headers: { Range: `bytes=${start}-${end}` },
        responseType: 'blob',
        connectTimeout: 15_000,
        readTimeout: 30_000,
      });
      status = res.status;
      const data = typeof res.data === 'string' ? res.data : '';
      const bytes = base64Bytes(data);
      if (status === 200 && bytes && start === 0) return { data, bytes, total: bytes };
      if (status === 206 && bytes) {
        const range = headerValue(res.headers, 'content-range') ?? '';
        const size = Number(range.split('/')[1]);
        return { data, bytes, total: Number.isFinite(size) && size > 0 ? size : start + bytes };
      }
    } catch (err) {
      if (attempt >= DOWNLOAD_ATTEMPTS) throw err;
    }
    const retriable = status === 0 || status === 429 || status >= 500;
    if (!retriable || attempt >= DOWNLOAD_ATTEMPTS) {
      throw new Error(`Audio download failed (HTTP ${status})`);
    }
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return this.fetchWithRetry(url, start, end, attempt + 1);
  }

  /** Remove older versions of the same verse (different content hash). */
  private async pruneSiblings(dir: string, keepPath: string): Promise<void> {
    try {
      const { files } = await Filesystem.readdir({ path: dir, directory: Directory.Data });
      const keep = keepPath.split('/').pop();
      await Promise.all(
        files
          .filter((f) => f.type === 'file' && f.name !== keep)
          .map((f) =>
            Filesystem.deleteFile({ path: `${dir}/${f.name}`, directory: Directory.Data }),
          ),
      );
    } catch {
      /* best effort */
    }
  }

  private async dirSize(path: string): Promise<number> {
    const { files } = await Filesystem.readdir({ path, directory: Directory.Data });
    let total = 0;
    for (const f of files) {
      total += f.type === 'directory' ? await this.dirSize(`${path}/${f.name}`) : f.size;
    }
    return total;
  }
}

/** Decoded size of a base64 string. */
function base64Bytes(b64: string): number {
  if (!b64) return 0;
  const clean = b64.replace(/\s/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return (clean.length * 3) / 4 - padding;
}

function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
  if (!headers) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
}
