'use strict';
// bons.ai Agent coordination adapter: imported Inter-Delegate MCP server (stdio, zero deps).
// Meta-Agent coordination: task routing, work reservations, team registry, and git worktree management.
// cline ↔ kilo ↔ opencode の相互移譲と、サブエージェントの作業衝突防止をここで担う。
// State: ~/.kilo/kanban/board.json (cards + agents / file-locked, single source of truth)
// 統括 (Muse/bons.ai) は org_status を読めば全体状況を掴める。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createServer } = require('./_mcp-stdio');

const HOME = os.homedir();
const CONFIG_PATH = process.env.DELEGATE_CONFIG || path.join(HOME, '.kilo', 'delegate-config.json');
const BOARD_DIR = process.env.KANBAN_DIR || path.join(HOME, '.kilo', 'kanban');
const BOARD_PATH = path.join(BOARD_DIR, 'board.json');
const OC_EXE = process.env.OPENCODE_EXE || path.join(HOME, 'scoop', 'apps', 'opencode2', 'latest', 'opencode.exe');

const STATUSES = ['reserved', 'in_progress', 'blocked', 'done', 'cancelled'];
const PRIORITIES = ['high', 'normal', 'low'];
const ROLES = ['leader', 'worker', 'reviewer', 'watcher'];
const ALIVE_WINDOW_MS = 30 * 60 * 1000; // heartbeat 有効期限 30min

function nowIso() { return new Date().toISOString(); }

// ---------- delegate routing ----------

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
}

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key, /token|secret|password|api.?key|authorization|credential/i.test(key) ? '[REDACTED]' : redactSecrets(item),
  ]));
}

// Built-in fallbacks; config.taskRouting (when.contains -> delegatesTo) takes precedence.
const BUILTIN_RULES = [
  { taskType: 'taskManagement',   target: 'cline.tasks',        kw: ['task', 'todo', 'jobs', 'work', 'タスク', '作業'] },
  { taskType: 'projectManagement', target: 'opencode.pm',       kw: ['video', 'project', 'pipeline', 'kanban', 'progress', 'plan'] },
  { taskType: 'pluginExecution',  target: 'kilo.plugin',        kw: ['plugin', 'tool', 'extension', 'module', 'custom'] },
  { taskType: 'benchmark',        target: 'opencode.benchmark', kw: ['benchmark', 'compare', 'measure', 'evaluate', 'performance', 'optimize'] },
  { taskType: 'codeAnalysis',     target: 'opencode',           kw: ['analyze', 'review', 'audit', 'refactor', 'code', 'function', 'class'] },
];

function detectTask(task) {
  const t = String(task || '').toLowerCase();
  const cfg = loadConfig();
  const rules = [];
  for (const [taskType, r] of Object.entries(cfg.taskRouting || {})) {
    const kw = (r && r.when && r.when.contains) || [];
    if (kw.length) rules.push({ taskType, target: r.delegatesTo, kw });
  }
  const seen = new Set(rules.map(r => r.taskType));
  for (const b of BUILTIN_RULES) if (!seen.has(b.taskType)) rules.push(b);
  for (const r of rules) {
    const hit = r.kw.find(k => t.includes(String(k).toLowerCase()));
    if (hit) return { taskType: r.taskType, target: r.target, matched: hit, confidence: 'keyword' };
  }
  return { taskType: 'general', target: 'opencode', matched: null, confidence: 'fallback' };
}

function recommendModel(taskType) {
  switch (taskType) {
    case 'coding':
    case 'analysis':
    case 'codeAnalysis':
    case 'benchmark':
      return 'z-ai/glm-5.3-flash';
    case 'projectManagement':
      return 'builtin';
    default:
      return 'z-ai/glm-5.3-flash';
  }
}

function suggestedCommand(target, task) {
  const q = JSON.stringify(String(task || ''));
  switch (target) {
    case 'opencode':
    case 'opencode.pm':
    case 'opencode.benchmark':
      return { cmd: `"${OC_EXE}" run ${q}`, argv: [OC_EXE, 'run', String(task || '')] };
    case 'cline.tasks':
      return { cmd: `cline task ${q}`, argv: null };
    case 'kilo.plugin':
    case 'kilo.opencode-client.oc_benchmark':
      return { cmd: `kilo plugin (run inside kilo session: ${q})`, argv: null };
    default:
      return { cmd: `(manual) ${target}: ${String(task || '')}`, argv: null };
  }
}

