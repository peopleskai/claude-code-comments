# Claude Code Comments and `/doc-iterate`: design v4

**Goal.** In Obsidian, the user highlights text and adds a typed note (Question, Comment or Research) from the right-click menu or a hotkey. Later, `/doc-iterate` in Claude Code works through every note. Before it changes anything, it uses git to find the edits the user made since Claude last wrote the note, and it never overwrites them.

**Sources.** The research (5 slices) and the arena candidates were working notes and are not in this repo. The review and iteration log is §7. "[V]" marks a fact verified on this PC during research. The code is the `claude-code-comments` repo at b9552aa.

---

## 1. Comment format

### 1.1 Syntax: a highlight plus namespaced CriticMarkup notes, every marker on one line
```
She walked ==slowly to the door=={>>cc-k7f3 comment: make this tenser<<}.
Why {==three phases==}{>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: Phase 2 has a gate.<<}{>>cc-a1b2 question: which gate?<<}

{>>cc-p0p1 comment: &#91;on "npm run build --prod"&#93; explain the flags<<}
```
- A **note** is `{>>cc-<id> <kind>: <body><<}`. The user writes the kinds `question`, `comment` and `research`. Only Claude writes `reply`.
- An **anchor** is an optional highlight followed directly by one or more notes. Every note in an anchor has the same id.
  - An anchor with no highlight is a **point** anchor. It always sits in its own paragraph, and its first note starts with a quote of the selection, `[on "<text>"]`.
  - The highlight has two forms. The plain form `==text==` is Obsidian's own highlight and the default. The CriticMarkup form `{==text==}` is written when the setting **Use CriticMarkup highlights** is on (§2.1).
  - Both forms are parsed, stripped, guarded and removed everywhere. A thread keeps its own form. A follow-up, an edit or a Claude reply never rewrites it.
  - A `==text==` that no `{>>cc-` note follows directly is the **user's own highlight**. It is plain text to us.
- A **thread** is the single anchor that carries a given id.
  - Its kind is the kind of its first note.
  - Its status is `waiting` when its last note is a `reply`, and `open` otherwise.
  - A follow-up from the user reuses the id.
- An **id** is 4 characters from `[a-z0-9]`, drawn with `crypto.getRandomValues`. The plugin draws again while `cc-<id>` already occurs in the note.
- Only notes that start with `{>>cc-` are ours. The user's own CriticMarkup and `==highlights==` are never touched.
- The plain form is the default because Obsidian has no CriticMarkup support. It pairs the `==` runs inside `{==text==}`, so Live Preview shows the highlight wrapped in stray `{` and `}` (measured in the E6 and E12 screenshots). `==text==` renders as a clean highlight.

### 1.2 Grammar, encoding, masking and strip
```js
// build fresh RegExp objects per call
NOTE  = /\{>>cc-([a-z0-9]{4}) (question|comment|research|reply): ((?:(?!<<\})[^\n])*)<<\}/g
RUN   = /(?:\{==((?:(?!\{==|==\})[^\n])+)==\}|==((?:(?!==)[^\n])+)==)?((?:\{>>cc-[a-z0-9]{4} [a-z]+: (?:(?!<<\})[^\n])*<<\})+)/g
        // groups: 1 CriticMarkup text, 2 plain text, 3 the notes. The CriticMarkup branch is tried first.
LOOSE = /\{>>cc-/g     // a hit outside every NOTE match is malformed
```
- **Body encoding** is lossless and uses HTML entities.
  - `encode` replaces `&` first with `&amp;`, then `<` with `&lt;`, `>` with `&gt;`, `%` with `&#37;`, `$` with `&#36;`, `[` with `&#91;`, `]` with `&#93;`, `=` with `&#61;`, `~` with `&#126;`, `|` with `&#124;`, `` ` `` with `&#96;`, and a newline with `<br>`.
  - `decode` is one regex pass over `&(amp|lt|gt|#\d+);|<br>`, so `&amp;lt;` decodes to `&lt;`, not `<`.
  - A body can never contain `<<}`. Its `|` never splits a table cell, and its syntax never renders.
  - The helper always gives Claude decoded bodies.
- **Masking.** Before matching, `mask` blanks frontmatter, fenced code, indented code blocks, `$$` blocks, `%%` blocks and inline code spans. A note that documents the format, such as this file saved in the vault, yields no threads.
  - A fence opens at any indent, or after `>` and list markers. A fence in a quote closes at the same quote depth or ends with the quote. A fence opened on a list-marker line ends with its list item.
  - Overlapping ranges are merged, so `mask` returns disjoint ranges. A `%%` span can hold a fence, for example.
  - Every line regex that ends in `$` allows a `\r` before it, so a CRLF note masks and parses like its LF copy.
- **Blocks.** `blockStart` and `blockEnd` give the block that holds an offset: a paragraph, a list item, a table, a fence or other masked block, or a heading line. A `>` quote or callout line and a non-quote line next to it are separate blocks.
- **Point anchors.** The plugin inserts `"\n\n" + indent + RUN` at the end of the first block, starting from the selection's own, that a blank line or EOF follows.
  - An anchor right after a block that runs straight into the next line would change that line's type. A `---` under the anchor would make it a setext heading, and a table or a `2.` list after it would become paragraph text.
  - `indent` is the content indent of the list item that holds the block's last line, or `""`. A lazy continuation line uses the item its block starts with. A quote line or a thematic break is no list item, but its leading spaces still find the item it sits in.
- **`strip(doc)`** returns `{text, map}`. It does three things.
  1. It removes each `\n\n[ \t]*<point RUN>` that ends a line. This is the exact inverse of the insertion.
  2. It removes any other point RUN that is alone on a line, together with its line.
  3. It replaces every other RUN with its highlight text.
  - `map` takes a stripped offset back to the raw offset.
  - **Invariant (property-tested):** `strip(insert(doc, sel, kind, body)).text === doc`.

### 1.3 Placement
`place(doc, from, to, form)` in `placement.ts` is pure. It returns one of these:
- `inline`: `{from, to, form}` after trimming.
- `point`: `{afterOffset, indent, quote}` (§1.2). The quote is `&#91;on "<first 80 chars>"&#93; `, encoded. A `"` or `\` in the text gets a backslash before it, so `splitQuote` reads back a quote that holds `"]`.
- `existing`: `{thread}`.
- `null`: no selection and no anchor at the cursor.

The line checks skip the line's container prefixes: any number of `>`, callout headers, list and task markers and footnote labels, in any order.

| Case | Result |
|---|---|
| Within one line, outside every masked region, both ends outside inline syntax (`[[…]]`, `![[…]]`, `[…](…)`, `[^n]`, `` `…` ``, `$…$`, `<tag>`, `#tag`, URLs), on a line that is not a heading, setext text, thematic break or embed-only line, outside every table, clear of the user's own CriticMarkup, and with `==` that pair (next row) | `inline`. Trim whitespace. Clamp the start past the container prefixes. Exclude a trailing ` ^block-id`. |
| Any other non-empty selection (multi-line, heading, thematic break, code, frontmatter, any table cell, inside inline syntax, touching CriticMarkup) | `point` (§1.2). No anchor goes inside a table, because Obsidian's table editor re-pads every column when a cell changes. |
| The anchor's two `==` would not pair with each other. Obsidian pairs `==` left to right, and a backslash escapes the next character. In both forms the selection may not hold `==`, start or end with `=`, have an escaped closer, cross a `*`, `_`, `~` or backtick run with no partner of the same length, or hold an unbalanced `[[` or `]]`. An odd number of unescaped `==` may not come before it in its block, counted from the quote's start too when the block is a lazy continuation of one. In the plain form it also may not touch a `=` on either side or have an escaped opener. | `point`. Otherwise our `==` would pair with the user's and shift both highlights. |
| A non-empty selection that overlaps a `cc` anchor by at least one character | `existing` for the first such anchor. If it overlaps more than one, a Notice says the first is edited. A selection that only touches an anchor's edge starts a new comment. |
| No selection | The thread whose anchor holds or touches the cursor. Otherwise the commands are unavailable. |

---

## 2. Plugin `claude-code-comments`

### 2.1 UX
- **Add a comment.** Select text, then right-click and choose **Claude Code comment** (menu section `selection`), or press **Ctrl/Cmd+Shift+M**.
  - The default hotkey ships because the user asked for one. Remove it before any store submission. The user can rebind it in **Settings > Hotkeys**.
  - Both routes run the command `claude-code-comments:add-comment` ("Add Claude Code comment"). Its `editorCheckCallback` makes it available only with a non-blank selection or with the cursor in or touching an anchor.
  - Before the modal opens, the plugin plans the insertion with a placeholder body. If the new anchor would not parse, or would add a malformed entry, it shows the Notice "Can't add a Claude Code comment here" and opens nothing. An unclosed fence is one such case.
