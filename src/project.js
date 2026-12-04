// Reads swarm project state from a repo structured like Tenders:
//   .claude/agents/*.md   -> role roster (frontmatter: name, description, model, tools)
//   git                   -> branch, dirty files, recent commits
//   STATUS.md             -> stages (## headings) with - [x] / - [ ] items
//   REVIEW.md             -> cross-review table rows with verdicts
//   DB_TASKS.md           -> DB-xx tasks with "Status: TODO|DONE|IN PROGRESS"
//   HANDOFF_AGY.md        -> "Otwarte sprawy" open items

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_PROJECT = process.platform === 'win32' ? 'C:/Programming/Tenders' : '/c/Programming/Tenders';
export const PROJECT_PATH = process.env.SWARM_PROJECT || DEFAULT_PROJECT;

function readIfExists(rel) {
  try { return fs.readFileSync(path.join(PROJECT_PATH, rel), 'utf8'); } catch { return null; }
}

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

export function readRoster() {
  const dir = path.join(PROJECT_PATH, '.claude', 'agents');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')); } catch { return []; }
  return files.map((f) => {
    const fm = parseFrontmatter(fs.readFileSync(path.join(dir, f), 'utf8'));
    return {
      name: fm.name || f.replace(/\.md$/, ''),
      description: fm.description || '',
      model: fm.model || null,
      tools: fm.tools || null,
      file: `.claude/agents/${f}`,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

export function readGitState() {
  const git = (args) => {
    try { return execFileSync('git', ['-C', PROJECT_PATH, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return null; }
  };
  const branch = git(['branch', '--show-current']) || git(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const dirty = git(['status', '--porcelain']);
  const log = git(['log', '-5', '--oneline']);
  return {
    branch,
    dirtyCount: dirty ? dirty.split('\n').length : 0,
    dirtyFiles: dirty ? dirty.split('\n').slice(0, 20) : [],
    recentCommits: log ? log.split('\n') : [],
    isRepo: branch !== 'unknown',
  };
}

export function readStatus() {
  const text = readIfExists('STATUS.md');
  if (!text) return { stages: [] };
  const stages = [];
  let current = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) {
      current = { title: h[1].trim(), done: 0, open: 0, openItems: [] };
      stages.push(current);
      continue;
    }
    if (!current) continue;
    const done = line.match(/^-\s+\[x\]/i);
    const open = line.match(/^-\s+\[\s\]/i);
    if (done) current.done++;
    else if (open) {
      current.open++;
      if (current.openItems.length < 10) current.openItems.push(line.replace(/^-\s+\[\s\]/i, '').trim().slice(0, 140));
    }
  }
  return { stages };
}

export function readReview() {
  const text = readIfExists('REVIEW.md');
  if (!text) return { rows: [], approved: 0, open: [] };
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('|') || line.includes('---')) continue;
    const cells = line.split('|').map((c) => c.trim()).filter(Boolean);
    if (cells.length < 4 || cells[0].startsWith('Изменение')) continue;
    const status = cells[3] || '';
    rows.push({ change: cells[0].slice(0, 120), author: cells[1], reviewer: cells[2], status, date: cells[4] || '', notes: (cells[5] || '').slice(0, 160) });
  }
  const approved = rows.filter((r) => /APPROVED/i.test(r.status)).length;
  const open = rows.filter((r) => /PENDING|CHANGES_REQUESTED/i.test(r.status));
  return { rows, approved, open };
}

export function readDbTasks() {
  const text = readIfExists('DB_TASKS.md');
  if (!text) return { tasks: [], todo: 0 };
  const tasks = [];
  let current = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^#{3,4}\s+(DB-\S+)\s*(.*)$/);
    if (h) { current = { id: h[1], title: h[2].trim().slice(0, 120), status: 'UNKNOWN' }; tasks.push(current); continue; }
    const s = line.match(/^-\s+Status:\s*(.+)$/i);
    if (s && current) current.status = s[1].trim().slice(0, 80);
  }
  return { tasks, todo: tasks.filter((t) => /^TODO/i.test(t.status)).length };
}

export function readHandoffOpenItems() {
  const text = readIfExists('HANDOFF_AGY.md');
  if (!text) return { title: null, openItems: [] };
  const title = (text.match(/^#\s+(.+)$/m) || [])[1] || null;
  const section = text.match(/##\s+\d+\.\s*Otwarte sprawy[\s\S]*?(?=\n##\s|\n#\s|$)/i);
  const openItems = [];
  if (section) {
    for (const line of section[0].split('\n')) {
      const m = line.match(/^\d+\.\s+(.+)$/);
      if (m && openItems.length < 10) openItems.push(m[1].replace(/[✅~~]/g, '').replace(/\*\*/g, '').trim().slice(0, 140));
    }
  }
  return { title, openItems };
}

export function getProjectState() {
  return {
    path: PROJECT_PATH,
    roster: readRoster(),
    git: readGitState(),
    status: readStatus(),
    review: readReview(),
    dbTasks: readDbTasks(),
    handoff: readHandoffOpenItems(),
  };
}
