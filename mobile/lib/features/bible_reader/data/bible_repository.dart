import '../../../core/cache/cache_manager.dart';
import '../../../core/error/app_exception.dart';
import '../../../core/network/dio_client.dart';
import 'models/bible_models.dart';

/// Cache-first access to Bible text.
///
/// Fresh cache -> returned immediately. Stale or missing -> network, then cache.
/// Network failure -> any cached copy (offline mode), else the error.
class BibleRepository {
  BibleRepository(this._api, this._cache);

  final ApiClient _api;
  final CacheManager _cache;

  static const _booksMaxAge = Duration(hours: 12);
  static const _chapterMaxAge = Duration(days: 7);

  Future<List<Book>> getBooks({bool forceRefresh = false}) => _cacheFirst(
        key: 'books',
        maxAge: forceRefresh ? Duration.zero : _booksMaxAge,
        fetch: () => _api.getJson<List<dynamic>>('/books'),
        parse: (json) => (json! as List<dynamic>)
            .map((b) => Book.fromJson(b as Map<String, dynamic>))
            .toList(growable: false),
      );

  Future<Chapter> getChapter(String bookCode, int chapter) => _cacheFirst(
        key: 'chapter:$bookCode:$chapter',
        maxAge: _chapterMaxAge,
        fetch: () => _api.getJson<Map<String, dynamic>>('/books/$bookCode/chapters/$chapter'),
        parse: (json) => Chapter.fromJson(json! as Map<String, dynamic>),
      );

  Future<T> _cacheFirst<T>({
    required String key,
    required Duration maxAge,
    required Future<Object> Function() fetch,
    required T Function(Object? json) parse,
  }) async {
    final cached = _cache.readJson(key);
    if (cached != null && cached.isFresh(maxAge)) return parse(cached.value);
    try {
      final json = await fetch();
      await _cache.writeJson(key, json);
      return parse(json);
    } on NetworkException {
      if (cached != null) return parse(cached.value);
      rethrow;
    }
  }
}