- **Modal.**
  - The title is "Claude Code comment", or "Edit Claude Code comment" in edit mode. Under it is a muted quote of the selection, up to 200 characters.
  - Three focusable toggle buttons choose the kind.
    - **Question**: "Claude answers in chat".
    - **Comment**: "Claude edits the note".
    - **Research**: "Claude investigates and adds sourced findings".
  - A new comment starts on the last kind saved (`lastKind` in `data.json`, default `comment`).
  - The textarea has focus. Esc cancels. The save button stays disabled while the text is blank.
  - The keys that save follow the setting **Save comment with**. `enterAction` in `keys.ts` (pure) decides.

    | Setting | Enter | Shift+Enter | Ctrl/Cmd+Enter |
    |---|---|---|---|
    | Enter (default) | saves | newline | saves |
    | Ctrl/Cmd+Enter | newline | newline | saves |
    | None | newline | newline | newline |

    - With **None** only the button saves. The button reads **Add comment**, **Save** or **Add follow-up**.
    - A key event during IME composition (`isComposing`, or keyCode 229) never saves. Neither does Alt, Mod+Shift, or Ctrl on macOS and Meta elsewhere.
    - Ctrl/Cmd+Enter goes through the modal's scope and is always consumed, so the app's own Mod+Enter hotkey never reaches the editor behind. Plain Enter counts only in the textarea, so Enter on a focused button still clicks it.
    - The hint under the textarea names the keys of the current setting: "Enter to save · Shift+Enter for a new line · Esc to cancel", "Ctrl+Enter to save · Esc to cancel" (⌘ on macOS), or "Enter for a new line · Esc to cancel".
- **Settings tab** (`settings-tab.ts`).
  - **Use CriticMarkup highlights ({==text==})** is a toggle, off by default. Off writes `==text==` and on writes `{==text==}`, for new comments only.
  - **Save comment with** is a dropdown with Enter, Ctrl/Cmd+Enter and None. Enter is the default.
  - Both live in `data.json` next to `lastKind`. `parseSettings` (`settings.ts`, pure) reads the file once at load. Any missing or unknown value falls back to its default. Every save writes the whole object, so no setting clobbers another.
- **Save.**
  1. The plugin captures `from`, `to` and the selected text before the modal opens.
  2. On save, if `doc.slice(from, to) !== text`, it re-locates the text by its unique exact match.
  3. It aborts if that fails, if another comment now covers the selection, or if the new anchor would not parse. The abort closes the modal, shows a Notice and copies the body to the clipboard.
  4. It applies the change as one `editor.transaction`. The offsets refer to the original doc, and the change is one undo step [V].
- **Edit mode.** Run the command or hotkey with the cursor in or touching an anchor, or with a selection that overlaps one (§1.3). Or right-click and choose **Edit Claude Code comment**.
  - The modal lists the other notes read-only. Claude's notes are labelled "Claude".
  - If the last note is a `reply`, the textarea adds a **follow-up** with the same id and the kind chosen in the modal. Otherwise it edits the body and kind of the last user note, and a point anchor keeps its quote.
  - **Remove** unwraps the thread in one transaction, with the strip rules of §1.2.
- **Remove.** Right-click an anchor and choose **Remove Claude Code comment**, or run the command `claude-code-comments:remove-comment`, which has no default hotkey. Either removes the whole thread in one undo step without opening the modal.
- **Back to Claude.** Run **Copy /doc-iterate command**, or click the status bar.
  1. The plugin runs `await view.save()`.
  2. It copies `/doc-iterate "<absolute path>"`.
  3. It shows the Notice "Copied: paste into Claude Code".
  - The status bar shows `Claude: 3 open · 1 waiting`, and hides when the note has no threads.

### 2.2 Editor rendering: styling only, nothing hidden
- One `ViewPlugin` parses the whole doc on `docChanged` and builds decorations with `Decoration.set(ranges, true)`. It also refreshes the status bar.
  - Highlighted text gets `Decoration.mark({class: 'ccc-hl ccc-<kind>'})`, a background in the kind's colour. A `waiting` thread adds `ccc-waiting`, a dotted underline.
  - Every note, every point anchor and the highlight delimiters (`==`, or `{==` and `==}`) get `Decoration.mark({class: 'ccc-raw'})`, which is smaller, muted text.
  - Obsidian wraps our marks in its own `span.cm-highlight` in both forms. `styles.css` clears that span's background when it holds a `.ccc-hl` or `.ccc-raw` child, so the kind colour shows. E6 measures both backgrounds. Live Preview hides the `==` of a plain anchor, which is fine.
  - Live Preview and Source mode behave the same.
  - Nothing is hidden or atomic, so the user can edit or delete markup by hand like any text.
- v1 does not handle Reading view.

### 2.3 Files
```
claude-code-comments/                 git repo
  skill/doc-iterate/SKILL.md
  skill/doc-iterate/doc-iterate.mjs   helper CLI, Node, no deps
  skill/doc-iterate/ccformat.mjs      parse, mask, strip (+map), encode, decode, newId, serializeNote, insertChanges,
                                      anchorRaw, removeString, threadRemoveChanges, blockStart, blockEnd (pure ESM)
  skill/doc-iterate/guard.mjs         parseNote, conflictLine, buildPattern (returns matchAfter), guard, userEdits,
                                      similarity (pure ESM)
  plugin/src/{main.ts, placement.ts, modal.ts, cm6.ts, settings.ts, settings-tab.ts, keys.ts}
  plugin/{manifest.json, styles.css, esbuild.config.mjs, tsconfig.json}
  test/unit/{format,placement,guard,keys}.test.mjs  test/unit/forms.mjs
  test/e2e/plugin.cdp.mjs  test/lab/skill-git.lab.mjs  test/accept/a1.mjs
  scripts/install.mjs   --vault <path> [--skills <dir>] [--plugin-only | --skill-only]. Copies the built plugin to
                        <vault>/.obsidian/plugins/claude-code-comments/ and the skill to
                        <dir>/doc-iterate/, with <dir> ~/.claude/skills by default.
                        Builds nothing and deletes nothing.
```
- The plugin bundles `ccformat.mjs`.
- `manifest.json` sets `minAppVersion` 1.5.1 and `isDesktopOnly` true. Node writes the files, so they have no BOM.
- `npm run build` type-checks and bundles the plugin. `npm test`, `npm run test:lab` and `npm run test:e2e` run the three suites of §4.

### 2.4 Core types
```ts
type UserKind = 'question' | 'comment' | 'research';
type Kind = UserKind | 'reply';
interface Note   { id: string; kind: Kind; body: string /*decoded*/; from: number; to: number }
interface Anchor { from: number; to: number; text: string | null; textFrom: number; textTo: number; notes: Note[]; line: number; point: boolean; pointFrom?: number /* start of the "\n\n" */ }
interface Thread { id: string; kind: UserKind; anchor: Anchor; status: 'open' | 'waiting' }
interface Parsed { threads: Thread[]; malformed: { line: number; col: number; reason: string }[] }
type Form = 'plain' | 'critic';
type Placement = { type: 'inline'; from: number; to: number; form: Form } | { type: 'point'; afterOffset: number; indent: string; quote: string } | { type: 'existing'; thread: Thread };
interface Change { from: number; to: number; insert: string }   // old-side offsets, half-open
```
`parse` reports four reasons as malformed, and none of them is a thread:
- `unparsable {>>cc- note`: a LOOSE hit that no NOTE match covers.
- `notes with different ids in one anchor`.
- `cc-<id> starts with a reply`.
- `cc-<id> has more than one anchor`: a second anchor with an id already seen.

`parseNote` in `guard.mjs` adds a fifth (§3.1 `start` step 1).

---

## 3. Skill `/doc-iterate`

### 3.1 Helper `doc-iterate.mjs` (Node 24, no deps)
- **Git calls** always run `spawnSync('git', ['-C', vault, '-c', 'core.quotepath=off', '-c', 'core.safecrlf=false', ...args])` with the env `GIT_LITERAL_PATHSPECS=1`.
  - Each call checks its expected exit status.
  - A lock error is retried 5 times, 2 s apart. The helper never deletes a lock.
