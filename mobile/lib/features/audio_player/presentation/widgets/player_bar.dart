import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/config/app_config.dart';
import '../../../bible_reader/data/models/bible_models.dart';
import '../providers/player_providers.dart';

/// Bottom transport bar for the chapter being read.
class PlayerBar extends ConsumerWidget {
  const PlayerBar({super.key, required this.chapter});

  final Chapter chapter;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final ui = ref.watch(playerControllerProvider);
    final controller = ref.read(playerControllerProvider.notifier);
    final handler = ref.watch(audioHandlerProvider);
    final now = ref.watch(nowPlayingProvider);
    final playback = ref.watch(playbackStateProvider).valueOrNull;
    final thisRef = (book: chapter.bookCode, chapter: chapter.number);

    final isThisChapterLoaded = now?.isChapter(chapter.bookCode, chapter.number) ?? false;
    final playing = isThisChapterLoaded && (playback?.playing ?? false);
    final preparing = ui.isPreparing(thisRef);
    final busy = preparing ||
        (isThisChapterLoaded &&
            {AudioProcessingState.loading, AudioProcessingState.buffering}
                .contains(playback?.processingState));

    void onPlayPressed() {
      if (preparing) return;
      if (!isThisChapterLoaded) {
        controller.playChapter(chapter.bookCode, chapter.number);
      } else if (playing) {
        handler.pause();
      } else {
        handler.play();
      }
    }

    return Material(
      elevation: 3,
      color: scheme.surfaceContainer,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (preparing)
                _PrepareProgress(downloaded: ui.downloaded, total: ui.total)
              else if (ui.phase == PlayerPhase.error && ui.target == thisRef)
                _ErrorRow(message: ui.error ?? 'Something went wrong', onRetry: onPlayPressed)
              else if (isThisChapterLoaded)
                _VerseProgress(title: 'వచనము ${now!.verse}'),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  IconButton(
                    tooltip: 'Previous chapter',
                    icon: const Icon(Icons.skip_previous_rounded),
                    onPressed: isThisChapterLoaded && chapter.previous != null
                        ? handler.previousChapter
                        : null,
                  ),
                  IconButton(
                    tooltip: 'Previous verse',
                    icon: const Icon(Icons.fast_rewind_rounded),
                    onPressed: isThisChapterLoaded ? handler.skipToPrevious : null,
                  ),
                  SizedBox.square(
                    dimension: 64,
                    child: busy
                        ? const Padding(
                            padding: EdgeInsets.all(18),
                            child: CircularProgressIndicator(strokeWidth: 3),
                          )
                        : IconButton.filled(
                            tooltip: playing ? 'Pause' : 'Play',
                            iconSize: 36,
                            icon: Icon(playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
                            onPressed: onPlayPressed,
                          ),
                  ),
                  IconButton(
                    tooltip: 'Next verse',
                    icon: const Icon(Icons.fast_forward_rounded),
                    onPressed: isThisChapterLoaded ? handler.skipToNext : null,
                  ),
                  IconButton(
                    tooltip: 'Next chapter',
                    icon: const Icon(Icons.skip_next_rounded),
                    onPressed:
                        isThisChapterLoaded && chapter.next != null ? handler.nextChapter : null,
                  ),
                  _SpeedButton(speed: ui.speed, onSelected: controller.setSpeed),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _VerseProgress extends ConsumerWidget {
  const _VerseProgress({required this.title});
  final String title;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final position = ref.watch(positionProvider).valueOrNull ?? Duration.zero;
    final duration = ref.watch(mediaItemProvider).valueOrNull?.duration;
    final fraction = (duration == null || duration.inMilliseconds == 0)
        ? 0.0
        : (position.inMilliseconds / duration.inMilliseconds).clamp(0.0, 1.0);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Row(
        children: [
          Text(title, style: Theme.of(context).textTheme.labelLarge),
          const SizedBox(width: 12),
          Expanded(child: LinearProgressIndicator(value: fraction, minHeight: 3)),
        ],
      ),
    );
  }
}

class _PrepareProgress extends StatelessWidget {
  const _PrepareProgress({required this.downloaded, required this.total});
  final int downloaded;
  final int total;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              total == 0 ? 'ఆడియో సిద్ధమవుతోంది…' : 'ఆడియో సిద్ధమవుతోంది… $downloaded / $total',
              style: Theme.of(context).textTheme.labelLarge,
            ),
            const SizedBox(height: 6),
            LinearProgressIndicator(value: total == 0 ? null : downloaded / total, minHeight: 3),
          ],
        ),
      );
}

class _ErrorRow extends StatelessWidget {
  const _ErrorRow({required this.message, required this.onRetry});
  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Row(
        children: [
          Icon(Icons.error_outline, color: Theme.of(context).colorScheme.error),
          const SizedBox(width: 8),
          Expanded(child: Text(message, maxLines: 2, overflow: TextOverflow.ellipsis)),
          TextButton(onPressed: onRetry, child: const Text('Retry')),
        ],
      );
}

class _SpeedButton extends StatelessWidget {
  const _SpeedButton({required this.speed, required this.onSelected});
  final double speed;
  final ValueChanged<double> onSelected;

  static String _label(double s) => '${s.toStringAsFixed(s.truncateToDouble() == s ? 1 : 2)}x';

  @override
  Widget build(BuildContext context) => PopupMenuButton<double>(
        tooltip: 'Playback speed',
        initialValue: speed,
        onSelected: onSelected,
        itemBuilder: (_) => [
          for (final s in AppConfig.playbackSpeeds) PopupMenuItem(value: s, child: Text(_label(s))),
        ],
        child: Padding(
          padding: const EdgeInsets.all(8),
          child: Text(_label(speed), style: Theme.of(context).textTheme.labelLarge),
        ),
      );
}
