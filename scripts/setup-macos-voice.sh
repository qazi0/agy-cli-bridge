#!/bin/sh
set -eu
ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
APP="$ROOT/bin/AgyVoiceHelper.app"
mkdir -p "$APP/Contents/MacOS"

cat > "$APP/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.local.agy-cli-bridge.voice-helper</string>
  <key>CFBundleName</key>
  <string>AgyVoiceHelper</string>
  <key>CFBundleExecutable</key>
  <string>AgyVoiceHelper</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSSpeechRecognitionUsageDescription</key>
  <string>CLI Bridge uses on-device macOS Speech Recognition to transcribe your voice prompts locally.</string>
  <key>NSMicrophoneUsageDescription</key>
  <string>CLI Bridge uses your microphone to record voice prompts.</string>
</dict>
</plist>
EOF

swiftc -O -framework Speech -framework Foundation "$ROOT/bin/transcribe.swift" -o "$APP/Contents/MacOS/AgyVoiceHelper"
codesign --force --deep --sign - "$APP"
echo "Built and signed $APP"