- **Git version.** The helper uses only features in git 2.19.1. It uses no `%(trailers)`, no `commit --trailer`, and no `--follow` together with `--grep`.
- **Text** is normalised to LF.
- **Paths.** `<note>` is an absolute path, a path relative to the cwd, or a note name as an Obsidian link gives it (`Draft`, `draft.md`, `Projects/Draft`).
  - A name that is no file resolves in the cwd's repo first, then in the repo that holds the helper's own folder. When the skill is installed inside the vault, that second repo is the vault. The name matches the one `.md` path from `ls-files --cached --others --exclude-standard`, outside `.trash/`, that equals the name or ends in `/<name>`, case ignored. Two or more matches refuse with the candidates. No match refuses with "no note named".
  - `vault` is `rev-parse --show-toplevel`, run from the note's folder.
  - `P` is `relative(vault, realpathSync.native(note))`, with forward slashes. With `core.ignorecase=true`, P is the path the index holds (`ls-files -- ":(icase,literal)P"`), so a case-only rename commits to the old entry instead of adding a second one.
- **Output** is JSON on stdout. Past 20,000 characters it goes to `<git-dir>/doc-iterate/<sha1(P)>.out.json` (`find.out.json` for `find`), and stdout holds only `{ok, outFile, chars, message}`. A longer tool result gets cut, and Claude would then read a truncated thread list.

| Command | Does | Exit |
|---|---|---|
| `find [dir]` | Runs `git grep -lz -F --untracked -e "{>>cc-"`, keeps `.md` files outside `.trash/`, parses each with `parseNote`, and keeps those with an open thread or a malformed comment, newest mtime first. With no dir it searches the cwd's repo, then the repo that holds the helper when the first has no such note or there is no first. Output: `{vault, notes: [{path, open, waiting, malformed: [{line, col, reason}]}]}`. | 0 |
| `start <note> [--refresh]` | Preflight, snapshot, baseline, checkpoint, user diff, session. `--refresh` requires a session for the note and replaces it without the unfinished-run warning. | 0 ok · 1 nothing open · 2 refused |
| `finish <note> [--summary F]` | Guard, then commit. | 0 committed · 3 problems, no commit · 2 refused |
| `finish <note> --abandon` | Commits nothing and deletes the session. Claude's edits stay in the worktree, and the next run counts them as the user's. This is the safe exit when the user typed during the run. | 0 |
| `encode "<text>"`, `encode --file F` | Prints the entity-encoded body for Claude's `reply` notes. `--file` reads the text from a file, for text that holds a quote. | 0 |

**Preflight** refuses with exit 2 and a one-line reason when any of these holds:
- the note is not in a repo, or HEAD is unborn;
- `MERGE_HEAD`, `REVERT_HEAD`, `CHERRY_PICK_HEAD`, `rebase-merge` or `rebase-apply` exists;
- `ls-files -u` is non-empty;
- the note, masked (§1.2), has a line that starts with `<<<<<<<` or `>>>>>>>` alone or before a space, so a conflict quoted in a code fence does not refuse (`start` only; `finish` reports `CONFLICT` instead);
- `check-ignore -q -- P` succeeds.

**`start`**
1. **Snapshot.** Run preflight. `CPB = hash-object -w -- P` [V line-ending agnostic], and `cp = cat-file -p CPB`. Parse `cp` with `parseNote`. It is `parse` minus any thread whose marker `{>>cc-<id> ` also stands outside its own anchor, as a copy-pasted comment does. Each such id adds a malformed entry, `cc-<id> also appears at line N`, so both copies are literal text that `finish` keeps verbatim. If nothing is `open`, exit 1 before any commit. With malformed entries the message is `no open comments, but N malformed (see malformed)`.
   - Without `--refresh`, an existing session for P adds the warning "an earlier run did not finish; its partial edits now count as yours".
2. **Baseline** (blob-verified). It answers the question "which text did Claude last write for this note?".
   - `log --follow -M --raw --no-abbrev -z --format=%x1e%H -- P` gives the note's `paths` and `blobs` [V 2.19]. The lineage stops at a deletion.
   - `log -E --grep="^Doc-Iterate-Blob: [0-9a-f]{40}$" --format=%H%x1f%B%x1e HEAD` searches the whole history. The trailers come from each message's last paragraph.
   - **B** is the newest record whose Path is in `paths` and whose Blob is in `blobs` or equals CPB. It has `by: 'history'`.
   - **Content fallback.** History misses three common cases: a rename not backed up yet, a rename that git does not detect because the small note also changed in the same backup, and a note deleted and then restored. So when no record is linked, B is the newest record whose Blob's words have a Dice similarity of at least 0.5 with `cp`. Similarity is `2·LCS / (|a| + |b|)` over the words of the stripped texts, read in one `cat-file --batch`. A record whose Path names another existing note is skipped, so a copy of a note never takes the original's pass. This B has `by: 'content'`.
   - If nothing matches, B is `null`. This is a first pass, and all the text is the user's.
3. **Checkpoint.** If `HEAD:P ≠ CPB`, run `commitBlob(P, CPB, "doc-iterate: checkpoint <name>")`. This message has no Blob trailer, so it never becomes a baseline.
4. **User diff** (only with B).
   - `display` comes from `git diff --no-index --word-diff=plain --diff-algorithm=histogram -U2` over `strip(B).text` and `strip(cp).text` in LF temp files. Exit 1 is normal. It is cut at 300 lines, and the full text goes to `diffFile`.
   - If B was found by content, the diff starts with "Baseline found by content: <path>". If B came from another path, it starts with "Renamed from <old>".
   - `userEdits(B, cp)` marks the same edits for the guard. It runs a Myers diff over the tokens of the two stripped texts and maps each change to raw checkpoint offsets through strip's map. A token is a word or one character of punctuation or markup, so a `[[link]]` or `**bold**` the user added is an edit too.
     - An insertion is `{kind: 'insert', from, to, text}`: the added tokens at `[from, to)`.
     - A deletion is `{kind: 'delete', from, to, text, left, right}`: the removed tokens, the gap `[from, to]` between the kept tokens around them, and those two neighbours.
     - A pure insertion or deletion that could shift over equal tokens keeps only the tokens that every shift changes. Adding "The dog ran." before "The cat sat." is one such case.
     - This diff only marks the user's spans in a fixed text. It never classifies Claude's edits, which a generic diff cannot do (§7, round 3).
5. **Session.** Write `<git-dir>/doc-iterate/<sha1(P)>.json` with `{P, CPB, checkpoint, baseline, ids: {id: status}, userEdits, started}`. `userEdits` is `[]` without B.
6. **Output**: `{ok, vault, path, checkpoint, blob, baseline: {commit, blob, path, by}, userDiff, diffFile, threads: [...], malformed, warnings}`. Each thread has these fields:
   - `id`, `kind`, `status`, `line`, `point`;
   - `text`: the decoded highlight;
   - `notes`: decoded;
   - `raw`: the exact raw anchor string, for Claude's Edit `old_string`;
   - `remove`: the exact raw span that resolving replaces with `text`. For an inline anchor it is the whole anchor. For a point anchor it is `"\n\n" + indent + RUN`, replaced with the empty string;
   - `block`: for a comment, the exact raw text, markup included, that Claude replaces to apply it (`finish` step 2 defines the region). Comments whose regions overlap get the same `block`;
   - `insertAt` and `indent`: for research, a unique raw context string that ends at the callout insertion point, and the callout's indent. The insertion point is the end of the enclosing block, or of the block right above a point anchor.

**`finish`** checks the edit with a pattern match, not a diff. A generic diff misaligns correct edits, because note words match nearby prose (§7, round 3). So the guard models the expected shape instead.
1. **Load.** Run preflight without the conflict check and load the session (exit 2 if it is missing). `before` is the text of CPB and `after` is the file text. Parse both.
2. **Pattern.** `buildPattern(before, threads)` splits `before` into **literal** parts (text outside every anchor) and one **slot** per thread (its `remove` span). A research thread also gets a slot at its callout insertion point. Each comment also owns a **block**.
   - For an inline anchor, the block is the paragraph, list item or table that `blockStart` and `blockEnd` give for the anchor, from the start of its first line to the end of its last.
   - For a point anchor, the block is the whole run of blocks right above it with no blank line between them (`groupStart`), plus the anchor. The plugin places the anchor after the first block that a blank line follows, so the commented text can sit in an earlier block of that run. A heading right above a table is one such case, and the heading stays editable.
   - A block edge inside another thread's slot moves out to that slot's edge. Overlapping blocks merge, so comments in one paragraph share one block and its text is matched once.
   - A research callout point inside a block moves to the block's end.

   The slot alternatives, tried in this order:
   - **Any thread**:
     - `same`: the exact raw anchor.
     - `replied`: the raw anchor followed by one or more `{>>cc-<id> reply: <body><<}`.
   - **Resolved `comment`**: its anchor becomes any text with no CriticMarkup delimiter (`{>>`, `<<}`, `{==`, `==}`, `{++`, `++}`, `{--`, `--}`, `{~~`, `~>`, `~~}`). The literal text of its block becomes free in the same way, except for the markup already in it. Each whole `{>>…<<}` note (the user's own, or a broken cc note) and each lone delimiter (the user's CriticMarkup, or markup quoted in code) stays verbatim, in order. A plain `==` is no marker. It is free text, so the user's own `==highlights==` in a block are legal and the rewrite keeps them as text. Other slots inside the block keep their own alternatives, in order, so a resolved question there keeps exactly its highlight text. For a point anchor, the free text may not end in a newline, so the anchor's `\n\n` leaves no residue.
   - **Resolved `question`**: exactly the highlight text, as whole tokens. An end that falls between two word characters in the checkpoint's reader text must fall between a word and a non-word character in `after` too. `safe` in `unsafe`, and `30` in `300` or `30.50`, do not count. For a point anchor the text is the empty string.
   - **Resolved `research`**: the highlight text, as for a question, plus an insertion-point slot that is either empty or `\n\n<indent>> [!info] Research: <line>` followed by `(\n<indent>> <line>)*`.
