// settings-tab: the plugin's tab in Obsidian's Settings (DESIGN §2.1). Every change saves the whole settings object.
import { PluginSettingTab, Setting } from 'obsidian';
import type { App, Plugin } from 'obsidian';
import { SAVE_KEYS } from './settings';
import type { SaveKey, Settings } from './settings';

type Host = Plugin & { settings: Settings; saveSettings(): Promise<void> };

export class CommentSettingTab extends PluginSettingTab {
  constructor(app: App, private host: Host) {
    super(app, host);
  }

  display() {
    const { containerEl } = this;
    const s = this.host.settings;
    containerEl.empty();
    new Setting(containerEl)
      .setName('Use CriticMarkup highlights ({==text==})')
      .setDesc('New comments mark their text with CriticMarkup instead of an Obsidian highlight (==text==). Existing comments keep their form.')
      .addToggle((t) =>
        t.setValue(s.criticMarkup).onChange(async (v) => {
          s.criticMarkup = v;
          await this.host.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName('Save comment with')
      .setDesc('Enter: Enter saves and Shift+Enter adds a new line. Ctrl/Cmd+Enter: Enter adds a new line. None: only the button saves.')
      .addDropdown((d) =>
        d
          .addOptions({ enter: 'Enter', 'mod-enter': 'Ctrl/Cmd+Enter', none: 'None' } satisfies Record<SaveKey, string>)
          .setValue(s.saveKey)
          .onChange(async (v) => {
            s.saveKey = SAVE_KEYS.find((k) => k === v) ?? 'enter';
            await this.host.saveSettings();
          }),
      );
  }
}