// ---------- board (locked, atomic): cards + agents ----------

function lockBoard() {
  fs.mkdirSync(BOARD_DIR, { recursive: true });
  const lockPath = BOARD_PATH + '.lock';
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return lockPath;
    } catch (e) {
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 15000) { fs.unlinkSync(lockPath); continue; }
      } catch { /* gone already */ }
      if (Date.now() > deadline) throw new Error('board is busy (lock timeout): ' + lockPath);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function unlockBoard(lockPath) { try { fs.unlinkSync(lockPath); } catch { /* ok */ } }

function freshBoard() { return { version: 1, seq: 0, cards: [], agents: [] }; }

function withBoard(mutate) {
  const lockPath = lockBoard();
  try {
    let board;
    try { board = JSON.parse(fs.readFileSync(BOARD_PATH, 'utf8')); } catch { board = null; }
    if (!board || typeof board !== 'object' || !Array.isArray(board.cards)) board = freshBoard();
    if (!Array.isArray(board.agents)) board.agents = [];
    const result = mutate(board);
    const tmp = BOARD_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(board, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, BOARD_PATH);
    return result;
  } finally {
    unlockBoard(lockPath);
  }
}

function readBoard() {
  try {
    const board = JSON.parse(fs.readFileSync(BOARD_PATH, 'utf8'));
    if (!Array.isArray(board.agents)) board.agents = [];
    return board;
  } catch { return freshBoard(); }
}

function findCard(board, id) {
  const card = (board.cards || []).find(c => c.id === id);
  if (!card) throw new Error(`card not found: ${id}`);
  return card;
}

function touch(card) { card.updated_at = nowIso(); }

function addNote(card, agent, text) {
  if (!text) return;
  card.notes = card.notes || [];
  card.notes.push({ t: nowIso(), agent: agent || 'user', text: String(text) });
}

function pingAgent(board, agent) {
  if (!agent) return;
  const a = (board.agents || []).find(x => x.name === agent);
  if (a) a.last_seen = nowIso();
}

// ---------- 作業衝突防止 ----------

