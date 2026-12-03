import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'CLI Bridge', version: '1.0.0' }, {});

const state = {
  sessions: [],
  models: [],
  slashCommands: [],
  platform: 'darwin',
  voiceSupported: true,
  counts: { total: 0, running: 0, waiting: 0, idle: 0 },
  refreshedAt: null,
  selectedId: null,
  detail: null,
  filter: 'all',
  search: '',
  live: true,
  polling: false,
  sending: false,
  pendingPrompt: null, // { sessionId, text, sentAt } for instant optimistic animation
  mode: 'auto',
  selectedModel: '', // '' = keep session default
  openMenu: null, // null | 'model' | 'mode' | 'ctx' | 'plus'
  hoveredFamily: null,
  ac: null, // { type: 'slash' | 'file', start: number, end: number, query: string, items: [], index: number }
  attachments: [], // { id, kind: 'image' | 'file' | 'folder', path, name, previewUrl? }
  voiceState: 'idle', // 'idle' | 'recording' | 'transcribing'
  voiceStartedAt: 0,
  drafts: new Map(),
  openTools: new Set(),
  expandedUsers: new Set(),
  tasksExpanded: false,
  error: null,
  notice: '',
  copiedText: '',
  mobileShowDetail: false,
  lastRenderedStreamKey: '',
  shouldStickToBottom: true,
};

let pollTimer = null;
let copyTimer = null;
let noticeTimer = null;
let acDebounce = null;
let acReqSeq = 0;
let shellMounted = false;

const PERMISSION_MODES = [
  {
    val: 'request-review',
    label: 'Request Review',
    desc: 'Every command requires approval.',
    icon: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1.8 10s3-5.2 8.2-5.2S18.2 10 18.2 10s-3 5.2-8.2 5.2S1.8 10 1.8 10Z"/><circle cx="10" cy="10" r="2.3"/></svg>`,
  },
  {
    val: 'default',
    label: 'Default',
    desc: 'Ask before sensitive operations.',
    icon: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="4.2" y="9" width="11.6" height="8" rx="2"/><path d="M6.8 9V6.5a3.2 3.2 0 1 1 6.4 0V9"/><circle cx="10" cy="13" r="1" fill="currentColor" stroke="none"/></svg>`,
  },
  {
    val: 'auto',
    label: 'Auto',
    badge: 'Default',
    desc: 'Automatically decide if commands run.',
    icon: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2.5 16 5v4.6c0 3.7-2.5 6.8-6 7.9-3.5-1.1-6-4.2-6-7.9V5l6-2.5Z"/></svg>`,
  },
  {
    val: 'turbo',
    label: 'Turbo',
    desc: 'Run all commands without restrictions.',
    icon: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2.5 16 5v4.6c0 3.7-2.5 6.8-6 7.9-3.5-1.1-6-4.2-6-7.9V5l6-2.5Z"/><path d="M10 6.8v3.6" stroke-linecap="round"/><circle cx="10" cy="13.2" r="0.9" fill="currentColor" stroke="none"/></svg>`,
  },
];

const MIC_ICON_SVG = `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2.5" width="6" height="9.5" rx="3"/><path d="M4.2 9.5a5.8 5.8 0 0 0 11.6 0"/><path d="M10 15.3v2.4"/></svg>`;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtRelative(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts) || ts < Date.UTC(2020, 0, 1)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function fmtTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function renderInlineMarkdown(raw) {
  // First extract inline code spans so bold/italic/links don't touch code
  const codeTokens = [];
  let text = esc(raw).replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="md-inline-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Markdown links: [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    if (url.startsWith('file://')) {
      const cleanPath = url.replace(/^file:\/\//, '');
      return `<button type="button" class="md-file-chip" data-file-path="${cleanPath}" data-file-label="${label}" title="Click to toggle full path: ${cleanPath}">${label}</button>`;
    }
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return `<a class="md-link" href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    }
    return `<span class="md-file-chip">${label}</span>`;
  });

  // Bold & italic
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Restore inline code tokens
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)] || '');
  return text;
}

function maybeWrapRawJson(md) {
  const trimmed = String(md || '').trim();
  if (!trimmed || trimmed.includes('```')) return md;
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed);
      return '```json\n' + JSON.stringify(parsed, null, 2) + '\n```';
    } catch {}
  }
  return md;
}

function renderMarkdown(md) {
  if (!md) return '';
  const src = maybeWrapRawJson(String(md).replace(/\r\n/g, '\n'));

  // Split by fenced code blocks
  const segments = src.split(/(```[^\n]*\n[\s\S]*?```)/g);
  const out = [];

  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('```') && seg.endsWith('```')) {
      const firstNl = seg.indexOf('\n');
      const lang = firstNl > 3 ? seg.slice(3, firstNl).trim() : '';
      let body = firstNl > -1 ? seg.slice(firstNl + 1, -3) : seg.slice(3, -3);
      body = body.replace(/\n$/, '');
      if (lang.toLowerCase() === 'json' || (!lang && (body.trim().startsWith('{') || body.trim().startsWith('[')))) {
        try {
          body = JSON.stringify(JSON.parse(body), null, 2);
        } catch {}
      }
      out.push(
        `<div class="md-code-wrap"><div class="md-code-hdr"><span class="md-code-lang">${esc(lang || 'code')}</span><button type="button" class="md-code-copy">Copy</button></div><pre class="md-pre"><code>${esc(body)}</code></pre></div>`
      );
      continue;
    }

    const lines = seg.split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }

      // Headings
      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push(`<h${lvl + 1} class="md-h md-h${lvl}">${renderInlineMarkdown(hMatch[2])}</h${lvl + 1}>`);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
        out.push('<hr class="md-hr" />');
        i++;
        continue;
      }

      // Blockquote
      if (line.trimStart().startsWith('> ')) {
        const bq = [];
        while (i < lines.length && lines[i].trimStart().startsWith('> ')) {
          bq.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        out.push(`<blockquote class="md-bq">${renderInlineMarkdown(bq.join('\n')).replace(/\n/g, '<br/>')}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i++;
        }
        out.push(`<ul class="md-ul">${items.map((it) => `<li>${renderInlineMarkdown(it)}</li>`).join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i++;
        }
        out.push(`<ol class="md-ol">${items.map((it) => `<li>${renderInlineMarkdown(it)}</li>`).join('')}</ol>`);
        continue;
      }

      // Paragraph
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !lines[i].trimStart().startsWith('> ')
      ) {
        para.push(lines[i]);
        i++;
      }
      out.push(`<p class="md-p">${renderInlineMarkdown(para.join('\n')).replace(/\n/g, '<br/>')}</p>`);
    }
  }

  return out.join('');
}

function toolIcon(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('command') || n.includes('bash') || n.includes('shell')) return '$';
  if (n.includes('write') || n.includes('edit') || n.includes('replace')) return '✎';
  if (n.includes('read') || n.includes('view')) return '▤';
  if (n.includes('search') || n.includes('grep') || n.includes('find')) return '⌕';
  if (n.includes('subagent') || n.includes('agent')) return '◈';
  return '⚙';
}

function summarizeToolGroup(tools) {
  const counts = new Map();
  for (const t of tools) {
    counts.set(t.name, (counts.get(t.name) || 0) + 1);
  }
  const parts = [...counts.entries()]
    .slice(0, 3)
    .map(([name, c]) => (c > 1 ? `${name} ×${c}` : name));
  const extra = counts.size > 3 ? ` +${counts.size - 3}` : '';
  return `${tools.length} ${tools.length === 1 ? 'action' : 'actions'} · ${parts.join(', ')}${extra}`;
}

function setNotice(msg) {
  state.notice = msg;
  updateBanners();
  clearTimeout(noticeTimer);
  if (msg) {
    noticeTimer = setTimeout(() => {
      state.notice = '';
      updateBanners();
    }, 3500);
  }
}

