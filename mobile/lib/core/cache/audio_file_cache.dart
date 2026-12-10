import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:hive_ce_flutter/hive_flutter.dart';
import 'package:path_provider/path_provider.dart';

import '../config/app_config.dart';
import '../error/app_exception.dart';

/// Persistent on-device store of verse MP3s, keyed by the server's `cache_key`
/// (object key + content hash, so regenerated audio never serves a stale file).
///
/// Files are downloaded completely *before* playback, so playback works offline
/// and never stalls on the network. Least-recently-used files are evicted once
/// [maxBytes] is exceeded.
class AudioFileCache {
  AudioFileCache(this._dio, this._dir, this._index, {this.maxBytes = AppConfig.audioCacheMaxBytes});

  final Dio _dio;
  final Directory _dir;
  final Box<String> _index; // cacheKey -> {"f": fileName, "s": size, "a": lastAccessMs}
  final int maxBytes;

  static Future<AudioFileCache> open(Dio dio) async {
    final base = await getApplicationSupportDirectory();
    final dir = Directory('${base.path}/audio');
    await dir.create(recursive: true);
    final index = await Hive.openBox<String>('audio_index');
    return AudioFileCache(dio, dir, index);
  }

  /// Filesystem-safe, deterministic file name for a cache key.
  static String fileNameFor(String cacheKey) =>
      '${cacheKey.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_')}.mp3';

  /// Local file for [cacheKey] if it is fully downloaded, else null.
  File? lookup(String cacheKey) {
    final raw = _index.get(cacheKey);
    if (raw == null) return null;
    final entry = jsonDecode(raw) as Map<String, dynamic>;
    final file = File('${_dir.path}/${entry['f']}');
    if (!file.existsSync()) {
      _index.delete(cacheKey);
      return null;
    }
    entry['a'] = DateTime.now().millisecondsSinceEpoch;
    _index.put(cacheKey, jsonEncode(entry));
    return file;
  }

  /// Returns the cached file, downloading it first if needed.
  Future<File> fetch(String cacheKey, String url, {CancelToken? cancelToken}) async {
    final cached = lookup(cacheKey);
    if (cached != null) return cached;

    final name = fileNameFor(cacheKey);
    final target = File('${_dir.path}/$name');
    final partial = File('${target.path}.part');
    try {
      await _dio.download(url, partial.path, cancelToken: cancelToken);
      await partial.rename(target.path); // atomic: never expose half-written files
    } on DioException catch (e) {
      if (partial.existsSync()) await partial.delete();
      throw mapDioException(e);
    } on FileSystemException catch (e) {
      throw CacheException('Could not save audio: ${e.message}');
    }
    await _index.put(
      cacheKey,
      jsonEncode({
        'f': name,
        's': await target.length(),
        'a': DateTime.now().millisecondsSinceEpoch,
      }),
    );
    await _evictIfNeeded();
    return target;
  }

  int get totalBytes => _entries().fold(0, (sum, e) => sum + (e.value['s'] as int));

  Iterable<MapEntry<String, Map<String, dynamic>>> _entries() => _index.keys
      .cast<String>()
      .map((k) => MapEntry(k, jsonDecode(_index.get(k)!) as Map<String, dynamic>));

  Future<void> _evictIfNeeded() async {
    var total = totalBytes;
    if (total <= maxBytes) return;
    final byAge = _entries().toList()
      ..sort((a, b) => (a.value['a'] as int).compareTo(b.value['a'] as int));
    for (final e in byAge) {
      if (total <= maxBytes * 0.9) break;
      final file = File('${_dir.path}/${e.value['f']}');
      if (file.existsSync()) await file.delete();
      await _index.delete(e.key);
      total -= e.value['s'] as int;
    }
  }

  Future<void> clear() async {
    await _index.clear();
    if (_dir.existsSync()) {
      await for (final f in _dir.list()) {
        await f.delete();
      }
    }
  }
}
