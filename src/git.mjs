import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runGit(cwd, args, opts = {}) {
  return execFileAsync('git', args, {
    cwd,
    timeout: opts.timeout || 12_000,
    maxBuffer: opts.maxBuffer || 8 * 1024 * 1024,
  });
}

export async function isGitRepo(cwd) {
  try {
    await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
    return true;
  } catch {
    return false;
  }
}

export async function getGitBranch(cwd) {
  try {
    const { stdout } = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function getBaseBranch(cwd) {
  for (const candidate of ['origin/main', 'origin/master', 'main', 'master']) {
    try {
      await runGit(cwd, ['rev-parse', '--verify', candidate]);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export async function getGitStatus(cwd) {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isRepo: false, branch: null, baseBranch: null, files: [], totals: { added: 0, deleted: 0 }, ahead: 0, behind: 0 };
  }
  const repo = await isGitRepo(cwd);
  if (!repo) {
    return { isRepo: false, branch: null, baseBranch: null, files: [], totals: { added: 0, deleted: 0 }, ahead: 0, behind: 0 };
  }

  const branch = await getGitBranch(cwd);
  const baseBranch = await getBaseBranch(cwd);

  const { stdout: statusOut } = await runGit(cwd, ['status', '--porcelain=v1', '-uall']);
  const files = [];
  for (const line of statusOut.split('\n')) {
    if (!line || line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let filePath = line.slice(3).trim();
    if (filePath.includes(' -> ')) {
      filePath = filePath.split(' -> ').pop().trim();
    }
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }

    const staged = x !== ' ' && x !== '?';
    const unstaged = y !== ' ';
    let status = 'M';
    if (x === '?' && y === '?') status = 'U';
    else if (x === 'A' || y === 'A') status = 'A';
    else if (x === 'D' || y === 'D') status = 'D';
    else if (x === 'R' || y === 'R') status = 'R';

    files.push({
      path: filePath,
      status,
      x,
      y,
      staged,
      unstaged,
      untracked: x === '?' && y === '?',
      added: 0,
      deleted: 0,
    });
  }

  // Gather numstat for unstaged + staged
  const numstatMap = new Map();
  for (const args of [['diff', '--numstat'], ['diff', '--cached', '--numstat']]) {
    try {
      const { stdout } = await runGit(cwd, args);
      for (const line of stdout.split('\n')) {
        if (!line) continue;
        const [addStr, delStr, p] = line.split('\t');
        if (!p) continue;
        const prev = numstatMap.get(p) || { added: 0, deleted: 0 };
        prev.added += Number.isFinite(Number(addStr)) ? Number(addStr) : 0;
        prev.deleted += Number.isFinite(Number(delStr)) ? Number(delStr) : 0;
        numstatMap.set(p, prev);
      }
    } catch {
      // ignore
    }
  }

  let totalAdded = 0;
  let totalDeleted = 0;
  for (const f of files) {
    if (f.untracked) {
      try {
        const full = path.join(cwd, f.path);
        const st = fs.statSync(full);
        if (st.size < 256 * 1024) {
          const lines = fs.readFileSync(full, 'utf8').split('\n').length;
          f.added = lines;
        }
      } catch {
        // ignore binary
      }
    } else if (numstatMap.has(f.path)) {
      const ns = numstatMap.get(f.path);
      f.added = ns.added;
      f.deleted = ns.deleted;
    }
    totalAdded += f.added;
    totalDeleted += f.deleted;
  }

  let ahead = 0;
  let behind = 0;
  let hasRemote = false;
  try {
    const { stdout: remotes } = await runGit(cwd, ['remote']);
    hasRemote = Boolean(remotes.trim());
    const { stdout: ab } = await runGit(cwd, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    const [aStr, bStr] = ab.trim().split(/\s+/);
    ahead = Number(aStr) || 0;
    behind = Number(bStr) || 0;
  } catch {
    // no upstream configured
  }

  return {
    isRepo: true,
    branch,
    baseBranch,
    hasRemote,
    ahead,
    behind,
    files,
    totals: { added: totalAdded, deleted: totalDeleted },
  };
}

export async function getGitDiff(cwd, opts = {}) {
  const mode = opts.mode || 'uncommitted'; // uncommitted | branch
  const ignoreWhitespace = Boolean(opts.ignoreWhitespace);
  const wsArgs = ignoreWhitespace ? ['-w'] : [];
  const status = await getGitStatus(cwd);
  if (!status.isRepo) {
    return { isRepo: false, mode, branch: null, diffs: [], totals: { added: 0, deleted: 0 } };
  }

  let rawDiff = '';
  if (mode === 'branch' && status.baseBranch) {
    const { stdout } = await runGit(cwd, ['diff', ...wsArgs, `${status.baseBranch}...HEAD`]).catch(() => ({ stdout: '' }));
    rawDiff = stdout;
    const { stdout: unstaged } = await runGit(cwd, ['diff', ...wsArgs, 'HEAD']).catch(() => ({ stdout: '' }));
    if (unstaged.trim()) rawDiff = `${rawDiff}\n${unstaged}`;
  } else {
    const { stdout: staged } = await runGit(cwd, ['diff', '--cached', ...wsArgs]).catch(() => ({ stdout: '' }));
    const { stdout: unstaged } = await runGit(cwd, ['diff', ...wsArgs]).catch(() => ({ stdout: '' }));
    rawDiff = [staged, unstaged].filter((s) => s.trim()).join('\n');
  }

  const parsed = parseUnifiedDiff(rawDiff);
  // Also include synthetic diffs for untracked files in uncommitted mode
  if (mode === 'uncommitted') {
    for (const f of status.files) {
      if (f.untracked && !parsed.some((d) => d.path === f.path)) {
        try {
          const full = path.join(cwd, f.path);
          const st = fs.statSync(full);
          if (st.size <= 128 * 1024) {
            const lines = fs.readFileSync(full, 'utf8').split('\n');
            parsed.push({
              path: f.path,
              status: 'U',
              added: lines.length,
              deleted: 0,
              staged: false,
              unstaged: true,
              hunks: [
                {
                  header: `@@ -0,0 +1,${lines.length} @@`,
                  oldStart: 0,
                  newStart: 1,
                  lines: lines.map((content, idx) => ({
                    type: 'add',
                    oldLine: null,
                    newLine: idx + 1,
                    content,
                  })),
                },
              ],
            });
          }
        } catch {
          // ignore
        }
      }
    }
  }

  // Merge staged/unstaged metadata
  const statusMap = new Map(status.files.map((f) => [f.path, f]));
  for (const d of parsed) {
    const sf = statusMap.get(d.path);
    if (sf) {
      d.status = sf.status;
      d.staged = sf.staged;
      d.unstaged = sf.unstaged;
      d.untracked = sf.untracked;
    }
  }

  if (opts.file) {
    return { ...status, mode, diffs: parsed.filter((d) => d.path === opts.file) };
  }
  return { ...status, mode, diffs: parsed };
}

export function parseUnifiedDiff(raw) {
  if (!raw || !raw.trim()) return [];
  const sections = raw.split(/^diff --git /m).filter((s) => s.trim());
  const out = [];
  const seen = new Map();

  for (const sec of sections) {
    const lines = sec.split('\n');
    const first = lines[0] || '';
    const m = first.match(/a\/(.+?)\s+b\/(.+)$/);
    const filePath = m ? m[2] : first.trim();
    if (!filePath) continue;

    let added = 0;
    let deleted = 0;
    const hunks = [];
    let current = null;
    let oldLine = 0;
    let newLine = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('@@')) {
        const hm = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        oldLine = hm ? Number(hm[1]) : 1;
        newLine = hm ? Number(hm[2]) : 1;
        current = { header: line, oldStart: oldLine, newStart: newLine, lines: [] };
        hunks.push(current);
      } else if (!current) {
        continue;
      } else if (line.startsWith('+') && !line.startsWith('+++')) {
        added++;
        current.lines.push({ type: 'add', oldLine: null, newLine: newLine++, content: line.slice(1) });
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        deleted++;
        current.lines.push({ type: 'del', oldLine: oldLine++, newLine: null, content: line.slice(1) });
      } else if (line.startsWith('\\')) {
        continue;
      } else {
        current.lines.push({ type: 'ctx', oldLine: oldLine++, newLine: newLine++, content: line.startsWith(' ') ? line.slice(1) : line });
      }
    }

    if (seen.has(filePath)) {
      const existing = seen.get(filePath);
      existing.hunks.push(...hunks);
      existing.added += added;
      existing.deleted += deleted;
    } else {
      const entry = { path: filePath, status: 'M', added, deleted, hunks };
      seen.set(filePath, entry);
      out.push(entry);
    }
  }
  return out;
}

export async function stageFile(cwd, filePath) {
  await runGit(cwd, ['add', '--', filePath]);
  return getGitStatus(cwd);
}

export async function unstageFile(cwd, filePath) {
  await runGit(cwd, ['reset', 'HEAD', '--', filePath]).catch(() => runGit(cwd, ['rm', '--cached', '--', filePath]));
  return getGitStatus(cwd);
}

export async function discardFile(cwd, filePath) {
  const status = await getGitStatus(cwd);
  const f = status.files.find((x) => x.path === filePath);
  if (f && f.untracked) {
    const resolved = path.resolve(cwd, filePath);
    if (resolved.startsWith(path.resolve(cwd) + path.sep)) {
      fs.rmSync(resolved, { force: true, recursive: true });
    }
  } else {
    await runGit(cwd, ['checkout', '--', filePath]);
  }
  return getGitStatus(cwd);
}

export async function commitChanges(cwd, { message, includeUnstaged = false, amend = false }) {
  if (includeUnstaged || (amend && !message)) {
    await runGit(cwd, ['add', '-A']);
  }
  const finalMsg = (message || '').trim() || 'chore: update workspace changes via Cursor Hub';
  const args = amend ? ['commit', '--amend', '--no-edit'] : ['commit', '-m', finalMsg];
  if (amend && message?.trim()) {
    args.splice(2, 1, '-m', finalMsg);
  }
  const { stdout } = await runGit(cwd, args);
  return { ok: true, output: stdout.trim(), status: await getGitStatus(cwd) };
}

export async function pushChanges(cwd) {
  const branch = await getGitBranch(cwd);
  const { stdout, stderr } = await runGit(cwd, ['push', '-u', 'origin', branch || 'HEAD'], { timeout: 30_000 });
  return { ok: true, output: (stdout || stderr || 'Pushed successfully').trim(), status: await getGitStatus(cwd) };
}

export async function suggestCommitMessage(cwd) {
  const status = await getGitStatus(cwd);
  if (!status.files.length) return 'chore: sync workspace';
  const top = status.files.slice(0, 3).map((f) => path.basename(f.path)).join(', ');
  const more = status.files.length > 3 ? ` (+${status.files.length - 3} more)` : '';
  return `feat: update ${top}${more}`;
}
