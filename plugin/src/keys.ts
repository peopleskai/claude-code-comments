// keys: what Enter does in the comment window, per the "Save comment with" setting (DESIGN §2.1). Pure: no obsidian import.
import type { SaveKey } from './settings';

export interface KeyLike {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

/**
 * 'save' saves the comment, 'newline' types a newline by hand (Ctrl/Cmd+Enter types none by itself), and null leaves the
 * key to the browser: Shift+Enter and, unless Enter saves, plain Enter add a newline there. An IME composition never saves.
 */
export function enterAction(e: KeyLike, saveKey: SaveKey, mac: boolean): 'save' | 'newline' | null {
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.altKey) return null;
  const mod = mac ? e.metaKey : e.ctrlKey, other = mac ? e.ctrlKey : e.metaKey;
  if (other || e.shiftKey) return null;
  if (mod) return saveKey === 'none' ? 'newline' : 'save';
  return saveKey === 'enter' ? 'save' : null;
}

export function saveHint(saveKey: SaveKey, mac: boolean): string {
  const mod = mac ? '⌘' : 'Ctrl';
  if (saveKey === 'enter') return 'Enter to save · Shift+Enter for a new line · Esc to cancel';
  if (saveKey === 'mod-enter') return `${mod}+Enter to save · Esc to cancel`;
  return 'Enter for a new line · Esc to cancel';
}