3. **Match.** `matchAfter(after)` first decides which threads are resolved. A thread's marker `{>>cc-<id> ` can only stand in its own anchor, because bodies encode `>` and free text holds no marker. So a thread is resolved exactly when its marker is gone from `after`. It then gets only its resolved alternative, and otherwise only `same` or `replied`. A block is free exactly when one of its comments is resolved, so a replied or unchanged comment leaves its block's text verbatim. A marker quoted verbatim elsewhere only makes this stricter. Then the walk goes through the parts in order.
   - Each literal outside a free block must appear verbatim.
   - Free text runs from where it starts to where the next part can begin, found through that part's occurrence list, and never past a marker.
   - Inside a free block, a resolved question or research anchor that more free text of the block follows takes its leftmost occurrence. If it also fits further right, the free text after it absorbs the difference, so this loses no match. Without this rule, a paragraph full of anchors on a common word backtracks over every occurrence: 9 s instead of 13 ms on the U8 test.
   - Failed (part, position) states are memoized, so the walk stays bounded.
   - The match yields each thread's **outcome** (`same`, `replied` or `resolved`) and where each block's text now sits in `after`.
   - With no match, the guard reports the miss that got furthest into `after`, which is the literal or slot that is not where expected. It reports `MISMATCH` with the line number and about 60 characters of the expected and the actual text. Either Claude touched text it should not have, or the user typed during the run.
4. **Problems** (exit 3, no commit).
   - **`CONFLICT`**: conflict markers in `after`, masked as in preflight.
   - **`MALFORMED`**: malformed markup in `after` that `before` did not have. Parsed anchors are blanked first, so only leftovers count.
     - CriticMarkup residue is an orphan `{==`, `==}` or `<<}` outside the user's own `{==…==}` and `{>>…<<}`.
     - Plain residue is found by two cheap checks with no false positives on the user's highlights. First, a resolved plain question or research anchor whose text now has `==` on one or both sides (`==text==`, `==text`, `text==`). The walk tries these residue moves after the exact text, so the guard names the stray instead of a MISMATCH that asks for the note back. Second, a resolved comment's free block whose count of `==` outside anchors grew from `before` to `after`. Claude adds no `==` in a rewrite (SKILL.md step 6.2).
     - Gap: a rewrite that drops one user highlight and leaves one stray `==` keeps the count and is not caught.
   - **`MISMATCH`**: see step 3. When `CONFLICT` or `MALFORMED` is already reported, the match failure adds nothing.
   - **`MISMATCH` (shape)**: a resolved comment's matched text in `after` holds more blocks than its checkpoint block. Blocks are paragraphs, list items, headings, fences and tables, counted by `blockEnd`. Free text may run up to the next literal, so without this check a paragraph the user typed right before or after the block during the run would be absorbed into it and committed as Claude's. A rewrite therefore keeps its block's shape, and a comment that needs a new paragraph gets a reply. This check runs before the ones below and replaces their findings, which would be noise.
   - **`UNADDRESSED`**: an `open` thread with outcome `same`.
   - **`WAITING_TOUCHED`**: a `waiting` thread that is not `same`.
   - **`USER_EDIT_LOST {thread, line, text, kind}`**: the session's `userEdits` checked against each resolved comment's block, as whole token runs of the reader text. Runs are never substrings, so "nothing" does not keep "not".
     - `insert`: the user's added tokens inside the block, split into runs at every thread's highlight, must each appear in the block's matched text. Only the tokens inside a highlight are exempt, so an insertion that reaches into an anchor is still checked on both sides of it.
     - `delete`: the user's deletion next to or inside the block is cut at sentence ends and line breaks, and each piece is checked on its own. A piece may not occur in the matched text more often than in the checkpoint block, so a rewrite that restores one of two deleted sentences is caught. A deletion whose gap lies inside a highlight is exempt.
     - Floor: a run under 4 non-space characters ("not", "$5", "**") counts only where it stands next to one of its old neighbour tokens, on either side. Elsewhere in the block a short common word is not the user's.
     - Edits outside free blocks need no check, because the verbatim match already protects them.
   - **`BADREPLY`**: a reply body where `encode(decode(body)) !== body`.
5. **Commit.**
   - `blob = hash-object -w -- P`. If the text hashed differs from the `after` that was checked, the user typed just now, so exit 3 with `MISMATCH`.
   - Then run `commitBlob(P, blob, msg)` and delete the session file.
   - The commit message has the subject `doc-iterate: <name>: N resolved, M replied`, then the summary (full question answers included), then a last paragraph:
     ```
     Doc-Iterate-Path: <P>
     Doc-Iterate-Blob: <blob>
     Doc-Iterate-Checkpoint: <CPB>
     ```
   - Output: `{ok, path, checkpoint, commit, blob, threads: [{id, outcome}], warnings, problems}`.

**Why this is enough.** These hold by construction:
- A matched `after` changed only Claude's slots and the blocks of resolved comments.
- Every byte outside those blocks is preserved verbatim. That includes the user's edits since the last pass, which are already in `before`, the checkpoint.
- Inside those blocks, the user's added tokens since the last pass survive as whole runs, and their deleted sentences stay deleted (`USER_EDIT_LOST`), except in an anchor's own text. Runs under 4 characters are checked only beside an old neighbour.
- Questions keep their text as whole tokens, inside a rewritten block too.
- The user's CriticMarkup and `{>> <<}` notes in a rewritten block survive verbatim.
- No marker residue survives.
- User typing during the run outside a resolved comment's block cannot be absorbed. It changes a literal or adds a block to a free one, and so produces `MISMATCH`.

One gap remains. Typing after `--refresh` inside a sentence of the block of a comment that Claude resolves is not in `userEdits`, so the rewrite can absorb it. The "don't type in this note" line covers it.

**`commitBlob(P, blob, msg)`** commits exact content with a compare-and-swap on HEAD [V]:
```
OLD = rev-parse --verify HEAD; MODE = mode of P in OLD, or 100644
GIT_INDEX_FILE=<git-dir>/doc-iterate/index.<pid>.tmp: read-tree OLD; update-index --add --cacheinfo MODE blob P; TREE = write-tree; delete it
NEW = commit-tree TREE -p OLD (message on stdin);  update-ref -m doc-iterate HEAD NEW OLD
  on "but expected": wait 2 s and redo from OLD, at most 5 attempts, then exit 2
reset -q -- P   (align the real index; on failure only warn)
```
Nothing but P changes. Staged files stay staged. The helper never pushes.

### 3.2 SKILL.md: what Claude does
If helper output is only `{ok, outFile, chars, message}`, it was too long for stdout, and Claude Reads `outFile` for the JSON.

1. **Pick the note.** Use `$ARGUMENTS`, a path or a note name. If it is empty, run `find`. Use the result if there is exactly one. With several, list them and ask. With none, say so and stop.
2. **Run `start "<note>"`.**
   - Exit 1: say "No open comments", list any `malformed` entries with their fix, and stop.
   - Exit 2: report the reason and stop.
   - Otherwise tell the user: "Working on <note>: N threads. Don't type in this note until I report back." Mention any `warnings`. Put each `malformed` entry under Flagged with its fix. Claude never repairs malformed markup.
     - A body split over lines or a missing `<<}`: join it onto one line, or delete it and add the comment again with the plugin.
     - A duplicated id from a copy-paste: delete one copy's markup, or re-add that comment to give it a new id.
     - Notes with different ids, or a thread that starts with a reply: delete the markup and add the comment again.
