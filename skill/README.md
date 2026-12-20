# obsidian-comments: the /doc-iterate skill

This Claude Code plugin holds one skill, `doc-iterate`. It works through the comments you left on a Markdown note in Obsidian:

- **Question.** Claude answers it in chat.
- **Comment.** Claude updates the note.
- **Research.** Claude adds a sourced callout.

Claude never overwrites edits you made since its last pass. A git checkpoint and a check run before every commit enforce that.

Comments are added with the Claude Code Comments Obsidian plugin, from the same repository: https://github.com/peopleskai/claude-code-comments

## Install

In Claude Code:

```
/plugin marketplace add peopleskai/claude-code-comments
/plugin install obsidian-comments@claude-code-comments
```

From a terminal, `claude plugin marketplace add …` and `claude plugin install …` do the same.

## Use

From your vault folder, run:

```
/obsidian-comments:doc-iterate <note>
```

`<note>` is a path or a note name. Leave it out to list the notes that have open comments.

## Requirements

- Node 20 or later on your PATH.
- git.
- The vault as a git repository with at least one commit.