function normalizeTitle(s) {
  return String(s || '').toLowerCase().replace(/[\s\u3000\-_=\/\\.,:;'"「」『』（）()\[\]{}]+/g, '');
}

function findSimilar(board, title, excludeId) {
  const want = normalizeTitle(title);
  if (!want) return [];
  const tokens = want.split('').filter(Boolean);
  const out = [];
  for (const c of board.cards || []) {
    if (c.id === excludeId) continue;
    if (c.status === 'done' || c.status === 'cancelled') continue;
    const cand = normalizeTitle([c.title, c.detail].join(' '));
    if (!cand) continue;
    // 部分文字列 or 文字セットの Jaccard っぽい一致度で近い作業を検出
    let overlap = 0;
    const cset = new Set(cand);
    for (const ch of new Set(tokens)) if (cset.has(ch)) overlap++;
    const union = new Set([...new Set(tokens), ...cset]).size;
    const sim = union ? overlap / union : 0;
    if (cand.includes(want) || want.includes(cand) || sim >= 0.6) {
      out.push({ id: c.id, title: c.title, status: c.status, claimed_by: c.claimed_by, similarity: Number(sim.toFixed(2)) });
    }
  }
  return out;
}

// ---------- git worktree ----------

function wtPathFor(repo, branch) {
  const safe = String(branch).replace(/[\\\/:*?"<>|]/g, '-');
  return path.join(repo, '.wt', safe);
}

function git(repo, args, timeoutMs) {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: timeoutMs || 30000 });
  if (r.error) throw new Error(`git failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed (exit=${r.status}): ${(r.stderr || r.stdout || '').trim().slice(-1000)}`);
  return r;
}

function ensureWtExcluded(repo) {
  // .wt/ は追跡対象外にする (.gitignore を汚さず .git/info/exclude に追記)
  try {
    const excl = path.join(repo, '.git', 'info', 'exclude');
    let txt = '';
    try { txt = fs.readFileSync(excl, 'utf8'); } catch { /* new file */ }
    if (!/^\.wt\/?$/m.test(txt)) {
      fs.mkdirSync(path.dirname(excl), { recursive: true });
      fs.writeFileSync(excl, txt.replace(/\s*$/, '') + (txt.trim() ? '\n' : '') + '.wt/\n', 'utf8');
    }
  } catch { /* best effort */ }
}

function parseWorktreeList(out) {
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (cur) list.push(cur);
      cur = { path: line.slice('worktree '.length).trim(), head: null, branch: null, bare: false, detached: false, locked: false };
    } else if (cur) {
      if (line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
      else if (line.startsWith('branch ')) cur.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
      else if (line === 'bare') cur.bare = true;
      else if (line === 'detached') cur.detached = true;
      else if (line.startsWith('locked')) cur.locked = true;
    }
  }
  if (cur) list.push(cur);
  return list;
}

// ---------- tools ----------

const tools = [
  // --- task-dispatch (相互移譲) ---
  {
    name: 'delegate_detect',
    description: 'task-dispatch 判定: タスク記述から担当ツール (cline/kilo/opencode) とタスク型を返す',
    inputSchema: {
      type: 'object', required: ['task'],
      properties: { task: { type: 'string', description: 'タスク記述' } },
    },
  },
  {
    name: 'delegate_route',
    description: 'task-dispatch: 担当ツールを判定し、実行コマンドを返す。execute=true で opencode 担当ならその場で実行',
    inputSchema: {
      type: 'object', required: ['task'],
      properties: {
        task: { type: 'string' },
        execute: { type: 'boolean', description: 'true で opencode (oc run) を実行 (default false)' },
        timeout_sec: { type: 'number', description: 'execute 時のタイムアウト秒 (default 120, max 600)' },
      },
    },
  },
  {
    name: 'delegate_model',
    description: 'タスク型ごとの推奨モデルを返す',
    inputSchema: { type: 'object', required: ['task_type'], properties: { task_type: { type: 'string' } } },
  },
  {
    name: 'delegate_providers',
    description: 'cline/kilo/opencode の設定済みプロバイダ・移譲先グラフを返す',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'delegate_status',
    description: '3ツールの利用可否と kanban 稼働状況を返す',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'delegate_config',
    description: 'delegate-config.json の内容を返す',
    inputSchema: { type: 'object', properties: {} },
  },
  // --- 作業予約kanban ---
  {
    name: 'kanban_reserve',
    description: '作業予約: kanban にカードを追加 (status=reserved)。類似の進行中作業があれば警告 (作業衝突防止)',
    inputSchema: {
      type: 'object', required: ['title', 'reserved_by'],
      properties: {
        title: { type: 'string' },
        reserved_by: { type: 'string', description: '予約者 (kilo/opencode/cline/user/...) — チーム登録済みなら last_seen 更新' },
        detail: { type: 'string' },
        target: { type: 'string', description: '想定担当 (opencode/kilo/cline/takt/...) 省略時は自動判定' },
        kumi: { type: 'string', description: '割り当てる組 (team_register で登録した名前)' },
        priority: { type: 'string', enum: PRIORITIES },
        repo: { type: 'string', description: '対象リポジトリパス — claim 時に worktree 自動作成' },
        issue: { type: 'string', description: '関連 issue への参照' },
        strict: { type: 'boolean', description: 'true で類似作業が進行中なら登録を拒否 (default: 警告のみ)' },
      },
    },
  },
  {
    name: 'kanban_list',
    description: 'kanban のカード一覧 (status/owner/kumi で絞り込み)',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: STATUSES },
        owner: { type: 'string' },
        kumi: { type: 'string' },
      },
    },
  },
  {
    name: 'kanban_claim',
    description: '作業予約を引き取る (status=in_progress)。同一エージェントの多重抱え込みを拒否。カードに repo があれば worktree を自動作成して作業衝突を防ぐ',
    inputSchema: {
      type: 'object', required: ['id', 'agent'],
      properties: {
        id: { type: 'string' },
        agent: { type: 'string', description: '引き取るエージェント名' },
        force: { type: 'boolean', description: '多重抱え込みガードを無視' },
      },
    },
  },
  {
    name: 'kanban_dispatch',
    description: 'task-dispatch: カードを担当ツールへ割り当てて起動コマンドを確定する。execute=true で opencode 担当なら実行',
    inputSchema: {
      type: 'object', required: ['id'],
      properties: {
        id: { type: 'string' },
        dispatch_to: { type: 'string' },
        execute: { type: 'boolean' },
        timeout_sec: { type: 'number' },
      },
    },
  },
  {
    name: 'kanban_update',
    description: 'カードの状況更新 (status 変更・メモ追記)。進捗の状況共有に使う',
    inputSchema: {
      type: 'object', required: ['id'],
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: STATUSES },
        note: { type: 'string' },
        agent: { type: 'string' },
      },
    },
  },
  {
    name: 'kanban_board',
    description: 'kanban ボード全体を status 別に表示',
    inputSchema: { type: 'object', properties: {} },
  },
  // --- 組(team)システム ---
  {
    name: 'team_register',
    description: 'エージェントを組織に登録 (名前・役割・所属組・移譲先ピア)。登録済みなら更新し last_seen を打つ',
    inputSchema: {
      type: 'object', required: ['name'],
      properties: {
        name: { type: 'string', description: 'エージェント名 (kilo/opencode/cline/takt-1/...)' },
        role: { type: 'string', enum: ROLES, description: 'leader/worker/reviewer/watcher' },
        kumi: { type: 'string', description: '所属する組の名前 (例: alpha)' },
        peers: { type: 'array', items: { type: 'string' }, description: '相互移譲できる相手' },
        capabilities: { type: 'array', items: { type: 'string' }, description: '得意分野のタグ' },
      },
    },
  },
  {
    name: 'team_ping',
    description: '生存通知: last_seen を更新する (定期呼び出し推奨)',
    inputSchema: {
      type: 'object', required: ['agent'],
      properties: { agent: { type: 'string' }, note: { type: 'string', description: '今何をしているか一言' } },
    },
  },
  {
    name: 'team_list',
    description: '組織メンバーを組ごとに一覧表示 (alive 判定つき)',
    inputSchema: { type: 'object', properties: {} },
  },
  // --- worktree 管理 ---
  {
    name: 'wt_create',
    description: 'git worktree を作成 (<repo>/.wt/<branch>)。card_id を渡すとカードに紐付け — エージェント間のファイル衝突を防ぐ',
    inputSchema: {
      type: 'object', required: ['repo', 'branch'],
      properties: {
        repo: { type: 'string', description: 'リポジトリのパス' },
        branch: { type: 'string', description: '作成するブランチ名' },
        base: { type: 'string', description: '分岐元 (default: 現HEAD)' },
        card_id: { type: 'string', description: '紐付ける kanban カード ID' },
      },
    },
  },
  {
    name: 'wt_list',
    description: 'git worktree 一覧を返す',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } } },
  },
  {
    name: 'wt_remove',
    description: 'git worktree を削除 (ブランチは残る)',
    inputSchema: {
      type: 'object', required: ['repo', 'path'],
      properties: { repo: { type: 'string' }, path: { type: 'string' }, force: { type: 'boolean' } },
    },
  },
  {
    name: 'wt_prune',
    description: '壊れた worktree 参照を掃除 (git worktree prune)',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } } },
  },
  // --- 統括 ---
  {
    name: 'org_status',
    description: '統括ビュー: 組・エージェント生存状況・カード状況・worktree・要対応サジェストを一発で返す (Muse/bons.ai はこれを読む)',
    inputSchema: { type: 'object', properties: {} },
  },
];

