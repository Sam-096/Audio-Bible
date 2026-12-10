import 'package:flutter_test/flutter_test.dart';
import 'package:speak_lord/core/cache/audio_file_cache.dart';
import 'package:speak_lord/features/audio_player/data/models/audio_models.dart';
import 'package:speak_lord/features/bible_reader/data/models/bible_models.dart';

void main() {
  test('Book parses API JSON', () {
    final book = Book.fromJson({
      'code': 'PSA',
      'position': 19,
      'testament': 'OT',
      'name_te': 'కీర్తనల గ్రంథము',
      'name_en': 'Psalms',
      'chapter_count': 150,
      'available_chapters': [23],
    });
    expect(book.isOldTestament, isTrue);
    expect(book.isChapterAvailable(23), isTrue);
    expect(book.isChapterAvailable(1), isFalse);
  });

  test('Chapter parses verses and navigation', () {
    final chapter = Chapter.fromJson({
      'book_code': 'JHN',
      'book_name_te': 'యోహాను సువార్త',
      'number': 1,
      'verse_count': 1,
      'previous': null,
      'next': 2,
      'verses': [
        {'number': 1, 'text': 'ఆదియందు వాక్యముండెను'},
      ],
    });
    expect(chapter.title, 'యోహాను సువార్త 1');
    expect(chapter.previous, isNull);
    expect(chapter.verses.single.text, startsWith('ఆదియందు'));
  });

  test('ChapterAudio readiness', () {
    final audio = ChapterAudio.fromJson({
      'complete': false,
      'verses': [
        {
          'verse': 1,
          'status': 'ready',
          'url': 'http://x/1.mp3',
          'duration_ms': 1200,
          'cache_key': 'k1'
        },
        {'verse': 2, 'status': 'pending', 'url': null, 'duration_ms': null, 'cache_key': 'k2'},
      ],
    });
    expect(audio.verses.map((v) => v.isReady), [true, false]);
  });

  test('ChapterRef records compare by value (stable provider family keys)', () {
    const ChapterRef a = (book: 'PSA', chapter: 23);
    const ChapterRef b = (book: 'PSA', chapter: 23);
    expect(a, equals(b));
    expect(a.hashCode, b.hashCode);
  });

  test('Audio cache file names are filesystem-safe and deterministic', () {
    const key = 'telugu-bible/PSA/23/1_te-espeak.mp3#0123456789abcdef';
    final name = AudioFileCache.fileNameFor(key);
    expect(name, 'telugu-bible_PSA_23_1_te-espeak.mp3_0123456789abcdef.mp3');
    expect(name, isNot(contains('/')));
    expect(AudioFileCache.fileNameFor(key), name);
  });
}
