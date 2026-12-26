import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import type { Range } from '@codemirror/state';
import { parse } from '../../skill/doc-iterate/ccformat.mjs';

const RAW = Decoration.mark({ class: 'ccc-raw' });

function build(doc: string): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const t of parse(doc).threads) {
    const a = t.anchor;
    if (a.point) {
      ranges.push(RAW.range(a.from, a.to));
      continue;
    }
    const hl = Decoration.mark({ class: `ccc-hl ccc-${t.kind}${t.status === 'waiting' ? ' ccc-waiting' : ''}` });
    ranges.push(RAW.range(a.from, a.textFrom), hl.range(a.textFrom, a.textTo), RAW.range(a.textTo, a.to));
  }
  return Decoration.set(ranges, true);
}

/** Outer decorations wrap Obsidian's highlight spans, so styles.css can clear the spans inside ours. */
export const commentHighlighter = (onDocChange: () => void) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view.state.doc.toString());
      }
      update(u: ViewUpdate) {
        if (!u.docChanged) return;
        this.decorations = build(u.state.doc.toString());
        onDocChange();
      }
    },
    { provide: (plugin) => EditorView.outerDecorations.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none) },
  );