3. **Read `userDiff`.** These edits are authoritative, markup included. Never revert or reword them, except inside the highlight of a comment that asks to. A comment that asks to change one elsewhere gets a reply proposing the change. Summarise them in at most 3 bullets. Mention a "Baseline found by content" header in the report.
4. **Plan every `open` thread in document order** before editing anything. Skip `waiting` threads. Later user notes in a thread override earlier ones.
   - Question: work out the answer.
   - Comment: draft the rewrite of its `block`. Keep the user's edits listed in `userDiff` intact.
   - Research: search the vault first, then the web, with at most 5 sources.
5. **Refresh.** Run `start "<note>" --refresh`, then Read the note. `finish` checks against the latest snapshot, so without the refresh any typing the user did during planning becomes a MISMATCH and the run must be abandoned.
6. **Edit with the Edit tool only.** Never use Write, Bash, sed or a script. Edit fails safe when its target text changed [V]. Edit in this order.
   1. **Research callouts.** Insert the callout right after the `insertAt` context string: `\n\n<indent>> [!info] Research: <topic>\n<indent>> <findings>\n<indent>> Sources: [title](url), [[Vault note]]`. The findings take at most 6 lines. The callout is plain text, not a comment. The research anchor's markup is still there afterwards, and step 3 removes it. If Claude found nothing, it replies instead.
   2. **Comments.** Replace the thread's `block` with the rewritten block in one Edit. Every other thread's anchor inside `block` is kept exactly or resolved by its own kind in the same Edit, a question's text as whole words. Comments that share a `block` share that Edit. The rewrite keeps the user's highlights, CriticMarkup and `{>> <<}` notes, adds no `==`, and keeps the block's shape: no new blank line, list item, heading or fence.
   3. **Questions and research anchors** that no block Edit resolved: replace `remove` with `text`, which is empty for a point anchor. Do not change the text.
   - **A comment gets a reply instead** only when the request is ambiguous, conflicts with a user edit, or needs changes outside its `block`, such as "rename X everywhere". Append `{>>cc-<id> reply: <question or proposal><<}` right after the anchor's last note and leave the thread open. Encode the reply text with `encode`, or `encode --file` when it holds a single quote.
   - Every `old_string` that touches an anchor contains its `cc-<id>`. Use `raw`, `remove`, `insertAt` and `block` exactly as given.
   - **Never remove or change a note you did not write**, except by resolving the threads `start` returned.
   - If Edit reports "not found", Read again and re-plan that thread.
7. **Write a summary file** in the scratchpad: one line per thread, then a `Q&A` section with every question and its full answer.
8. **Run `finish "<note>" --summary <file>`.** On exit 3, handle each problem.
   - **`MISMATCH` from Claude's own edit**: restore the expected text with Edit, or fold the extra block back into the rewrite, then rerun.
   - **`MISMATCH` from text Claude did not write** (the user typed or added a comment during the run): leave it. Run `finish "<note>" --abandon`. Tell the user that their typing and Claude's edits are both in the note uncommitted, and that the next `/doc-iterate` treats everything as theirs. The report still gives every answer and change, because the note has lost the answered questions' markup and nothing else records the answers. Its heading ends in `(nothing committed)`.
   - **`CONFLICT`**: abandon and report the same way.
   - **`UNADDRESSED`, `WAITING_TOUCHED`, `BADREPLY`**: fix the thread, then rerun.
   - **`USER_EDIT_LOST`**: restore the user's text exactly. If the comment really requires changing it, put the original `block` back and reply proposing the change.
   - **`MALFORMED`**: remove the residue at that line and keep the user's own highlights.
9. **Report** (§3.3). Never push, pull, stash, reset, checkout, revert or merge in the vault, and never commit except through the helper.

### 3.3 Chat report
SKILL.md drops any empty section and uses the first 7 characters of each commit hash.
```
## /doc-iterate: <note>  (commit 1a2b3c4)
**Your edits since my last pass:** ≤3 bullets | "First pass on this note."
### Answers
**a1b2** on "three phases": *why not two?*  <answer>
### Changes
- k7f3 comment "slowly to the door": rewrote the sentence for tension.
- x5y6 research "verify these numbers": callout after that paragraph (3 sources).
### Waiting on you
- m3n4: <my question>. Answer by adding a follow-up to that comment.
### Flagged
- line 14: cc-z9z9 also appears at line 30. Delete one copy's markup.
Commits: checkpoint 9f8e7d6 -> result 1a2b3c4 (not pushed; Obsidian Git pushes them).
```

---

## 4. Test plan
Each check is PASS or FAIL. Together they are the hillclimb metric.

**Unit (`npm test`, which runs `node --test test/unit/*.test.mjs`)**
- U1: `encode` and `decode` round-trip losslessly on random strings over `&<>%$[]=~|\`\n<<}` plus unicode, and `&amp;lt;` decodes to `&lt;`.
- U1-U6 and U8 run once per highlight form. `test/unit/forms.mjs` rewrites the plain fixtures to `{==…==}`, and U6 adds a mixed mode.
- U2: `parse` handles every §1.1 example exactly, a note that mixes both forms, and the user's `==highlights==` right before and after an anchor.
- U3: malformed input is reported, never thrown.
- U4: masked regions (fence, indented code, inline code that documents the format) yield no threads and no malformed entries.
- U5: each §1.3 row is a named placement case: heading, setext, embed line, two table cells, nested-list fence (point with indent), footnote definition, trailing `^id`, inside a wikilink, and inside inline code. In the plain form only, a selection inside, around, touching or holding a user's `==highlight==`, after an unclosed `==` earlier in the paragraph, or next to a single `=` gives a point. A selection after or before a closed highlight stays inline.
- U6: a property test over 300 random notes (headings, lists, nested fences, tables, HTML blocks, frontmatter, links, footnotes, unicode, user `==highlights==`, `x=y`, `a == b`) and random selections, in the plain, CriticMarkup and mixed modes. Each must satisfy `strip(apply(insert)).text === doc`, have 0 malformed entries, and keep every table's row and cell counts. Every inline anchor, in either form, must have an even number of `==` before it in its block. Every point anchor must have EOF or a blank line after it.
- U7: `blockEnd` and `anchorRaw` behave as §1.2 and §3.1 say for a paragraph, a list item, a table, a fence and a point anchor.
- U8: the guard (`guard.mjs`) on hand-built before and after pairs. Each case must come out as stated.
  - Pass:
    - a resolved comment whose rewrite reuses words from the paragraphs around its block;
    - a comment that changes text after, and before, its highlight in the same paragraph;
    - the A1 Day trips line, with the comment resolved to "Day trips: Sintra, Óbidos." and the question in it resolved;
    - two comments in one block, one resolved and the other replied;
    - a point comment that rewrites the whole block above it, keeping a question's text;
    - a point comment on a heading directly above a table, which rewrites the heading (T);
    - a rewritten block that keeps the user's own CriticMarkup (dropping its markers is MISMATCH);
    - the user's `==highlights==` right before and after a resolved anchor, and one inside a comment's block that survives the rewrite;
    - two adjacent anchors, both resolved;
    - a point question removed mid-doc and at EOF;
    - a research callout inserted before an existing similar callout;
    - a reply appended.
  - MISMATCH:
    - a comment that changes text in the next paragraph;
    - the Day trips rewrite with the question's text "Sintra" altered;
    - a replied comment whose block free text changed;
    - question text changed;
    - a point-anchor removal that leaves `\n\n`;
    - typing after a reply.
  - USER_EDIT_LOST, with `userEdits` from a baseline where the user added "Book trains a day ahead." to the Day trips line:
    - a rewrite that keeps the sentence passes;
    - a rewrite that drops or rewords it is `insert`;
    - a rewrite that puts back words the user deleted from the block is `delete`;
    - a rewrite that changes the user's edits inside the comment's own highlight passes;
    - with no baseline (first pass), dropping the sentence passes.
  - USER_EDIT_LOST for finding B (§7): an inserted "not" is not kept by "nothing"; an insertion that reaches into an anchor is checked outside the highlight; a rewrite that restores one of two deleted sentences is caught; a deleted short word counts when it comes back beside an old neighbour, not elsewhere; an added `[[wikilink]]` or `**bold**` must survive.
  - MISMATCH for findings C, D and E: a resolved question's text kept only as part of a word (`unsafe`, `$300`, `$30.50`) (C); a paragraph typed next to a resolved comment's block, before or after it, and a rewrite that adds a paragraph (D); a rewrite that drops the user's `{++ ++}` or `{~~ ~~}` or rewords their `{>> <<}` note (E).
  - `parseNote` (G): a duplicated id is no thread, so both copies stay verbatim while another thread resolves.
  - CONFLICT (I): a conflict example inside a code fence is none.
  - UNADDRESSED: an open thread left as is.
  - BADREPLY: a raw `|` in a reply.
  - MALFORMED: a leftover `{==` or `==}` of a CriticMarkup anchor; a `==` left on either or both sides of a resolved plain question; a new `==` in a resolved comment's block (the Day trips rewrite with `==Sintra==` added).
