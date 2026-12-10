import 'package:flutter/material.dart';

import 'core/theme/app_theme.dart';
import 'features/bible_reader/presentation/screens/books_screen.dart';

class SpeakLordApp extends StatelessWidget {
  const SpeakLordApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Speak Lord',
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        home: const BooksScreen(),
      );
}
