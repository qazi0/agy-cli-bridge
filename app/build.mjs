import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pluginRoot = dirname(__dirname);
const entry = join(__dirname, 'app.mjs');
const outHtml = join(__dirname, 'dist.html');

// 1. Bundle standalone zero-dependency MCP server -> dist/server.mjs
mkdirSync(join(pluginRoot, 'dist'), { recursive: true });
await esbuild.build({
  entryPoints: [join(pluginRoot, 'server', 'index.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: ['node22'],
  outfile: join(pluginRoot, 'dist', 'server.mjs'),
  external: ['node:*'],
  banner: {
    js: 'import { createRequire as __agyCreateRequire } from "node:module"; const require = __agyCreateRequire(import.meta.url);',
  },
});
console.log(`Built ${join(pluginRoot, 'dist', 'server.mjs')}`);

// 2. Bundle single-file HTML MCP App -> app/dist.html

const bundled = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'iife',
  write: false,
  platform: 'browser',
  target: ['es2022'],
});

const jsCode = bundled.outputFiles[0].text;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>CLI Bridge</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body, #app {
    margin: 0; padding: 0; height: 100%; width: 100%;
    background: var(--color-background-primary, #0f1115);
    color: var(--color-text-primary, #e6e8ec);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13.5px;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }
  .hidden { display: none !important; }
  .shell { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
  .workspace { display: grid; grid-template-columns: 285px 1fr; flex: 1; min-height: 0; }

  /* Left Session Sidebar */
  .pane-list {
    border-right: 1px solid var(--color-border-secondary, rgba(128,128,128,0.16));
    background: var(--color-background-secondary, rgba(128,128,128,0.03));
    display: flex; flex-direction: column; min-height: 0;
  }
  .list-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 10px 6px; gap: 6px;
  }
  .list-brand { display: flex; align-items: center; gap: 6px; min-width: 0; flex-shrink: 0; }
  .brand-title { font-weight: 600; font-size: 13px; letter-spacing: -0.01em; white-space: nowrap; }
  .count-pill {
    font-size: 11px; padding: 1px 7px; border-radius: 999px; font-weight: 500;
    white-space: nowrap; flex-shrink: 0;
    background: var(--color-background-tertiary, rgba(128,128,128,0.15));
    color: var(--color-text-secondary, #9aa0aa);
  }
  .count-pill.pill-live {
    background: color-mix(in srgb, var(--color-text-success, #22c55e) 16%, transparent);
    color: var(--color-text-success, #22c55e);
  }
  .list-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
  .icon-pill-btn {
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.22));
    background: transparent;
    color: var(--color-text-secondary, #a8b0bc);
    border-radius: 7px; padding: 3px 8px; font-size: 11.5px; font-weight: 500;
    white-space: nowrap; flex-shrink: 0;
    cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
  }
  .icon-pill-btn:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.14));
    color: var(--color-text-primary, inherit);
  }
  .icon-pill-btn.primary {
    background: var(--color-ring-primary, #3b82f6);
    border-color: var(--color-ring-primary, #3b82f6);
    color: #fff;
  }
  .icon-pill-btn.primary:hover { filter: brightness(1.08); }
  .icon-pill-btn.live.on {
    color: var(--color-text-success, #22c55e);
    border-color: color-mix(in srgb, var(--color-text-success, #22c55e) 35%, transparent);
  }
  .live-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--color-text-tertiary, #777);
  }
  .icon-pill-btn.live.on .live-dot {
    background: var(--color-text-success, #22c55e);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-text-success, #22c55e) 22%, transparent);
  }
  .list-controls {
    padding: 6px 10px 8px;
    display: flex; flex-direction: column; gap: 6px;
    border-bottom: 1px solid var(--color-border-secondary, rgba(128,128,128,0.14));
  }
  .search-input {
    width: 100%; padding: 6px 10px; border-radius: 8px;
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.22));
    background: var(--color-background-primary, transparent);
    color: var(--color-text-primary, inherit);
    font-size: 12px; outline: none;
  }
  .search-input:focus { border-color: var(--color-ring-primary, #3b82f6); }
  .filter-tabs { display: flex; gap: 3px; }
  .ftab {
    flex: 1; border: none; background: transparent;
    color: var(--color-text-tertiary, #88909c);
    padding: 4px 6px; border-radius: 6px; font-size: 11px; font-weight: 500; cursor: pointer;
  }
  .ftab:hover { color: var(--color-text-primary, inherit); background: var(--color-background-tertiary, rgba(128,128,128,0.1)); }
  .ftab.active {
    background: var(--color-background-tertiary, rgba(128,128,128,0.18));
    color: var(--color-text-primary, inherit);
  }
  .sessions-scroll {
    flex: 1; overflow-y: auto; padding: 6px;
    display: flex; flex-direction: column; gap: 2px;
  }
  .session-row {
    width: 100%; text-align: left; border: none;
    background: transparent; color: inherit; cursor: pointer;
    padding: 8px 10px; border-radius: 8px;
    display: flex; flex-direction: column; gap: 3px;
    position: relative;
    transition: background 110ms ease;
  }
  .session-row:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.1)); }
  .session-row.selected {
    background: color-mix(in srgb, var(--color-ring-primary, #3b82f6) 13%, transparent);
  }
  .session-row.selected::before {
    content: ""; position: absolute; left: 0; top: 8px; bottom: 8px; width: 3px;
    border-radius: 0 3px 3px 0; background: var(--color-ring-primary, #3b82f6);
  }
  .row-top { display: flex; align-items: center; gap: 6px; }
  .status-dot-inline { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
  .status-dot-inline.st-running { background: var(--color-text-success, #22c55e); animation: pulse 1.5s infinite; }
  .status-dot-inline.st-waiting { background: var(--color-text-warning, #f59e0b); }
  .status-dot-inline.st-killed { background: var(--color-text-danger, #ef4444); }
  .status-dot-inline.st-idle { background: var(--color-text-tertiary, #6b7280); opacity: 0.65; }
  .row-title {
    flex: 1; font-size: 12.5px; font-weight: 500;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .row-time { font-size: 10.5px; color: var(--color-text-tertiary, #7f8794); flex-shrink: 0; }
  .row-focus {
    font-size: 11px; color: var(--color-text-info, #60a5fa);
    padding-left: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .row-meta {
    display: flex; align-items: center; gap: 6px; padding-left: 13px;
    font-size: 11px; color: var(--color-text-tertiary, #7f8794);
  }
  .row-ws { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 175px; }
  .row-pill {
    font-size: 10px; padding: 0 5px; border-radius: 4px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-secondary, #a8b0bc);
  }

  /* Right Chat Area */
  .pane-right { display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
  .chat-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 9px 14px; gap: 10px; flex-shrink: 0;
    border-bottom: 1px solid var(--color-border-secondary, rgba(128,128,128,0.15));
    background: var(--color-background-primary, transparent);
    min-width: 0;
  }
  .hdr-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; overflow: hidden; }
  .hdr-ws {
    font-size: 12.5px; color: var(--color-text-tertiary, #88909c);
    white-space: nowrap; flex-shrink: 0; max-width: 150px;
    overflow: hidden; text-overflow: ellipsis;
  }
  .hdr-sep { color: var(--color-text-tertiary, #6b7280); font-size: 12px; flex-shrink: 0; }
  .hdr-title {
    font-weight: 600; font-size: 13px; min-width: 0; flex: 1;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .hdr-right { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .hdr-stat {
    font-size: 11.5px; color: var(--color-text-tertiary, #88909c);
    white-space: nowrap; font-variant-numeric: tabular-nums;
  }
  .hdr-empty { font-size: 13px; color: var(--color-text-tertiary, #88909c); }
  .back-btn { display: none; }

  .status-badge {
    display: inline-flex; align-items: center; gap: 5px;
    font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 999px; flex-shrink: 0;
  }
  .status-badge .dot { width: 6px; height: 6px; border-radius: 50%; }
  .st-running { background: color-mix(in srgb, var(--color-text-success, #22c55e) 16%, transparent); color: var(--color-text-success, #22c55e); }
  .st-running .dot { background: var(--color-text-success, #22c55e); animation: pulse 1.5s infinite; }
  .st-waiting { background: color-mix(in srgb, var(--color-text-warning, #f59e0b) 16%, transparent); color: var(--color-text-warning, #f59e0b); }
  .st-waiting .dot { background: var(--color-text-warning, #f59e0b); }
  .st-killed { background: color-mix(in srgb, var(--color-text-danger, #ef4444) 14%, transparent); color: var(--color-text-danger, #ef4444); }
  .st-killed .dot { background: var(--color-text-danger, #ef4444); }
  .st-idle { background: var(--color-background-tertiary, rgba(128,128,128,0.14)); color: var(--color-text-secondary, #9aa0aa); }
  .st-idle .dot { background: var(--color-text-tertiary, #888); }

  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.8); }
  }

  .err-banner {
    padding: 7px 16px; font-size: 12px;
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 14%, transparent);
    color: var(--color-text-danger, #ef4444);
  }
  .notice-banner {
    padding: 7px 16px; font-size: 12px;
    background: color-mix(in srgb, var(--color-text-success, #22c55e) 14%, transparent);
    color: var(--color-text-success, #22c55e);
  }

  /* Continuous Native Chat Stream */
  .chat-stream {
    flex: 1; overflow-y: auto; min-height: 0;
    padding: 18px 22px 24px;
  }
  .stream-inner {
    max-width: 820px; margin: 0 auto;
    display: flex; flex-direction: column; gap: 18px;
  }
  .turn-user { display: flex; justify-content: flex-end; }
  .msg-enter {
    animation: msgSlideIn 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  @keyframes msgSlideIn {
    from { opacity: 0; transform: translateY(10px) scale(0.985); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .sending-bubble { opacity: 0.92; }
  .user-bubble {
    max-width: 82%;
    padding: 10px 14px;
    border-radius: 14px 14px 4px 14px;
    background: var(--color-background-secondary, rgba(128,128,128,0.12));
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.18));
  }
  .user-text { white-space: pre-wrap; word-break: break-word; font-size: 13.5px; }
  .user-expand-btn {
    margin-top: 6px; border: none; background: transparent; padding: 0;
    color: var(--color-text-info, #60a5fa); font-size: 11.5px; cursor: pointer;
  }

  .turn-assistant {
    display: flex; flex-direction: column; gap: 10px;
  }
  .assistant-prose { color: var(--color-text-primary, inherit); font-size: 13.5px; line-height: 1.62; }
  .assistant-prose > :first-child { margin-top: 0; }
  .assistant-prose > :last-child { margin-bottom: 0; }
  .md-p { margin: 0 0 9px; }
  .md-h { margin: 14px 0 6px; font-weight: 600; letter-spacing: -0.01em; }
  .md-h1 { font-size: 16px; }
  .md-h2 { font-size: 14.5px; }
  .md-h3, .md-h4 { font-size: 13.5px; }
  .md-ul, .md-ol { margin: 4px 0 10px; padding-left: 20px; }
  .md-ul li, .md-ol li { margin: 3px 0; }
  .md-hr { border: none; border-top: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2)); margin: 12px 0; }
  .md-bq {
    margin: 6px 0 10px; padding: 4px 12px;
    border-left: 3px solid var(--color-border-primary, rgba(128,128,128,0.35));
    color: var(--color-text-secondary, #9aa0aa);
  }
  .md-inline-code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    font-size: 12px; padding: 1px 5px; border-radius: 5px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
  }
  .md-file-chip {
    display: inline-block;
    border: none;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    font-size: 12px; padding: 1px 6px; border-radius: 5px;
    background: color-mix(in srgb, var(--color-text-info, #3b82f6) 13%, transparent);
    color: var(--color-text-info, #60a5fa);
    cursor: pointer;
    transition: background 140ms ease;
    vertical-align: baseline;
  }
  .md-file-chip:hover {
    background: color-mix(in srgb, var(--color-text-info, #3b82f6) 22%, transparent);
  }
  .md-file-chip.show-path {
    word-break: break-all;
    background: color-mix(in srgb, var(--color-text-info, #3b82f6) 20%, transparent);
  }
  .md-link { color: var(--color-text-info, #60a5fa); text-decoration: none; }
  .md-link:hover { text-decoration: underline; }
  .md-code-wrap {
    margin: 8px 0 10px; border-radius: 9px; overflow: hidden;
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2));
    background: var(--color-background-secondary, rgba(0,0,0,0.24));
  }
  .md-code-hdr {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 10px;
    border-bottom: 1px solid var(--color-border-secondary, rgba(128,128,128,0.14));
  }
  .md-code-lang {
    font-size: 11px;
    color: var(--color-text-tertiary, #88909c);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .md-code-copy {
    border: none; background: transparent;
    color: var(--color-text-secondary, #9aa0aa);
    font-size: 11px; font-weight: 500;
    padding: 2px 7px; border-radius: 5px; cursor: pointer;
    transition: background 120ms ease, color 120ms ease;
  }
  .md-code-copy:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.18));
    color: var(--color-text-primary, inherit);
  }
  .md-code-copy.copied { color: var(--color-text-success, #22c55e); }
  .md-pre {
    margin: 0; padding: 10px 12px; overflow-x: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    font-size: 12px; line-height: 1.5;
  }

  /* Collapsible Tool Accordion with smooth spring-like animation */
  .tool-accordion { display: flex; flex-direction: column; }
  .tool-toggle {
    align-self: flex-start; border: none; background: transparent;
    color: var(--color-text-tertiary, #88909c);
    padding: 3px 7px; margin-left: -7px; border-radius: 7px;
    font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
    transition: background 140ms ease, color 140ms ease;
  }
  .tool-toggle:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.12));
    color: var(--color-text-primary, inherit);
  }
  .tool-chev {
    font-size: 11px; width: 10px; text-align: center;
    display: inline-block;
    transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tool-accordion.open .tool-chev { transform: rotate(90deg); }
  .tool-collapse {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transform: translateY(-4px);
    transition:
      grid-template-rows 240ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 200ms ease,
      transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tool-accordion.open .tool-collapse {
    grid-template-rows: 1fr;
    opacity: 1;
    transform: translateY(0);
  }
  .tool-collapse-inner { overflow: hidden; }
  .tool-items {
    margin: 4px 0 4px 8px; padding: 3px 0 4px 12px;
    border-left: 1px solid var(--color-border-secondary, rgba(128,128,128,0.22));
    display: flex; flex-direction: column; gap: 6px;
  }
  .tool-row {
    display: flex; flex-direction: column; gap: 3px;
    padding: 3px 6px; margin-left: -6px; border-radius: 6px;
    transition: background 120ms ease;
  }
  .tool-row.expandable { cursor: pointer; }
  .tool-row.expandable:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.1)); }
  .tool-row-main {
    display: flex; align-items: baseline; gap: 7px; font-size: 12px;
    color: var(--color-text-secondary, #a8b0bc);
  }
  .tool-ic { width: 14px; text-align: center; color: var(--color-text-tertiary, #7f8794); flex-shrink: 0; font-family: ui-monospace, monospace; }
  .tool-name { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; color: var(--color-text-primary, inherit); flex-shrink: 0; }
  .tool-arg { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-text-tertiary, #88909c); }
  .tool-path-hint {
    margin-left: auto; font-size: 10.5px; color: var(--color-text-tertiary, #7f8794);
    opacity: 0.7; flex-shrink: 0;
  }
  .tool-cmd-preview {
    margin-left: 21px; padding: 4px 8px; border-radius: 6px;
    background: var(--color-background-secondary, rgba(0,0,0,0.22));
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.16));
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    font-size: 11.5px; color: var(--color-text-secondary, #c2c8d4);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .tool-row.expanded .tool-cmd-preview {
    white-space: pre-wrap; word-break: break-all;
  }
  .tool-extra {
    display: none;
    margin-left: 21px; padding: 3px 8px; border-radius: 5px;
    background: var(--color-background-secondary, rgba(128,128,128,0.08));
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
    font-size: 11px; color: var(--color-text-info, #60a5fa);
    word-break: break-all;
  }
  .tool-row.expanded .tool-extra { display: block; }
  .tool-path {
    border: none; background: transparent; padding: 0; text-align: left;
    color: inherit; font: inherit; cursor: pointer; word-break: break-all;
  }
  .tool-path:hover { text-decoration: underline; }

  /* Live Working Indicator */
  .live-working {
    display: flex; align-items: center; gap: 9px; padding: 6px 2px;
    color: var(--color-text-secondary, #a8b0bc); font-size: 12.5px;
  }
  .working-orb {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--color-text-info, #3b82f6);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-text-info, #3b82f6) 22%, transparent);
    animation: pulse 1.3s infinite;
  }
  .err-box {
    padding: 9px 12px; border-radius: 8px; font-size: 12px; white-space: pre-wrap;
    border: 1px solid color-mix(in srgb, var(--color-text-danger, #ef4444) 35%, transparent);
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 10%, transparent);
    color: var(--color-text-danger, #ef4444);
  }

  /* Bottom Dock: Autocomplete + Collapsible Tasks + Floating Composer */
  .bottom-dock {
    position: relative;
    padding: 0 18px 14px;
    max-width: 856px; width: 100%; margin: 0 auto;
    display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;
  }
  .ac-popover {
    position: absolute; bottom: calc(100% + 4px); left: 18px; right: 18px; z-index: 70;
    background: var(--color-background-primary, #17191f);
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 12px; padding: 6px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
    animation: popIn 140ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .ac-hdr {
    font-size: 11px; font-weight: 500; color: var(--color-text-tertiary, #7f8794);
    padding: 3px 9px 5px;
  }
  .ac-list {
    display: flex; flex-direction: column; gap: 1px;
    max-height: 270px; overflow-y: auto;
  }
  .ac-item {
    border: none; background: transparent; color: var(--color-text-primary, inherit);
    width: 100%; text-align: left; padding: 7px 10px; border-radius: 8px;
    font-size: 12.5px; cursor: pointer;
    display: flex; align-items: center; gap: 9px;
    transition: background 90ms ease;
  }
  .ac-item.active, .ac-item:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.16)); }
  .ac-label-group { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
  .ac-slash { color: var(--color-text-tertiary, #7f8794); font-weight: 500; margin-right: 1px; }
  .ac-skill-ic { color: var(--color-text-info, #60a5fa); font-size: 11px; }
  .ac-name { font-weight: 600; white-space: nowrap; flex-shrink: 0; }

  .attach-strip {
    display: flex; flex-wrap: wrap; align-items: center; gap: 7px;
    padding-bottom: 4px;
  }
  .att-thumb {
    position: relative; width: 48px; height: 48px; border-radius: 8px; overflow: hidden;
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
  }
  .att-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .att-thumb .att-remove {
    position: absolute; top: 2px; right: 2px;
    width: 16px; height: 16px; border-radius: 50%; border: none;
    background: rgba(0,0,0,0.72); color: #fff; font-size: 11px; line-height: 1;
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  }
  .att-chip {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 3px 8px; border-radius: 7px; font-size: 11.5px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.22));
    max-width: 210px;
  }
  .att-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .att-chip .att-remove {
    border: none; background: transparent; color: var(--color-text-tertiary, #88909c);
    cursor: pointer; font-size: 13px; padding: 0 2px; line-height: 1;
  }
  .att-chip .att-remove:hover { color: var(--color-text-primary, inherit); }

  .btn-plus {
    width: 26px; height: 26px; border-radius: 50%; border: none;
    background: transparent; color: var(--color-text-secondary, #a8b0bc);
    font-size: 17px; font-weight: 400; line-height: 1;
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    transition: background 120ms ease, color 120ms ease;
  }
  .btn-plus:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-primary, inherit);
  }
  .plus-popover {
    min-width: 185px; flex-direction: column;
    background: var(--color-background-primary, #17191f);
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 12px; padding: 6px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
  }
  .plus-ic {
    display: inline-flex; align-items: center; justify-content: center;
    width: 18px; height: 18px; flex-shrink: 0;
    color: var(--color-text-secondary, #9aa0aa);
  }
  .ac-desc {
    color: var(--color-text-tertiary, #88909c); font-size: 12px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;
  }
  .ac-ext {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px; font-weight: 700; width: 24px; text-align: center; flex-shrink: 0;
    padding: 1px 0; border-radius: 4px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.18));
    color: var(--color-text-secondary, #a8b0bc);
  }
  .ac-ext.ext-ts { color: #38bdf8; background: rgba(56,189,248,0.14); }
  .ac-ext.ext-js { color: #facc15; background: rgba(250,204,21,0.14); }
  .ac-ext.ext-md { color: #a78bfa; background: rgba(167,139,250,0.14); }
  .ac-ext.ext-json { color: #fb923c; background: rgba(251,146,60,0.14); }
  .ac-ext.ext-py { color: #4ade80; background: rgba(74,222,128,0.14); }
  .ac-ext.ext-swift { color: #f97316; background: rgba(249,115,22,0.14); }
  .ac-ext.ext-img { color: #f472b6; background: rgba(244,114,182,0.14); }
  /* Finer Collapsible Tasks Drawer with Smooth Animation */
  .tasks-drawer {
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.2));
    border-radius: 12px;
    background: color-mix(in srgb, var(--color-background-secondary, rgba(128,128,128,0.06)) 92%, transparent);
    overflow: hidden;
    transition: border-color 180ms ease, box-shadow 180ms ease;
  }
  .tasks-drawer.open {
    border-color: var(--color-border-primary, rgba(128,128,128,0.32));
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.14);
  }
  .tasks-bar {
    width: 100%; border: none; background: transparent; color: inherit;
    padding: 8px 12px; cursor: pointer;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    font-size: 12px;
    transition: background 140ms ease;
  }
  .tasks-bar:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.08)); }
  .tasks-bar-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .tasks-ring { flex-shrink: 0; }
  .tasks-ring.ring-done { color: var(--color-text-success, #22c55e); }
  .tasks-ring.ring-prog { color: var(--color-text-info, #3b82f6); }
  .tasks-ring.ring-idle { color: var(--color-text-tertiary, #88909c); }
  .tasks-label { font-weight: 600; font-size: 12px; letter-spacing: -0.01em; flex-shrink: 0; }
  .tasks-dot-sep { color: var(--color-text-tertiary, #6b7280); flex-shrink: 0; }
  .tasks-summary {
    color: var(--color-text-secondary, #9aa0aa);
    font-size: 12px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .tasks-bar-right { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .tasks-count-pill {
    font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
    padding: 1px 7px; border-radius: 999px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-secondary, #a8b0bc);
  }
  .tasks-chev {
    display: inline-block; font-size: 11px; color: var(--color-text-tertiary, #88909c);
    transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tasks-drawer.open .tasks-chev { transform: rotate(180deg); }
  .tasks-collapse {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition:
      grid-template-rows 260ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 200ms ease;
  }
  .tasks-drawer.open .tasks-collapse {
    grid-template-rows: 1fr;
    opacity: 1;
  }
  .tasks-collapse-inner { overflow: hidden; }
  .tasks-body {
    padding: 6px 10px 9px;
    display: flex; flex-direction: column; gap: 2px;
    max-height: 220px; overflow-y: auto;
    border-top: 1px solid var(--color-border-secondary, rgba(128,128,128,0.13));
  }
  .step-row {
    display: flex; align-items: center; gap: 9px;
    padding: 4px 6px; border-radius: 7px; font-size: 12px;
    transition: background 120ms ease;
  }
  .step-row:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.08)); }
  .step-badge {
    width: 16px; height: 16px; border-radius: 50%; flex-shrink: 0;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 10px; font-weight: 700;
  }
  .step-badge.step-done {
    background: color-mix(in srgb, var(--color-text-success, #22c55e) 16%, transparent);
    color: var(--color-text-success, #22c55e);
  }
  .step-badge.step-prog {
    border: 1.5px solid var(--color-text-info, #3b82f6);
    background: color-mix(in srgb, var(--color-text-info, #3b82f6) 14%, transparent);
  }
  .step-prog-dot {
    width: 6px; height: 6px; border-radius: 50%;
    background: var(--color-text-info, #3b82f6);
    animation: pulse 1.3s infinite;
  }
  .step-badge.step-fail {
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 16%, transparent);
    color: var(--color-text-danger, #ef4444);
  }
  .step-badge.step-skip {
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-tertiary, #888);
  }
  .step-badge.step-pend {
    border: 1.5px solid var(--color-border-primary, rgba(128,128,128,0.35));
  }
  .step-state-done .step-title { color: var(--color-text-secondary, #9aa0aa); }
  .step-state-in_progress .step-title { font-weight: 600; color: var(--color-text-primary, inherit); }

  /* Floating Composer */
  .composer-card {
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 14px;
    background: var(--color-background-secondary, rgba(128,128,128,0.06));
    padding: 10px 12px 8px;
    display: flex; flex-direction: column; gap: 8px;
    transition: border-color 140ms ease, box-shadow 140ms ease;
  }
  .composer-card:focus-within {
    border-color: var(--color-ring-primary, #3b82f6);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-ring-primary, #3b82f6) 18%, transparent);
  }
  .composer-input {
    width: 100%; border: none; background: transparent; resize: none;
    color: var(--color-text-primary, inherit);
    font-family: inherit; font-size: 13.5px; line-height: 1.45;
    min-height: 40px; max-height: 180px; outline: none;
  }
  .composer-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .composer-picks { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .menu-anchor { position: relative; }
  .ghost-trigger {
    border: none; background: transparent; color: var(--color-text-primary, inherit);
    padding: 4px 8px; border-radius: 8px; font-size: 12.5px; cursor: pointer;
    display: inline-flex; align-items: center; gap: 5px;
    transition: background 120ms ease;
    white-space: nowrap;
  }
  .ghost-trigger:hover { background: var(--color-background-tertiary, rgba(128,128,128,0.14)); }
  .trig-primary { font-weight: 500; color: var(--color-text-primary, inherit); }
  .trig-secondary { color: var(--color-text-secondary, #9aa0aa); font-weight: 400; }
  .trig-chev { font-size: 10.5px; color: var(--color-text-tertiary, #7f8794); margin-left: 1px; }

  .ctx-indicator {
    border: none; background: transparent;
    display: inline-flex; align-items: center; gap: 5px;
    padding: 4px 8px; border-radius: 999px;
    font-size: 12px; font-variant-numeric: tabular-nums;
    color: var(--color-text-secondary, #9aa0aa);
    cursor: pointer; white-space: nowrap;
    transition: background 120ms ease, color 120ms ease;
  }
  .ctx-indicator:hover, .ctx-indicator.active {
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-primary, inherit);
  }
  .ctx-ring.ctx-ok { color: var(--color-text-secondary, #9aa0aa); }
  .ctx-ring.ctx-warn { color: var(--color-text-warning, #f59e0b); }
  .ctx-ring.ctx-danger { color: var(--color-text-danger, #ef4444); }

  .ctx-card {
    width: 285px;
    background: var(--color-background-primary, #17191f);
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 13px;
    padding: 12px 14px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
    display: flex; flex-direction: column; gap: 10px;
  }
  .ctx-title { font-size: 12px; color: var(--color-text-tertiary, #88909c); font-weight: 500; }
  .ctx-head-row { display: flex; align-items: baseline; justify-content: space-between; margin-top: -4px; }
  .ctx-used-pct { font-size: 13.5px; font-weight: 600; color: var(--color-text-primary, inherit); font-variant-numeric: tabular-nums; }
  .ctx-used-nums { font-size: 12px; color: var(--color-text-secondary, #9aa0aa); font-variant-numeric: tabular-nums; }
  .ctx-seg-bar, .ctx-split-bar {
    height: 6px; border-radius: 999px; overflow: hidden;
    background: var(--color-background-tertiary, rgba(128,128,128,0.18));
    display: flex; gap: 1px;
  }
  .ctx-split-bar { height: 5px; margin-top: 2px; }
  .ctx-seg { height: 100%; }
  .seg-cached { background: #3b82f6; }
  .seg-input { background: #f97316; }
  .seg-amber { background: #f59e0b; }
  .ctx-rows { display: flex; flex-direction: column; gap: 6px; }
  .ctx-rows.compact { gap: 5px; }
  .ctx-row {
    display: grid; grid-template-columns: 10px 1fr auto 48px; align-items: center; gap: 8px;
    font-size: 12px; font-variant-numeric: tabular-nums;
  }
  .ctx-dot { width: 8px; height: 8px; border-radius: 2.5px; }
  .ctx-dot.round { border-radius: 50%; width: 7px; height: 7px; }
  .dot-blue { background: #3b82f6; }
  .dot-amber { background: #f59e0b; }
  .dot-green { background: #10b981; }
  .dot-free { background: var(--color-background-tertiary, rgba(128,128,128,0.3)); border: 1px solid var(--color-border-primary, rgba(128,128,128,0.35)); }
  .ctx-row-name { color: var(--color-text-secondary, #b4bcc8); white-space: nowrap; }
  .ctx-row-val { color: var(--color-text-secondary, #9aa0aa); text-align: right; white-space: nowrap; }
  .ctx-row-pct { color: var(--color-text-primary, inherit); font-weight: 600; text-align: right; white-space: nowrap; }
  .ctx-row-meta { color: var(--color-text-tertiary, #7f8794); font-size: 11px; text-align: right; white-space: nowrap; }
  .ctx-sub-label { font-size: 11px; color: var(--color-text-tertiary, #88909c); font-weight: 500; margin-top: 2px; margin-bottom: -4px; }
  .ctx-footer { border-top: 1px solid var(--color-border-primary, rgba(128,128,128,0.22)); padding-top: 8px; margin-top: 2px; }

  .native-popover {
    position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 60;
    display: flex; align-items: flex-start; gap: 6px;
    animation: popIn 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .native-popover.align-right { left: auto; right: 0; }
  @keyframes popIn {
    from { opacity: 0; transform: translateY(5px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .pop-main, .pop-submenu, .mode-popover {
    background: var(--color-background-primary, #17191f);
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 12px;
    padding: 6px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
    display: flex; flex-direction: column; gap: 1px;
  }
  .pop-main { min-width: 245px; max-height: 340px; overflow-y: auto; }
  .pop-submenu { min-width: 155px; }
  .mode-popover { min-width: 290px; flex-direction: column; gap: 2px; }

  .perm-trigger {
    border: none; background: transparent;
    color: var(--color-text-secondary, #b4bcc8);
    padding: 4px 9px; border-radius: 999px; font-size: 12.5px; font-weight: 500;
    cursor: pointer; display: inline-flex; align-items: center; gap: 6px;
    transition: background 120ms ease, color 120ms ease;
    white-space: nowrap;
  }
  .perm-trigger:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-primary, inherit);
  }
  .perm-ic { display: inline-flex; align-items: center; color: var(--color-text-secondary, #a8b0bc); }
  .perm-pop-item { padding: 8px 10px; align-items: center; gap: 10px; }
  .perm-pop-ic {
    display: inline-flex; align-items: center; justify-content: center;
    width: 20px; color: var(--color-text-secondary, #b4bcc8); flex-shrink: 0;
  }
  .perm-pop-title { display: inline-flex; align-items: center; gap: 6px; font-weight: 500; font-size: 13px; }
  .perm-pop-item.active .perm-pop-title { font-weight: 600; }
  .perm-badge {
    font-size: 10.5px; font-weight: 500; padding: 1px 6px; border-radius: 999px;
    background: var(--color-background-tertiary, rgba(128,128,128,0.18));
    color: var(--color-text-secondary, #9aa0aa);
  }

  .btn-mic {
    border: none; background: transparent;
    color: var(--color-text-secondary, #9aa0aa);
    min-width: 28px; height: 28px; padding: 0 6px; border-radius: 999px;
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    transition: background 120ms ease, color 120ms ease;
  }
  .btn-mic:hover {
    background: var(--color-background-tertiary, rgba(128,128,128,0.16));
    color: var(--color-text-primary, inherit);
  }
  .btn-mic.recording {
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 18%, transparent);
    color: var(--color-text-danger, #ef4444);
    padding: 0 10px;
  }
  .btn-mic.transcribing {
    background: color-mix(in srgb, var(--color-text-info, #3b82f6) 16%, transparent);
    color: var(--color-text-info, #60a5fa);
    padding: 0 10px;
  }
  .waveform {
    display: inline-flex; align-items: center; justify-content: center;
    gap: 2.5px; height: 14px;
  }
  .wave-bar {
    width: 2.5px; height: 5px; border-radius: 999px;
    background: currentColor;
    animation: waveBounce 0.9s ease-in-out infinite;
  }
  .wave-bar:nth-child(1) { animation-delay: 0s; }
  .wave-bar:nth-child(2) { animation-delay: 0.14s; }
  .wave-bar:nth-child(3) { animation-delay: 0.28s; }
  .wave-bar:nth-child(4) { animation-delay: 0.18s; }
  .wave-bar:nth-child(5) { animation-delay: 0.06s; }
  .waveform.transcribing .wave-bar { animation-duration: 1.2s; opacity: 0.85; }
  @keyframes waveBounce {
    0%, 100% { height: 4px; opacity: 0.6; }
    50% { height: 14px; opacity: 1; }
  }
  .pop-hdr {
    font-size: 11px; font-weight: 500; color: var(--color-text-tertiary, #7f8794);
    padding: 4px 9px 5px;
  }
  .pop-item {
    border: none; background: transparent; color: var(--color-text-primary, inherit);
    width: 100%; text-align: left; padding: 7px 9px; border-radius: 8px;
    font-size: 12.5px; cursor: pointer;
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    transition: background 100ms ease;
    white-space: nowrap;
  }
  .pop-item:hover, .pop-item.hovered { background: var(--color-background-tertiary, rgba(128,128,128,0.15)); }
  .pop-item.plus-item { justify-content: flex-start; gap: 10px; padding: 7px 10px; text-align: left; }
  .pop-item.active .pop-fam-name { font-weight: 600; }
  .pop-item-text { display: inline-flex; align-items: baseline; gap: 6px; }
  .pop-fam-tier { font-size: 12px; color: var(--color-text-secondary, #8e96a3); }
  .pop-right-ic, .pop-check { font-size: 12px; color: var(--color-text-secondary, #a8b0bc); width: 16px; text-align: right; flex-shrink: 0; }
  .pop-mode-col { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; text-align: left; }
  .pop-mode-desc { font-size: 11px; color: var(--color-text-tertiary, #7f8794); }

  .pill-select {
    appearance: none; -webkit-appearance: none;
    font-size: 12px; font-weight: 500;
    padding: 4px 10px; border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--color-text-secondary, #b4bcc8);
    cursor: pointer; outline: none; max-width: 220px;
    transition: background 110ms ease, color 110ms ease;
  }
  .pill-select:hover {
    color: var(--color-text-primary, inherit);
    background: var(--color-background-tertiary, rgba(128,128,128,0.14));
  }
  .composer-send-group { display: flex; align-items: center; gap: 8px; }
  .kbd-hint { font-size: 11px; color: var(--color-text-tertiary, #7f8794); }
  .btn-send {
    width: 28px; height: 28px; border-radius: 50%; border: none;
    background: var(--color-ring-primary, #3b82f6); color: #fff;
    font-size: 14px; font-weight: 700; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    transition: transform 100ms ease, filter 100ms ease;
  }
  .btn-send:hover:not(:disabled) { filter: brightness(1.1); transform: translateY(-1px); }
  .btn-send:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-stop {
    width: 28px; height: 28px; border-radius: 50%; border: none;
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 18%, transparent);
    color: var(--color-text-danger, #ef4444);
    cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    transition: background 120ms ease, transform 100ms ease;
  }
  .btn-stop:hover {
    background: color-mix(in srgb, var(--color-text-danger, #ef4444) 28%, transparent);
    transform: scale(1.04);
  }
  .stop-sq {
    width: 9px; height: 9px; border-radius: 2px;
    background: var(--color-text-danger, #ef4444);
    display: block;
  }

  /* Modal & Empty */
  .empty-list, .empty-chat {
    padding: 36px 16px; text-align: center; color: var(--color-text-secondary, #9aa0aa);
  }
  .empty-title { font-weight: 600; font-size: 14px; color: var(--color-text-primary, inherit); margin-bottom: 6px; }
  .empty-sub { font-size: 12px; }
  .modal-backdrop {
    position: fixed; inset: 0; background: rgba(0,0,0,0.5);
    display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 50;
  }
  .modal-card {
    width: 100%; max-width: 490px;
    background: var(--color-background-primary, #16181e);
    border: 1px solid var(--color-border-primary, rgba(128,128,128,0.28));
    border-radius: 14px; padding: 16px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .modal-hdr { display: flex; align-items: center; justify-content: space-between; font-weight: 600; font-size: 14px; }
  .field-label { font-size: 11.5px; font-weight: 600; color: var(--color-text-secondary, #9aa0aa); }
  .modal-textarea {
    width: 100%; padding: 8px 10px; border-radius: 8px;
    border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.24));
    background: var(--color-background-secondary, transparent);
    color: var(--color-text-primary, inherit); font-family: inherit; font-size: 13px; outline: none;
  }
  .modal-textarea:focus { border-color: var(--color-ring-primary, #3b82f6); }
  .modal-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; }

  @media (max-width: 720px) {
    .workspace { grid-template-columns: 1fr; }
    .shell:not(.mobile-detail) .pane-right { display: none; }
    .shell.mobile-detail .pane-list { display: none; }
    .back-btn {
      display: inline-flex; border: 1px solid var(--color-border-secondary, rgba(128,128,128,0.25));
      background: transparent; color: inherit; border-radius: 6px; padding: 2px 7px; font-size: 12px; cursor: pointer;
    }
    .hdr-ws, .hdr-stat { display: none; }
  }
</style>
</head>
<body>
<div id="app"></div>
<script>${jsCode}</script>
</body>
</html>`;

writeFileSync(outHtml, html, 'utf8');
console.log(`Built ${outHtml} (${Buffer.byteLength(html, 'utf8')} bytes)`);
