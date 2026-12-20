import { Modal, Notice, Platform } from 'obsidian';
import type { App, Editor } from 'obsidian';
import { insertChanges, newId, parse, serializeNote, threadRemoveChanges } from '../../skill/doc-iterate/ccformat.mjs';
import type { Change, Form, Note, Thread, UserKind } from '../../skill/doc-iterate/ccformat.mjs';
import { enterAction, saveHint } from './keys';
import { place, splitQuote } from './placement';
import type { Settings } from './settings';

export type Target = { type: 'new'; from: number; to: number; text: string; form: Form } | { type: 'edit'; id: string };

const KINDS: { kind: UserKind; label: string; desc: string }[] = [
  { kind: 'question', label: 'Question', desc: 'Claude answers in chat' },
  { kind: 'comment', label: 'Comment', desc: 'Claude edits the note' },
  { kind: 'research', label: 'Research', desc: 'Claude investigates and adds sourced findings' },
];

const quoteOf = (t: Thread, n: Note) => (t.anchor.point && n === t.anchor.notes[0] ? splitQuote(n.body)?.prefix ?? '' : '');
const labelOf = (k: string) => KINDS.find((x) => x.kind === k)?.label ?? k;
const clip = (s: string, n: number) => (Array.from(s).length > n ? Array.from(s).slice(0, n).join('') + '…' : s);

