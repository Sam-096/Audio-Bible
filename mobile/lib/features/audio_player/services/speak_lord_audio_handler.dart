import 'dart:async';
import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:just_audio/just_audio.dart';

import '../data/models/audio_models.dart';

/// Bridges just_audio with the OS media session (lock screen, notification,
/// headset buttons, Bluetooth, CarPlay/Android Auto metadata).
///
/// One queue item per verse, so "next/previous" on the lock screen moves by verse.
/// Chapter changes are delegated to [onChapterRequested] (the app prepares audio).
class SpeakLordAudioHandler extends BaseAudioHandler with SeekHandler {
  SpeakLordAudioHandler() {
    _subs
      ..add(_player.playbackEventStream.listen(_broadcastState, onError: _onPlayerError))
      ..add(_player.playingStream.listen((_) => _broadcastState()))
      ..add(
        _player.currentIndexStream.listen((index) {
          final items = queue.value;
          if (index != null && index < items.length) mediaItem.add(items[index]);
        }),
      )
      ..add(
        _player.processingStateStream.listen((s) {
          if (s == ProcessingState.completed) unawaited(_onChapterFinished());
        }),
      );
  }

  final AudioPlayer _player = AudioPlayer();
  final List<StreamSubscription<Object?>> _subs = [];
  PreparedChapter? _current;

  /// Set by the app: load + play another chapter (used for next/previous chapter and auto-advance).
  Future<void> Function(String bookCode, int chapter)? onChapterRequested;

  PreparedChapter? get currentChapter => _current;
  Stream<Duration> get positionStream => _player.positionStream;
  double get speed => _player.speed;

  Future<void> playChapter(PreparedChapter chapter, {int startVerse = 1, double? speed}) async {
    _current = chapter;
    final items = [
      for (final v in chapter.verses)
        MediaItem(
          id: Uri.file(v.filePath).toString(),
          album: chapter.bookNameTe,
          title: '${chapter.bookNameTe} ${chapter.chapter}:${v.verse}',
          artist: 'Speak Lord',
          duration: v.durationMs == null ? null : Duration(milliseconds: v.durationMs!),
          extras: {'book': chapter.bookCode, 'chapter': chapter.chapter, 'verse': v.verse},
        ),
    ];
    final startIndex = math.max(0, chapter.verses.indexWhere((v) => v.verse >= startVerse));
    queue.add(items);
    mediaItem.add(items[startIndex]);
    await _player.setAudioSources(
      [for (final item in items) AudioSource.uri(Uri.parse(item.id), tag: item)],
      initialIndex: startIndex,
      initialPosition: Duration.zero,
    );
    if (speed != null) await _player.setSpeed(speed);
    unawaited(_player.play()); // completes only when playback stops, so don't await
  }

  // --- Transport controls (also invoked from lock screen / notification) ---

  @override
  Future<void> play() => _player.play();

  @override
  Future<void> pause() => _player.pause();

  @override
  Future<void> stop() async {
    await _player.stop();
    await super.stop();
  }

  @override
  Future<void> seek(Duration position) => _player.seek(position);

  @override
  Future<void> skipToQueueItem(int index) async {
    if (index < 0 || index >= queue.value.length) return;
    await _player.seek(Duration.zero, index: index);
    if (!_player.playing) unawaited(_player.play());
  }

  @override
  Future<void> skipToNext() async {
    if (_player.hasNext) {
      await _player.seekToNext();
    } else {
      await nextChapter();
    }
  }

  @override
  Future<void> skipToPrevious() async {
    // Like most players: restart the verse unless we're at its very beginning.
    if (_player.position > const Duration(seconds: 3) || !_player.hasPrevious) {
      await _player.seek(Duration.zero);
    } else {
      await _player.seekToPrevious();
    }
  }

  @override
  Future<void> setSpeed(double speed) async {
    await _player.setSpeed(speed);
    _broadcastState();
  }

  @override
  Future<dynamic> customAction(String name, [Map<String, dynamic>? extras]) async {
    switch (name) {
      case 'nextChapter':
        await nextChapter();
      case 'previousChapter':
        await previousChapter();
    }
  }

  Future<void> nextChapter() async {
    final c = _current;
    if (c?.next != null) await onChapterRequested?.call(c!.bookCode, c.next!);
  }

  Future<void> previousChapter() async {
    final c = _current;
    if (c?.previous != null) await onChapterRequested?.call(c!.bookCode, c.previous!);
  }

  Future<void> _onChapterFinished() async {
    if (_current?.next != null && onChapterRequested != null) {
      await nextChapter();
    } else {
      await _player.pause();
      await _player.seek(Duration.zero, index: 0);
    }
  }

  void _onPlayerError(Object error, StackTrace stackTrace) {
    playbackState.add(
      playbackState.value.copyWith(
        processingState: AudioProcessingState.error,
        errorMessage: error.toString(),
      ),
    );
  }

  void _broadcastState([PlaybackEvent? _]) {
    final playing = _player.playing;
    playbackState.add(
      playbackState.value.copyWith(
        controls: [
          MediaControl.skipToPrevious,
          if (playing) MediaControl.pause else MediaControl.play,
          MediaControl.skipToNext,
        ],
        systemActions: const {
          MediaAction.seek,
          MediaAction.seekForward,
          MediaAction.seekBackward,
          MediaAction.setSpeed,
          MediaAction.skipToQueueItem,
        },
        androidCompactActionIndices: const [0, 1, 2],
        processingState: switch (_player.processingState) {
          ProcessingState.idle => AudioProcessingState.idle,
          ProcessingState.loading => AudioProcessingState.loading,
          ProcessingState.buffering => AudioProcessingState.buffering,
          ProcessingState.ready => AudioProcessingState.ready,
          ProcessingState.completed => AudioProcessingState.completed,
        },
        playing: playing,
        updatePosition: _player.position,
        bufferedPosition: _player.bufferedPosition,
        speed: _player.speed,
        queueIndex: _player.currentIndex,
      ),
    );
  }

  Future<void> dispose() async {
    for (final s in _subs) {
      await s.cancel();
    }
    await _player.dispose();
  }
}
