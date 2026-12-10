import 'package:flutter/material.dart';

import '../../data/models/bible_models.dart';

class VerseTile extends StatelessWidget {
  const VerseTile({super.key, required this.verse, required this.active, required this.onTap});

  final Verse verse;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Semantics(
      selected: active,
      button: true,
      hint: 'Play from this verse',
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOut,
        margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
        decoration: BoxDecoration(
          color: active ? scheme.primaryContainer : Colors.transparent,
          borderRadius: BorderRadius.circular(14),
          border: Border(
            left: BorderSide(color: active ? scheme.primary : Colors.transparent, width: 4),
          ),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 14, 10),
            child: Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: '${verse.number}  ',
                    style: theme.textTheme.labelLarge?.copyWith(
                      color: scheme.primary,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  TextSpan(
                    text: verse.text,
                    style: theme.textTheme.bodyLarge?.copyWith(
                      color: active ? scheme.onPrimaryContainer : scheme.onSurface,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
