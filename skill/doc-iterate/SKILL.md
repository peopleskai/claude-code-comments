---
name: doc-iterate
description: Work through the Claude Code comments (questions, comments, research requests) the user left in an Obsidian note, without overwriting the user's own edits, then commit the result. Use for "/doc-iterate", "/doc-iterate <note>", "address my comments in <note>", "answer my questions in <note>", "go through the Claude comments".
---

# /doc-iterate

The user highlighted text in a Markdown note in a git-controlled Obsidian vault and left notes for you. Address every open note. Never overwrite text the user wrote.

`H` below means `node "<this skill's base directory>/doc-iterate.mjs"`. It prints JSON. Always quote the note path.

## Comment format
- A note is `{>>cc-<id> <kind>: <body><<}`. The id is 4 characters from `[a-z0-9]`. The user writes the kinds `question`, `comment` and `research`. Only you write `reply`.
- An anchor is an optional highlight, `==text==` or `{==text==}`, followed directly by one or more notes with the same id. An anchor without a highlight is a point anchor in its own paragraph. Its first note starts with `[on "<quoted text>"]`.
- A `==text==` not followed directly by a note is the user's own highlight. It is plain text: keep it.
- A thread is `waiting` when its last note is a reply, and `open` otherwise.
- Bodies are entity-encoded: `&#124;` is `|`, `<br>` is a newline, and so on. `H start` gives you decoded bodies.
- Markup inside code, frontmatter, `$$` blocks and `%%` blocks is not a comment.

## Steps
1. **Pick the note.** Use `$ARGUMENTS`. If it is empty, run `H find`. It returns `notes: [{path, open, waiting}]`, newest first. With one note, use it. With several, list them and ask. With none, say there are no open comments and stop.
2. **Run `H start "<note>"`.**
   - Exit 1: say "No open comments in <note>." and stop.
   - Exit 2: report `error` and stop.
   - Exit 0: tell the user "Working on <note>: N threads. Don't type in this note until I report back." Mention any `warnings`.
3. **Read `userDiff`.** It is null on a first pass. It is a word diff (`[-old-]{+new+}`) of the user's edits since your last pass, with comment markup stripped. If it ends with a truncation line, Read `diffFile`. These edits are authoritative. Never revert or reword them, except inside the highlight of a comment that asks you to. If a comment asks you to change one elsewhere, reply proposing the change instead. Summarise them in at most 3 bullets for the report.
4. **Plan every `open` thread in document order before you edit anything.** Skip `waiting` threads. Within a thread, a later user note overrides an earlier one.
   - question: work out the answer. You answer in chat, and the note only loses the markup.
   - comment: draft the rewrite of its `block`, the raw text of the paragraph, list item or table holding the anchor (for a point anchor, the block above it plus the anchor). You may change any text in `block`. Keep the user's edits listed in `userDiff` intact.
   - research: search the vault first, then the web. Use at most 5 sources.
5. **Run `H start "<note>" --refresh`**, then Read the note. Use the refreshed JSON from here on. Never skip this, even if nothing seems to have changed. `finish` checks the note against the latest snapshot, so without the refresh any typing the user did while you planned turns into a MISMATCH, and the whole run has to be abandoned.
6. **Edit the note with the Edit tool only.** Never use Write, Bash, sed or a script on the note. Edit in this order.
   1. research callouts first, because an `insertAt` string can contain another thread's markup. Edit with `old_string` = `insertAt` and `new_string` = `insertAt` + two newlines + the callout lines below, with no newline after the last line. The research anchor's own markup is still there after this; step 3 removes it. If you found nothing useful, reply instead.
      ```
      <indent>> [!info] Research: <topic>
      <indent>> <findings, at most 6 lines, each starting with "<indent>> ">
      <indent>> Sources: [Title](https://url), [[Vault note]]
      ```
   2. comments: replace `block` with your rewritten block, in one Edit. The rewrite keeps none of that comment's markup. Every other thread's anchor inside `block` stays exactly as it is, or is resolved by its own kind in the same Edit: a question or research anchor becomes its `text`, and another comment's anchor becomes your rewrite. Comments with the same `block` share that one Edit. Keep the user's own `==highlights==` in `block`, and add no `==` of your own: `finish` reads a new `==` there as a leftover of an anchor.
   3. questions and research anchors that no block Edit resolved: replace `remove` with `text` exactly. `text` is empty for a point anchor, so the markup is deleted.
   - Reply instead of editing a comment only when it is ambiguous, conflicts with a user edit, or needs changes outside its `block`, such as "rename X everywhere". Keep the markup and append a reply right after the anchor's last note, `{>>cc-<id> reply: <encoded text><<}`, asking your question or proposing the change. Get the encoded text from `H encode '<text>'`. If the text contains a single quote, write it to a file and run `H encode --file "<file>"`.
   - Use `raw`, `remove`, `insertAt` and `block` exactly as given. Change no text outside them, and never touch a note you did not write except by resolving the threads `start` returned.
   - If Edit reports that the string was not found, Read the note again and re-plan that thread.
7. **Write a summary file** in your scratchpad. Put one line per thread (`<id> <kind>: <what you did>`), then a `Q&A` section with every question and its full answer. It becomes the commit message body.
8. **Run `H finish "<note>" --summary "<file>"`.**
   - Exit 0: the result is committed. Keep `checkpoint` and `commit` for the report.
   - Exit 2: report `error` and stop.
   - Exit 3: nothing was committed. Fix each entry in `problems`, then run finish again.
     - `MISMATCH` has `line`, `expected`, `actual` and `context`: text outside every thread and every resolved comment's `block` differs from the snapshot. If your own edit caused it, Edit the text back to `expected` and rerun. If you did not write it (the user typed during the run or added a comment), do not touch it. Run `H finish "<note>" --abandon`, then tell the user that their typing and your edits are both in the note uncommitted, and that the next /doc-iterate treats all of it as theirs.
     - `UNADDRESSED`: resolve that thread or reply to it.
     - `WAITING_TOUCHED`: restore that waiting thread exactly as it was.
     - `USER_EDIT_LOST` has `thread`, `kind` and `text`. Your rewrite of that comment's `block` dropped or reworded `text`, which the user added since your last pass (`insert`), or put back `text`, which the user deleted (`delete`). Restore the user's version exactly. If the comment really requires changing it, put the original `block` back and reply proposing the change.
     - `BADREPLY`: replace that reply body with the output of `H encode`.
     - `MALFORMED`: remove the markup residue you left at that line, such as a stray `==`, `{==`, `==}`, `<<}` or partial note. Keep the user's own highlights.
     - `CONFLICT`: run `H finish "<note>" --abandon` and tell the user the note has git conflict markers.
9. **Report** in the format below. Never push, pull, stash, reset, checkout, revert or merge in the vault, and never commit except through `H`.

## Report
Drop any section that would be empty. Use the first 7 characters of each commit hash.
```
## /doc-iterate: <note>  (commit <result>)
**Your edits since my last pass:** <at most 3 bullets> | First pass on this note.
### Answers
**<id>** on "<text>": *<question>*  <full answer>
### Changes
- <id> comment "<text>": <what you changed>.
- <id> research "<text>": callout after that paragraph (<n> sources).
### Waiting on you
- <id>: <your reply>. Answer by adding a follow-up to that comment.
### Flagged
- <anything you could not do, and why>
Commits: checkpoint <checkpoint> -> result <result> (not pushed; Obsidian Git pushes them).
```
