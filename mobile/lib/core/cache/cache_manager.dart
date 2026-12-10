import 'dart:convert';

import 'package:hive_ce_flutter/hive_flutter.dart';

/// A cached JSON payload plus the time it was stored.
class CachedJson {
  const CachedJson(this.value, this.storedAt);
  final Object? value;
  final DateTime storedAt;

  bool isFresh(Duration maxAge) => DateTime.now().difference(storedAt) <= maxAge;
}

/// Hive-backed key/value cache for API responses and small settings.
///
/// Values are stored as JSON strings so no type adapters / code generation are needed.
class CacheManager {
  CacheManager._(this._api, this._settings);

  final Box<String> _api;
  final Box<String> _settings;

  static Future<CacheManager> open() async {
    await Hive.initFlutter('speak_lord');
    final api = await Hive.openBox<String>('api_cache');
    final settings = await Hive.openBox<String>('settings');
    return CacheManager._(api, settings);
  }

  CachedJson? readJson(String key) {
    final raw = _api.get(key);
    if (raw == null) return null;
    try {
      final map = jsonDecode(raw) as Map<String, dynamic>;
      return CachedJson(
        map['v'],
        DateTime.fromMillisecondsSinceEpoch(map['t'] as int),
      );
    } on FormatException {
      _api.delete(key);
      return null;
    }
  }

  Future<void> writeJson(String key, Object? value) => _api.put(
        key,
        jsonEncode({'t': DateTime.now().millisecondsSinceEpoch, 'v': value}),
      );

  double? readDouble(String key) => double.tryParse(_settings.get(key) ?? '');
  Future<void> writeDouble(String key, double value) => _settings.put(key, '$value');

  Future<void> clearApiCache() => _api.clear();
}
