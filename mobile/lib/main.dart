import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';
import 'core/cache/audio_file_cache.dart';
import 'core/cache/cache_manager.dart';
import 'core/network/dio_client.dart';
import 'core/providers.dart';
import 'features/audio_player/presentation/providers/player_providers.dart';
import 'features/audio_player/services/speak_lord_audio_handler.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  final cache = await CacheManager.open();
  final audioFiles = await AudioFileCache.open(buildDownloadDio());

  // Spoken-word session: iOS category "playback" (keeps playing when locked / silent switch),
  // ducks for navigation prompts, pauses for calls.
  final session = await AudioSession.instance;
  await session.configure(const AudioSessionConfiguration.speech());

  final audioHandler = await AudioService.init<SpeakLordAudioHandler>(
    builder: SpeakLordAudioHandler.new,
    config: const AudioServiceConfig(
      androidNotificationChannelId: 'com.speaklord.app.playback',
      androidNotificationChannelName: 'Bible audio playback',
      androidNotificationOngoing: true,
      androidStopForegroundOnPause: true,
    ),
  );

  runApp(
    ProviderScope(
      overrides: [
        cacheManagerProvider.overrideWithValue(cache),
        audioFileCacheProvider.overrideWithValue(audioFiles),
        audioHandlerProvider.overrideWithValue(audioHandler),
      ],
      child: const SpeakLordApp(),
    ),
  );
}