function filteredSessions() {
  const q = state.search.trim().toLowerCase();
  return state.sessions.filter((s) => {
    if (state.filter === 'active' && s.state !== 'running' && s.state !== 'waiting') return false;
    if (state.filter === 'idle' && (s.state === 'running' || s.state === 'waiting')) return false;
    if (q) {
      const hay = `${s.title} ${s.workspaceLabel} ${s.workspacePath} ${s.id} ${s.model} ${s.focus}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function statusMeta(st) {
  switch (st) {
    case 'running':
      return { label: 'Running', cls: 'st-running' };
    case 'waiting':
      return { label: 'Waiting', cls: 'st-waiting' };
    case 'killed':
      return { label: 'Stopped', cls: 'st-killed' };
    default:
      return { label: 'Idle', cls: 'st-idle' };
  }
}

function stepIcon(status) {
  switch (status) {
    case 'done':
      return '<span class="step-badge step-done" aria-label="done"><svg viewBox="0 0 12 12" width="10" height="10"><path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
    case 'in_progress':
      return '<span class="step-badge step-prog" aria-label="in progress"><span class="step-prog-dot"></span></span>';
    case 'failed':
      return '<span class="step-badge step-fail" aria-label="failed">✕</span>';
    case 'skipped':
      return '<span class="step-badge step-skip" aria-label="skipped">–</span>';
    default:
      return '<span class="step-badge step-pend" aria-label="pending"></span>';
  }
}

function getModelContextLimit(modelId, usedTokens = 0) {
  const id = String(modelId || '').toLowerCase();
  if (id.includes('claude')) return 200_000;
  if (id.includes('gpt-oss')) return 128_000;
  return usedTokens > 512_000 ? 1_000_000 : 512_000;
}

function groupModels(models) {
  const groups = [];
  const byFamily = new Map();
  for (const m of models || []) {
    const label = m.label || m.id;
    const match = label.match(/^(.+?)\s+\((Low|Medium|High|XHigh|Neon|Carbon|Argon)\)$/i);
    const family = match ? match[1].trim() : label;
    const rawTier = match ? match[2].trim() : '';
    const tier = rawTier === 'XHigh' ? 'Extra High' : rawTier;
    let g = byFamily.get(family);
    if (!g) {
      g = { family, variants: [] };
      byFamily.set(family, g);
      groups.push(g);
    }
    g.variants.push({ id: m.id, label, tier: tier || 'Default' });
  }
  return groups;
}

function formatModelTrigger(modelId, models) {
  if (!modelId) return { primary: 'Session model', secondary: '' };
  const found = (models || []).find((m) => m.id === modelId);
  const label = found?.label || modelId;
  const match = label.match(/^(.+?)\s+\(([^)]+)\)$/);
  if (match) {
    const tier = match[2] === 'XHigh' ? 'Extra High' : match[2];
    return { primary: match[1], secondary: tier };
  }
  return { primary: label, secondary: '' };
}

function contextRingSvg(pct) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, pct));
  const offset = c * (1 - clamped / 100);
  const cls = clamped >= 85 ? 'ctx-danger' : clamped >= 65 ? 'ctx-warn' : 'ctx-ok';
  return `<svg class="ctx-ring ${cls}" viewBox="0 0 16 16" width="15" height="15">
    <circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.22" stroke-width="2"/>
    <circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-width="2"
      stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"
      stroke-linecap="round" transform="rotate(-90 8 8)"/>
  </svg>`;
}

function progressRingSvg(pct, inProg) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - Math.min(100, Math.max(0, pct)) / 100);
  const cls = inProg ? 'ring-prog' : pct >= 100 ? 'ring-done' : 'ring-idle';
  return `<svg class="tasks-ring ${cls}" viewBox="0 0 16 16" width="16" height="16">
    <circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2"/>
    <circle cx="8" cy="8" r="${r}" fill="none" stroke="currentColor" stroke-width="2"
      stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"
      stroke-linecap="round" transform="rotate(-90 8 8)"/>
  </svg>`;
}

function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(180, Math.max(40, el.scrollHeight))}px`;
}

function mountShell() {
  if (shellMounted) return;
  const root = document.getElementById('app');
  if (!root) return;
  shellMounted = true;

  root.innerHTML = `
    <div class="shell" id="shell">
      <div class="workspace">
        <aside class="pane-list">
          <div class="list-header">
            <div class="list-brand">
              <span class="brand-title">Sessions</span>
              <span class="count-pill" id="top-count-pill">0</span>
            </div>
            <div class="list-actions">
              <button class="icon-pill-btn live on" id="btn-live" title="Toggle 2.5s live updates">
                <span class="live-dot"></span><span id="live-label">Live</span>
              </button>
              <button class="icon-pill-btn primary" id="btn-new" title="Start a new local CLI session">+ New</button>
            </div>
          </div>

          <div class="list-controls">
            <input
              id="search-input"
              class="search-input"
              type="search"
              placeholder="Search sessions, workspaces..."
            />
            <div class="filter-tabs" id="filter-tabs">
              <button class="ftab active" data-filter="all">All</button>
              <button class="ftab" data-filter="active">Active</button>
              <button class="ftab" data-filter="idle">Idle</button>
            </div>
          </div>

          <div class="sessions-scroll" id="sessions-scroll"></div>
        </aside>

        <section class="pane-right">
          <header class="chat-header" id="chat-header"></header>
          <div id="banner-slot"></div>
          <main class="chat-stream" id="chat-stream"></main>

          <div class="bottom-dock" id="bottom-dock">
            <div class="ac-popover hidden" id="ac-popover"></div>
            <div class="tasks-drawer hidden" id="tasks-drawer"></div>
            <div class="composer-card" id="composer-card">
              <div class="attach-strip hidden" id="attach-strip"></div>
              <textarea
                id="composer-input"
                class="composer-input"
                rows="1"
                placeholder="Ask anything, @ to mention files, / for skills, ⌘V to paste images..."
              ></textarea>
              <div class="composer-bar">
                <div class="composer-picks">
                  <div class="menu-anchor" id="plus-menu-anchor">
                    <button type="button" class="btn-plus" id="btn-plus-trigger" title="Add context (files, folders, mentions, actions)">+</button>
                    <div class="native-popover plus-popover hidden" id="plus-popover"></div>
                  </div>

                  <div class="menu-anchor" id="model-menu-anchor">
                    <button type="button" class="ghost-trigger" id="btn-model-trigger">
                      <span class="trig-primary" id="model-trig-primary">Session model</span>
                      <span class="trig-secondary" id="model-trig-secondary"></span>
                      <span class="trig-chev">▾</span>
                    </button>
                    <div class="native-popover hidden" id="model-popover"></div>
                  </div>

                  <div class="menu-anchor" id="ctx-menu-anchor">
                    <button type="button" class="ctx-indicator hidden" id="composer-ctx" title="Click for context breakdown"></button>
                    <div class="native-popover ctx-popover hidden" id="ctx-popover"></div>
                  </div>
                </div>
                <div class="composer-send-group">
                  <div class="menu-anchor" id="mode-menu-anchor">
                    <button type="button" class="perm-trigger" id="btn-mode-trigger">
                      <span class="perm-ic" id="mode-trig-icon"></span>
                      <span class="perm-label" id="mode-trig-label">Auto</span>
                      <span class="trig-chev">▾</span>
                    </button>
                    <div class="native-popover align-right mode-popover hidden" id="mode-popover"></div>
                  </div>
                  <button type="button" class="btn-mic" id="btn-mic" title="Voice input (on-device macOS Speech)">${MIC_ICON_SVG}</button>
                  <button type="button" class="btn-stop hidden" id="btn-stop" title="Stop running CLI turn" aria-label="Stop"><span class="stop-sq"></span></button>
                  <button class="btn-send" id="btn-send" title="Send prompt (⌘+Enter)">→</button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="modal-backdrop hidden" id="new-modal">
        <div class="modal-card">
          <div class="modal-hdr">
            <span>New Local CLI Session</span>
            <button class="icon-pill-btn" id="btn-modal-close">✕</button>
          </div>
          <label class="field-label">Workspace folder</label>
          <input id="new-ws-input" class="search-input" type="text" placeholder="/Users/siraj/testing" />
          <label class="field-label">Prompt</label>
          <textarea id="new-prompt-input" class="modal-textarea" rows="4" placeholder="What should the CLI agent work on?"></textarea>
          <div class="modal-footer">
            <div class="composer-picks">
              <select id="new-model-select" class="pill-select">
                <option value="">Default model</option>
              </select>
              <select id="new-mode-select" class="pill-select">
                <option value="auto">Auto (Default)</option>
                <option value="turbo">Turbo</option>
                <option value="default">Default</option>
                <option value="request-review">Request Review</option>
              </select>
            </div>
            <button class="icon-pill-btn primary" id="btn-new-launch">Start Session</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('search-input')?.addEventListener('input', (e) => {
    state.search = e.target.value;
    updateList();
  });

  document.getElementById('filter-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ftab');
    if (!btn) return;
    state.filter = btn.dataset.filter || 'all';
    updateList();
  });

  document.getElementById('sessions-scroll')?.addEventListener('click', (e) => {
    const card = e.target.closest('.session-row');
    if (!card) return;
    const id = card.dataset.sessionId;
    if (id) selectSession(id);
  });

  document.getElementById('chat-header')?.addEventListener('click', (e) => {
    if (e.target.closest('#btn-back')) {
      state.mobileShowDetail = false;
      document.getElementById('shell')?.classList.remove('mobile-detail');
      return;
    }
    if (e.target.closest('#btn-copy-resume') && state.detail?.session) {
      copyText(state.detail.session.resumeCommand || `agy --resume ${state.detail.session.id}`, 'resume');
      return;
    }
    if (e.target.closest('#btn-refresh')) {
      void pollOnce();
    }
  });

  const streamEl = document.getElementById('chat-stream');
  streamEl?.addEventListener('scroll', () => {
    const distFromBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight;
    state.shouldStickToBottom = distFromBottom < 90;
  });

  streamEl?.addEventListener('click', (e) => {
    // Copy button on code/JSON blocks
    const copyBtn = e.target.closest('.md-code-copy');
    if (copyBtn) {
      const pre = copyBtn.closest('.md-code-wrap')?.querySelector('pre code');
      const txt = pre?.textContent || '';
      if (txt) {
        const markCopied = () => {
          copyBtn.textContent = 'Copied';
          copyBtn.classList.add('copied');
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('copied');
          }, 1500);
        };
        if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(txt).then(markCopied).catch(() => fallbackCopy(txt, markCopied));
        } else {
          fallbackCopy(txt, markCopied);
        }
      }
      return;
    }

    // Smooth in-place toggle for tool accordion (preserves CSS height animation!)
    const toggle = e.target.closest('.tool-toggle');
    if (toggle) {
      const key = toggle.dataset.toolKey;
      const acc = toggle.closest('.tool-accordion');
      if (key && acc) {
        const opening = !state.openTools.has(key);
        if (opening) state.openTools.add(key);
        else state.openTools.delete(key);
        acc.classList.toggle('open', opening);
      }
      return;
    }

    // Click inline Markdown file chip: 1st click reveals full path, 2nd click opens in macOS!
    const fileChip = e.target.closest('.md-file-chip[data-file-path]');
    if (fileChip) {
      const fullPath = fileChip.dataset.filePath || '';
      if (fileChip.classList.contains('show-path')) {
        void openLocalPath(fullPath);
      } else {
        fileChip.classList.add('show-path');
        fileChip.textContent = `${fullPath} ↗`;
        fileChip.title = `Click again to open in macOS: ${fullPath}`;
      }
      return;
    }

    // Click on revealed file path inside a tool row opens it in macOS!
    const toolPathEl = e.target.closest('.tool-path[data-file-path]');
    if (toolPathEl) {
      e.stopPropagation();
      void openLocalPath(toolPathEl.dataset.filePath || '');
      return;
    }

    // Click-to-reveal full path / command on a tool row
    const toolRow = e.target.closest('.tool-row.expandable');
    if (toolRow) {
      toolRow.classList.toggle('expanded');
      return;
    }

    const uMore = e.target.closest('.user-expand-btn');
    if (uMore) {
      const key = uMore.dataset.turnId;
      if (key) {
        if (state.expandedUsers.has(key)) state.expandedUsers.delete(key);
        else state.expandedUsers.add(key);
        state.lastRenderedStreamKey = '';
        updateChatStream(false);
      }
    }
  });

  // Smooth in-place toggle for Tasks drawer (preserves CSS height animation!)
  document.getElementById('tasks-drawer')?.addEventListener('click', (e) => {
    if (e.target.closest('.tasks-bar')) {
      state.tasksExpanded = !state.tasksExpanded;
      document.getElementById('tasks-drawer')?.classList.toggle('open', state.tasksExpanded);
    }
  });

  document.getElementById('btn-live')?.addEventListener('click', () => {
    state.live = !state.live;
    if (state.live) startPolling();
    else stopPolling();
    updateTopbar();
  });

  const composerEl = document.getElementById('composer-input');
  composerEl?.addEventListener('input', (e) => {
    autoResizeTextarea(e.target);
    if (state.selectedId) state.drafts.set(state.selectedId, e.target.value);
    detectAutocomplete(e.target);
  });
  composerEl?.addEventListener('keydown', (e) => {
    if (state.ac && state.ac.items.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.ac.index = (state.ac.index + 1) % state.ac.items.length;
        renderAutocomplete();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.ac.index = (state.ac.index - 1 + state.ac.items.length) % state.ac.items.length;
        renderAutocomplete();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyAutocomplete(state.ac.index);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAutocomplete();
        return;
      }
    }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void sendCurrentPrompt();
    }
  });

  document.getElementById('ac-popover')?.addEventListener('mousedown', (e) => {
    e.preventDefault(); // Keep focus in textarea
    const row = e.target.closest('.ac-item');
    if (!row) return;
    const idx = Number(row.dataset.acIdx);
    if (Number.isFinite(idx)) applyAutocomplete(idx);
  });

  document.getElementById('ac-popover')?.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.ac-item');
    if (!row || !state.ac) return;
    const idx = Number(row.dataset.acIdx);
    if (Number.isFinite(idx) && idx !== state.ac.index) {
      state.ac.index = idx;
      renderAutocomplete();
    }
  });

  // Paste images from clipboard (⌘+V)
  composerEl?.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        e.preventDefault();
        const blob = item.getAsFile();
        if (!blob) continue;
        const mimeType = item.type;
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = String(reader.result || '');
          if (!dataUrl) return;
          try {
            const res = await app.callServerTool({
              name: 'cli_sessions_save_image',
              arguments: { base64: dataUrl, mimeType },
            });
            const sc = res?.structuredContent;
            if (sc?.ok && sc.path) {
              state.attachments.push({
                id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                kind: 'image',
                path: sc.path,
                name: sc.name || 'image.png',
                previewUrl: dataUrl,
              });
              renderAttachments();
            }
          } catch (err) {
            state.error = String(err?.message || err);
            updateBanners();
          }
        };
        reader.readAsDataURL(blob);
      }
    }
  });

  document.getElementById('attach-strip')?.addEventListener('click', (e) => {
    const rm = e.target.closest('.att-remove');
    if (!rm) return;
    const id = rm.dataset.attId;
    state.attachments = state.attachments.filter((a) => a.id !== id);
    renderAttachments();
  });

  document.getElementById('btn-plus-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.openMenu = state.openMenu === 'plus' ? null : 'plus';
    renderPopovers();
  });

  document.getElementById('plus-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const act = e.target.closest('[data-plus-act]')?.dataset.plusAct;
    if (!act) return;
    state.openMenu = null;
    renderPopovers();
    void handlePlusAction(act);
  });

  // Custom native-styled Model & Mode popovers
  document.getElementById('btn-model-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.openMenu = state.openMenu === 'model' ? null : 'model';
    state.hoveredFamily = null;
    renderPopovers();
  });

  document.getElementById('btn-mode-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.openMenu = state.openMenu === 'mode' ? null : 'mode';
    renderPopovers();
  });

  document.getElementById('composer-ctx')?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.openMenu = state.openMenu === 'ctx' ? null : 'ctx';
    renderPopovers();
  });

  document.getElementById('ctx-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  document.getElementById('model-popover')?.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.pop-family-row');
    if (row && row.dataset.family !== state.hoveredFamily) {
      state.hoveredFamily = row.dataset.family || null;
      renderModelSubmenu();
    }
  });

  document.getElementById('model-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pick = e.target.closest('[data-model-id]');
    if (pick) {
      state.selectedModel = pick.dataset.modelId || '';
      state.openMenu = null;
      renderPopovers();
      updateComposer();
      return;
    }
    const fam = e.target.closest('.pop-family-row');
    if (fam) {
      state.hoveredFamily = fam.dataset.family || null;
      renderModelSubmenu();
    }
  });

  document.getElementById('mode-popover')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pick = e.target.closest('[data-mode-val]');
    if (pick) {
      state.mode = pick.dataset.modeVal || 'accept-edits';
      state.openMenu = null;
      renderPopovers();
      updateComposer();
    }
  });

  document.addEventListener('click', () => {
    if (state.openMenu) {
      state.openMenu = null;
      renderPopovers();
    }
    if (state.ac) closeAutocomplete();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.live) {
      void pollOnce();
    }
  });

  document.getElementById('btn-mic')?.addEventListener('click', () => void toggleVoiceInput());
  document.getElementById('btn-send')?.addEventListener('click', () => void sendCurrentPrompt());
  document.getElementById('btn-stop')?.addEventListener('click', () => void stopCurrentRun());

  document.getElementById('btn-new')?.addEventListener('click', () => {
    const wsInput = document.getElementById('new-ws-input');
    if (wsInput && !wsInput.value) {
      wsInput.value = state.detail?.session?.workspacePath || state.sessions[0]?.workspacePath || '';
    }
    populateModelSelects();
    document.getElementById('new-modal')?.classList.remove('hidden');
    document.getElementById('new-prompt-input')?.focus();
  });

  document.getElementById('btn-modal-close')?.addEventListener('click', () => {
    document.getElementById('new-modal')?.classList.add('hidden');
  });

  document.getElementById('new-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'new-modal') {
      document.getElementById('new-modal')?.classList.add('hidden');
    }
  });

  document.getElementById('btn-new-launch')?.addEventListener('click', () => void launchNewSession());
}

function populateModelSelects() {
  const models = state.models || [];
  const newSel = document.getElementById('new-model-select');
  if (newSel && newSel.options.length <= 1 && models.length > 0) {
    newSel.innerHTML =
      `<option value="">Default model</option>` +
      models.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
  }
}

function renderModelSubmenu() {
  const sub = document.getElementById('model-submenu');
  if (!sub) return;
  const groups = groupModels(state.models);
  const activeId = state.selectedModel || state.detail?.session?.model || '';
  const grp = groups.find((g) => g.family === state.hoveredFamily);
  if (!grp || grp.variants.length <= 1) {
    sub.classList.add('hidden');
    sub.innerHTML = '';
    return;
  }
  const heading = grp.family.toLowerCase().includes('orchestrator') ? 'Profile' : 'Thinking effort';
  sub.classList.remove('hidden');
  sub.innerHTML = `
    <div class="pop-hdr">${esc(heading)}</div>
    ${grp.variants
      .map((v) => {
        const active = v.id === activeId;
        return `<button type="button" class="pop-item${active ? ' active' : ''}" data-model-id="${esc(v.id)}">
          <span>${esc(v.tier)}</span>
          ${active ? '<span class="pop-check">✓</span>' : ''}
        </button>`;
      })
      .join('')}
  `;
}

function renderPopovers() {
  const modelPop = document.getElementById('model-popover');
  const modePop = document.getElementById('mode-popover');
  const ctxPop = document.getElementById('ctx-popover');
  const plusPop = document.getElementById('plus-popover');

  if (plusPop) {
    if (state.openMenu !== 'plus') {
      plusPop.classList.add('hidden');
    } else {
      plusPop.classList.remove('hidden');
      plusPop.innerHTML = `
        <div class="pop-hdr">Add Context</div>
        <button type="button" class="pop-item plus-item" data-plus-act="file">
          <span class="plus-ic"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m14.8 6.4-6.2 6.2a2.1 2.1 0 1 1-3-3l7.3-7.3a3.5 3.5 0 0 1 5 5l-7.3 7.3a4.9 4.9 0 0 1-7-7l6.2-6.2"/></svg></span>
          <span>Files</span>
        </button>
        <button type="button" class="pop-item plus-item" data-plus-act="folder">
          <span class="plus-ic"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 5.5A1.7 1.7 0 0 1 4.5 3.8h3.4l1.7 2h5.9a1.7 1.7 0 0 1 1.7 1.7v7a1.7 1.7 0 0 1-1.7 1.7h-11a1.7 1.7 0 0 1-1.7-1.7v-9Z"/></svg></span>
          <span>Folder</span>
        </button>
        <button type="button" class="pop-item plus-item" data-plus-act="mention">
          <span class="plus-ic"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="2.8"/><path d="M12.8 10v1.2a2 2 0 0 0 4 0V10a6.8 6.8 0 1 0-3.2 5.8"/></svg></span>
          <span>Mentions</span>
        </button>
        <button type="button" class="pop-item plus-item" data-plus-act="action">
          <span class="plus-ic"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="3.2" width="13.6" height="13.6" rx="2.5"/><path d="m11.5 6.8-3 6.4"/></svg></span>
          <span>Actions</span>
        </button>
      `;
    }
  }

  if (modelPop) {
    if (state.openMenu !== 'model') {
      modelPop.classList.add('hidden');
    } else {
      const groups = groupModels(state.models);
      const sessionModel = state.detail?.session?.model || '';
      const activeId = state.selectedModel || sessionModel;

      modelPop.classList.remove('hidden');
      modelPop.innerHTML = `
        <div class="pop-main">
          <div class="pop-hdr">Model</div>
          ${groups
            .map((g) => {
              const single = g.variants.length === 1;
              const matched = g.variants.find((v) => v.id === activeId);
              const defaultVar = matched || g.variants[0];
              const isSelected = Boolean(matched);
              const isHovered = g.family === state.hoveredFamily;
              return `<button type="button"
                class="pop-item pop-family-row${isSelected ? ' active' : ''}${isHovered ? ' hovered' : ''}"
                data-family="${esc(g.family)}"
                ${single ? `data-model-id="${esc(defaultVar.id)}"` : ''}>
                <span class="pop-item-text">
                  <span class="pop-fam-name">${esc(g.family)}</span>
                  ${!single && matched ? `<span class="pop-fam-tier">${esc(matched.tier)}</span>` : !single ? `<span class="pop-fam-tier">${esc(defaultVar.tier)}</span>` : ''}
                </span>
                <span class="pop-right-ic">${isSelected ? '✓' : single ? '' : '›'}</span>
              </button>`;
            })
            .join('')}
        </div>
        <div class="pop-submenu hidden" id="model-submenu"></div>
      `;
      renderModelSubmenu();
    }
  }

  if (ctxPop) {
    if (state.openMenu !== 'ctx') {
      ctxPop.classList.add('hidden');
    } else {
      const s = state.detail?.session || {};
      const activeModelId = state.selectedModel || s.model || '';
      const ctxTokens = Number(s.contextTokens || 0);
      const limit = getModelContextLimit(activeModelId, ctxTokens);
      const usedPct = limit > 0 ? Math.min(100, (ctxTokens / limit) * 100) : 0;
      const freeTokens = Math.max(0, limit - ctxTokens);
      const freePct = Math.max(0, 100 - usedPct);
      const hasExactSplit = typeof s.lastCacheReadTokens === 'number' || typeof s.lastInputTokens === 'number';
      const cachedTokens = hasExactSplit
        ? Number(s.lastCacheReadTokens || 0)
        : Math.round((ctxTokens * Number(s.cacheHitRate || 0)) / 100);
      const newInputTokens = hasExactSplit
        ? Number(s.lastInputTokens || 0)
        : Math.max(0, ctxTokens - cachedTokens);
      const cachePct = ctxTokens > 0 ? Math.min(100, (cachedTokens / ctxTokens) * 100) : 0;
      const newInputPct = ctxTokens > 0 ? Math.max(0, 100 - cachePct) : 0;
      const outTokens = Number(s.totalOutputTokens || 0);

      const cachedBarW = limit > 0 ? Math.min(100, (cachedTokens / limit) * 100) : 0;
      const inputBarW = limit > 0 ? Math.min(100 - cachedBarW, (newInputTokens / limit) * 100) : 0;

      ctxPop.classList.remove('hidden');
      ctxPop.innerHTML = `
        <div class="ctx-card">
          <div class="ctx-title">Context</div>
          <div class="ctx-head-row">
            <span class="ctx-used-pct">${usedPct.toFixed(1)}% used</span>
            <span class="ctx-used-nums">${esc(fmtTokens(ctxTokens))} / ${esc(fmtTokens(limit))}</span>
          </div>
          <div class="ctx-seg-bar">
            <div class="ctx-seg seg-cached" style="width:${cachedBarW.toFixed(2)}%"></div>
            <div class="ctx-seg seg-input" style="width:${inputBarW.toFixed(2)}%"></div>
          </div>
          <div class="ctx-rows">
            <div class="ctx-row">
              <span class="ctx-dot dot-blue"></span>
              <span class="ctx-row-name">Cached context</span>
              <span class="ctx-row-val">${esc(fmtTokens(cachedTokens))}</span>
              <span class="ctx-row-pct">${(limit ? (cachedTokens / limit) * 100 : 0).toFixed(1)}%</span>
            </div>
            <div class="ctx-row">
              <span class="ctx-dot dot-amber"></span>
              <span class="ctx-row-name">New input</span>
              <span class="ctx-row-val">${esc(fmtTokens(newInputTokens))}</span>
              <span class="ctx-row-pct">${(limit ? (newInputTokens / limit) * 100 : 0).toFixed(1)}%</span>
            </div>
            <div class="ctx-row">
              <span class="ctx-dot dot-free"></span>
              <span class="ctx-row-name">Free space</span>
              <span class="ctx-row-val">${esc(fmtTokens(freeTokens))}</span>
              <span class="ctx-row-pct">${freePct.toFixed(1)}%</span>
            </div>
          </div>
          <div class="ctx-sub-label">Prompt cache split</div>
          <div class="ctx-split-bar">
            <div class="ctx-seg seg-cached" style="width:${cachePct.toFixed(1)}%"></div>
            <div class="ctx-seg seg-amber" style="width:${newInputPct.toFixed(1)}%"></div>
          </div>
          <div class="ctx-rows compact">
            <div class="ctx-row">
              <span class="ctx-dot round dot-blue"></span>
              <span class="ctx-row-name">Cached context</span>
              <span class="ctx-row-val">${esc(fmtTokens(cachedTokens))}</span>
              <span class="ctx-row-pct">${cachePct.toFixed(1)}%</span>
            </div>
            <div class="ctx-row">
              <span class="ctx-dot round dot-amber"></span>
              <span class="ctx-row-name">New input</span>
              <span class="ctx-row-val">${esc(fmtTokens(newInputTokens))}</span>
              <span class="ctx-row-pct">${newInputPct.toFixed(1)}%</span>
            </div>
          </div>
          <div class="ctx-footer">
            <div class="ctx-row">
              <span class="ctx-dot round dot-green"></span>
              <span class="ctx-row-name">Session output</span>
              <span class="ctx-row-val">${esc(fmtTokens(outTokens))}</span>
              <span class="ctx-row-meta">total</span>
            </div>
          </div>
        </div>
      `;
    }
  }

  if (modePop) {
    if (state.openMenu !== 'mode') {
      modePop.classList.add('hidden');
    } else {
      modePop.classList.remove('hidden');
      modePop.innerHTML = `
        <div class="pop-hdr">This Conversation</div>
        ${PERMISSION_MODES.map(
          (m) => `<button type="button" class="pop-item perm-pop-item${state.mode === m.val ? ' active' : ''}" data-mode-val="${m.val}">
            <span class="perm-pop-ic">${m.icon}</span>
            <span class="pop-mode-col">
              <span class="perm-pop-title">
                <span>${esc(m.label)}</span>
                ${m.badge ? `<span class="perm-badge">${esc(m.badge)}</span>` : ''}
              </span>
              <span class="pop-mode-desc">${esc(m.desc)}</span>
            </span>
            <span class="pop-check">${state.mode === m.val ? '✓' : ''}</span>
          </button>`
        ).join('')}
      `;
    }
  }
}

function selectSession(id) {
  if (state.selectedId !== id) {
    state.selectedId = id;
    state.tasksExpanded = false;
    state.shouldStickToBottom = true;
    state.lastRenderedStreamKey = '';
  }
  state.mobileShowDetail = true;
  document.getElementById('shell')?.classList.add('mobile-detail');
  const composerEl = document.getElementById('composer-input');
  if (composerEl) {
    composerEl.value = state.drafts.get(id) || '';
    autoResizeTextarea(composerEl);
  }
  updateList();
  updateComposer();
  void loadDetail(id, true);
}

function updateTopbar() {
  const activeCount = state.counts.running + state.counts.waiting;
  const pill = document.getElementById('top-count-pill');
  if (pill) {
    pill.textContent = activeCount > 0 ? `${activeCount} active` : `${state.counts.total}`;
    pill.classList.toggle('pill-live', activeCount > 0);
  }
  const liveBtn = document.getElementById('btn-live');
  const liveLabel = document.getElementById('live-label');
  if (liveBtn) liveBtn.classList.toggle('on', state.live);
  if (liveLabel) liveLabel.textContent = state.live ? 'Live' : 'Paused';
}

function updateBanners() {
  const slot = document.getElementById('banner-slot');
  if (!slot) return;
  let html = '';
  if (state.error) html += `<div class="err-banner">${esc(state.error)}</div>`;
  if (state.notice) html += `<div class="notice-banner">${esc(state.notice)}</div>`;
  slot.innerHTML = html;
}

function updateList() {
  const activeCount = state.counts.running + state.counts.waiting;
  const tabs = document.getElementById('filter-tabs');
  if (tabs) {
    tabs.innerHTML = `
      <button class="ftab${state.filter === 'all' ? ' active' : ''}" data-filter="all">All ${state.counts.total}</button>
      <button class="ftab${state.filter === 'active' ? ' active' : ''}" data-filter="active">Active ${activeCount}</button>
      <button class="ftab${state.filter === 'idle' ? ' active' : ''}" data-filter="idle">Idle ${state.counts.idle}</button>
    `;
  }

  const container = document.getElementById('sessions-scroll');
  if (!container) return;

  const items = filteredSessions();
  if (!items.length) {
    container.innerHTML = `<div class="empty-list">
      <div class="empty-title">No matching sessions</div>
      <div class="empty-sub">Run <code>agy</code> in any terminal or click <strong>+ New</strong>.</div>
    </div>`;
    return;
  }

  container.innerHTML = items
    .map((s) => {
      const meta = statusMeta(s.state);
      const selected = s.id === state.selectedId ? ' selected' : '';
      const stepTag = s.checklistTotal > 0 ? `<span class="row-pill">${s.checklistDone}/${s.checklistTotal}</span>` : '';
      return `<button class="session-row${selected}" data-session-id="${esc(s.id)}">
        <div class="row-top">
          <span class="status-dot-inline ${meta.cls}" title="${meta.label}"></span>
          <span class="row-title">${esc(s.title)}</span>
          <span class="row-time">${esc(fmtRelative(s.lastModifiedTime))}</span>
        </div>
        ${s.focus ? `<div class="row-focus">${esc(s.focus)}</div>` : ''}
        <div class="row-meta">
          <span class="row-ws" title="${esc(s.workspacePath || s.workspaceLabel)}">${esc(s.workspaceLabel)}</span>
          ${stepTag}
        </div>
      </button>`;
    })
    .join('');
}

function updateChatHeader() {
  const hdr = document.getElementById('chat-header');
  if (!hdr) return;

  const s = state.detail?.session;
  if (!state.selectedId || !s) {
    hdr.innerHTML = `<div class="hdr-empty">Select a CLI session</div>`;
    return;
  }

  const meta = statusMeta(s.state);
  const ctxStr = s.contextTokens ? `${fmtTokens(s.contextTokens)} · ${s.cacheHitRate ?? 0}%` : `${s.stepCount || 0} steps`;
  const shortWs = (s.workspaceLabel || '').split('/').filter(Boolean)[0] || s.workspaceLabel || '';

  hdr.innerHTML = `
    <div class="hdr-left">
      <button class="back-btn" id="btn-back">←</button>
      <span class="status-badge ${meta.cls}"><span class="dot"></span>${meta.label}</span>
      ${shortWs ? `<span class="hdr-ws" title="${esc(s.workspacePath || s.workspaceLabel)}">${esc(shortWs)}</span><span class="hdr-sep">/</span>` : ''}
      <span class="hdr-title" title="${esc(s.title)}">${esc(s.title)}</span>
    </div>
    <div class="hdr-right">
      <span class="hdr-stat" title="Context tokens & cache hit rate">${esc(ctxStr)}</span>
      <button class="icon-pill-btn" id="btn-copy-resume" title="${esc(s.resumeCommand || `agy --resume ${s.id}`)}">
        ${state.copiedText === 'resume' ? 'Copied!' : 'Resume'}
      </button>
      <button class="icon-pill-btn" id="btn-refresh" title="Refresh now">↻</button>
    </div>
  `;
}

let lastTasksSig = '';
function updateTasksDrawer() {
  const drawer = document.getElementById('tasks-drawer');
  if (!drawer) return;
  const steps = state.detail?.steps || [];
  if (!steps.length) {
    drawer.classList.add('hidden');
    drawer.classList.remove('open');
    drawer.innerHTML = '';
    lastTasksSig = '';
    return;
  }

  drawer.classList.remove('hidden');
  drawer.classList.toggle('open', state.tasksExpanded);

  const sig = JSON.stringify(steps);
  if (sig === lastTasksSig && drawer.children.length > 0) {
    return;
  }
  lastTasksSig = sig;

  const doneCount = steps.filter((x) => x.status === 'done').length;
  const pct = Math.round((doneCount / steps.length) * 100);
  const inProg = steps.find((x) => x.status === 'in_progress');
  const summaryText = inProg
    ? inProg.title
    : doneCount === steps.length
    ? 'All tasks completed'
    : `${doneCount} of ${steps.length} completed`;

  drawer.innerHTML = `
    <button class="tasks-bar" type="button">
      <span class="tasks-bar-left">
        ${progressRingSvg(pct, Boolean(inProg))}
        <span class="tasks-label">Tasks</span>
        <span class="tasks-dot-sep">·</span>
        <span class="tasks-summary">${esc(summaryText)}</span>
      </span>
      <span class="tasks-bar-right">
        <span class="tasks-count-pill">${doneCount}/${steps.length}</span>
        <span class="tasks-chev">▾</span>
      </span>
    </button>
    <div class="tasks-collapse">
      <div class="tasks-collapse-inner">
        <div class="tasks-body">
          ${steps
            .map(
              (st) => `<div class="step-row step-state-${esc(st.status)}">
                ${stepIcon(st.status)}
                <span class="step-title">${esc(st.title)}</span>
              </div>`
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function updateChatStream(forceScrollToBottom = false) {
  const stream = document.getElementById('chat-stream');
  if (!stream) return;

  const detail = state.detail;
  if (!state.selectedId || !detail) {
    stream.innerHTML = `<div class="empty-chat">
      <div class="empty-title">Local CLI Sessions</div>
      <div class="empty-sub">Pick a session from the sidebar to follow live output, inspect tool calls, and send follow-up prompts.</div>
    </div>`;
    return;
  }

  const s = detail.session || {};
  const uiRun = detail.uiRun || null;
  const turns = detail.turns || [];
  const isRunning = s.state === 'running' || Boolean(uiRun?.running);

  // Skip unnecessary DOM churn if nothing changed
  const userTurnCount = turns.filter((t) => t.kind === 'user').length;
  const hasPendingHere = Boolean(
    state.pendingPrompt &&
      state.pendingPrompt.sessionId === s.id &&
      userTurnCount <= (state.pendingPrompt.prevUserCount ?? -1) &&
      !turns.some(
        (t) =>
          t.kind === 'user' &&
          t.text.includes(state.pendingPrompt.matchText || state.pendingPrompt.text.trim()) &&
          Date.parse(t.createdAt || 0) >= state.pendingPrompt.sentAt - 15_000
      )
  );
  if (state.pendingPrompt && state.pendingPrompt.sessionId === s.id && !hasPendingHere) {
    state.pendingPrompt = null;
  }

  const renderKey = JSON.stringify({
    id: s.id,
    state: s.state,
    focus: detail.focus,
    uiRunning: Boolean(uiRun?.running),
    uiErr: uiRun?.errorText || '',
    pending: hasPendingHere ? state.pendingPrompt.text : '',
    turnCount: turns.length,
    lastTurnBlocks: turns[turns.length - 1]?.blocks?.length || 0,
    lastTurnUpdated: turns[turns.length - 1]?.updatedAt || turns[turns.length - 1]?.createdAt || '',
    openTools: [...state.openTools].sort(),
    expandedUsers: [...state.expandedUsers].sort(),
  });

  if (renderKey === state.lastRenderedStreamKey && !forceScrollToBottom) {
    return;
  }
  state.lastRenderedStreamKey = renderKey;

  const prevScrollTop = stream.scrollTop;
  const htmlParts = [];

  if (!turns.length) {
    htmlParts.push('<div class="empty-chat"><div class="empty-sub">No messages recorded in this session yet.</div></div>');
  } else {
    for (const turn of turns) {
      if (turn.kind === 'user') {
        const longText = turn.text && turn.text.length > 340;
        const expanded = state.expandedUsers.has(turn.id);
        const shownText = longText && !expanded ? `${turn.text.slice(0, 340)}…` : turn.text;
        htmlParts.push(`
          <div class="turn-user">
            <div class="user-bubble">
              <div class="user-text">${esc(shownText)}</div>
              ${
                longText
                  ? `<button class="user-expand-btn" data-turn-id="${esc(turn.id)}">${expanded ? 'Show less' : 'Show more'}</button>`
                  : ''
              }
            </div>
          </div>
        `);
      } else if (turn.kind === 'assistant') {
        const blockHtml = (turn.blocks || [])
          .map((blk) => {
            if (blk.type === 'text') {
              return `<div class="assistant-prose">${renderMarkdown(blk.text)}</div>`;
            }
            if (blk.type === 'tools' && blk.tools?.length) {
              const key = `${turn.id}:${blk.id}`;
              const isOpen = state.openTools.has(key);
              return `<div class="tool-accordion ${isOpen ? 'open' : ''}">
                <button class="tool-toggle" type="button" data-tool-key="${esc(key)}">
                  <span class="tool-chev">▸</span>
                  <span class="tool-summary">${esc(summarizeToolGroup(blk.tools))}</span>
                </button>
                <div class="tool-collapse">
                  <div class="tool-collapse-inner">
                    <div class="tool-items">
                      ${blk.tools
                        .map((t) => {
                          const hasExtra = Boolean(t.command || (t.path && t.path !== t.detail));
                          const extraHtml = t.command
                            ? `<div class="tool-cmd"><code>$ ${esc(t.command)}</code></div>`
                            : t.path
                            ? `<button type="button" class="tool-path" data-file-path="${esc(t.path)}" title="Open in macOS">${esc(t.path)} ↗</button>`
                            : '';
                          return `<div class="tool-row${hasExtra ? ' expandable' : ''}" title="${esc(t.command || t.path || t.detail || '')}">
                            <div class="tool-row-main">
                              <span class="tool-ic">${toolIcon(t.name)}</span>
                              <span class="tool-name">${esc(t.name)}</span>
                              ${t.detail ? `<span class="tool-arg">${esc(t.detail)}</span>` : ''}
                              ${t.path && !t.command ? `<span class="tool-path-hint">path ▾</span>` : ''}
                            </div>
                            ${t.command ? `<div class="tool-cmd-preview"><code>$ ${esc(t.command)}</code></div>` : ''}
                            ${!t.command && extraHtml ? `<div class="tool-extra">${extraHtml}</div>` : ''}
                          </div>`;
                        })
                        .join('')}
                    </div>
                  </div>
                </div>
              </div>`;
            }
            return '';
          })
          .join('');

        htmlParts.push(`
          <div class="turn-assistant">
            ${blockHtml}
          </div>
        `);
      }
    }
  }

  if (hasPendingHere) {
    htmlParts.push(`
      <div class="turn-user msg-enter">
        <div class="user-bubble sending-bubble">
          <div class="user-text">${esc(state.pendingPrompt.text)}</div>
        </div>
      </div>
    `);
  }

  if (uiRun?.errorText && uiRun.exitCode && uiRun.exitCode !== 0 && !uiRun.running) {
    htmlParts.push(`<div class="err-box">CLI exited with code ${esc(uiRun.exitCode)}: ${esc(uiRun.errorText)}</div>`);
  }

  if (isRunning || hasPendingHere) {
    const liveText = detail.focus || (hasPendingHere ? 'Sending...' : 'Thinking...');
    htmlParts.push(`
      <div class="live-working msg-enter">
        <span class="working-orb"></span>
        <span class="working-text">${esc(liveText)}</span>
      </div>
    `);
  }

  stream.innerHTML = `<div class="stream-inner">${htmlParts.join('')}</div>`;

  if (forceScrollToBottom || state.shouldStickToBottom) {
    requestAnimationFrame(() => {
      stream.scrollTop = stream.scrollHeight;
    });
  } else {
    stream.scrollTop = prevScrollTop;
  }
}

function updateComposer() {
  const dock = document.getElementById('bottom-dock');
  const sendBtn = document.getElementById('btn-send');
  const stopBtn = document.getElementById('btn-stop');
  if (!dock) return;

  const hasSelection = Boolean(state.selectedId);
  dock.classList.toggle('hidden', !hasSelection);

  const uiRunning = Boolean(state.detail?.uiRun?.running);
  if (stopBtn) stopBtn.classList.toggle('hidden', !uiRunning);
  if (sendBtn) {
    sendBtn.disabled = state.sending || uiRunning;
    sendBtn.textContent = state.sending ? '…' : '→';
  }

  // Update Model trigger label
  const activeModelId = state.selectedModel || state.detail?.session?.model || '';
  const trig = formatModelTrigger(activeModelId, state.models);
  const pEl = document.getElementById('model-trig-primary');
  const sEl = document.getElementById('model-trig-secondary');
  if (pEl) pEl.textContent = trig.primary;
  if (sEl) sEl.textContent = trig.secondary;

  // Update Permission trigger icon + label
  const activePerm = PERMISSION_MODES.find((m) => m.val === state.mode) || PERMISSION_MODES[2];
  const modeEl = document.getElementById('mode-trig-label');
  const modeIc = document.getElementById('mode-trig-icon');
  if (modeEl) modeEl.textContent = activePerm.label;
  if (modeIc) modeIc.innerHTML = activePerm.icon;

  updateMicButton();

  // Update Context Window Ring + remaining context tooltip
  const ctxEl = document.getElementById('composer-ctx');
  const ctxTokens = state.detail?.session?.contextTokens || 0;
  if (ctxEl) {
    if (ctxTokens > 0) {
      const limit = getModelContextLimit(activeModelId, ctxTokens);
      const pct = (ctxTokens / limit) * 100;
      const remaining = Math.max(0, limit - ctxTokens);
      const cachePct = state.detail?.session?.cacheHitRate ?? 0;
      ctxEl.classList.remove('hidden');
      ctxEl.classList.toggle('active', state.openMenu === 'ctx');
      ctxEl.title = `${fmtTokens(ctxTokens)} / ${fmtTokens(limit)} (${fmtTokens(remaining)} free · ${cachePct}% cache)`;
      ctxEl.innerHTML = `${contextRingSvg(pct)}<span class="ctx-pct">${pct.toFixed(1)}%</span>`;
    } else {
      ctxEl.classList.add('hidden');
    }
  }

  populateModelSelects();
}

function renderAll(forceScroll = false) {
  mountShell();
  updateTopbar();
  updateBanners();
  updateList();
  updateChatHeader();
  updateTasksDrawer();
  updateChatStream(forceScroll);
  updateComposer();
}

function copyText(text, key) {
  const done = () => {
    state.copiedText = key;
    updateChatHeader();
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      state.copiedText = '';
      updateChatHeader();
    }, 1500);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
}

function fallbackCopy(text, done) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    done();
  } catch {}
}

function updateMicButton() {
  const btn = document.getElementById('btn-mic');
  if (!btn) return;
  btn.classList.toggle('hidden', !state.voiceSupported);
  if (!state.voiceSupported) return;
  btn.classList.toggle('recording', state.voiceState === 'recording');
  btn.classList.toggle('transcribing', state.voiceState === 'transcribing');
  btn.disabled = state.voiceState === 'transcribing';

  if (state.voiceState === 'recording') {
    btn.innerHTML = `<span class="waveform" aria-label="Recording"><span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span></span>`;
    btn.title = 'Click to stop & transcribe';
  } else if (state.voiceState === 'transcribing') {
    btn.innerHTML = `<span class="waveform transcribing" aria-label="Transcribing"><span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span></span>`;
    btn.title = 'Transcribing...';
  } else {
    btn.innerHTML = MIC_ICON_SVG;
    btn.title = 'Voice input (click to record & transcribe)';
  }
}

async function toggleVoiceInput() {
  if (state.voiceState === 'transcribing') return;
  if (state.voiceState === 'idle') {
    state.error = null;
    updateBanners();
    try {
      const res = await app.callServerTool({ name: 'cli_sessions_voice_start', arguments: {} });
      const sc = res?.structuredContent;
      if (sc?.ok) {
        state.voiceState = 'recording';
        state.voiceStartedAt = Date.now();
        updateMicButton();
      } else {
        state.error = sc?.error || 'Could not access microphone.';
        updateBanners();
      }
    } catch (err) {
      state.error = String(err?.message || err);
      updateBanners();
    }
    return;
  }

  // Stop & transcribe
  state.voiceState = 'transcribing';
  updateMicButton();
  try {
    const res = await app.callServerTool({ name: 'cli_sessions_voice_stop', arguments: {} });
    const sc = res?.structuredContent;
    if (sc?.ok && sc.text) {
      const input = document.getElementById('composer-input');
      if (input) {
        const prefix = input.value && !/\s$/.test(input.value) ? ' ' : '';
        input.value = `${input.value}${prefix}${sc.text}`;
        autoResizeTextarea(input);
        if (state.selectedId) state.drafts.set(state.selectedId, input.value);
        input.focus();
      }
    } else if (sc?.error) {
      state.error = sc.error;
      updateBanners();
    }
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  } finally {
    state.voiceState = 'idle';
    updateMicButton();
  }
}

async function openLocalPath(path) {
  if (!path) return;
  try {
    const res = await app.callServerTool({
      name: 'cli_sessions_open_path',
      arguments: { path },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      setNotice(`Opened ${sc.path}`);
    } else {
      state.error = sc?.error || `Could not open ${path}`;
      updateBanners();
    }
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  }
}

function renderAttachments() {
  const strip = document.getElementById('attach-strip');
  if (!strip) return;
  if (!state.attachments.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  strip.classList.remove('hidden');
  strip.innerHTML = state.attachments
    .map((att) => {
      if (att.kind === 'image' && att.previewUrl) {
        return `<div class="att-thumb" title="${esc(att.path)}">
          <img src="${att.previewUrl}" alt="${esc(att.name)}" />
          <button type="button" class="att-remove" data-att-id="${esc(att.id)}" title="Remove">×</button>
        </div>`;
      }
      const ic = att.kind === 'folder' ? '📁' : '📄';
      return `<div class="att-chip" title="${esc(att.path)}">
        <span>${ic}</span>
        <span class="att-name">${esc(att.name)}</span>
        <button type="button" class="att-remove" data-att-id="${esc(att.id)}" title="Remove">×</button>
      </div>`;
    })
    .join('');
}

async function handlePlusAction(act) {
  const input = document.getElementById('composer-input');
  if (act === 'mention' || act === 'action') {
    if (!input) return;
    const ch = act === 'mention' ? '@' : '/';
    const prefix = input.value && !/\s$/.test(input.value) ? ' ' : '';
    input.value = `${input.value}${prefix}${ch}`;
    input.focus();
    const pos = input.value.length;
    input.setSelectionRange(pos, pos);
    autoResizeTextarea(input);
    detectAutocomplete(input);
    return;
  }

  if (act === 'file' || act === 'folder') {
    try {
      const res = await app.callServerTool({
        name: 'cli_sessions_pick_path',
        arguments: { kind: act },
      });
      const sc = res?.structuredContent;
      if (sc?.ok && sc.path) {
        state.attachments.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          kind: act,
          path: sc.path,
          name: sc.name || sc.path,
        });
        renderAttachments();
      } else if (sc?.error && !sc.cancelled) {
        state.error = sc.error;
        updateBanners();
      }
    } catch (err) {
      state.error = String(err?.message || err);
      updateBanners();
    }
  }
}

async function sendCurrentPrompt() {
  if (!state.selectedId || state.sending) return;
  const input = document.getElementById('composer-input');
  const prompt = (input?.value || '').trim();
  const fileAtts = state.attachments.filter((a) => a.kind !== 'folder').map((a) => a.path);
  const folderAtts = state.attachments.filter((a) => a.kind === 'folder').map((a) => a.path);
  if (!prompt && !fileAtts.length) return;

  const displayPrompt = prompt || `[Attached ${fileAtts.length} file${fileAtts.length > 1 ? 's' : ''}]`;
  const prevUserCount = (state.detail?.turns || []).filter((t) => t.kind === 'user').length;
  state.sending = true;
  state.error = null;
  state.shouldStickToBottom = true;
  state.pendingPrompt = {
    sessionId: state.selectedId,
    text: displayPrompt,
    matchText: prompt || (fileAtts[0] || ''),
    prevUserCount,
    sentAt: Date.now(),
  };
  if (input) {
    input.value = '';
    autoResizeTextarea(input);
  }
  state.drafts.delete(state.selectedId);
  state.attachments = [];
  renderAttachments();
  state.lastRenderedStreamKey = '';
  updateChatStream(true);
  updateComposer();
  updateBanners();

  try {
    const res = await app.callServerTool({
      name: 'cli_sessions_send_prompt',
      arguments: {
        conversationId: state.selectedId,
        prompt,
        workspacePath: state.detail?.session?.workspacePath || undefined,
        mode: state.mode,
        model: state.selectedModel || undefined,
        addDirs: folderAtts.length ? folderAtts : undefined,
        attachments: fileAtts.length ? fileAtts : undefined,
      },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      void pollOnce();
    } else {
      state.pendingPrompt = null;
      state.error = sc?.error || 'Failed to send prompt.';
      updateBanners();
      updateChatStream(false);
    }
  } catch (err) {
    state.pendingPrompt = null;
    state.error = String(err?.message || err);
    updateBanners();
    updateChatStream(false);
  } finally {
    state.sending = false;
    updateComposer();
  }
}

async function stopCurrentRun() {
  if (!state.selectedId) return;
  try {
    const res = await app.callServerTool({
      name: 'cli_sessions_stop_run',
      arguments: { conversationId: state.selectedId },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      setNotice(`Stopped CLI run (PID ${sc.stoppedPid}).`);
      void pollOnce();
    } else {
      state.error = sc?.error || 'Could not stop run.';
      updateBanners();
    }
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  }
}

async function launchNewSession() {
  const ws = (document.getElementById('new-ws-input')?.value || '').trim();
  const promptEl = document.getElementById('new-prompt-input');
  const prompt = (promptEl?.value || '').trim();
  const mode = document.getElementById('new-mode-select')?.value || 'accept-edits';
  const model = document.getElementById('new-model-select')?.value || '';
  if (!prompt) return;

  try {
    const res = await app.callServerTool({
      name: 'cli_sessions_send_prompt',
      arguments: {
        prompt,
        workspacePath: ws || undefined,
        mode,
        model: model || undefined,
      },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      if (promptEl) promptEl.value = '';
      document.getElementById('new-modal')?.classList.add('hidden');
      setNotice(`Started new CLI session in ${sc.cwd} (PID ${sc.pid}).`);
      setTimeout(() => void pollOnce(), 1500);
    } else {
      state.error = sc?.error || 'Failed to launch new CLI session.';
      updateBanners();
    }
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  }
}

async function loadDetail(conversationId, scrollBottom = false) {
  if (!conversationId) return;
  try {
    const res = await app.callServerTool({
      name: 'cli_sessions_detail',
      arguments: { conversationId },
    });
    if (res?.structuredContent && state.selectedId === conversationId) {
      state.detail = res.structuredContent;
      state.error = null;
      updateBanners();
      updateChatHeader();
      updateTasksDrawer();
      updateChatStream(scrollBottom);
      updateComposer();
    }
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  }
}

async function pollOnce() {
  if (state.polling) return;
  state.polling = true;
  try {
    const listRes = await app.callServerTool({
      name: 'cli_sessions_list',
      arguments: { limit: 50, includeSubagents: true },
    });
    if (listRes?.structuredContent) {
      const data = listRes.structuredContent;
      state.sessions = data.sessions || [];
      state.counts = data.counts || state.counts;
      state.refreshedAt = data.refreshedAt || null;
      state.error = data.error || null;
      if (!state.selectedId && state.sessions.length > 0) {
        state.selectedId = state.sessions[0].id;
      }
    }
    if (state.selectedId) {
      const detailRes = await app.callServerTool({
        name: 'cli_sessions_detail',
        arguments: { conversationId: state.selectedId },
      });
      if (detailRes?.structuredContent) {
        state.detail = detailRes.structuredContent;
      }
    }
    renderAll(false);
  } catch (err) {
    state.error = String(err?.message || err);
    updateBanners();
  } finally {
    state.polling = false;
  }
}

function fileExtBadge(ext) {
  const e = String(ext || '').toLowerCase();
  if (e === 'ts' || e === 'tsx') return { text: 'TS', cls: 'ext-ts' };
  if (e === 'js' || e === 'mjs' || e === 'jsx') return { text: 'JS', cls: 'ext-js' };
  if (e === 'md') return { text: 'MD', cls: 'ext-md' };
  if (e === 'json') return { text: '{}', cls: 'ext-json' };
  if (e === 'py') return { text: 'PY', cls: 'ext-py' };
  if (e === 'swift') return { text: 'SW', cls: 'ext-swift' };
  if (e === 'css' || e === 'scss') return { text: '#', cls: 'ext-css' };
  if (e === 'html') return { text: '<>', cls: 'ext-html' };
  if (e === 'sh' || e === 'zsh') return { text: '$', cls: 'ext-sh' };
  if (e === 'svg' || e === 'png' || e === 'jpg' || e === 'webp') return { text: 'IMG', cls: 'ext-img' };
  return { text: (e || 'FILE').slice(0, 3).toUpperCase(), cls: 'ext-other' };
}

function closeAutocomplete() {
  state.ac = null;
  clearTimeout(acDebounce);
  const pop = document.getElementById('ac-popover');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
  }
}

function detectAutocomplete(textarea) {
  if (!textarea) return;
  const val = textarea.value;
  const pos = textarea.selectionStart ?? val.length;
  const before = val.slice(0, pos);

  // Match /command or @file at start of input or after whitespace
  const m = before.match(/(?:^|\s)([/@])([^\s]*)$/);
  if (!m) {
    if (state.ac) closeAutocomplete();
    return;
  }

  const trigger = m[1];
  const query = m[2] || '';
  const start = pos - query.length - 1;

  if (trigger === '/') {
    const q = query.toLowerCase();
    const matches = (state.slashCommands || [])
      .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.description || '').toLowerCase().includes(q))
      .slice(0, 14);
    if (!matches.length) {
      closeAutocomplete();
      return;
    }
    state.ac = { type: 'slash', start, end: pos, query, items: matches, index: 0 };
    renderAutocomplete();
    return;
  }

  // '@' file mention
  const wsPath = state.detail?.session?.workspacePath || '';
  if (!wsPath) {
    closeAutocomplete();
    return;
  }
  state.ac = { type: 'file', start, end: pos, query, items: state.ac?.type === 'file' ? state.ac.items : [], index: 0 };
  clearTimeout(acDebounce);
  const reqId = ++acReqSeq;
  acDebounce = setTimeout(async () => {
    try {
      const res = await app.callServerTool({
        name: 'cli_sessions_search_files',
        arguments: { workspacePath: wsPath, query, limit: 16 },
      });
      if (reqId !== acReqSeq || !state.ac || state.ac.type !== 'file') return;
      const files = res?.structuredContent?.files || [];
      if (!files.length) {
        closeAutocomplete();
        return;
      }
      state.ac.items = files;
      state.ac.index = 0;
      renderAutocomplete();
    } catch {
      if (reqId === acReqSeq) closeAutocomplete();
    }
  }, 90);
}

function renderAutocomplete() {
  const pop = document.getElementById('ac-popover');
  if (!pop || !state.ac || !state.ac.items.length) {
    if (pop) pop.classList.add('hidden');
    return;
  }
  pop.classList.remove('hidden');

  if (state.ac.type === 'slash') {
    pop.innerHTML = `
      <div class="ac-list">
        ${state.ac.items
          .map((it, idx) => {
            const active = idx === state.ac.index ? ' active' : '';
            const labelHtml =
              it.kind === 'skill'
                ? `<span class="ac-skill-ic">✦</span><span class="ac-name">${esc(it.name)}</span>`
                : `<span class="ac-name"><span class="ac-slash">/</span>${esc(it.name)}</span>`;
            return `<button type="button" class="ac-item${active}" data-ac-idx="${idx}">
              <span class="ac-label-group">${labelHtml}</span>
              <span class="ac-desc">${esc(it.description || '')}</span>
            </button>`;
          })
          .join('')}
      </div>
    `;
  } else {
    pop.innerHTML = `
      <div class="ac-hdr">Files</div>
      <div class="ac-list">
        ${state.ac.items
          .map((f, idx) => {
            const active = idx === state.ac.index ? ' active' : '';
            const badge = fileExtBadge(f.ext);
            return `<button type="button" class="ac-item${active}" data-ac-idx="${idx}">
              <span class="ac-ext ${badge.cls}">${esc(badge.text)}</span>
              <span class="ac-name">${esc(f.name)}</span>
              <span class="ac-desc">${esc(f.dir || '')}</span>
            </button>`;
          })
          .join('')}
      </div>
    `;
  }

  const activeEl = pop.querySelector('.ac-item.active');
  activeEl?.scrollIntoView({ block: 'nearest' });
}

function applyAutocomplete(idx) {
  const input = document.getElementById('composer-input');
  if (!input || !state.ac || !state.ac.items[idx]) return;
  const item = state.ac.items[idx];
  const insert = state.ac.type === 'slash' ? `/${item.name} ` : `@${item.relPath} `;
  const val = input.value;
  const nextVal = val.slice(0, state.ac.start) + insert + val.slice(state.ac.end);
  input.value = nextVal;
  const nextPos = state.ac.start + insert.length;
  input.setSelectionRange(nextPos, nextPos);
  autoResizeTextarea(input);
  if (state.selectedId) state.drafts.set(state.selectedId, nextVal);
  closeAutocomplete();
  input.focus();
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (state.live && !document.hidden) void pollOnce();
  }, 2500);
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// Register handlers BEFORE app.connect()
app.ontoolinput = () => {
  renderAll(false);
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc) {
    state.sessions = sc.sessions || [];
    if (sc.platform) {
      state.platform = sc.platform;
      const inp = document.getElementById('composer-input');
      if (inp) {
        const mod = sc.platform === 'darwin' ? '⌘V' : 'Ctrl+V';
        inp.placeholder = `Ask anything, @ to mention files, / for skills, ${mod} to paste images...`;
      }
    }
    if (typeof sc.voiceSupported === 'boolean') state.voiceSupported = sc.voiceSupported;
    if (Array.isArray(sc.models) && sc.models.length) state.models = sc.models;
    if (Array.isArray(sc.slashCommands) && sc.slashCommands.length) state.slashCommands = sc.slashCommands;
    state.counts = sc.counts || state.counts;
    state.refreshedAt = sc.refreshedAt || null;
    state.error = sc.error || null;
    state.selectedId = sc.selectedId || state.sessions[0]?.id || null;
    if (sc.initialDetail) {
      state.detail = sc.initialDetail;
    }
    state.shouldStickToBottom = true;
    state.lastRenderedStreamKey = '';
    renderAll(true);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  renderAll(false);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (!state.sessions.length) {
    void pollOnce();
  }
  startPolling();
}

void init();