- U9: `keys.ts` and `settings.ts`. The §2.1 key table holds for each setting on Windows and macOS. IME composition, keyCode 229, Alt, the non-Mod Ctrl or Cmd, and Mod+Shift never save. The hint matches each setting. `parseSettings` gives the defaults for missing and unknown values.
- U10: one named test per plugin-side root cause of §7, each seen failing before its fix. `format.test.mjs` covers F (disjoint mask ranges), N (a CRLF note masks like its LF copy), Q (a fence after list markers or `>`) and D (`blockEnd` and `blockStart` stop where a quote meets a paragraph). `placement.test.mjs` covers N, O (thematic break), P (stacked prefixes), Q, R (the user's CriticMarkup), S (both forms keep the user's highlights), T (a blank line or EOF after the anchor, a lazy list line, a quote or rule in a list item), U (tables), V (escaped or unbalanced `==`), W (touch or overlap) and X (`"]` in the quote).

**Plugin e2e in a real, isolated Obsidian (`npm run test:e2e`, driven over the Chrome DevTools Protocol)**
- Setup:
  - a temp vault with fixtures, and a temp `--user-data-dir`;
  - a free port, checked, with `/json/version` reporting Obsidian;
  - install with `install.mjs`, then enable the plugin over CDP.
- Conventions: take a screenshot per check. Close modals only with `close()` or Escape. Kill only the processes whose command line contains the temp dir.
- Checks:
  - E1: a trusted right-click on a selection shows "Claude Code comment" in the `selection` section. Clicking it opens the modal with the title and quote.
  - E2: no other command is bound to Mod+Shift+M, and the trusted key opens the modal.
  - E3: pick Research, type `a|b`, Shift+Enter, `c$5`, then a plain Enter, which saves. The disk holds exactly `==sel=={>>cc-XXXX research: a&#124;b<br>c&#36;5<<}` at the selection, and `strip(disk).text === original`.
  - E4: one Ctrl+Z restores the original bytes.
  - E5: a multi-paragraph selection, a code-fence selection, a heading selection and a two-cell table selection each give a point anchor in its own paragraph. The table still renders with the same rows and cells in Reading view.
  - E6: `.ccc-hl.ccc-research` and `.ccc-raw` exist in Live Preview and in Source mode, for a plain and a CriticMarkup anchor. In both modes and both forms the kind colour shows, and any Obsidian `cm-highlight` around or inside our mark is transparent (computed styles). In Live Preview no `{` shows before the plain anchor, and the user's own `==highlight==` keeps Obsidian's highlight. A table-cell comment becomes a point anchor after the table, the cell count stays, and `strip(disk)` equals the fixture.
  - E7: edit mode. Changing the body updates the disk. After a `reply`, a follow-up gets the same id, and the `{==gate==}` anchor keeps its CriticMarkup form while the setting is off. Remove restores the original bytes.
  - E8: Copy, from the command and from the status bar, puts `/doc-iterate "<abs path>"` on the clipboard, and the disk equals the buffer.
  - E9: an external write updates the editor's highlights and the status bar.
  - E11: **Save comment with**. Each value is set in the Settings window and confirmed in `data.json`. Trusted keys in the modal then do what the §2.1 table says, checked by the textarea value and by the note body on disk.
    - Enter: Shift+Enter types a newline, Enter saves, and Ctrl+Enter saves a second comment.
    - Ctrl/Cmd+Enter: Enter and Shift+Enter type newlines, and Ctrl+Enter saves.
    - None: Enter, Shift+Enter and Ctrl+Enter all type newlines, and a trusted click on **Add comment** saves.
    - IME: CDP cannot type a composing key, so keydowns with `isComposing` and keyCode 229, plain and with Ctrl, are dispatched on the textarea. They reach both the textarea listener and Obsidian's keymap, so a mutation that drops the IME guard fails here. None of them saves, and the note is unchanged.
    - The hint matches the setting each time. Screenshots: `E11-settings-none.png` and `E11-none-modal.png`.
  - E12: the settings tab. A trusted click on **Use CriticMarkup highlights** turns it on. The toggle and `data.json` agree, and `lastKind` survives. A new comment then lands on disk as `{==…==}{>>cc-…<<}`. Turned off, the next one lands as `==…==`. Editing the CriticMarkup thread while the setting is off keeps `{==…==}`. Obsidian 1.15 shows Settings in its own window (vault config `settingsPopoutWindow`), so the e2e drives that window over its own CDP target. Screenshots: `E12-settings-on.png` and `E12-settings-off.png`.
  - E13: right-click **Remove Claude Code comment** on an anchor removes the whole thread in one undo step.
  - X1: a point anchor that would land in a masked region (an unclosed fence) is refused with a Notice.
  - X2: when the doc changes while the modal is open, the save re-locates the selection, or aborts with a Notice and the body on the clipboard.
  - X3: editing a point anchor shows the body without its `[on "..."]` quote and keeps the quote.
  - RT: a point comment on a heading directly above a `---` rule, a `2.` list and a table, in Live Preview and Source. Reading view keeps the rule, the list items and the table cells, and `strip(disk)` equals the fixture.
  - RU: in Live Preview, a comment on a word in a table cell lands after the table. After a trusted click leaves the table, `strip(disk)` equals the note before the comment, so the table editor rewrote nothing.
  - RV: plain form. Selections on `C:\Users` (escaped opener), `C:\dir\` (escaped closer) and across `**` get point anchors, and `plus` after `**strong**` stays inline. Reading view shows exactly the marks hl1, hl2, hl3, plus and hl4.
  - RW: a selection that touches an anchor's edge from either side opens a new comment. A bare cursor right after `<<}` opens the edit modal.
  - RX: a point comment on a heading that holds `"]` writes `[on "Say \"hi\"] now"]`. The edit modal shows the quote and the body apart, and an edit keeps the quote.
  - E10: no console errors from the plugin. It runs last.
  - `E2E_ONLY=E6,E12` runs just those checks, plus E10, for a quick loop.

**Skill git lab (`npm run test:lab`, targets git 2.19.1)**
- Setup: each test gets a temp repo with `core.autocrlf=true` and a bare `origin`. `vaultBackup()` runs `git add -A && git commit -m "vault backup: <ts>"`. `claudeEdit()` does an exact replacement. On another git version the lab prints a note and runs anyway.
- Checks:
  - G1: an untracked note with 3 threads. The baseline is null, and the checkpoint commit contains only P. Another dirty file stays dirty. With nothing open, `start` exits 1 and commits nothing.
  - G2: a full cycle. `finish` exits 0. Then `HEAD:P` equals the trailer Blob, P is clean in the index, and the result commit touches only P.
  - G3: after G2, two user edits each followed by `vaultBackup()`, plus one uncommitted edit. `userDiff` shows all 3 with no `cc-` text, and the baseline is G2's result.
  - G4: a `vaultBackup()` sweep between the edits and `finish`. The trailer is still recorded, and the next baseline is the committed blob.
  - G5: a rename plus an edit in one backup. The baseline is still found, and "Renamed from" is shown.
  - G5b: Draft.md is renamed to Final.md, then a new Draft.md is iterated. Final.md's baseline comes from its own history.
  - G6: `Note [d].md` next to `Note d.md`, plus `Café ñ.md` and `a, b.md`. End to end works, and the other files are untouched.
  - G7: a concurrent commit between the CAS read and the update, simulated by a commit from a second process in a retry loop. The final HEAD contains both commits, and `HEAD:P` equals the blob.
  - G8: an `index.lock` held for 3 s is retried successfully.
  - G9: MERGE_HEAD present, conflict markers in the note, or a gitignored note each exit 2 and write nothing.
  - G10: a stray Claude edit outside every slot gives MISMATCH (exit 3, HEAD unchanged). After it is reverted, `finish` commits. UNADDRESSED blocks the commit, and a waiting thread left alone does not.
  - G11: overwrite cases.
    - Claude reverting the user's `$30` to `$50` change (made since the last pass, outside every comment's block) gives MISMATCH.
    - Claude re-adding a word the user deleted gives MISMATCH.
    - A resolved comment rewriting a highlight the user edited passes.
  - G12: user typing during the run.
    - Typing in another paragraph after `--refresh` gives MISMATCH. Then `--abandon` commits nothing, leaves both edits in the worktree and deletes the session, and the next `start` shows everything as user edits.
    - Typing before `--refresh` appears in the refreshed diff, and `finish` passes.
  - G13: a new user comment added during the run gives MISMATCH, so the run is abandoned and nothing is lost.
  - G14: a file staged before `finish` stays staged and is in no doc-iterate commit. After `finish`, a `vaultBackup()` commits nothing for P.
  - G15: `find` lists notes with open threads, including untracked ones, and ignores a doc that only documents the format.
  - G16: origin refs are unchanged after every test.
  - G17: a backed-up user sentence in the block of a new comment. A rewrite without it gives exit 3 `USER_EDIT_LOST` and leaves HEAD unchanged. After the sentence is restored, `finish` commits.
  - G18 (A): no history links the note to its last pass, in three ways: a rename not backed up yet, a rename plus a new comment in one backup, and a delete then restore. Each finds the baseline `by: 'content'`, `userDiff` starts with "Baseline found by content: Trip.md", and dropping the user's sentence is `USER_EDIT_LOST`. An unrelated note, and a copy of Trip.md while Trip.md exists, get a null baseline.
  - G19 (A): a case-only rename on a `core.ignorecase` vault. `start` and `finish` keep the index's path, and HEAD never holds two paths.
  - G20 (G and H): `find` lists, with their lines, a note whose only comment is broken across lines and a note with a duplicated id. `start` on the first exits 1 with "1 malformed". On the second it lists both copies and returns the other thread, and `finish` keeps both copies.
  - G21 (I): a git conflict quoted in a code fence does not refuse the note, and the full pass commits.
  - G22 (J): `start` output past 20k characters is written to `outFile` under the git dir. Stdout stays short and names it, and `finish` deletes it.
  - G23 (K): with the helper copied into `<vault>/AI Context/skills/doc-iterate/`, `find` run from another repo and from no repo returns the vault's note and skips `.trash/`. `start` accepts `Draft`, `draft.md` and `Projects/Draft`. An ambiguous name exits 2 and lists both paths. An unknown one says "no note named".
- **A1 acceptance** (`test/accept/a1.mjs`, manual, costs tokens): a lab vault note with 1 question, 1 comment, 1 research and 2 user edits. Run `claude -p "/doc-iterate <note>"`. It passes when the trailer commit exists, the threads are resolved, both user edits are present, and the report has its headings. The script sets up the vault for pass 1 or 2, scores a run, and can simulate the user typing during planning.

---

## 5. Risks and open questions
1. **Obsidian merging external changes** could drop typing (forum reports). The mitigations:
   - the "don't type" line;
   - `--refresh`;
   - Edit-only writes;
   - the pattern guard, which turns any typing into MISMATCH plus `--abandon`, so nothing is committed over it;
   - the checkpoint, plus File Recovery.
2. **Typing during planning** is folded into the refreshed checkpoint without being reported as a user edit.
3. **Raw markup is visible**, dimmed in the editor and in full in Reading view. v2 can hide it with replace decorations and a post-processor.
4. **Comment text is pushed to GitHub** in the checkpoint and result commits. This is accepted and stated in the README.
5. **Commit count.** A run makes up to 3 commits: checkpoint, refresh checkpoint and result. They give clean attribution.
6. **The default hotkey** goes against store guidelines. Remove it before any submission.
7. **git 2.19.1** works. Upgrading is recommended.
8. **Plain `==` anchors share Obsidian's highlight syntax.**
   - A user who types `==` by hand next to an anchor after it is placed can re-pair Obsidian's highlights. The note still parses, and only the rendering shifts.
   - Obsidian's own flanking rules (for example `a==(b)==`) may not render a plain anchor as a highlight even though we parse it. This is a guess, not measured.
   - The guard's `==` residue checks have the gap named in §3.1 `finish` step 4, and they flag a rewrite that adds a new `==` on purpose.
9. **Two placement limits stay open.** HTML blocks are not masked, so a selection in one can still get an inline anchor. Note bodies do not encode `*` or `_`, so a body can pair emphasis with the user's text on its line, for inline anchors only.

## 6. Out of scope for v1
- Hidden markup and Reading-view rendering.
- Multi-line highlighted ranges. They become point anchors.
- Widening a selection out of inline syntax. It becomes a point anchor.
- Mobile.
- A sidebar.
- Suggestion mode.
- A sidecar store.
- An undo command. Use Obsidian Git history or File Recovery. v2 adds `undo` with merge-file plus `commitBlob`.
- An "answer as reply" option.

## 7. Review and iteration log
- **Arena.** Candidates C2 and C3 ran on Opus high. C3 took the Gemini seat, and C1 (Fable) dropped out for lack of credits. The judge (Opus high, no vendor check) scored C2 at 24 and C3 at 22. The synthesis took C3's format and API and C2's safety guards and tests.
- **Round 1, format and plugin (Sonnet high).** Adopted point anchors in their own paragraph with an exact-inverse strip, lossless entity encoding, masking, placement rules for footnotes, block ids, setext headings and tags, regexes built per call, and the install path from AGENTS.md. Cut Reading view. The review's proposal to cut follow-ups was rejected for now.
- **Round 1, git and skill (Opus high).** Adopted a position-based guard instead of length heuristics, a commit of only Claude's changes (B', with `--mine` and `--user`), a refresh before editing, ids compared against the checkpoint, tokens, a blob-verified baseline, realpath, a per-pid temp index, `spawnSync`, `grep -z`, and trailers read from the last paragraph. Dropped undo.
- **Round 2, whole doc (Opus high).** The premise "line-level git output is precise enough for the guard" failed in rounds 1 and 2, so it was dropped. Two blockers led to exact spans from a JavaScript Myers diff, because porcelain output drifted, and to an allow-list of permitted regions in raw offsets, because line scopes let a same-paragraph rewrite of user text through. Also adopted B' at character level, an `other` outcome, `start --refresh`, a `remove` string per thread, inline-code masking, single-pass decode, a BADREPLY warning, and the §6 cuts.
- **Round 3, guard (Opus high, prototyped).** The raw token diff misaligned correct edits. Note words matched nearby prose, and point-anchor removal slid. The fragmented changes produced a B' with partial markup (2 blockers). This was the third failure of the premise "a generic diff can classify Claude's changes".
  - v4 replaced the diff with the literal and slot pattern match of §3.1. It dropped `textdiff`, `--mine` and `--user`, tokens, B', USER_OVERLAP and `userChanges`. User typing during the run now gives MISMATCH and the `--abandon` exit, which commits nothing and loses nothing.
  - Also adopted: `raw`, `remove` and `insertAt` per thread, the `encode` command, BADREPLY as a problem, and a reply for a comment that needs edits outside its highlight.
- **A1 iteration 1: block-scoped comments.** The A1 baseline scored 12/14. Its one failure was the follow-up "Swap Cascais for Óbidos" on the Day trips anchor. The text to change sat just outside the highlight, so Claude could only reply, and the thread looped.
  - Adopted: a comment's editable region widened from its highlight to its enclosing block, returned by `start` as `block`. A resolved comment frees the block's literal text. Other anchors in the block keep their own alternatives, and a replied or unchanged comment leaves its block verbatim.
  - Trade-off: a rewrite of the block can absorb a user's edit or typing inside it. Outside the block everything stays verbatim, so G11's `$30` revert in another paragraph is still MISMATCH. A whole table is one block, so a comment in one cell can rewrite the table.
- **A1 iterations 2 and 3: SKILL.md wording.** Iteration 2 made step 6.1 say that the research anchor is still removed after its callout. `finish` retries went from 1 to 0. Iteration 3 made step 5 say why `--refresh` is mandatory. A run with simulated typing during planning refreshed, kept the typing and committed (8/8). It left the open point in §5 item 2.
- **A1 iteration 4: user edits inside a resolved block.** A cross-model review found that iteration 1's trade-off rested on one SKILL.md line. A rewrite could drop or reword a user edit inside its block, and `finish` accepted it.
  - Adopted: `start` and `--refresh` store `userEdits` in the session, and `finish` reports `USER_EDIT_LOST` (§3.1). Edits in an anchor's own text stay the comment's to change. A comment that asks to change the user's other new text gets a reply.
  - A1 pass 2 now adds "Book trains a day ahead." to the Day trips line before the follow-up, and P2 checks that it survives.
  - Trade-off: a comment that rephrases a sentence the user edited must keep the user's words or reply. This first version compared words only, so punctuation-only edits and deletions under 4 characters went unchecked. Finding B below replaced that.
- **User request after first use: plain `==text==` highlights, with CriticMarkup as an option.** The user asked why anchors were `{==text==}` when an Obsidian highlight is `==text==`, then asked for a setting to keep CriticMarkup.
  - Obsidian does not render CriticMarkup. It pairs the inner `==`, so every anchor showed as a highlight inside literal braces. The braces only matched the CriticMarkup spec.
  - Adopted: the plain form became the default, and the toggle **Use CriticMarkup highlights** writes `{==text==}`. Both forms are read everywhere, and a thread keeps its own form. Placement keeps a plain anchor from touching or nesting in the user's highlights. The guard treats plain `==` as text and catches `==` residue with two cheap checks.
  - Measured: unit 71/71, lab 18/18 and e2e 14/14 at this step. E6 fails when the `:has` rule in `styles.css` is removed, so it does measure the colour fix in both forms.
- **User request after first use: Enter saves, with a setting for the save key.** The user asked for Enter or Cmd+Enter to save a comment, then for a setting with Enter, Cmd+Enter and None.
  - Adopted: the dropdown **Save comment with** (§2.1), default Enter. One pure function, `enterAction` in `keys.ts`, decides for both the textarea listener and the modal scope. U9 holds its table, and E11 drives each setting with trusted keys.
  - Measured: E11 and E3 fail when the IME guard is dropped, when None stops typing its newline, or when the plain Enter listener is removed.
- **Remove from the right-click menu** (be6fbbc). Right-clicking an anchor offers Remove next to Edit, and the `remove-comment` command can take a hotkey. It removes the whole thread in one undo step without opening the modal. Measured: e2e 16/16 with the new E13.
- **Interrogate round, skill side.** An interrogate pass (`interrogate-findings.md`) reproduced ways `/doc-iterate` could still overwrite or hide the user's work. Each fix has a regression test that failed first.
  - A, baseline lost. `--follow` misses a rename not backed up yet, a rename git cannot detect in a small edited note, and a delete then restore. The next pass was then a first pass, so `USER_EDIT_LOST` checked nothing. Adopted the content fallback, reported as "Baseline found by content". A case-only rename on a case-insensitive vault added a second path to HEAD, so P is now the index's path. G18, G19.
  - B, user edits compared as words and substrings. "nothing" kept an inserted "not", an insertion overlapping an anchor was exempt as a whole, a partial restore of a deletion passed, and `[[links]]` or `**bold**` were invisible. Adopted tokens of words plus single punctuation characters, runs matched as whole tokens, exemption only for tokens inside a highlight, and a separate check for each deleted sentence. Trade-off: a run under 4 characters counts only beside an old neighbour, so "not" moved elsewhere in the block is not caught.
  - C, question text kept as a substring. `safe` passed inside `unsafe`, and `$30` inside `$300`. Adopted: a resolved anchor's ends must stay word edges where they were.
  - D, free text ran past its block. A paragraph the user typed next to a resolved comment's block during the run was absorbed and committed as Claude's. Adopted the shape check. Trade-off: a comment can no longer split its paragraph in two, and replies instead. The callout case also needed `blockEnd` to stop at a `>` line after a paragraph, done on the format side.
  - E, the user's CriticMarkup in a block. Only four markers were kept, so `{++ ++}` and `{~~ ~~}` could be dropped and a `{>> <<}` note reworded. Adopted: every delimiter and every whole `{>> <<}` note stays verbatim.
  - G and H, silent malformed comments. A duplicated id from a copy-paste and a body broken over lines produced no thread and no hint. Adopted: `parseNote` turns a duplicated id into malformed entries with line numbers so both copies stay verbatim, `find` lists notes with only malformed comments, and SKILL.md gives the fix for each reason. Claude never repairs them.
  - I, conflict markers checked on raw text. A conflict quoted in a code fence refused the note. Adopted: the check runs on masked text and also matches `>>>>>>>`.
  - J, long output cut. A 15-row table gave 38k characters of JSON, and the tool result was truncated. Adopted: past 20k characters the JSON goes to a file under the git dir, and SKILL.md says to Read it.
  - K, `/doc-iterate` outside the vault. `find` from a project folder found nothing, and `/doc-iterate Draft` was refused. Adopted: `find` falls back to the repo that holds the skill, `start` resolves a note name like an Obsidian link, and `.trash/` is skipped.
  - M, answers lost on `--abandon`. SKILL.md stopped at "both edits are uncommitted", so the answers to questions whose markup was already removed were never given. Adopted: the report still gives every answer and says nothing was committed.
  - Measured: unit 112/112 and lab 24/24 (G18-G23 new), with the format-side fixes in the tree.
- **Interrogate round, plugin side.** The same pass reproduced ways placement could corrupt a note: `strip` gave back other bytes, or a Markdown block changed type in Obsidian. Each fix has a regression test (U10, E6, RT-RX) that failed before its fix.
  - N, CRLF. The frontmatter and fence-close regexes in `mask` and the setext, table, embed and block-id regexes in placement ended in a bare `$`. In a CRLF note a fence never closed, frontmatter went unmasked, and those checks missed. Adopted: every such `$` allows a `\r`.
  - O, thematic break. A selected `---` got an inline anchor and stopped being a rule. Adopted: a rule gets a point anchor, and `- - -` is no list item, so its anchor has no indent.
  - P, stacked prefixes. A heading or table row after `- >` or `> -` passed the heading and table checks. Adopted: any number of container prefixes are stripped first, and an inline anchor starts after them.
  - Q, fences in containers. A fence opened after a list marker or `>` was not masked, so a selection in its code got an inline anchor. Adopted: `mask` masks it until its close or the end of its quote or list item.
  - R and S, CriticMarkup. A selection inside the user's `{++ ++}` split it, and the CriticMarkup form skipped the `==` parity check, so its `{==` could pair with the user's highlight. Adopted: a selection that touches the user's CriticMarkup gets a point anchor, and the parity check runs in both forms.
  - T, point anchors that ran into the next line. An anchor after a heading turned a `---` below into a setext heading, swallowed a `2.` list, and broke a table. A lazy list line also put the anchor at column 0, which ended the list and turned the next nested item into indented code, hiding its comment. Adopted: the anchor goes after the first block that a blank line or EOF follows (§1.2), and its indent comes from the block's list item, also for a quote or rule inside one.
  - T, guard side. The anchor can now land after a later block than the one commented on. A comment on a heading directly above a table lands after the table, so a guard region of "the block above" covered the table and not the heading. Adopted: a point comment owns the whole run of blocks above it (`groupStart` in `guard.mjs`), so a heading right above a table stays editable. U8 T checks it.
  - U, tables. Obsidian's table editor re-pads every column when a cell changes, so an inline anchor in a cell rewrote the whole table and `strip` no longer gave the note back. Adopted: every selection in a table gets a point anchor after the table.
  - V, `==` pairing. Placement counted `==` but not escapes or emphasis. `C:\Users` escaped the opener, `C:\dir\` the closer, and a selection across `**` let the emphasis drop our `==`. Each also broke the user's next highlight. Adopted: placement follows Obsidian's left-to-right pairing with backslash escapes, and an escaped delimiter or an unbalanced `*`, `_`, `~`, backtick, `[[` or `]]` run gives a point anchor.
  - W, touching anchors. A selection that ended at an anchor's edge opened that anchor for editing, and the new text overwrote the earlier comment. Adopted: a non-empty selection must overlap an anchor, and a bare cursor touching one still opens it.
  - X, quotes holding `"]`. The modal's quote regex was lazy and the quote was not escaped, so the modal cut the quote at the first `"] ` and showed the rest as body text. Adopted: the quote escapes `"` and `\`, and `splitQuote` reads it back.
  - F and D in `ccformat`. `mask` returned overlapping ranges for a fence inside `%%` or an indented line inside `$$`, so `blank` grew the text and shifted every later offset. `blockEnd` and `blockStart` ran from a quote into the paragraph after it. Adopted: ranges are merged, and a quote line next to a non-quote line ends the block. No export changed its signature.
  - Not fixed: the two placement limits in §5 item 9.
  - Measured: unit 113/113 and e2e 21/21 (RT-RX new, E6 changed). On the old plugin the same e2e scored 1/7 for E6, RT-RX and E10.
- **Final suites at b3fb32f, and again after the code cleanup at d731304.** Measured: unit 114/114, git lab 24/24 and e2e 21/21.
- **Install path.** `install.mjs` wrote the skill into `<vault>/AI Context/skills`, a layout only one vault has. It now writes to `~/.claude/skills` or the folder `--skills` names.
