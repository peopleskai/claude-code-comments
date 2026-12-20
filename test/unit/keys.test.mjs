// U9: the "Save comment with" setting (DESIGN §2.1): which Enter saves, which types a newline, and the hint, per platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enterAction, saveHint } from '../../plugin/src/keys.ts';
import { parseSettings } from '../../plugin/src/settings.ts';

const ev = (mods = '', extra = {}) => ({
  key: 'Enter', keyCode: 13, isComposing: false,
  shiftKey: mods.includes('shift'), altKey: mods.includes('alt'), ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('meta'),
  ...extra,
});

// What each key does on Windows/Linux (Mod is Ctrl) and macOS (Mod is Cmd). null leaves it to the textarea: a newline.
const TABLE = {
  enter: { Enter: 'save', 'Shift+Enter': null, 'Mod+Enter': 'save' },
  'mod-enter': { Enter: null, 'Shift+Enter': null, 'Mod+Enter': 'save' },
  none: { Enter: null, 'Shift+Enter': null, 'Mod+Enter': 'newline' },
};

for (const mac of [false, true]) {
  const mod = mac ? 'meta' : 'ctrl', other = mac ? 'ctrl' : 'meta';
  test(`U9 the save key table holds (${mac ? 'macOS' : 'Windows'})`, () => {
    for (const [saveKey, want] of Object.entries(TABLE)) {
      assert.equal(enterAction(ev(), saveKey, mac), want.Enter, `${saveKey} Enter`);
      assert.equal(enterAction(ev('shift'), saveKey, mac), want['Shift+Enter'], `${saveKey} Shift+Enter`);
      assert.equal(enterAction(ev(mod), saveKey, mac), want['Mod+Enter'], `${saveKey} Mod+Enter`);
    }
  });

  test(`U9 IME composition, other modifiers and other keys never save (${mac ? 'macOS' : 'Windows'})`, () => {
    for (const saveKey of Object.keys(TABLE)) {
      for (const mods of ['', mod]) {
        assert.equal(enterAction(ev(mods, { isComposing: true }), saveKey, mac), null, `${saveKey} ${mods} composing`);
        assert.equal(enterAction(ev(mods, { keyCode: 229 }), saveKey, mac), null, `${saveKey} ${mods} keyCode 229`);
      }
      assert.equal(enterAction(ev('alt'), saveKey, mac), null, `${saveKey} Alt+Enter`);
      assert.equal(enterAction(ev(other), saveKey, mac), null, `${saveKey} ${other}+Enter is not Mod here`);
      assert.equal(enterAction(ev(`${mod} shift`), saveKey, mac), null, `${saveKey} Mod+Shift+Enter`);
      assert.equal(enterAction(ev('', { key: 'a', keyCode: 65 }), saveKey, mac), null, `${saveKey} a`);
    }
  });

  test(`U9 the hint names the keys of the setting (${mac ? 'macOS' : 'Windows'})`, () => {
    assert.match(saveHint('enter', mac), /^Enter to save · Shift\+Enter for a new line · Esc to cancel$/);
    assert.equal(saveHint('mod-enter', mac), `${mac ? '⌘' : 'Ctrl'}+Enter to save · Esc to cancel`);
    assert.doesNotMatch(saveHint('none', mac), /to save/);
  });
}

test('U9 data.json: missing or unknown values fall back to the defaults, and known ones are kept', () => {
  const defaults = { lastKind: 'comment', criticMarkup: false, saveKey: 'enter' };
  assert.deepEqual(parseSettings(null), defaults);
  assert.deepEqual(parseSettings({ lastKind: 'research' }), { ...defaults, lastKind: 'research' });
  assert.deepEqual(parseSettings({ lastKind: 'reply', criticMarkup: 'yes', saveKey: 'shift-enter' }), defaults);
  assert.deepEqual(parseSettings({ lastKind: 'question', criticMarkup: true, saveKey: 'none' }), { lastKind: 'question', criticMarkup: true, saveKey: 'none' });
});
