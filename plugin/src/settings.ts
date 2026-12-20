import type { Form, UserKind } from '../../skill/doc-iterate/ccformat.mjs';

export type SaveKey = 'enter' | 'mod-enter' | 'none';
export const SAVE_KEYS: readonly SaveKey[] = ['enter', 'mod-enter', 'none'];

export interface Settings {
  lastKind: UserKind;
  criticMarkup: boolean;
  saveKey: SaveKey;
}

const USER_KINDS: readonly UserKind[] = ['question', 'comment', 'research'];

export function parseSettings(data: unknown): Settings {
  const d = (typeof data === 'object' && data ? data : {}) as Record<string, unknown>;
  return {
    lastKind: USER_KINDS.find((k) => k === d.lastKind) ?? 'comment',
    criticMarkup: d.criticMarkup === true,
    saveKey: SAVE_KEYS.find((k) => k === d.saveKey) ?? 'enter',
  };
}

export const formOf = (s: Settings): Form => (s.criticMarkup ? 'critic' : 'plain');
