import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'cache/audio_file_cache.dart';
import 'cache/cache_manager.dart';
import 'network/dio_client.dart';

/// Opened asynchronously in `main()` and injected via `ProviderScope.overrides`.
final cacheManagerProvider = Provider<CacheManager>(
  (ref) => throw UnimplementedError('cacheManagerProvider must be overridden'),
);

final audioFileCacheProvider = Provider<AudioFileCache>(
  (ref) => throw UnimplementedError('audioFileCacheProvider must be overridden'),
);

final apiClientProvider = Provider<ApiClient>((ref) => ApiClient(buildApiDio()));
