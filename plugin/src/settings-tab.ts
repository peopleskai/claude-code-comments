import { PluginSettingTab } from 'obsidian';
import type { SettingDefinitionItem } from 'obsidian';
import type { SaveKey, Settings } from './settings';

/** Obsidian draws these, and reads and saves each key on the plugin's settings. */
export class CommentSettingTab extends PluginSettingTab {
  getSettingDefinitions(): SettingDefinitionItem<keyof Settings>[] {
    return [
      {
        name: 'Use CriticMarkup highlights ({==text==})',
        desc: 'New comments mark their text with CriticMarkup instead of an Obsidian highlight (==text==). Existing comments keep their form.',
        control: { type: 'toggle', key: 'criticMarkup' },
      },
      {
        name: 'Save comment with',
        desc: 'Enter: Enter saves and Shift+Enter adds a new line. Ctrl/Cmd+Enter: Enter adds a new line. None: only the button saves.',
        control: {
          type: 'dropdown',
          key: 'saveKey',
          options: { enter: 'Enter', 'mod-enter': 'Ctrl/Cmd+Enter', none: 'None' } satisfies Record<SaveKey, string>,
        },
      },
    ];
  }
}
