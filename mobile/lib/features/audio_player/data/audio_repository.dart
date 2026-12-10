import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:dio/dio.dart';

import '../../../core/cache/audio_file_cache.dart';
import '../../../core/cache/cache_manager.dart';
import '../../../core/config/app_config.dart';
import '../../../core/error/app_exception.dart';
import '../../../core/network/dio_client.dart';
import '../../bible_reader/data/models/bible_models.dart';
import 'models/audio_models.dart';

typedef PrepareProgress = void Function(int downloaded, int total);

/// Turns a chapter into locally cached audio files.
///
/// The server synthesises verses asynchronously, so this polls the chapter playlist,
/// downloads each verse as soon as it is ready, and completes when every verse is on disk.
/// When offline, a previously downloaded chapter is served entirely from the cache.
class AudioRepository {
  AudioRepository(this._api, this._files, this._cache);

  final ApiClient _api;
  final AudioFileCache _files;
  final CacheManager _cache;

  static const _downloadConcurrency = 4;

  Future<PreparedChapter> prepareChapter(
    Chapter chapter, {
    String voiceId = AppConfig.defaultVoiceId,
    PrepareProgress? onProgress,
    CancelToken? cancelToken,
  }) async {
    final playlistKey = 'audio:${chapter.bookCode}:${chapter.number}:$voiceId';
    final total = chapter.verses.length;
    final ready = <int, PreparedVerse>{};
    final deadline = DateTime.now().add(AppConfig.audioPrepareTimeout);
    var delay = const Duration(milliseconds: 800);

    while (true) {
      final ChapterAudio playlist;
      try {
        final json = await _api.getJson<Map<String, dynamic>>(
          '/audio/${chapter.bookCode}/${chapter.number}',
          query: {'voice': voiceId},
        );
        playlist = ChapterAudio.fromJson(json);
        if (playlist.complete) await _cache.writeJson(playlistKey, json);
      } on NetworkException {
        return _fromOfflineCache(chapter, playlistKey);
      }

      if (playlist.verses.any((v) => v.isFailed)) {
        throw const ServerException('Audio generation failed for this chapter. Please try later.');
      }

      final toDownload =
          playlist.verses.where((v) => v.isReady && !ready.containsKey(v.verse)).toList();
      for (var i = 0; i < toDownload.length; i += _downloadConcurrency) {
        final batch = toDownload.skip(i).take(_downloadConcurrency);
        await Future.wait(
          batch.map((v) async {
            final file = await _files.fetch(v.cacheKey, v.url!, cancelToken: cancelToken);
            ready[v.verse] =
                PreparedVerse(verse: v.verse, filePath: file.path, durationMs: v.durationMs);
            onProgress?.call(ready.length, total);
          }),
        );
      }

      if (ready.length >= total) return _build(chapter, ready.values);
      if (DateTime.now().isAfter(deadline)) throw const AudioNotReadyException();
      onProgress?.call(ready.length, total);
      await Future<void>.delayed(delay);
      delay = Duration(milliseconds: math.min(delay.inMilliseconds * 3 ~/ 2, 4000));
    }
  }

  PreparedChapter _fromOfflineCache(Chapter chapter, String playlistKey) {
    final cached = _cache.readJson(playlistKey);
    if (cached == null) {
      throw const NetworkException('You are offline and this chapter has not been downloaded yet.');
    }
    final playlist = ChapterAudio.fromJson(cached.value! as Map<String, dynamic>);
    final verses = <PreparedVerse>[];
    for (final v in playlist.verses) {
      final File? file = _files.lookup(v.cacheKey);
      if (file == null) {
        throw const NetworkException('You are offline and part of this chapter is not downloaded.');
      }
      verses.add(PreparedVerse(verse: v.verse, filePath: file.path, durationMs: v.durationMs));
    }
    return _build(chapter, verses);
  }

  PreparedChapter _build(Chapter chapter, Iterable<PreparedVerse> verses) => PreparedChapter(
        bookCode: chapter.bookCode,
        bookNameTe: chapter.bookNameTe,
        chapter: chapter.number,
        previous: chapter.previous,
        next: chapter.next,
        verses: verses.toList()..sort((a, b) => a.verse.compareTo(b.verse)),
      );
}
