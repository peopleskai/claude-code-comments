# obsidian-comments: the /doc-iterate skill

This Claude Code plugin holds one skill, `doc-iterate`. It works through the comments you left on a Markdown note in Obsidian:

- **Question.** Claude answers it in chat.
- **Comment.** Claude updates the note.
- **Research.** Claude adds a sourced callout.

Before it commits, a check compares the note with a git checkpoint. If your own edits since the last pass were lost, nothing is committed.

Comments are added with the Claude Code Comments Obsidian plugin, from the same repository: https://github.com/peopleskai/claude-code-comments

## Install

In a terminal, with Claude Code 2.1.292 or later:

```sh
claude plugin install obsidian-comments --marketplace peopleskai/claude-code-comments
```

## Use

From your vault folder, run:

```
/doc-iterate <note>
```

`<note>` is a path or a note name. Leave it out to list the notes that have open comments.

## Requirements

- Node 20 or later on your PATH.
- git.
- The vault as a git repository with at least one commit.
