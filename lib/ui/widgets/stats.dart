import 'package:flutter/widgets.dart';

import '../../core/theme/app_spacing.dart';

/// Lays statistic tiles out in rows that take their natural height.
///
/// This replaces a `GridView.count` with a fixed `childAspectRatio`, which
/// locks every cell's height to a multiple of its width. A stat tile stacks an
/// icon plate, a headline number and a label, and that stack grows taller as
/// the system text scale rises — past a certain setting it no longer fits the
/// locked cell and overflows. The app's response had been to cap text scaling
/// at 1.3x app-wide, which hid this one layout at the cost of overriding an
/// accessibility preference everywhere.
///
/// A row sized to its tallest child cannot overflow vertically, at any text
/// scale, so the cap is no longer needed. [IntrinsicHeight] is what lets the
/// tiles in a row match heights; with two or three children per row its extra
/// layout pass is not a concern.
class StatGrid extends StatelessWidget {
  const StatGrid({
    super.key,
    required this.tiles,
    this.columns = 2,
    this.spacing = AppSpace.md,
  });

  final List<Widget> tiles;

  /// Tiles per row. Short labels and a wide screen can take three.
  final int columns;

  /// Gap between tiles, used both across and down.
  final double spacing;

  @override
  Widget build(BuildContext context) {
    if (tiles.isEmpty) return const SizedBox.shrink();

    final rows = <Widget>[];
    for (var start = 0; start < tiles.length; start += columns) {
      final slice = tiles.sublist(
        start,
        (start + columns).clamp(0, tiles.length),
      );

      final cells = <Widget>[];
      for (var i = 0; i < columns; i++) {
        if (i > 0) cells.add(SizedBox(width: spacing));
        // A short final row keeps its columns aligned with the rows above
        // rather than stretching the last tile across the width.
        cells.add(
          Expanded(child: i < slice.length ? slice[i] : const SizedBox()),
        );
      }

      if (rows.isNotEmpty) rows.add(SizedBox(height: spacing));
      rows.add(
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: cells,
          ),
        ),
      );
    }

    return Column(children: rows);
  }
}
