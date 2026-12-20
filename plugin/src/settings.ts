// settings: the plugin's data.json, parsed once at load (DESIGN §2.1). Pure: no obsidian import; the tab is settings-tab.ts.
import type { Form, UserKind } from '../../skill/doc-iterate/ccformat.mjs';

/** Which key saves in the comment window; keys.ts says what each one does. */
export type SaveKey = 'enter' | 'mod-enter' | 'none';
export const SAVE_KEYS: readonly SaveKey[] = ['enter', 'mod-enter', 'none'];

export interface Settings {
  /** The kind the modal starts on: the last one saved. */
  lastKind: UserKind;
  /** New anchors use CriticMarkup's {==text==} instead of Obsidian's ==text==. */
  criticMarkup: boolean;
  /** The key that saves in the comment window. */
  saveKey: SaveKey;
}

const USER_KINDS: readonly UserKind[] = ['question', 'comment', 'research'];

/** data.json as Obsidian hands it over: any missing or unknown value falls back to its default. */
export function parseSettings(data: unknown): Settings {
  const d = (typeof data === 'object' && data ? data : {}) as Record<string, unknown>;
  return {
    lastKind: USER_KINDS.find((k) => k === d.lastKind) ?? 'comment',
    criticMarkup: d.criticMarkup === true,
    saveKey: SAVE_KEYS.find((k) => k === d.saveKey) ?? 'enter',
  };
}

export const formOf = (s: Settings): Form => (s.criticMarkup ? 'critic' : 'plain');
