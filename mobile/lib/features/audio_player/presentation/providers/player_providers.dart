import 'package:audio_service/audio_service.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/error/app_exception.dart';
import '../../../../core/providers.dart';
import '../../../bible_reader/data/models/bible_models.dart';
import '../../../bible_reader/presentation/providers/bible_providers.dart';
import '../../data/audio_repository.dart';
import '../../data/models/audio_models.dart';
import '../../services/speak_lord_audio_handler.dart';

/// Created by `AudioService.init` in `main()` and injected via overrides.
final audioHandlerProvider = Provider<SpeakLordAudioHandler>(
  (ref) => throw UnimplementedError('audioHandlerProvider must be overridden'),
);

final audioRepositoryProvider = Provider<AudioRepository>(
  (ref) => AudioRepository(
    ref.watch(apiClientProvider),
    ref.watch(audioFileCacheProvider),
    ref.watch(cacheManagerProvider),
  ),
);

final playbackStateProvider = StreamProvider<PlaybackState>(
  (ref) => ref.watch(audioHandlerProvider).playbackState,
);

final mediaItemProvider = StreamProvider<MediaItem?>(
  (ref) => ref.watch(audioHandlerProvider).mediaItem,
);

final positionProvider = StreamProvider<Duration>(
  (ref) => ref.watch(audioHandlerProvider).positionStream,
);

/// The verse currently loaded in the player (drives highlighting and auto-scroll).
final nowPlayingProvider = Provider<NowPlaying?>((ref) {
  final extras = ref.watch(mediaItemProvider).valueOrNull?.extras;
  if (extras == null) return null;
  return NowPlaying(
    book: extras['book'] as String,
    chapter: extras['chapter'] as int,
    verse: extras['verse'] as int,
  );
});

enum PlayerPhase { idle, preparing, ready, error }

class PlayerUiState {
  const PlayerUiState({
    this.phase = PlayerPhase.idle,
    this.target,
    this.downloaded = 0,
    this.total = 0,
    this.error,
    this.speed = 1.0,
  });

  final PlayerPhase phase;
  final ChapterRef? target;
  final int downloaded;
  final int total;
  final String? error;
  final double speed;

  bool isPreparing(ChapterRef ref) => phase == PlayerPhase.preparing && target == ref;

  PlayerUiState copyWith({
    PlayerPhase? phase,
    ChapterRef? target,
    int? downloaded,
    int? total,
    String? error,
    bool clearError = false,
    double? speed,
  }) =>
      PlayerUiState(
        phase: phase ?? this.phase,
        target: target ?? this.target,
        downloaded: downloaded ?? this.downloaded,
        total: total ?? this.total,
        error: clearError ? null : (error ?? this.error),
        speed: speed ?? this.speed,
      );
}

/// Orchestrates "user wants to hear X": fetch text -> cache audio -> hand to the audio handler.
class PlayerController extends Notifier<PlayerUiState> {
  static const _speedKey = 'playback_speed';
  int _generation = 0; // newer requests supersede in-flight ones

  SpeakLordAudioHandler get _handler => ref.read(audioHandlerProvider);

  @override
  PlayerUiState build() {
    ref.watch(audioHandlerProvider).onChapterRequested =
        (book, chapter) => playChapter(book, chapter);
    return PlayerUiState(speed: ref.read(cacheManagerProvider).readDouble(_speedKey) ?? 1.0);
  }

  Future<void> playChapter(String book, int chapter, {int startVerse = 1}) async {
    final gen = ++_generation;
    final target = (book: book, chapter: chapter);
    state = state.copyWith(
      phase: PlayerPhase.preparing,
      target: target,
      downloaded: 0,
      total: 0,
      clearError: true,
    );
    try {
      final text = await ref.read(chapterProvider(target).future);
      final prepared = await ref.read(audioRepositoryProvider).prepareChapter(
        text,
        onProgress: (done, total) {
          if (gen == _generation) state = state.copyWith(downloaded: done, total: total);
        },
      );
      if (gen != _generation) return;
      await _handler.playChapter(prepared, startVerse: startVerse, speed: state.speed);
      state = state.copyWith(phase: PlayerPhase.ready);
    } on AppException catch (e) {
      if (gen == _generation) state = state.copyWith(phase: PlayerPhase.error, error: e.message);
    }
  }

  /// Tap on a verse: jump within the loaded chapter, or load the chapter starting there.
  Future<void> playFromVerse(String book, int chapter, int verse) async {
    final current = _handler.currentChapter;
    if (current != null && current.bookCode == book && current.chapter == chapter) {
      final index = current.verses.indexWhere((v) => v.verse == verse);
      if (index >= 0) return _handler.skipToQueueItem(index);
    }
    return playChapter(book, chapter, startVerse: verse);
  }

  Future<void> setSpeed(double speed) async {
    state = state.copyWith(speed: speed);
    await _handler.setSpeed(speed);
    await ref.read(cacheManagerProvider).writeDouble(_speedKey, speed);
  }

  void clearError() => state = state.copyWith(phase: PlayerPhase.idle, clearError: true);
}

final playerControllerProvider =
    NotifierProvider<PlayerController, PlayerUiState>(PlayerController.new);