function apply(doc: string, changes: Change[]): string {
  let out = '', p = 0;
  for (const c of changes) {
    out += doc.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + doc.slice(p);
}

export function planSave(doc: string, target: Target, kind: UserKind, body: string): Change[] | string {
  if (target.type === 'edit') {
    const t = parse(doc).threads.find((x) => x.id === target.id);
    if (!t) return 'the comment changed while this window was open';
    const last = t.anchor.notes[t.anchor.notes.length - 1];
    if (last.kind === 'reply') return insertChanges(doc, { type: 'existing', thread: t }, kind, body);
    return [{ from: last.from, to: last.to, insert: serializeNote(t.id, kind, quoteOf(t, last) + body) }];
  }
  let { from, to } = target;
  if (doc.slice(from, to) !== target.text) {
    from = doc.indexOf(target.text);
    if (from < 0 || doc.indexOf(target.text, from + 1) >= 0) return 'the selected text changed while this window was open';
    to = from + target.text.length;
  }
  const p = place(doc, from, to, target.form);
  if (!p || p.type === 'existing') return 'another comment now covers the selection';
  const id = newId(doc);
  const changes = insertChanges(doc, p, kind, body, id);
  const after = parse(apply(doc, changes));
  if (!after.threads.some((x) => x.id === id) || after.malformed.length > parse(doc).malformed.length) {
    return 'it would land inside a code block or another region that comments cannot live in';
  }
  return changes;
}

/** Why a new comment can't go at target, or null when one fits. A note is one line whatever its body, so a stand-in body tests the fit. */
export function newCommentRefusal(doc: string, target: Extract<Target, { type: 'new' }>): string | null {
  const plan = planSave(doc, target, 'comment', 'x');
  return typeof plan === 'string' ? plan : null;
}

export function planRemove(doc: string, id: string): Change[] | string {
  const t = parse(doc).threads.find((x) => x.id === id);
  return t ? threadRemoveChanges(doc, t) : 'the comment changed while this window was open';
}

export function applyPlan(editor: Editor, plan: Change[]) {
  editor.transaction({ changes: plan.map((c) => ({ from: editor.offsetToPos(c.from), to: editor.offsetToPos(c.to), text: c.insert })) }, 'claude-code-comments');
}

export class CommentModal extends Modal {
  private kind: UserKind;
  private editing = false;
  private ta!: HTMLTextAreaElement;

  constructor(app: App, private editor: Editor, private target: Target, private settings: Settings, private onKind: (k: UserKind) => void) {
    super(app);
    this.kind = settings.lastKind;
    this.shouldRestoreSelection = false;
  }

  onOpen() {
    const { contentEl } = this;
    this.modalEl.addClass('ccc-modal');
    const target = this.target;
    const t = target.type === 'edit' ? parse(this.editor.getValue()).threads.find((x) => x.id === target.id) : undefined;
    const last = t?.anchor.notes[t.anchor.notes.length - 1];
    const own = last && last.kind !== 'reply' ? last : undefined;
    this.editing = !!own;
    if (own) this.kind = own.kind as UserKind;

    this.setTitle(t ? 'Edit Claude Code comment' : 'Claude Code comment');
    const quote = target.type === 'new' ? target.text : t ? t.anchor.text ?? splitQuote(t.anchor.notes[0].body)?.text ?? '' : '';
    contentEl.createDiv({ cls: 'ccc-quote', text: clip(quote.trim(), 200) });

    if (t) {
      const list = contentEl.createDiv({ cls: 'ccc-notes' });
      for (const n of t.anchor.notes) {
        if (n === own) continue;
        const row = list.createDiv({ cls: `ccc-note${n.kind === 'reply' ? ' ccc-note-claude' : ''}` });
        row.createDiv({ cls: 'ccc-note-who', text: n.kind === 'reply' ? 'Claude' : `You · ${labelOf(n.kind)}` });
        row.createDiv({ cls: 'ccc-note-body', text: n.body.slice(quoteOf(t, n).length) });
      }
      if (!list.childElementCount) list.remove();
    }

    const group = contentEl.createDiv({ cls: 'ccc-kinds', attr: { role: 'group', 'aria-label': 'Kind' } });
    const buttons = KINDS.map(({ kind, label, desc }) => {
      const b = group.createEl('button', { cls: 'ccc-kind', attr: { type: 'button', 'data-kind': kind } });
      b.createSpan({ cls: 'ccc-kind-label', text: label });
      b.createSpan({ cls: 'ccc-kind-desc', text: desc });
      b.addEventListener('click', (evt) => {
        this.kind = kind;
        sync();
        if (evt.detail > 0) this.ta.focus();
      });
      return b;
    });
    const sync = () => buttons.forEach((b, i) => {
      b.setAttr('aria-pressed', KINDS[i].kind === this.kind);
      b.toggleClass('is-active', KINDS[i].kind === this.kind);
    });
    sync();

    const placeholder = !t ? 'What should Claude do?' : own ? '' : 'Follow up on Claude’s reply';
    this.ta = contentEl.createEl('textarea', { cls: 'ccc-textarea', attr: { rows: 4, placeholder } });
    this.ta.value = own && t ? own.body.slice(quoteOf(t, own).length) : '';

    const footer = contentEl.createDiv({ cls: 'ccc-footer' });
    footer.createSpan({ cls: 'ccc-hint', text: saveHint(this.settings.saveKey, Platform.isMacOS) });
    const actions = footer.createDiv({ cls: 'ccc-actions' });
    if (t) actions.createEl('button', { cls: 'mod-warning ccc-remove', text: 'Remove' }).addEventListener('click', () => this.remove());
    actions.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
    const save = actions.createEl('button', { cls: 'mod-cta ccc-save', text: !t ? 'Add comment' : own ? 'Save' : 'Add follow-up' });
    save.addEventListener('click', () => this.save());
    const syncSave = () => (save.disabled = !this.ta.value.trim());
    this.ta.addEventListener('input', syncSave);
    syncSave();

    // Ctrl/Cmd+Enter anywhere in the window goes through the scope. It always consumes the key, even when it does
    // nothing (None on a button, or an IME composition), so the app's own Mod+Enter hotkey never reaches the editor
    // behind. Plain Enter counts only in the textarea, so a focused button still clicks.
    const onEnter = (evt: KeyboardEvent): boolean => {
      const action = enterAction(evt, this.settings.saveKey, Platform.isMacOS);
      if (action === 'save') this.save();
      else if (action === 'newline' && evt.target === this.ta) this.typeNewline();
      return action === null;
    };
    this.scope.register(['Mod'], 'Enter', (evt) => {
      onEnter(evt);
      return false;
    });
    this.ta.addEventListener('keydown', (evt) => {
      if (evt.key !== 'Enter' || evt.ctrlKey || evt.metaKey || onEnter(evt)) return;
      evt.preventDefault();
    });
    window.setTimeout(() => {
      this.ta.focus();
      this.ta.setSelectionRange(this.ta.value.length, this.ta.value.length);
    }, 0);
  }

  onClose() {
    this.contentEl.empty();
    this.editor.focus();
  }

  private save() {
    const body = this.ta.value;
    if (!body.trim()) return;
    if (this.commit(planSave(this.editor.getValue(), this.target, this.kind, body), body) && !this.editing) this.onKind(this.kind);
  }

  /** A newline at the caret as if typed: one undo step, and the input event fires. */
  private typeNewline() {
    const ta = this.ta;
    if (ta.ownerDocument.execCommand('insertText', false, '\n')) return;
    ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input'));
  }

  private remove() {
    if (this.target.type === 'edit') this.commit(planRemove(this.editor.getValue(), this.target.id), null);
  }

  private commit(plan: Change[] | string, body: string | null): boolean {
    if (typeof plan === 'string') {
      this.close();
      if (body) void navigator.clipboard.writeText(body);
      new Notice(`Claude Code comment not saved: ${plan}.${body ? ' Your text is on the clipboard.' : ''}`);
      return false;
    }
    const ed = this.editor;
    applyPlan(ed, plan);
    const shift = plan.reduce((d, c) => d + c.insert.length - (c.to - c.from), 0);
    ed.setCursor(ed.offsetToPos(plan[plan.length - 1].to + shift));
    this.close();
    return true;
  }
}
