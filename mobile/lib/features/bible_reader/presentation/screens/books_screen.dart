import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models/bible_models.dart';
import '../providers/bible_providers.dart';
import '../widgets/number_grid_sheet.dart';
import 'reader_screen.dart';

/// Home: Old/New Testament book lists with search; tap a book to choose a chapter.
class BooksScreen extends ConsumerWidget {
  const BooksScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final books = ref.watch(booksProvider);
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Speak Lord · తెలుగు బైబిల్'),
          bottom: const TabBar(
            tabs: [Tab(text: 'పాత నిబంధన'), Tab(text: 'క్రొత్త నిబంధన')],
          ),
        ),
        body: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
              child: SearchBar(
                hintText: 'పుస్తకం వెతకండి / Search books',
                leading: const Icon(Icons.search),
                elevation: const WidgetStatePropertyAll(0),
                onChanged: (q) => ref.read(bookQueryProvider.notifier).state = q,
              ),
            ),
            Expanded(
              child: books.when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (e, _) => _ErrorView(
                  message: e.toString(),
                  onRetry: () => ref.invalidate(booksProvider),
                ),
                data: (all) => TabBarView(
                  children: [
                    _BookList(books: all.where((b) => b.isOldTestament).toList()),
                    _BookList(books: all.where((b) => !b.isOldTestament).toList()),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _BookList extends ConsumerWidget {
  const _BookList({required this.books});
  final List<Book> books;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final query = ref.watch(bookQueryProvider).trim().toLowerCase();
    final visible = query.isEmpty
        ? books
        : books
            .where(
              (b) =>
                  b.nameTe.contains(query) ||
                  b.nameEn.toLowerCase().contains(query) ||
                  b.code.toLowerCase() == query,
            )
            .toList();
    if (visible.isEmpty) return const Center(child: Text('ఫలితాలు లేవు · No books found'));

    return RefreshIndicator(
      onRefresh: () => ref.refresh(booksProvider.future),
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(vertical: 8),
        itemCount: visible.length,
        separatorBuilder: (_, __) => const Divider(height: 1, indent: 72),
        itemBuilder: (context, i) => _BookTile(book: visible[i]),
      ),
    );
  }
}

class _BookTile extends StatelessWidget {
  const _BookTile({required this.book});
  final Book book;

  Future<void> _pickChapter(BuildContext context) async {
    final chapter = await showNumberGridSheet(
      context,
      title: '${book.nameTe} · అధ్యాయము',
      count: book.chapterCount,
      isEnabled: book.isChapterAvailable,
    );
    if (chapter == null || !context.mounted) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => ReaderScreen(bookCode: book.code, chapter: chapter),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ListTile(
      enabled: book.hasContent,
      leading: CircleAvatar(
        backgroundColor: book.hasContent ? scheme.primaryContainer : scheme.surfaceContainerHighest,
        child: Text('${book.position}', style: Theme.of(context).textTheme.labelMedium),
      ),
      title: Text(book.nameTe),
      subtitle: Text(
        book.hasContent
            ? '${book.nameEn} · ${book.availableChapters.length}/${book.chapterCount} అధ్యాయములు'
            : '${book.nameEn} · త్వరలో (coming soon)',
      ),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => _pickChapter(context),
    );
  }
}

class _ErrorView extends StatelessWidget {
  const _ErrorView({required this.message, required this.onRetry});
  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.cloud_off_rounded, size: 48, color: Theme.of(context).colorScheme.error),
              const SizedBox(height: 12),
              Text(message, textAlign: TextAlign.center),
              const SizedBox(height: 12),
              FilledButton(onPressed: onRetry, child: const Text('Retry')),
            ],
          ),
        ),
      );
}
