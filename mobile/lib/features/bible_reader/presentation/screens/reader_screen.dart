import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:scrollable_positioned_list/scrollable_positioned_list.dart';

import '../../../audio_player/data/models/audio_models.dart';
import '../../../audio_player/presentation/providers/player_providers.dart';
import '../../../audio_player/presentation/widgets/player_bar.dart';
import '../../data/models/bible_models.dart';
import '../providers/bible_providers.dart';
import '../widgets/number_grid_sheet.dart';
import '../widgets/verse_tile.dart';

/// Chapter text with the active verse highlighted and kept in view while audio plays.
/// Follows playback into the next chapter automatically.
class ReaderScreen extends ConsumerStatefulWidget {
  const ReaderScreen({super.key, required this.bookCode, required this.chapter});

  final String bookCode;
  final int chapter;

  @override
  ConsumerState<ReaderScreen> createState() => _ReaderScreenState();
}

class _ReaderScreenState extends ConsumerState<ReaderScreen> {
  late final String _book = widget.bookCode;
  late int _chapter = widget.chapter;
  final _scroll = ItemScrollController();
  final _positions = ItemPositionsListener.create();

  ChapterRef get _ref => (book: _book, chapter: _chapter);

  void _goTo(int chapter) => setState(() => _chapter = chapter);

  void _scrollToVerse(int verse) {
    if (!_scroll.isAttached) return;
    final verses = ref.read(chapterProvider(_ref)).valueOrNull?.verses;
    final index = verses?.indexWhere((v) => v.number == verse) ?? -1;
    if (index < 0) return;
    final visible = _positions.itemPositions.value.any(
      (p) => p.index == index && p.itemLeadingEdge >= 0.05 && p.itemTrailingEdge <= 0.85,
    );
    if (visible) return;
    _scroll.scrollTo(
      index: index,
      alignment: 0.15,
      duration: const Duration(milliseconds: 450),
      curve: Curves.easeInOutCubic,
    );
  }

  Future<void> _pickVerse(Chapter chapter, NowPlaying? now) async {
    final verse = await showNumberGridSheet(
      context,
      title: '${chapter.title} · వచనము',
      count: chapter.verses.length,
      highlighted: now?.isChapter(_book, _chapter) == true ? now!.verse : null,
    );
    if (verse == null) return;
    _scrollToVerse(verse);
    await ref.read(playerControllerProvider.notifier).playFromVerse(_book, _chapter, verse);
  }

  @override
  Widget build(BuildContext context) {
    final chapterAsync = ref.watch(chapterProvider(_ref));
    final now = ref.watch(nowPlayingProvider);

    ref.listen<NowPlaying?>(nowPlayingProvider, (prev, next) {
      if (next == null) return;
      final wasHere = prev?.isChapter(_book, _chapter) ?? false;
      if (next.isChapter(_book, _chapter)) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToVerse(next.verse));
      } else if (wasHere && next.book == _book) {
        _goTo(next.chapter); // playback moved on to another chapter: follow it
      }
    });

    final chapter = chapterAsync.valueOrNull;
    return Scaffold(
      appBar: AppBar(
        title: Text(chapter?.title ?? '$_book $_chapter'),
        actions: [
          IconButton(
            tooltip: 'Previous chapter',
            icon: const Icon(Icons.chevron_left_rounded),
            onPressed: chapter?.previous == null ? null : () => _goTo(chapter!.previous!),
          ),
          IconButton(
            tooltip: 'Next chapter',
            icon: const Icon(Icons.chevron_right_rounded),
            onPressed: chapter?.next == null ? null : () => _goTo(chapter!.next!),
          ),
          IconButton(
            tooltip: 'Go to verse',
            icon: const Icon(Icons.format_list_numbered_rounded),
            onPressed: chapter == null ? null : () => _pickVerse(chapter, now),
          ),
        ],
      ),
      body: chapterAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(e.toString(), textAlign: TextAlign.center),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: () => ref.invalidate(chapterProvider(_ref)),
                  child: const Text('Retry'),
                ),
              ],
            ),
          ),
        ),
        data: (chapter) => ScrollablePositionedList.builder(
          key: PageStorageKey('$_book-$_chapter'),
          itemScrollController: _scroll,
          itemPositionsListener: _positions,
          padding: const EdgeInsets.symmetric(vertical: 12),
          itemCount: chapter.verses.length,
          itemBuilder: (context, i) {
            final verse = chapter.verses[i];
            final active =
                now != null && now.isChapter(_book, _chapter) && now.verse == verse.number;
            return VerseTile(
              verse: verse,
              active: active,
              onTap: () => ref
                  .read(playerControllerProvider.notifier)
                  .playFromVerse(_book, _chapter, verse.number),
            );
          },
        ),
      ),
      bottomNavigationBar: chapter == null ? null : PlayerBar(chapter: chapter),
    );
  }
}
