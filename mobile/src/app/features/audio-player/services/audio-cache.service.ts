import { Injectable, signal } from '@angular/core';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';

import { VerseAudio } from '../../../core/models/api.models';

const ROOT = 'audio';
const DOWNLOAD_ATTEMPTS = 2;
const RETRY_DELAY_MS = 800;

/**
 * Saves verse MP3s to the device (Directory.Data) so repeat listens play from disk, offline.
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
    if (!this.enabled) return audio.url;

    const { dir, path } = this.locate(audio.cache_key);
    const cached = await this.uriIfExists(path);
    if (cached) return cached;

    let pending = this.inFlight.get(path);
    if (!pending) {
      pending = this.download(audio.url, dir, path).finally(() => this.inFlight.delete(path));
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

  private async download(url: string, dir: string, path: string): Promise<string> {
    const data = await this.fetchWithRetry(url);
    // Write to a temp name then rename, so an interrupted write never looks like a cached file.
    const tmp = `${path}.part`;
    await Filesystem.writeFile({
      path: tmp,
      directory: Directory.Data,
      data,
      recursive: true,
    });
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
   * Native HTTP (no CORS; works for plain-HTTP LAN MinIO); on device, blob bodies are base64.
   * Mobile data drops packets: a network error or a 5xx/429 is retried once after a short pause.
   * A 4xx is final (gone or expired link), so the player can refresh its playlist instead.
   */
  private async fetchWithRetry(url: string, attempt = 1): Promise<string> {
    let status = 0;
    try {
      const res = await CapacitorHttp.get({
        url,
        responseType: 'blob',
        connectTimeout: 15_000,
        readTimeout: 30_000,
      });
      status = res.status;
      if (status === 200 && typeof res.data === 'string' && res.data.length) return res.data;
    } catch (err) {
      if (attempt >= DOWNLOAD_ATTEMPTS) throw err;
    }
    const retriable = status === 0 || status === 429 || status >= 500;
    if (!retriable || attempt >= DOWNLOAD_ATTEMPTS) {
      throw new Error(`Audio download failed (HTTP ${status})`);
    }
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return this.fetchWithRetry(url, attempt + 1);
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
