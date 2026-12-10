import { Injectable } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Preferences } from '@capacitor/preferences';

const DIR = 'cache/json';

/**
 * Small offline JSON cache (book list, chapter text).
 * Native: files under Directory.Data (not backed up, not purged by the OS like Directory.Cache).
 * Web preview: Preferences (localStorage).
 */
@Injectable({ providedIn: 'root' })
export class JsonStore {
  private readonly native = Capacitor.isNativePlatform();

  async get<T>(key: string): Promise<T | null> {
    try {
      if (this.native) {
        const { data } = await Filesystem.readFile({
          path: this.path(key),
          directory: Directory.Data,
          encoding: Encoding.UTF8,
        });
        return JSON.parse(data as string) as T;
      }
      const { value } = await Preferences.get({ key: `json.${key}` });
      return value ? (JSON.parse(value) as T) : null;
    } catch {
      return null; // missing or corrupt: treat as a cache miss
    }
  }

  async set(key: string, value: unknown): Promise<void> {
    const json = JSON.stringify(value);
    try {
      if (this.native) {
        await Filesystem.writeFile({
          path: this.path(key),
          directory: Directory.Data,
          encoding: Encoding.UTF8,
          data: json,
          recursive: true,
        });
      } else {
        await Preferences.set({ key: `json.${key}`, value: json });
      }
    } catch (err) {
      console.warn('[json-store] write failed', key, err);
    }
  }

  private path(key: string): string {
    return `${DIR}/${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
  }
}
