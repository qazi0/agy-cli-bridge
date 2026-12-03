#!/usr/bin/env node
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(__dirname);
const APP_URI = 'ui://cli-bridge/app.html';
const APP_HTML_PATH = process.env.CLI_SESSIONS_APP_HTML || join(PLUGIN_ROOT, 'app', 'dist.html');
const CLI_DATA_DIR = process.env.ANTIGRAVITY_CLI_DATA_DIR || join(homedir(), '.gemini', 'antigravity-cli');
const SUMMARIES_DB_PATH = join(CLI_DATA_DIR, 'conversation_summaries.db');
const BRAIN_DIR = join(CLI_DATA_DIR, 'brain');
const CONVERSATIONS_DIR = join(CLI_DATA_DIR, 'conversations');

function resolveAgyBinary() {
  const isWin = process.platform === 'win32';
  const candidates = [
    process.env.AGY_BIN,
    isWin ? join(homedir(), '.local', 'bin', 'agy.exe') : join(homedir(), '.local', 'bin', 'agy'),
    isWin ? join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity-cli', 'agy.exe') : '/opt/homebrew/bin/agy',
    isWin ? '' : '/usr/local/bin/agy',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return isWin ? 'agy.exe' : 'agy';
}

function isVoiceSupported() {
  if (process.platform !== 'darwin') return false;
  const helperApp = join(PLUGIN_ROOT, 'bin', 'AgyVoiceHelper.app');
  const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].some((p) => existsSync(p));
  return existsSync(helperApp) && ffmpeg;
}

// Active UI-triggered runs: key (conversationId or "new:<ts>") -> run info
const activeRuns = new Map();

