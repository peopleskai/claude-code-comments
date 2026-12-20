// Claude Code Comments: highlight text, leave a question, comment or research note inline, and hand the note to /doc-iterate.
import { FileSystemAdapter, MarkdownView, Notice, Plugin, debounce } from 'obsidian';
import type { Editor } from 'obsidian';
import { parse } from '../../skill/doc-iterate/ccformat.mjs';
import type { Form } from '../../skill/doc-iterate/ccformat.mjs';
import { commentHighlighter } from './cm6';
import { CommentModal, planRemove, planSave } from './modal';
import type { Target } from './modal';
import { place } from './placement';
import { formOf, parseSettings } from './settings';
import { CommentSettingTab } from './settings-tab';
import type { Settings } from './settings';

function targetAt(editor: Editor, form: Form): Target | null {
  const doc = editor.getValue();
  const from = editor.posToOffset(editor.getCursor('from'));
  const to = editor.posToOffset(editor.getCursor('to'));
  const p = place(doc, from, to, form);
  if (!p) return null;
  if (p.type === 'existing') return { type: 'edit', id: p.thread.id };
  const text = doc.slice(from, to);
  return text.trim() ? { type: 'new', from, to, text } : null;
}

export default class ClaudeCodeComments extends Plugin {
  settings!: Settings;
  private statusEl!: HTMLElement;

  async onload() {
    this.settings = parseSettings(await this.loadData());
    this.addSettingTab(new CommentSettingTab(this.app, this));

    this.addCommand({
      id: 'add-comment',
      name: 'Add Claude Code comment',
      icon: 'message-square-plus',
      hotkeys: [{ modifiers: ['Mod', 'Shift'], key: 'M' }],
      editorCheckCallback: (checking, editor) => {
        const target = targetAt(editor, formOf(this.settings));
        if (!target) return false;
        if (!checking) this.openModal(editor, target);
        return true;
      },
    });
    this.addCommand({
      id: 'copy-doc-iterate',
      name: 'Copy /doc-iterate command',
      icon: 'clipboard-copy',
      checkCallback: (checking) => this.copyActive(checking),
    });
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        const target = targetAt(editor, formOf(this.settings));
        if (!target) return;
        menu.addItem((item) =>
          item
            .setTitle(target.type === 'edit' ? 'Edit Claude Code comment' : 'Claude Code comment')
            .setIcon('message-square-plus')
            .setSection('selection')
            .onClick(() => this.openModal(editor, target)),
        );
        if (target.type === 'edit') {
          menu.addItem((item) =>
            item
              .setTitle('Remove Claude Code comment')
              .setIcon('trash-2')
              .setSection('selection')
              .onClick(() => this.removeAt(editor, target.id)),
          );
        }
      }),
    );
    this.addCommand({
      id: 'remove-comment',
      name: 'Remove Claude Code comment',
      icon: 'trash-2',
      editorCheckCallback: (checking, editor) => {
        const target = targetAt(editor, formOf(this.settings));
        if (target?.type !== 'edit') return false;
        if (!checking) this.removeAt(editor, target.id);
        return true;
      },
    });

    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass('mod-clickable');
    this.statusEl.setAttr('aria-label', 'Copy /doc-iterate command');
    this.registerDomEvent(this.statusEl, 'click', () => this.copyActive(false));
    const refresh = debounce(() => this.refreshStatus(), 100, true);
    this.registerEditorExtension(commentHighlighter(refresh));
    this.registerEvent(this.app.workspace.on('active-leaf-change', refresh));
    this.app.workspace.onLayoutReady(() => this.refreshStatus());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private openModal(editor: Editor, target: Target) {
    const doc = editor.getValue();
    if (target.type === 'new') {
      const refused = planSave(doc, target, 'comment', 'x', formOf(this.settings));
      if (typeof refused === 'string') {
        new Notice(`Can't add a Claude Code comment here: ${refused}.`);
        return;
      }
    } else {
      const from = editor.posToOffset(editor.getCursor('from'));
      const to = editor.posToOffset(editor.getCursor('to'));
      if (parse(doc).threads.filter((t) => from <= t.anchor.to && to >= t.anchor.from).length > 1) {
        new Notice('The selection touches more than one Claude Code comment. Editing the first one.');
      }
    }
    new CommentModal(this.app, editor, target, this.settings, (kind) => {
      this.settings.lastKind = kind;
      void this.saveSettings();
    }).open();
  }

  private removeAt(editor: Editor, id: string) {
    const plan = planRemove(editor.getValue(), id);
    if (typeof plan === 'string') {
      new Notice(`Can't remove the Claude Code comment: ${plan}.`);
      return;
    }
    editor.transaction({ changes: plan.map((c) => ({ from: editor.offsetToPos(c.from), to: editor.offsetToPos(c.to), text: c.insert })) }, 'claude-code-comments');
  }

  private copyActive(checking: boolean): boolean {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const adapter = this.app.vault.adapter;
    if (!view?.file || !(adapter instanceof FileSystemAdapter)) return false;
    if (!checking) {
      const file = view.file;
      void (async () => {
        await view.save();
        await navigator.clipboard.writeText(`/doc-iterate "${adapter.getFullPath(file.path)}"`);
        new Notice('Copied: paste into Claude Code');
      })();
    }
    return true;
  }

  private refreshStatus() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const threads = view ? parse(view.getViewData()).threads : [];
    const waiting = threads.filter((t) => t.status === 'waiting').length;
    this.statusEl.setText(`Claude: ${threads.length - waiting} open · ${waiting} waiting`);
    this.statusEl.toggle(threads.length > 0);
  }
}
