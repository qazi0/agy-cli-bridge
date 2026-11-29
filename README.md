# CLI Bridge for Antigravity

Manage local `agy` CLI sessions from Antigravity App's sidebar without leaving the app or forking your terminal session.


## Requirements

- Node.js 22.13+
- Antigravity Desktop and `agy` CLI
- macOS, Windows, or Linux (pre-built bundles included; no `npm install` needed)

## Install

```bash
agy plugin install https://github.com/qazi0/agy-cli-bridge
```

Or from a local clone:

```bash
agy plugin install ./agy-cli-bridge
```

Optional macOS voice setup (requires `ffmpeg` and Xcode Command Line Tools):

```bash
sh ~/.gemini/config/plugins/cli-bridge-antigravity/scripts/setup-macos-voice.sh
```

## Development

```bash
npm install
node app/build.mjs
agy plugin validate --strict .
```

## License

MIT
