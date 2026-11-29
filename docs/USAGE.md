# Usage Guide

## Opening CLI Bridge

After installing, open **CLI Bridge** from the left sidebar (or from the side pane `+` menu).

## Working with sessions

- **Live updates:** Active sessions update automatically while the tab is visible and pause when hidden. Use the **Live** toggle to pause manually.
- **Sending follow-ups:** Select any idle session and send a prompt with `⌘+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux). Prompts run on the same conversation ID (`agy --resume <id> -p`), so you can still resume the session in any terminal with the **Resume** button.
- **Active terminal guard:** If a session is currently mid-turn in an external terminal, wait for the turn to finish before sending a follow-up from the UI.
- **New sessions:** Click **+ New** in the session list header to start a new CLI session in any local folder.

## Composer controls

- **`/`** — Autocomplete slash commands and installed skills (`↑`/`↓`, `Enter`/`Tab`, `Esc`).
- **`@`** — Autocomplete files in the session's workspace.
- **`+`** — Attach files, add extra workspace folders (`--add-dir`), or trigger mentions/actions.
- **`⌘+V` / `Ctrl+V`** — Paste clipboard images directly into the prompt.
- **Model & Thinking effort** — Pick any model from `agy models` for the next turn.
- **Context ring** — Click to view used, cached, new input, and free context space.
- **Permissions** — Maps to `agy` CLI flags:
  - `Request Review` → `--mode plan`
  - `Default` → `--mode accept-edits`
  - `Auto` → `--mode auto`
  - `Turbo` → `--dangerously-skip-permissions`

## Optional macOS voice input

macOS users can enable on-device speech input (uses Apple's built-in `SFSpeechRecognizer`, no API key required):

```bash
brew install ffmpeg
sh ~/.gemini/config/plugins/cli-bridge-antigravity/scripts/setup-macos-voice.sh
```

On first use, allow **AgyVoiceHelper** in **System Settings → Privacy & Security → Speech Recognition**. The mic button is hidden automatically on Windows and Linux.

## Troubleshooting

- **No sessions shown:** Start at least one session with `agy` in a terminal so `~/.gemini/antigravity-cli/` exists. If you use a custom CLI data directory, set `ANTIGRAVITY_CLI_DATA_DIR`.
- **Node version error:** Requires Node.js 22.13 or later (`node -v`).
