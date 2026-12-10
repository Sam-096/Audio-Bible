import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:speak_lord/features/bible_reader/data/models/bible_models.dart';
import 'package:speak_lord/features/bible_reader/presentation/providers/bible_providers.dart';
import 'package:speak_lord/features/bible_reader/presentation/screens/books_screen.dart';

const _books = [
  Book(
    code: 'GEN',
    position: 1,
    testament: 'OT',
    nameTe: 'ఆదికాండము',
    nameEn: 'Genesis',
    chapterCount: 50,
    availableChapters: [],
  ),
  Book(
    code: 'PSA',
    position: 19,
    testament: 'OT',
    nameTe: 'కీర్తనల గ్రంథము',
    nameEn: 'Psalms',
    chapterCount: 150,
    availableChapters: [23],
  ),
  Book(
    code: 'JHN',
    position: 43,
    testament: 'NT',
    nameTe: 'యోహాను సువార్త',
    nameEn: 'John',
    chapterCount: 21,
    availableChapters: [1],
  ),
];

Widget _app() => ProviderScope(
      overrides: [booksProvider.overrideWith((ref) async => _books)],
      child: const MaterialApp(home: BooksScreen()),
    );

void main() {
  testWidgets('shows Old Testament books and filters by search', (tester) async {
    await tester.pumpWidget(_app());
    await tester.pumpAndSettle();

    expect(find.text('ఆదికాండము'), findsOneWidget);
    expect(find.text('కీర్తనల గ్రంథము'), findsOneWidget);
    expect(find.text('యోహాను సువార్త'), findsNothing); // on the NT tab

    await tester.enterText(find.byType(SearchBar), 'psal');
    await tester.pumpAndSettle();
    expect(find.text('ఆదికాండము'), findsNothing);
    expect(find.text('కీర్తనల గ్రంథము'), findsOneWidget);
  });

  testWidgets('chapter picker enables only loaded chapters', (tester) async {
    await tester.pumpWidget(_app());
    await tester.pumpAndSettle();

    await tester.tap(find.text('కీర్తనల గ్రంథము'));
    await tester.pumpAndSettle();

    final ch23 = tester.widget<FilledButton>(find.widgetWithText(FilledButton, '23'));
    final ch1 = tester.widget<FilledButton>(find.widgetWithText(FilledButton, '1'));
    expect(ch23.onPressed, isNotNull);
    expect(ch1.onPressed, isNull);
  });
}
