import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/providers.dart';
import '../../data/bible_repository.dart';
import '../../data/models/bible_models.dart';

final bibleRepositoryProvider = Provider<BibleRepository>(
  (ref) => BibleRepository(ref.watch(apiClientProvider), ref.watch(cacheManagerProvider)),
);

final booksProvider = FutureProvider<List<Book>>(
  (ref) => ref.watch(bibleRepositoryProvider).getBooks(),
);

final chapterProvider = FutureProvider.family<Chapter, ChapterRef>(
  (ref, r) => ref.watch(bibleRepositoryProvider).getChapter(r.book, r.chapter),
);

/// Filter text for the book list (matches Telugu name, English name or code).
final bookQueryProvider = StateProvider<String>((ref) => '');