async function callTool(name, args) {
  switch (name) {
    case 'delegate_detect':
      return detectTask(args.task);
    case 'delegate_route': {
      const det = detectTask(args.task);
      const model = recommendModel(det.taskType);
      const sc = suggestedCommand(det.target, args.task);
      if (args.execute && sc.argv) {
        const timeout = Math.min(Number(args.timeout_sec) || 120, 600) * 1000;
        const r = spawnSync(sc.argv[0], sc.argv.slice(2), { timeout, encoding: 'utf8', windowsHide: true });
        return { ...det, model, command: sc.cmd, executed: true, exit_code: r.status, timed_out: !!(r.error && r.error.code === 'ETIMEDOUT'), stdout: (r.stdout || '').slice(-4000), stderr: (r.stderr || '').slice(-2000) };
      }
      return { ...det, model, command: sc.cmd, executed: false };
    }
    case 'delegate_model':
      return { task_type: args.task_type, model: recommendModel(String(args.task_type || 'general')) };
    case 'delegate_providers': {
      const cfg = loadConfig();
      const out = {};
      for (const [tool, sec] of Object.entries(cfg.delegationGraph || {})) {
        out[tool] = { canDelegateTo: sec.canDelegateTo, providers: sec.providers || null, skills: sec.skills ? Object.keys(sec.skills) : null };
      }
      return out;
    }
    case 'delegate_status': {
      const board = readBoard();
      const active = (board.cards || []).filter(c => c.status === 'reserved' || c.status === 'in_progress' || c.status === 'blocked');
      return {
        targets: {
          opencode: { exe: OC_EXE, available: fs.existsSync(OC_EXE) },
          kilo: { available: true, note: 'this MCP server' },
          cline: { dir: path.join(HOME, '.cline'), available: fs.existsSync(path.join(HOME, '.cline')) },
        },
        kanban: { path: BOARD_PATH, active_cards: active.length, agents: (board.agents || []).length },
      };
    }
    case 'delegate_config':
      return redactSecrets(loadConfig());
    case 'kanban_reserve': {
      const det = args.target ? { target: args.target, taskType: null } : detectTask([args.title, args.detail].filter(Boolean).join(' '));
      return withBoard(board => {
        const dup = findSimilar(board, [args.title, args.detail].filter(Boolean).join(' '));
        if (args.strict && dup.length) throw new Error(`similar active work exists: ${dup.map(d => `${d.id}(${d.status})`).join(', ')} — 作業が被ります`);
        board.seq = (board.seq || 0) + 1;
        const id = 'K-' + String(board.seq).padStart(3, '0');
        const card = {
          id,
          title: String(args.title),
          detail: args.detail ? String(args.detail) : '',
          status: 'reserved',
          priority: PRIORITIES.includes(args.priority) ? args.priority : 'normal',
          target: det.target,
          kumi: args.kumi ? String(args.kumi) : null,
          repo: args.repo ? String(args.repo) : null,
          worktree: null,
          reserved_by: String(args.reserved_by),
          claimed_by: null,
          issue: args.issue ? String(args.issue) : null,
          dispatch: null,
          notes: [],
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        board.cards.push(card);
        pingAgent(board, args.reserved_by);
        return { reserved: id, card, possible_duplicates: dup };
      });
    }
    case 'kanban_list': {
      const board = readBoard();
      let cards = board.cards || [];
      if (args.status) cards = cards.filter(c => c.status === args.status);
      if (args.owner) cards = cards.filter(c => c.claimed_by === args.owner || c.reserved_by === args.owner);
      if (args.kumi) cards = cards.filter(c => c.kumi === args.kumi);
      return { count: cards.length, cards };
    }
    case 'kanban_claim':
      return withBoard(board => {
        const card = findCard(board, args.id);
        if (card.status !== 'reserved') throw new Error(`card ${args.id} is not reserved (status=${card.status}) — 作業が既に取られています`);
        const mine = (board.cards || []).filter(c => c.status === 'in_progress' && c.claimed_by === args.agent);
        if (mine.length && !args.force) {
          throw new Error(`${args.agent} already has in_progress work: ${mine.map(c => c.id).join(', ')} — 作業が被らないよう1件ずつ (force で解除)`);
        }
        card.status = 'in_progress';
        card.claimed_by = String(args.agent);
        addNote(card, args.agent, 'claimed');
        pingAgent(board, args.agent);
        touch(card);
        const result = { claimed: card.id, status: card.status, claimed_by: card.claimed_by, worktree: card.worktree };
        // repo が設定されていれば worktree 自動作成 → ファイル衝突防止
        if (card.repo && !card.worktree) {
          try {
            ensureWtExcluded(card.repo);
            const branch = `wt/${card.id.toLowerCase()}`;
            const wtPath = wtPathFor(card.repo, branch);
            if (!fs.existsSync(wtPath)) {
              const wargs = ['worktree', 'add', wtPath, '-b', branch];
              if (card.dispatch && card.dispatch.base) wargs.push(card.dispatch.base);
              git(card.repo, wargs);
            }
            card.worktree = wtPath;
            card.branch = branch;
            addNote(card, args.agent, `worktree auto-created: ${wtPath}`);
            touch(card);
            result.worktree = wtPath;
            result.branch = branch;
          } catch (e) {
            result.worktree_error = e.message;
          }
        }
        return result;
      });
    case 'kanban_dispatch':
      return withBoard(board => {
        const card = findCard(board, args.id);
        const det = args.dispatch_to ? { target: args.dispatch_to } : detectTask([card.title, card.detail].filter(Boolean).join(' '));
        const sc = suggestedCommand(det.target, [card.title, card.detail].filter(Boolean).join(' '));
        card.status = 'in_progress';
        card.claimed_by = card.claimed_by || det.target;
        card.target = det.target;
        card.dispatch = { to: det.target, command: sc.cmd, at: nowIso() };
        addNote(card, 'dispatcher', `dispatch -> ${det.target}`);
        touch(card);
        const result = { dispatched: card.id, to: det.target, command: sc.cmd };
        if (args.execute && sc.argv) {
          const timeout = Math.min(Number(args.timeout_sec) || 120, 600) * 1000;
          const r = spawnSync(sc.argv[0], sc.argv.slice(2), { timeout, encoding: 'utf8', windowsHide: true });
          result.executed = true;
          result.exit_code = r.status;
          result.stdout = (r.stdout || '').slice(-4000);
          result.stderr = (r.stderr || '').slice(-2000);
          addNote(card, 'dispatcher', `executed (exit=${r.status})`);
          touch(card);
        } else {
          result.executed = false;
        }
        return result;
      });
    case 'kanban_update':
      return withBoard(board => {
        const card = findCard(board, args.id);
        if (args.status) {
          if (!STATUSES.includes(args.status)) throw new Error(`invalid status: ${args.status}`);
          card.status = args.status;
          if (args.status === 'done' && !card.claimed_by) card.claimed_by = args.agent || card.reserved_by;
        }
        addNote(card, args.agent, args.note);
        pingAgent(board, args.agent);
        touch(card);
        return { updated: card.id, status: card.status, card };
      });
    case 'kanban_board': {
      const board = readBoard();
      const grouped = {};
      for (const s of STATUSES) grouped[s] = (board.cards || []).filter(c => c.status === s);
      const lines = [];
      for (const s of STATUSES) {
        lines.push(`## ${s} (${grouped[s].length})`);
        for (const c of grouped[s]) {
          lines.push(`- [${c.id}] (${c.priority}) ${c.title} — by ${c.reserved_by}${c.claimed_by ? ` / owner: ${c.claimed_by}` : ''}${c.kumi ? ` / 組: ${c.kumi}` : ''}${c.worktree ? ` / wt: ${c.worktree}` : ''}${c.issue ? ` / issue: ${c.issue}` : ''}`);
        }
        lines.push('');
      }
      return { text: lines.join('\n').trim(), counts: Object.fromEntries(STATUSES.map(s => [s, grouped[s].length])), board_path: BOARD_PATH };
    }
    case 'team_register':
      return withBoard(board => {
        if (!String(args.name || '').trim()) throw new Error('name is required');
        let a = (board.agents || []).find(x => x.name === args.name);
        if (!a) {
          a = { name: String(args.name), registered_at: nowIso(), last_seen: nowIso() };
          board.agents.push(a);
        }
        if (args.role) a.role = ROLES.includes(args.role) ? args.role : args.role;
        if (args.kumi !== undefined) a.kumi = args.kumi ? String(args.kumi) : null;
        if (Array.isArray(args.peers)) a.peers = args.peers.map(String);
        if (Array.isArray(args.capabilities)) a.capabilities = args.capabilities.map(String);
        a.last_seen = nowIso();
        return { registered: a.name, agent: a };
      });
    case 'team_ping':
      return withBoard(board => {
        const a = (board.agents || []).find(x => x.name === args.agent);
        if (!a) throw new Error(`agent not registered: ${args.agent} (team_register してね)`);
        a.last_seen = nowIso();
        if (args.note) a.current = String(args.note);
        return { pinged: a.name, last_seen: a.last_seen, alive: true };
      });
    case 'team_list': {
      const board = readBoard();
      const now = Date.now();
      const agents = (board.agents || []).map(a => ({
        ...a,
        alive: a.last_seen ? (now - new Date(a.last_seen).getTime()) < ALIVE_WINDOW_MS : false,
      }));
      const grouped = {};
      const unassigned = [];
      for (const a of agents) {
        if (a.kumi) (grouped[a.kumi] = grouped[a.kumi] || []).push(a);
        else unassigned.push(a);
      }
      return { kumis: grouped, unassigned, agents };
    }
    case 'wt_create': {
      const repo = String(args.repo);
      if (!fs.existsSync(path.join(repo, '.git'))) throw new Error(`not a git repo: ${repo}`);
      ensureWtExcluded(repo);
      const branch = String(args.branch);
      const wtPath = wtPathFor(repo, branch);
      if (fs.existsSync(wtPath)) throw new Error(`worktree path already exists: ${wtPath}`);
      const wargs = ['worktree', 'add', wtPath, '-b', branch];
      if (args.base) wargs.push(String(args.base));
      git(repo, wargs, 60000);
      const link = args.card_id
        ? withBoard(board => {
            const card = findCard(board, args.card_id);
            card.worktree = wtPath;
            card.branch = branch;
            card.repo = card.repo || repo;
            addNote(card, 'wt_create', `worktree linked: ${wtPath}`);
            touch(card);
            return { card: card.id };
          })
        : null;
      return { created: wtPath, branch, base: args.base || 'HEAD', card: link ? link.card : null };
    }
    case 'wt_list': {
      const repo = String(args.repo);
      const r = git(repo, ['worktree', 'list', '--porcelain']);
      return { repo, worktrees: parseWorktreeList(r.stdout) };
    }
    case 'wt_remove': {
      const repo = String(args.repo);
      const wargs = ['worktree', 'remove', String(args.path)];
      if (args.force) wargs.push('--force');
      git(repo, wargs, 60000);
      return { removed: String(args.path) };
    }
    case 'wt_prune': {
      const repo = String(args.repo);
      git(repo, ['worktree', 'prune']);
      return { pruned: repo };
    }
    case 'org_status': {
      const board = readBoard();
      const now = Date.now();
      const agents = (board.agents || []).map(a => ({ ...a, alive: a.last_seen ? (now - new Date(a.last_seen).getTime()) < ALIVE_WINDOW_MS : false }));
      const cards = board.cards || [];
      const by = s => cards.filter(c => c.status === s);
      const active = [...by('reserved'), ...by('in_progress'), ...by('blocked')];
      const suggestions = [];
      for (const c of by('reserved')) {
        const ageMin = Math.round((now - new Date(c.created_at).getTime()) / 60000);
        if (ageMin >= 30) suggestions.push(`${c.id} が reserved のまま ${ageMin}分 — 誰も引き取っていない (kanban_claim / kanban_dispatch してね)`);
      }
      for (const c of by('blocked')) suggestions.push(`${c.id} が blocked — ${c.claimed_by || '?'} が助けを求めている`);
      for (const c of by('in_progress')) {
        const ageMin = Math.round((now - new Date(c.updated_at).getTime()) / 60000);
        if (ageMin >= 120) suggestions.push(`${c.id} が ${ageMin}分更新なし (${c.claimed_by}) — 状況確認 (kanban_update で生存報告を)`);
      }
      // worktree 一覧は repo が分かるカードから集計
      const wtSeen = new Set();
      const worktrees = [];
      for (const c of cards) {
        if (c.worktree && fs.existsSync(c.worktree) && !wtSeen.has(c.worktree)) {
          wtSeen.add(c.worktree);
          worktrees.push({ card: c.id, path: c.worktree, branch: c.branch || null, owner: c.claimed_by, status: c.status });
        }
      }
      return {
        kumis: Object.fromEntries([...new Set(agents.filter(a => a.kumi).map(a => a.kumi))].map(k => [
          k, agents.filter(a => a.kumi === k).map(a => ({ name: a.name, role: a.role, alive: a.alive, peers: a.peers || [] })),
        ])),
        unassigned_agents: agents.filter(a => !a.kumi).map(a => ({ name: a.name, role: a.role, alive: a.alive })),
        cards: Object.fromEntries(STATUSES.map(s => [s, by(s).length])),
        active_cards: active.map(c => ({ id: c.id, title: c.title, status: c.status, claimed_by: c.claimed_by, kumi: c.kumi, worktree: c.worktree, target: c.target })),
        worktrees,
        suggestions,
        board_path: BOARD_PATH,
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

createServer({
  name: 'inter-delegate',
  version: '1.2.0',
  tools,
  callTool,
});
