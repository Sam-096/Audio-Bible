/// Immutable domain models mirroring the API's JSON.
library;

class Book {
  const Book({
    required this.code,
    required this.position,
    required this.testament,
    required this.nameTe,
    required this.nameEn,
    required this.chapterCount,
    required this.availableChapters,
  });

  factory Book.fromJson(Map<String, dynamic> json) => Book(
        code: json['code'] as String,
        position: json['position'] as int,
        testament: json['testament'] as String,
        nameTe: json['name_te'] as String,
        nameEn: json['name_en'] as String,
        chapterCount: json['chapter_count'] as int,
        availableChapters: (json['available_chapters'] as List<dynamic>).cast<int>(),
      );

  final String code;
  final int position;
  final String testament;
  final String nameTe;
  final String nameEn;
  final int chapterCount;
  final List<int> availableChapters;

  bool get isOldTestament => testament == 'OT';
  bool get hasContent => availableChapters.isNotEmpty;
  bool isChapterAvailable(int chapter) => availableChapters.contains(chapter);
}

class Verse {
  const Verse({required this.number, required this.text});

  factory Verse.fromJson(Map<String, dynamic> json) =>
      Verse(number: json['number'] as int, text: json['text'] as String);

  final int number;
  final String text;
}

class Chapter {
  const Chapter({
    required this.bookCode,
    required this.bookNameTe,
    required this.number,
    required this.verses,
    this.previous,
    this.next,
  });

  factory Chapter.fromJson(Map<String, dynamic> json) => Chapter(
        bookCode: json['book_code'] as String,
        bookNameTe: json['book_name_te'] as String,
        number: json['number'] as int,
        previous: json['previous'] as int?,
        next: json['next'] as int?,
        verses: (json['verses'] as List<dynamic>)
            .map((v) => Verse.fromJson(v as Map<String, dynamic>))
            .toList(growable: false),
      );

  final String bookCode;
  final String bookNameTe;
  final int number;
  final List<Verse> verses;
  final int? previous;
  final int? next;

  String get title => '$bookNameTe $number';
}

/// Value-equal reference to a chapter (Dart records compare structurally).
typedef ChapterRef = ({String book, int chapter});
