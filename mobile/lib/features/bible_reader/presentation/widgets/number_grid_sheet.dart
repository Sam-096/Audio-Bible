import 'package:flutter/material.dart';

/// Bottom sheet with a grid of numbers (chapters or verses). Returns the tapped number.
Future<int?> showNumberGridSheet(
  BuildContext context, {
  required String title,
  required int count,
  bool Function(int n)? isEnabled,
  int? highlighted,
}) {
  return showModalBottomSheet<int>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (context) => DraggableScrollableSheet(
      expand: false,
      initialChildSize: count > 40 ? 0.75 : 0.5,
      minChildSize: 0.3,
      maxChildSize: 0.95,
      builder: (context, scrollController) {
        final scheme = Theme.of(context).colorScheme;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
              child: Text(title, style: Theme.of(context).textTheme.titleLarge),
            ),
            Expanded(
              child: GridView.builder(
                controller: scrollController,
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
                gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                  maxCrossAxisExtent: 64,
                  mainAxisSpacing: 8,
                  crossAxisSpacing: 8,
                ),
                itemCount: count,
                itemBuilder: (context, i) {
                  final n = i + 1;
                  final enabled = isEnabled?.call(n) ?? true;
                  final selected = n == highlighted;
                  return FilledButton.tonal(
                    style: FilledButton.styleFrom(
                      padding: EdgeInsets.zero,
                      backgroundColor: selected ? scheme.primary : null,
                      foregroundColor: selected ? scheme.onPrimary : null,
                    ),
                    onPressed: enabled ? () => Navigator.of(context).pop(n) : null,
                    child: Text('$n'),
                  );
                },
              ),
            ),
          ],
        );
      },
    ),
  );
}
