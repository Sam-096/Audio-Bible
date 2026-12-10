/// Server playlist entry for one verse.
class VerseAudio {
  const VerseAudio({
    required this.verse,
    required this.status,
    required this.cacheKey,
    this.url,
    this.durationMs,
  });

  factory VerseAudio.fromJson(Map<String, dynamic> json) => VerseAudio(
        verse: json['verse'] as int,
        status: json['status'] as String,
        cacheKey: json['cache_key'] as String,
        url: json['url'] as String?,
        durationMs: json['duration_ms'] as int?,
      );

  final int verse;
  final String status; // pending | processing | ready | failed
  final String cacheKey;
  final String? url;
  final int? durationMs;

  bool get isReady => status == 'ready' && url != null;
  bool get isFailed => status == 'failed';
}

class ChapterAudio {
  const ChapterAudio({required this.complete, required this.verses});

  factory ChapterAudio.fromJson(Map<String, dynamic> json) => ChapterAudio(
        complete: json['complete'] as bool,
        verses: (json['verses'] as List<dynamic>)
            .map((v) => VerseAudio.fromJson(v as Map<String, dynamic>))
            .toList(growable: false),
      );

  final bool complete;
  final List<VerseAudio> verses;
}

/// A verse whose audio is on disk and ready to play.
class PreparedVerse {
  const PreparedVerse({required this.verse, required this.filePath, this.durationMs});
  final int verse;
  final String filePath;
  final int? durationMs;
}

/// A whole chapter, fully cached locally.
class PreparedChapter {
  const PreparedChapter({
    required this.bookCode,
    required this.bookNameTe,
    required this.chapter,
    required this.verses,
    this.previous,
    this.next,
  });

  final String bookCode;
  final String bookNameTe;
  final int chapter;
  final int? previous;
  final int? next;
  final List<PreparedVerse> verses;
}

/// What is playing right now, derived from the current media item.
class NowPlaying {
  const NowPlaying({required this.book, required this.chapter, required this.verse});
  final String book;
  final int chapter;
  final int verse;

  bool isChapter(String b, int c) => book == b && chapter == c;
}