let cachedModels = null;
function getAvailableModels() {
  if (cachedModels) return cachedModels;
  const fallback = [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
  ];
  try {
    const out = execFileSync(resolveAgyBinary(), ['models'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const parsed = out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.includes('\t'))
      .map((l) => {
        const [id, ...rest] = l.split('\t');
        return { id: id.trim(), label: rest.join(' ').trim() || id.trim() };
      })
      .filter((m) => m.id);
    if (parsed.length > 0) {
      cachedModels = parsed;
      return cachedModels;
    }
  } catch {}
  cachedModels = fallback;
  return cachedModels;
}

// In-memory cache keyed by conversationId -> { mtimeMs, size, parsed }
const transcriptCache = new Map();

function stripXmlTags(text) {
  if (!text) return '';
  return String(text)
    .replace(/<\/?USER_REQUEST>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
    .replace(/<EPHEMERAL_MESSAGE>[\s\S]*?<\/EPHEMERAL_MESSAGE>/gi, '')
    .replace(/<SYSTEM_REMINDER>[\s\S]*?<\/SYSTEM_REMINDER>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseWorkspaceUris(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((uri) => {
      const clean = String(uri).replace(/^file:\/\//, '');
      const decoded = decodeURIComponent(clean);
      const parts = decoded.split('/').filter(Boolean);
      const shortName = parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : (parts[0] || decoded);
      return { uri: String(uri), path: decoded, shortName };
    });
  } catch {
    return [];
  }
}

function safeParseJson(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function summarizeToolCall(tc) {
  const name = tc?.name || 'tool';
  const args = tc?.args || {};
  const command = args.CommandLine || args.command || '';
  const fullPath = args.Path || args.path || args.TargetFile || args.AbsolutePath || '';
  let detail = '';
  if (args.toolSummary) detail = String(args.toolSummary);
  else if (fullPath) detail = basename(String(fullPath));
  else if (command) detail = String(command).slice(0, 140);
  else if (args.focus) detail = String(args.focus);
  else if (args.query) detail = String(args.query).slice(0, 120);
  else if (args.Role) detail = String(args.Role);
  else if (args.Pattern) detail = String(args.Pattern).slice(0, 100);
  return {
    name,
    detail,
    command: command ? String(command).slice(0, 400) : '',
    path: fullPath ? String(fullPath) : '',
  };
}

const INTERNAL_TOOLS = new Set(['update_steps', 'update_focus']);

function parseTranscript(conversationId) {
  const transcriptPath = join(BRAIN_DIR, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  if (!existsSync(transcriptPath)) {
    return null;
  }

  let st;
  try {
    st = statSync(transcriptPath);
  } catch {
    return null;
  }

  const cached = transcriptCache.get(conversationId);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.parsed;
  }

  let raw;
  try {
    raw = readFileSync(transcriptPath, 'utf8');
  } catch {
    return null;
  }

  const lines = raw.split('\n').filter(Boolean);
  let model = '';
  let focus = '';
  let focusAt = null;
  let steps = [];
  let stepsAt = null;
  let lastInputTokens = 0;
  let lastCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let firstPrompt = '';
  let lastAssistantMessage = '';
  let lastStep = null;
  let turns = [];

  function getOrCreateAssistantTurn(entry) {
    const prev = turns[turns.length - 1];
    if (prev && prev.kind === 'assistant') {
      prev.updatedAt = entry.created_at || prev.updatedAt;
      if (entry.model) prev.model = entry.model;
      return prev;
    }
    const turn = {
      id: `a-${entry.step_index ?? turns.length}`,
      kind: 'assistant',
      createdAt: entry.created_at || null,
      updatedAt: entry.created_at || null,
      model: entry.model || model || '',
      blocks: [],
    };
    turns.push(turn);
    return turn;
  }

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    lastStep = entry;
    if (entry.model) model = entry.model;
    if (typeof entry.input_tokens === 'number' || typeof entry.cache_read_tokens === 'number') {
      lastInputTokens = Number(entry.input_tokens || 0);
      lastCacheReadTokens = Number(entry.cache_read_tokens || 0);
    }
    if (typeof entry.output_tokens === 'number') {
      totalOutputTokens += Number(entry.output_tokens || 0);
    }

    const cleanContent = stripXmlTags(entry.content || '');
    if (entry.type === 'USER_INPUT' && cleanContent) {
      if (!firstPrompt) firstPrompt = cleanContent.slice(0, 240);
      turns.push({
        id: `u-${entry.step_index ?? turns.length}`,
        kind: 'user',
        createdAt: entry.created_at || null,
        text: cleanContent.slice(0, 6000),
      });
      continue;
    }

    if (entry.type === 'PLANNER_RESPONSE') {
      const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
      const visibleTools = [];
      for (const tc of toolCalls) {
        if (tc?.name === 'update_focus' && tc?.args?.focus) {
          focus = String(tc.args.focus);
          focusAt = entry.created_at || null;
        } else if (tc?.name === 'update_steps' && tc?.args?.steps) {
          const parsedSteps = safeParseJson(tc.args.steps);
          if (Array.isArray(parsedSteps)) {
            steps = parsedSteps.map((s) => ({
              title: String(s?.title || ''),
              status: String(s?.status || 'pending'),
            }));
            stepsAt = entry.created_at || null;
          }
        }
        if (tc?.name && !INTERNAL_TOOLS.has(tc.name)) {
          visibleTools.push(summarizeToolCall(tc));
        }
      }

      if (cleanContent) {
        lastAssistantMessage = cleanContent.slice(0, 500);
      }

      if (cleanContent || visibleTools.length > 0) {
        const turn = getOrCreateAssistantTurn(entry);
        if (cleanContent) {
          turn.blocks.push({
            id: `t-${entry.step_index ?? turn.blocks.length}`,
            type: 'text',
            text: cleanContent.slice(0, 16000),
            createdAt: entry.created_at || null,
          });
        }
        if (visibleTools.length > 0) {
          const lastBlock = turn.blocks[turn.blocks.length - 1];
          if (lastBlock && lastBlock.type === 'tools') {
            lastBlock.tools.push(...visibleTools);
          } else {
            turn.blocks.push({
              id: `g-${entry.step_index ?? turn.blocks.length}`,
              type: 'tools',
              tools: visibleTools,
              createdAt: entry.created_at || null,
            });
          }
        }
      }
    }
  }

  // Keep the last 24 turns so payload stays fast and well under 1 MiB
  if (turns.length > 24) {
    turns = turns.slice(-24);
  }

  const contextTokens = lastInputTokens + lastCacheReadTokens;
  const cacheHitRate = contextTokens > 0 ? Number(((lastCacheReadTokens / contextTokens) * 100).toFixed(1)) : 0;

  const parsed = {
    mtimeMs: st.mtimeMs,
    lineCount: lines.length,
    model,
    focus,
    focusAt,
    steps,
    stepsAt,
    contextTokens,
    lastInputTokens,
    lastCacheReadTokens,
    totalOutputTokens,
    cacheHitRate,
    firstPrompt,
    lastAssistantMessage,
    lastStepType: lastStep?.type || '',
    lastStepStatus: lastStep?.status || '',
    lastStepSource: lastStep?.source || '',
    lastStepAt: lastStep?.created_at || null,
    turns,
  };

  transcriptCache.set(conversationId, { mtimeMs: st.mtimeMs, size: st.size, parsed });
  return parsed;
}

function deriveState(row, transcript) {
  const run = activeRuns.get(row.conversation_id);
  if (run && run.running) {
    return 'running';
  }
  const rawStatus = String(row.status || '').toUpperCase();
  if (Number(row.killed) === 1 || rawStatus.includes('CANCEL') || rawStatus.includes('KILLED')) {
    return 'killed';
  }
  if (rawStatus.includes('WAITING') || rawStatus.includes('PENDING_USER')) {
    return 'waiting';
  }
  if (rawStatus.includes('RUNNING') || rawStatus.includes('IN_PROGRESS') || Number(row.not_fully_idle) === 1) {
    return 'running';
  }
  // Heuristic: if transcript was just written in the last 12s and the last step isn't a finished model text turn
  if (transcript && Date.now() - transcript.mtimeMs < 12_000) {
    if (transcript.lastStepStatus && transcript.lastStepStatus !== 'DONE') {
      return 'running';
    }
    if (transcript.lastStepSource === 'USER_EXPLICIT') {
      return 'running';
    }
  }
  return 'idle';
}

function readSummaries(limit = 50) {
  if (!existsSync(SUMMARIES_DB_PATH)) {
    return [];
  }

  const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
  const sql = `
    SELECT
      conversation_id,
      title,
      preview,
      step_count,
      last_modified_time,
      workspace_uris,
      status,
      source,
      project_id,
      agent_name,
      parent_conversation_id,
      nesting_depth,
      not_fully_idle,
      killed,
      last_user_input_time,
      app_data_dir
    FROM conversation_summaries
    WHERE app_data_dir = 'antigravity-cli'
    ORDER BY last_modified_time DESC
    LIMIT ${safeLimit}
  `;

  if (DatabaseSync) {
    let db;
    try {
      db = new DatabaseSync(SUMMARIES_DB_PATH, { readOnly: true });
      return db.prepare(sql).all();
    } catch {
      // Fall through to sqlite3 CLI fallback
    } finally {
      try { db?.close(); } catch {}
    }
  }

  // Fallback for Node < 22.5 (no node:sqlite builtin): use system sqlite3 CLI if available
  const sqliteBins = process.platform === 'win32'
    ? ['sqlite3.exe', 'sqlite3']
    : ['/usr/bin/sqlite3', '/opt/homebrew/bin/sqlite3', '/usr/local/bin/sqlite3', 'sqlite3'];
  for (const bin of sqliteBins) {
    if (bin.includes('/') && !existsSync(bin)) continue;
    try {
      const out = execFileSync(bin, ['-readonly', '-json', SUMMARIES_DB_PATH, sql], {
        encoding: 'utf8',
        timeout: 4000,
        maxBuffer: 4 * 1024 * 1024,
      }).trim();
      if (!out) return [];
      const rows = JSON.parse(out);
      return Array.isArray(rows) ? rows : [];
    } catch {
      // Try next sqlite3 candidate
    }
  }

  // Graceful fallback: brain/*/transcript.jsonl scanner will still discover sessions
  return [];
}

function listCliSessions({ limit = 40, includeSubagents = true } = {}) {
  const rows = readSummaries(limit);
  if (rows.length === 1 && rows[0]._error) {
    return {
      cliDataDir: CLI_DATA_DIR,
      refreshedAt: new Date().toISOString(),
      error: rows[0]._error,
      counts: { total: 0, running: 0, waiting: 0, idle: 0 },
      sessions: [],
    };
  }

  // Also discover any conversation in brain/ or conversations/ not yet in summaries DB
  const seen = new Set(rows.map((r) => r.conversation_id));
  const sessions = [];

  for (const row of rows) {
    if (!includeSubagents && row.parent_conversation_id) continue;
    const id = row.conversation_id;
    const transcript = parseTranscript(id);
    const state = deriveState(row, transcript);
    const workspaces = parseWorkspaceUris(row.workspace_uris);
    const cleanTitle = stripXmlTags(row.title) || stripXmlTags(row.preview) || transcript?.firstPrompt || id.slice(0, 8);
    const completedSteps = (transcript?.steps || []).filter((s) => s.status === 'done').length;
    const totalChecklistSteps = (transcript?.steps || []).length;

    sessions.push({
      id,
      title: cleanTitle.slice(0, 140),
      preview: stripXmlTags(row.preview || transcript?.firstPrompt || '').slice(0, 220),
      state,
      rawStatus: row.status || '',
      stepCount: Number(row.step_count || transcript?.lineCount || 0),
      lastModifiedTime: row.last_modified_time,
      lastUserInputTime: row.last_user_input_time,
      workspaces,
      workspaceLabel: workspaces[0]?.shortName || 'No workspace',
      workspacePath: workspaces[0]?.path || '',
      parentId: row.parent_conversation_id || '',
      nestingDepth: Number(row.nesting_depth || 0),
      agentName: row.agent_name || '',
      model: transcript?.model || '',
      focus: transcript?.focus || '',
      checklistDone: completedSteps,
      checklistTotal: totalChecklistSteps,
      contextTokens: transcript?.contextTokens || 0,
      lastInputTokens: transcript?.lastInputTokens || 0,
      lastCacheReadTokens: transcript?.lastCacheReadTokens || 0,
      cacheHitRate: transcript?.cacheHitRate || 0,
      totalOutputTokens: transcript?.totalOutputTokens || 0,
      lastAssistantSnippet: (transcript?.lastAssistantMessage || '').slice(0, 200),
      hasTranscript: Boolean(transcript),
      resumeCommand: `agy --resume ${id}`,
    });
  }

  // Fallback: only scan brain/<uuid> if summaries DB didn't already fill the requested limit
  if (sessions.length < limit && existsSync(BRAIN_DIR)) {
    try {
      const candidates = [];
      for (const entry of readdirSync(BRAIN_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory() || seen.has(entry.name)) continue;
        try {
          const st = statSync(join(BRAIN_DIR, entry.name));
          candidates.push({ name: entry.name, mtimeMs: st.mtimeMs });
        } catch {}
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const needed = Math.max(0, limit - sessions.length);
      for (const c of candidates.slice(0, needed)) {
        const transcript = parseTranscript(c.name);
        if (!transcript) continue;
        const state = Date.now() - transcript.mtimeMs < 12_000 ? 'running' : 'idle';
        sessions.push({
          id: c.name,
          title: (transcript.firstPrompt || c.name.slice(0, 8)).slice(0, 140),
          preview: (transcript.firstPrompt || '').slice(0, 220),
          state,
          rawStatus: '',
          stepCount: transcript.lineCount,
          lastModifiedTime: new Date(transcript.mtimeMs).toISOString(),
          lastUserInputTime: null,
          workspaces: [],
          workspaceLabel: 'Local CLI',
          workspacePath: '',
          parentId: '',
          nestingDepth: 0,
          agentName: '',
          model: transcript.model,
          focus: transcript.focus,
          checklistDone: transcript.steps.filter((s) => s.status === 'done').length,
          checklistTotal: transcript.steps.length,
          contextTokens: transcript.contextTokens,
          lastInputTokens: transcript.lastInputTokens,
          lastCacheReadTokens: transcript.lastCacheReadTokens,
          cacheHitRate: transcript.cacheHitRate,
          totalOutputTokens: transcript.totalOutputTokens,
          lastAssistantSnippet: transcript.lastAssistantMessage.slice(0, 200),
          hasTranscript: true,
          resumeCommand: `agy --resume ${c.name}`,
        });
      }
    } catch {}
  }

  // Sort: running -> waiting -> newest lastModifiedTime, then strictly cap to limit
  const stateRank = { running: 0, waiting: 1, idle: 2, killed: 3 };
  sessions.sort((a, b) => {
    const rDiff = (stateRank[a.state] ?? 2) - (stateRank[b.state] ?? 2);
    if (rDiff !== 0) return rDiff;
    return Date.parse(b.lastModifiedTime || 0) - Date.parse(a.lastModifiedTime || 0);
  });
  if (sessions.length > limit) {
    sessions.length = limit;
  }

  const counts = {
    total: sessions.length,
    running: sessions.filter((s) => s.state === 'running').length,
    waiting: sessions.filter((s) => s.state === 'waiting').length,
    idle: sessions.filter((s) => s.state === 'idle' || s.state === 'killed').length,
  };

  return {
    cliDataDir: CLI_DATA_DIR,
    refreshedAt: new Date().toISOString(),
    counts,
    sessions,
  };
}

function getCliSessionDetail(conversationId) {
  const list = listCliSessions({ limit: 80, includeSubagents: true });
  const summary = list.sessions.find((s) => s.id === conversationId);
  const transcript = parseTranscript(conversationId);

  // List any markdown artifacts in brain/<id>/
  let artifacts = [];
  const brainSessionDir = join(BRAIN_DIR, conversationId);
  if (existsSync(brainSessionDir)) {
    try {
      artifacts = readdirSync(brainSessionDir)
        .filter((f) => f.endsWith('.md'))
        .map((f) => ({ name: f, path: join(brainSessionDir, f) }));
    } catch {}
  }

  const dbPath = join(CONVERSATIONS_DIR, `${conversationId}.db`);
  let dbSizeBytes = 0;
  try {
    if (existsSync(dbPath)) dbSizeBytes = statSync(dbPath).size;
  } catch {}

  const run = activeRuns.get(conversationId);
  const uiRun = run
    ? {
        running: run.running,
        pid: run.pid,
        startedAt: run.startedAt,
        mode: run.mode,
        prompt: run.prompt,
        exitCode: run.exitCode,
        errorText: run.stderrTail || '',
      }
    : null;

  return {
    refreshedAt: new Date().toISOString(),
    session: summary || {
      id: conversationId,
      title: transcript?.firstPrompt?.slice(0, 140) || conversationId,
      state: run?.running ? 'running' : 'idle',
      stepCount: transcript?.lineCount || 0,
      workspaceLabel: 'Local CLI',
      workspacePath: '',
      model: transcript?.model || '',
      focus: transcript?.focus || '',
      resumeCommand: `agy --resume ${conversationId}`,
    },
    uiRun,
    steps: transcript?.steps || [],
    focus: transcript?.focus || '',
    focusAt: transcript?.focusAt || null,
    turns: transcript?.turns || [],
    artifacts,
    dbSizeBytes,
  };
}

function launchAgyPrompt({ conversationId = '', prompt, workspacePath = '', mode = 'auto', model = '', addDirs = [], attachments = [] }) {
  const agyBin = resolveAgyBinary();
  let cleanPrompt = String(prompt || '').trim();
  const validAttachments = (Array.isArray(attachments) ? attachments : []).filter((p) => p && existsSync(p));
  if (validAttachments.length > 0) {
    const refs = validAttachments.map((p) => `Attached file: ${p}`).join('\n');
    cleanPrompt = cleanPrompt ? `${refs}\n\n${cleanPrompt}` : refs;
  }
  if (!cleanPrompt) {
    return { ok: false, error: 'Prompt cannot be empty.' };
  }

  let cwd = workspacePath && existsSync(workspacePath) ? workspacePath : '';
  if (!cwd && conversationId) {
    const existing = listCliSessions({ limit: 80 }).sessions.find((s) => s.id === conversationId);
    if (existing?.workspacePath && existsSync(existing.workspacePath)) {
      cwd = existing.workspacePath;
    }
  }
  if (!cwd) cwd = homedir();

  const runKey = conversationId || `new:${Date.now()}`;
  const prev = activeRuns.get(runKey);
  if (prev?.running) {
    return { ok: false, error: 'A prompt is already running for this session. Stop it or wait for it to finish.' };
  }
  if (conversationId) {
    const liveSummary = listCliSessions({ limit: 80 }).sessions.find((s) => s.id === conversationId);
    if (liveSummary?.state === 'running') {
      return {
        ok: false,
        error: 'This session is currently mid-turn in a terminal. Wait for the turn to finish before sending a follow-up from the UI.',
      };
    }
  }

  const args = [];
  if (conversationId) {
    args.push('--resume', conversationId);
  }
  for (const dir of Array.isArray(addDirs) ? addDirs : []) {
    if (dir && existsSync(dir)) args.push('--add-dir', dir);
  }
  if (mode === 'turbo') {
    args.push('--dangerously-skip-permissions');
  } else if (mode === 'request-review' || mode === 'plan') {
    args.push('--mode', 'plan');
  } else if (mode === 'auto') {
    args.push('--mode', 'auto');
  } else {
    args.push('--mode', 'accept-edits');
  }
  if (model && /^[a-zA-Z0-9._-]+$/.test(model)) {
    args.push('--model', model);
  }
  args.push('-p', cleanPrompt);

  const child = spawn(agyBin, args, {
    cwd,
    env: {
      ...process.env,
      PATH: `${join(homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const runState = {
    running: true,
    pid: child.pid || null,
    startedAt: new Date().toISOString(),
    mode,
    cwd,
    prompt: cleanPrompt.slice(0, 300),
    stderrTail: '',
    exitCode: null,
    child,
  };
  activeRuns.set(runKey, runState);

  const appendErr = (chunk) => {
    const s = String(chunk || '');
    runState.stderrTail = (runState.stderrTail + s).slice(-1500);
  };
  child.stderr?.on('data', appendErr);
  child.on('error', (err) => {
    runState.running = false;
    runState.exitCode = -1;
    appendErr(`\n${err?.message || err}`);
  });
  child.on('close', (code) => {
    runState.running = false;
    runState.exitCode = code;
    runState.child = null;
  });

  return {
    ok: true,
    runKey,
    conversationId: conversationId || null,
    pid: child.pid || null,
    cwd,
    mode,
    startedAt: runState.startedAt,
  };
}

function stopAgyRun(conversationId) {
  const run = activeRuns.get(conversationId);
  if (!run || !run.running || !run.child) {
    return { ok: false, error: 'No UI-launched run is currently active for this session.' };
  }
  try {
    run.child.kill('SIGTERM');
    run.running = false;
    return { ok: true, stoppedPid: run.pid };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

const server = new McpServer({
  name: 'cli-bridge',
  version: '1.0.0',
});

// UI Resource
server.registerResource(
  'cli-bridge-app',
  APP_URI,
  {
    title: 'CLI Bridge',
    description: 'Monitor and interact with local Antigravity CLI (agy) sessions',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = existsSync(APP_HTML_PATH)
      ? readFileSync(APP_HTML_PATH, 'utf8')
      : '<!doctype html><html><body><p>CLI Sessions UI bundle not built yet.</p></body></html>';
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

// Primary entrypoint tool (Global sidebar + Aux pane + callable by model)
server.registerTool(
  'open_cli_bridge',
  {
    title: 'CLI Bridge',
    description: 'Open CLI Bridge to monitor local agy CLI sessions, live checklists, and send follow-up prompts.',
    inputSchema: {
      sessionId: z.string().optional().describe('Optional CLI conversation ID to pre-select.'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'CLI Bridge' },
          { type: 'aux_pane', title: 'CLI Bridge' },
        ],
      },
    },
  },
  async ({ sessionId } = {}) => {
    const data = listCliSessions({ limit: 40 });
    const selectedId = sessionId || data.sessions[0]?.id || null;
    const detail = selectedId ? getCliSessionDetail(selectedId) : null;

    const lines = [
      `Local Antigravity CLI sessions: ${data.counts.total} total (${data.counts.running} running, ${data.counts.waiting} waiting, ${data.counts.idle} idle).`,
      ...data.sessions.slice(0, 8).map((s) => `- [${s.state.toUpperCase()}] ${s.title} (${s.workspaceLabel}, ${s.stepCount} steps, id: ${s.id})`),
    ];

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        ...data,
        platform: process.platform,
        voiceSupported: isVoiceSupported(),
        models: getAvailableModels(),
        slashCommands: listSlashCommandsAndSkills(),
        selectedId,
        initialDetail: detail,
      },
    };
  }
);

// App-only live polling tool: list sessions
server.registerTool(
  'cli_sessions_list',
  {
    title: 'List CLI Sessions (App)',
    description: 'Fetch latest local Antigravity CLI sessions for live UI refresh.',
    inputSchema: {
      limit: z.number().int().min(1).max(100).optional(),
      includeSubagents: z.boolean().optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ limit = 40, includeSubagents = true } = {}) => {
    const data = listCliSessions({ limit, includeSubagents });
    return {
      content: [{ type: 'text', text: `Loaded ${data.counts.total} CLI sessions.` }],
      structuredContent: data,
    };
  }
);

// App-only live polling tool: session detail
server.registerTool(
  'cli_sessions_detail',
  {
    title: 'Get CLI Session Detail (App)',
    description: 'Fetch live checklist, focus, and recent transcript events for a specific local CLI session.',
    inputSchema: {
      conversationId: z.string().min(1),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ conversationId }) => {
    const detail = getCliSessionDetail(conversationId);
    return {
      content: [{ type: 'text', text: `Loaded detail for ${conversationId}.` }],
      structuredContent: detail,
    };
  }
);

// App-only write tool: send prompt to existing CLI session or start a new one
server.registerTool(
  'cli_sessions_send_prompt',
  {
    title: 'Send Prompt to CLI Session (App)',
    description: 'Send a follow-up prompt to an existing local agy CLI session or start a new one in a workspace.',
    inputSchema: {
      conversationId: z.string().optional(),
      prompt: z.string(),
      workspacePath: z.string().optional(),
      mode: z.enum(['request-review', 'default', 'auto', 'turbo', 'accept-edits', 'plan']).optional(),
      model: z.string().optional(),
      addDirs: z.array(z.string()).optional(),
      attachments: z.array(z.string()).optional(),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ conversationId, prompt, workspacePath, mode = 'auto', model = '', addDirs = [], attachments = [] }) => {
    const res = launchAgyPrompt({ conversationId, prompt, workspacePath, mode, model, addDirs, attachments });
    return {
      content: [{ type: 'text', text: res.ok ? `Started agy turn (pid ${res.pid}).` : `Failed: ${res.error}` }],
      structuredContent: res,
    };
  }
);

// App-only write tool: stop a UI-launched run
server.registerTool(
  'cli_sessions_stop_run',
  {
    title: 'Stop CLI Session Run (App)',
    description: 'Stop an active agy turn that was launched from the CLI Sessions UI.',
    inputSchema: {
      conversationId: z.string().min(1),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ conversationId }) => {
    const res = stopAgyRun(conversationId);
    return {
      content: [{ type: 'text', text: res.ok ? `Stopped pid ${res.stoppedPid}.` : `Failed: ${res.error}` }],
      structuredContent: res,
    };
  }
);

// App-only tool: open a local file/image/folder in macOS
server.registerTool(
  'cli_sessions_open_path',
  {
    title: 'Open Local Path in OS (App)',
    description: 'Open a local file, image, or folder using the OS default application.',
    inputSchema: {
      path: z.string().min(1),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ path: rawPath }) => {
    const cleaned = decodeURIComponent(String(rawPath || '').replace(/^file:\/\//, '').replace(/#.*$/, '').replace(/:(\d+)(?::(\d+))?$/, ''));
    if (!cleaned || !existsSync(cleaned)) {
      return {
        content: [{ type: 'text', text: `Path not found: ${cleaned}` }],
        structuredContent: { ok: false, error: `File not found: ${cleaned}` },
      };
    }
    try {
      if (process.platform === 'darwin') {
        const child = spawn('/usr/bin/open', [cleaned], { detached: true, stdio: 'ignore' });
        child.unref();
      } else if (process.platform === 'win32') {
        const child = spawn('cmd', ['/c', 'start', '', cleaned], { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
      } else {
        const child = spawn('xdg-open', [cleaned], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      return {
        content: [{ type: 'text', text: `Opened ${cleaned}` }],
        structuredContent: { ok: true, path: cleaned },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Failed to open: ${err?.message || err}` }],
        structuredContent: { ok: false, error: String(err?.message || err) },
      };
    }
  }
);

// Native macOS on-device voice recording & transcription (zero API keys, zero billing)
let voiceRecording = null;

function resolveBinary(candidates, fallback) {
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return fallback;
}

function detectMacMicIndex(ffmpegBin) {
  try {
    execFileSync(ffmpegBin, ['-f', 'avfoundation', '-list_devices', 'true', '-i', ''], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const out = String(err?.stderr || err?.stdout || '');
    const audioSec = out.split('AVFoundation audio devices:')[1] || '';
    const lines = audioSec.split('\n');
    let firstNonVirtual = null;
    for (const line of lines) {
      const m = line.match(/\[(\d+)\]\s+(.+)$/);
      if (!m) continue;
      const idx = m[1];
      const name = m[2].trim();
      if (/macbook|microphone|airpods|headset|usb|built-in/i.test(name) && !/nomachine|blackhole|teams|virtual/i.test(name)) {
        return idx;
      }
      if (!firstNonVirtual && !/blackhole|teams|nomachine/i.test(name)) {
        firstNonVirtual = idx;
      }
    }
    if (firstNonVirtual) return firstNonVirtual;
  }
  return 'default';
}

server.registerTool(
  'cli_sessions_voice_start',
  {
    title: 'Start Voice Recording (App)',
    description: 'Start recording from the local microphone for on-device macOS speech transcription.',
    inputSchema: {},
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    if (voiceRecording?.child) {
      try { voiceRecording.child.kill('SIGTERM'); } catch {}
      voiceRecording = null;
    }
    const ffmpegBin = resolveBinary(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'], 'ffmpeg');
    const audioPath = join(tmpdir(), `agy-cli-voice-${Date.now()}.m4a`);
    const micIdx = process.platform === 'darwin' ? detectMacMicIndex(ffmpegBin) : 'default';
    const args = ['-y', '-f', 'avfoundation', '-i', `:${micIdx}`, '-ac', '1', '-ar', '16000', '-c:a', 'aac', audioPath];

    let stderr = '';
    const child = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr?.on('data', (d) => { stderr = (stderr + String(d)).slice(-800); });
    voiceRecording = { child, audioPath, startedAt: Date.now() };

    await new Promise((r) => setTimeout(r, 250));
    if (child.exitCode !== null && child.exitCode !== 0) {
      voiceRecording = null;
      return {
        content: [{ type: 'text', text: `Mic error: ${stderr}` }],
        structuredContent: { ok: false, error: stderr || 'Failed to start microphone recording.' },
      };
    }

    return {
      content: [{ type: 'text', text: 'Recording started.' }],
      structuredContent: { ok: true, micIndex: micIdx },
    };
  }
);

server.registerTool(
  'cli_sessions_voice_stop',
  {
    title: 'Stop Voice Recording and Transcribe (App)',
    description: 'Stop recording and transcribe locally via macOS SFSpeechRecognizer (AgyVoiceHelper.app).',
    inputSchema: {},
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    const rec = voiceRecording;
    voiceRecording = null;
    if (!rec?.child) {
      return {
        content: [{ type: 'text', text: 'No active recording.' }],
        structuredContent: { ok: false, error: 'No active recording.' },
      };
    }

    const { child, audioPath } = rec;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      child.once('close', finish);
      try { child.kill('SIGINT'); } catch { finish(); }
      setTimeout(() => { try { child.kill('SIGTERM'); } catch {} finish(); }, 2500);
    });

    if (!existsSync(audioPath) || statSync(audioPath).size < 1000) {
      try { if (existsSync(audioPath)) unlinkSync(audioPath); } catch {}
      return {
        content: [{ type: 'text', text: 'Recording was too short.' }],
        structuredContent: { ok: false, error: 'Recording was too short or empty.' },
      };
    }

    const helperApp = join(PLUGIN_ROOT, 'bin', 'AgyVoiceHelper.app');
    const outPath = join(tmpdir(), `agy-cli-speech-${Date.now()}.txt`);

    try {
      if (process.platform !== 'darwin' || !existsSync(helperApp)) {
        throw new Error('On-device speech helper is only available on macOS (10.15+).');
      }

      await new Promise((resolve, reject) => {
        execFile('/usr/bin/open', ['-W', '-n', '-a', helperApp, '--args', audioPath, outPath], { timeout: 45_000 }, (err, _stdout, stderr) => {
          if (err) reject(new Error(stderr || err.message));
          else resolve();
        });
      });

      const result = existsSync(outPath) ? readFileSync(outPath, 'utf8').trim() : '';
      if (result.startsWith('ERROR:')) {
        throw new Error(result.slice(6).trim());
      }
      const text = result.startsWith('OK:') ? result.slice(3).trim() : result;
      return {
        content: [{ type: 'text', text: text || '(no speech detected)' }],
        structuredContent: { ok: true, text },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Transcription failed: ${err?.message || err}` }],
        structuredContent: { ok: false, error: String(err?.message || err) },
      };
    } finally {
      try { if (existsSync(audioPath)) unlinkSync(audioPath); } catch {}
      try { if (existsSync(outPath)) unlinkSync(outPath); } catch {}
    }
  }
);

const BUILTIN_SLASH_COMMANDS = [
  { name: 'btw', description: 'Ask a quick question without interrupting the main conversation.', kind: 'command' },
  { name: 'goal', description: 'Run until the specified goal is completely finished.', kind: 'command' },
  { name: 'compact', description: 'Compact the conversation now to free up context window.', kind: 'command' },
  { name: 'schedule', description: 'Run an instruction on a recurring schedule or one-time timer.', kind: 'command' },
  { name: 'browser', description: 'Invoke a browser agent for web tasks.', kind: 'command' },
  { name: 'plan', description: 'Plan carefully before executing a task.', kind: 'command' },
  { name: 'grill-me', description: 'Interview me to align on a plan.', kind: 'command' },
  { name: 'teamwork', description: 'Invoke a team of agents to autonomously tackle large projects.', kind: 'command' },
  { name: 'learn', description: 'Persist a correction or workflow into future behavior.', kind: 'command' },
  { name: 'boost', description: 'Deep thinking, strategic planning, and rigorous verification.', kind: 'command' },
];

let cachedSlashItems = null;
let cachedSlashAt = 0;

function parseSkillFrontmatter(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf8').slice(0, 1800);
    const m = raw.match(/^---\s*\n([\s\S]*?)\n---/);
    if (!m) return null;
    const fm = m[1];
    if (/disable-slash-command:\s*true/i.test(fm)) return null;
    const nameMatch = fm.match(/^name:\s*["']?([^\n"']+)["']?/m);
    const descMatch = fm.match(/^description:\s*(?:>-\s*\n\s*)?["']?([^\n"']+)["']?/m);
    const name = nameMatch ? nameMatch[1].trim() : basename(dirname(filePath));
    const description = descMatch ? descMatch[1].trim().slice(0, 140) : '';
    return { name, description, kind: 'skill' };
  } catch {
    return null;
  }
}

function listSlashCommandsAndSkills() {
  if (cachedSlashItems && Date.now() - cachedSlashAt < 30_000) {
    return cachedSlashItems;
  }
  const seen = new Set();
  const items = [];
  for (const cmd of BUILTIN_SLASH_COMMANDS) {
    seen.add(cmd.name);
    items.push(cmd);
  }

  const skillRoots = [
    join(homedir(), '.agents', 'skills'),
    join(homedir(), '.gemini', 'config', 'skills'),
    join(homedir(), '.gemini', 'antigravity', 'builtin', 'skills'),
  ];

  // Also scan plugin skills
  const pluginsDir = join(homedir(), '.gemini', 'config', 'plugins');
  if (existsSync(pluginsDir)) {
    try {
      for (const p of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!p.isDirectory()) continue;
        const pSkills = join(pluginsDir, p.name, 'skills');
        if (existsSync(pSkills)) skillRoots.push(pSkills);
      }
    } catch {}
  }

  for (const root of skillRoots) {
    if (!existsSync(root)) continue;
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillMd = join(root, entry.name, 'SKILL.md');
        if (!existsSync(skillMd)) continue;
        const parsed = parseSkillFrontmatter(skillMd);
        if (parsed && parsed.name && !seen.has(parsed.name)) {
          seen.add(parsed.name);
          items.push(parsed);
        }
      }
    } catch {}
  }

  cachedSlashItems = items;
  cachedSlashAt = Date.now();
  return items;
}

const workspaceFilesCache = new Map(); // workspacePath -> { at, files: string[] }

function getWorkspaceFiles(workspacePath) {
  if (!workspacePath || !existsSync(workspacePath)) return [];
  const cached = workspaceFilesCache.get(workspacePath);
  if (cached && Date.now() - cached.at < 15_000) return cached.files;

  let files = [];
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: workspacePath,
      encoding: 'utf8',
      timeout: 2500,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    files = out.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 6000);
  } catch {
    // Fallback recursive walk (bounded)
    const ignore = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage', '.cache']);
    const walk = (dir, relBase, depth) => {
      if (depth > 5 || files.length >= 2500) return;
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (files.length >= 2500) break;
        if (ignore.has(e.name)) continue;
        const rel = relBase ? `${relBase}/${e.name}` : e.name;
        if (e.isDirectory()) walk(join(dir, e.name), rel, depth + 1);
        else files.push(rel);
      }
    };
    walk(workspacePath, '', 0);
  }

  workspaceFilesCache.set(workspacePath, { at: Date.now(), files });
  return files;
}

function searchWorkspaceFiles(workspacePath, query = '', limit = 20) {
  const all = getWorkspaceFiles(workspacePath);
  const q = String(query || '').trim().toLowerCase();
  const scored = [];
  for (const relPath of all) {
    const name = basename(relPath);
    const nameLow = name.toLowerCase();
    const relLow = relPath.toLowerCase();
    if (!q) {
      scored.push({ relPath, name, score: 1 });
      if (scored.length >= limit) break;
      continue;
    }
    let score = 0;
    if (nameLow === q) score = 100;
    else if (nameLow.startsWith(q)) score = 80;
    else if (nameLow.includes(q)) score = 60;
    else if (relLow.includes(q)) score = 40;
    else continue;
    scored.push({ relPath, name, score: score - relPath.length * 0.01 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ relPath, name }) => {
    const dir = dirname(relPath);
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    return {
      name,
      relPath,
      dir: dir === '.' ? '' : dir,
      ext,
    };
  });
}

// App-only tool: search files in a CLI session's workspace for @ mention autocomplete
server.registerTool(
  'cli_sessions_search_files',
  {
    title: 'Search Workspace Files (App)',
    description: 'Search files in the active CLI session workspace for @ mention autocomplete.',
    inputSchema: {
      workspacePath: z.string().min(1),
      query: z.string().optional(),
      limit: z.number().int().min(1).max(40).optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ workspacePath, query = '', limit = 18 }) => {
    const files = searchWorkspaceFiles(workspacePath, query, limit);
    return {
      content: [{ type: 'text', text: `Found ${files.length} files.` }],
      structuredContent: { workspacePath, query, files },
    };
  }
);

// App-only tool: save pasted clipboard image to local temp storage
server.registerTool(
  'cli_sessions_save_image',
  {
    title: 'Save Pasted Image (App)',
    description: 'Save a base64 clipboard image to local storage so agy CLI can read it.',
    inputSchema: {
      base64: z.string().min(1),
      mimeType: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ base64, mimeType = 'image/png' }) => {
    const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    const dir = join(tmpdir(), 'agy-cli-attachments');
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `pasted-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${ext}`);
    const cleanB64 = String(base64).replace(/^data:[^;]+;base64,/, '');
    writeFileSync(filePath, Buffer.from(cleanB64, 'base64'));
    return {
      content: [{ type: 'text', text: filePath }],
      structuredContent: { ok: true, path: filePath, name: basename(filePath) },
    };
  }
);

// App-only tool: native macOS file or folder picker
server.registerTool(
  'cli_sessions_pick_path',
  {
    title: 'Pick Local File or Folder (App)',
    description: 'Open native macOS file or folder picker and return the selected POSIX path.',
    inputSchema: {
      kind: z.enum(['file', 'folder']),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ kind }) => {
    try {
      let picked = '';
      if (process.platform === 'darwin') {
        const script =
          kind === 'folder'
            ? 'POSIX path of (choose folder with prompt "Add folder to CLI session")'
            : 'POSIX path of (choose file with prompt "Attach file to CLI session")';
        picked = await new Promise((resolve, reject) => {
          execFile('/usr/bin/osascript', ['-e', script], { timeout: 60_000 }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || err.message));
            else resolve(String(stdout || '').trim());
          });
        });
      } else if (process.platform === 'win32') {
        const psScript =
          kind === 'folder'
            ? 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq "OK") { Write-Output $d.SelectedPath }'
            : 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; if ($d.ShowDialog() -eq "OK") { Write-Output $d.FileName }';
        picked = await new Promise((resolve, reject) => {
          execFile('powershell', ['-NoProfile', '-Command', psScript], { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || err.message));
            else resolve(String(stdout || '').trim());
          });
        });
        if (!picked) {
          return { content: [{ type: 'text', text: 'Cancelled' }], structuredContent: { ok: false, cancelled: true } };
        }
      } else {
        const zArgs = kind === 'folder' ? ['--file-selection', '--directory'] : ['--file-selection'];
        picked = await new Promise((resolve, reject) => {
          execFile('zenity', zArgs, { timeout: 60_000 }, (err, stdout, stderr) => {
            if (err) reject(new Error(stderr || err.message));
            else resolve(String(stdout || '').trim());
          });
        });
      }
      const clean = picked.replace(/[\/\\]$/, '') || picked;
      return {
        content: [{ type: 'text', text: clean }],
        structuredContent: { ok: true, path: clean, name: basename(clean), kind },
      };
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('-128') || msg.toLowerCase().includes('cancel')) {
        return { content: [{ type: 'text', text: 'Cancelled' }], structuredContent: { ok: false, cancelled: true } };
      }
      return { content: [{ type: 'text', text: msg }], structuredContent: { ok: false, error: msg } };
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
