# Claude Code Comments

Claude Code Comments lets you review an Obsidian note the way you review a document. Highlight text and leave a question, a comment or a research request right where it applies. Then run `/doc-iterate` in Claude Code, and Claude goes through all your comments at once. It answers questions in chat, rewrites what you commented on, and adds sourced findings under the text you asked about. Your own edits are respected: Claude changes only what you commented on, and a check runs before anything is committed.

## Install

You need Obsidian 1.13 or later on desktop, [Claude Code](https://claude.com/claude-code) 2.1.292 or later, Node 20 or later, and git. Your vault must be a git repository with at least one commit.

The plugin itself is free and makes no network requests. Claude Code needs a paid Claude plan or API credits. When you run `/doc-iterate`, Claude Code sends the note's text to Anthropic, and research requests may search the web.

**1. The Obsidian plugin.** In Obsidian:

1. Open **Settings → Community plugins** and select **Browse**.
2. Search for **Claude Code Comments** and select **Install**.
3. Select **Enable**.

**2. The `/doc-iterate` skill.** In a terminal:

```sh
claude plugin install obsidian-comments --marketplace peopleskai/claude-code-comments
```

## Example

![Leaving three comments on a design doc in Obsidian, running /doc-iterate in Claude Code, and the updated doc](docs/demo.gif)

1. **Comment in Obsidian.** Select text, then right-click and choose **Claude Code comment**. Pick a kind, type, and press Enter. Edit the note yourself as usual.
2. **Run `/doc-iterate` in Claude Code.** Start Claude Code in your vault folder and give it the note's name:

   ```
   /doc-iterate Rate limiting design
   ```

   Don't type in the note until Claude reports back.
3. **Read the result.** The answers are in chat. The note has the rewrites and research, and the finished comments are gone. If Claude needs something from you, it replies in the comment, and you can answer there and run it again.

## Settings

In Obsidian, open **Settings → Claude Code Comments**:

- **Use CriticMarkup highlights**: marks commented text as `{==text==}` instead of `==text==`. Applies to new comments only. Off by default.
- **Save comment with**: the key that saves a comment. `Enter` (default), `Ctrl/Cmd+Enter`, or `None` to use only the button.

To add a keyboard shortcut, open **Settings → Hotkeys** and search for **Add Claude Code comment**.
