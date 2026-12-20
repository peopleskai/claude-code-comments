# Claude Code Comments

Review a Markdown note in Obsidian the way you review a document: highlight text and leave a question, a comment or a research request. Then run `/doc-iterate` in Claude Code. Claude answers the questions in chat, rewrites the text you commented on, and adds research where you asked for it. It never overwrites edits you made since its last pass.

The repo has two parts:

- **An Obsidian plugin** that adds and edits the comments.
- **A Claude Code skill, `/doc-iterate`,** that addresses them.

## How it works

1. **Add a comment.** In Obsidian, select text, then right-click **Add Claude Code comment** or press `Ctrl/Cmd+Shift+M`. Pick a kind and type your note:
   - **Question.** Claude answers it in chat and leaves the text as it is.
   - **Comment.** Claude updates the note to address it.
   - **Research.** Claude looks it up and adds a callout under the text.
2. **Edit or remove a comment.** Right-click a highlighted comment for **Edit Claude Code comment** or **Remove Claude Code comment**.
3. **Address the comments.** In Claude Code, from the vault folder, run:

   ```
   /obsidian-comments:doc-iterate <note>
   ```

   `<note>` can be a path or a note name, the way an Obsidian link gives it. With no note, the skill lists the notes that have open comments. If you installed the skill with the script instead of the plugin, the command is `/doc-iterate`.

Comments live in the note itself as plain Markdown, so they sync and diff like any other text:

```markdown
The plan has ==three phases=={>>cc-a1b2 question: why not two?<<}.
```

Obsidian shows `==three phases==` as a highlight. The `{>>…<<}` part is a CriticMarkup comment, which the plugin styles as a small marker. A setting switches the anchor to CriticMarkup's `{==…==}` form instead.

## Why your edits are safe

`/doc-iterate` needs the vault to be a git repository. It works in two steps:

1. **`start`** commits a checkpoint of the note. It then shows Claude every change you made since the last pass, word by word.
2. **`finish`** checks Claude's edit against the checkpoint before committing it. Claude may change only the text it was asked to address. The check refuses the edit if it:
   - touches text outside a resolved comment's block;
   - drops one of your edits from the last pass;
   - loses a question's text;
   - leaves stray markup behind.

If you type in the note while Claude works, `finish` refuses the edit and Claude starts the pass again on the new text.

## Install

Requirements:

- Obsidian 1.5.1 or later, desktop only.
- Node 20 or later.
- git.
- The vault as a git repository, with at least one commit.

### The Claude Code skill

This repository is a Claude Code plugin marketplace. In Claude Code, run:

```
/plugin marketplace add peopleskai/claude-code-comments
/plugin install obsidian-comments@claude-code-comments
```

Updates come through `/plugin`. While the repository is private, Claude Code uses your own git credentials to clone it. For example, `gh auth login` followed by `gh auth setup-git` sets them up.

### The Obsidian plugin

```sh
npm install
npm run build
node scripts/install.mjs --vault <path to your vault> --plugin-only
```

This copies the plugin into `<vault>/.obsidian/plugins/claude-code-comments`. Then turn it on under **Settings → Community plugins**.

### Without the plugin marketplace

`node scripts/install.mjs --vault <path>` installs both parts. The skill goes into `~/.claude/skills/doc-iterate`, or into `<dir>/doc-iterate` if you pass `--skills <dir>`. `--skill-only` installs just the skill and needs no `--vault`.

## Settings

Open **Settings → Claude Code Comments**:

- **Use CriticMarkup highlights.** Write new anchors as `{==text==}` instead of `==text==`. Existing comments keep their form.
- **Save comment with.** Choose the key that saves a comment: `Enter`, `Ctrl/Cmd+Enter` or none.

## Development

| Command | What it runs |
| --- | --- |
| `npm test` | Unit tests for the format, placement, guard and keys |
| `npm run test:lab` | The skill's git behaviour against throwaway repos |
| `npm run test:e2e` | The plugin in an isolated Obsidian, over the Chrome DevTools Protocol |
| `npm run build` | Type-checks, then bundles `plugin/main.js` |

The e2e run starts its own Obsidian with a separate profile and a throwaway vault. It never touches your own.

## Design

The full design lives in [`docs/DESIGN.md`](docs/DESIGN.md). It covers the comment format, the plugin, the skill's guard and the test plan, plus a log of each review and iteration.

## License

MIT
