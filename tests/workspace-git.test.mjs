import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  listWorkspaceTree,
  readWorkspaceFile,
  resolveSafeWorkspacePath,
  scanCustomizations,
  searchWorkspaceFiles,
} from '../src/workspace.mjs';
import {
  commitChanges,
  getGitDiff,
  getGitStatus,
  stageFile,
  suggestCommitMessage,
  unstageFile,
} from '../src/git.mjs';
import { scanHubProcesses } from '../src/process-scanner.mjs';

test('workspace path jail blocks traversal and scans customizations', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-hub-ws-'));
  try {
    assert.throws(() => resolveSafeWorkspacePath(tmp, '../../etc/passwd'));
    fs.writeFileSync(path.join(tmp, '.cursorrules'), 'Be concise.');
    fs.mkdirSync(path.join(tmp, '.grok', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.grok', 'workflows', 'survey.js'), 'export default () => {}');
    fs.mkdirSync(path.join(tmp, '.agents', 'skills', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.agents', 'skills', 'demo', 'SKILL.md'), '# Demo');
    fs.writeFileSync(path.join(tmp, 'mcp.json'), JSON.stringify({ mcpServers: { local: { command: 'node' } } }));

    const tree = listWorkspaceTree(tmp);
    assert.ok(tree.some((n) => n.name === '.cursorrules'));
    const hits = searchWorkspaceFiles(tmp, 'survey');
    assert.equal(hits.length, 1);
    const content = readWorkspaceFile(tmp, '.cursorrules');
    assert.equal(content.content, 'Be concise.');

    const cust = scanCustomizations(tmp);
    assert.ok(cust.rules.some((r) => r.name === '.cursorrules'));
    assert.ok(cust.workflows.some((w) => w.command === '/survey'));
    assert.ok(cust.skills.some((s) => s.name === 'demo'));
    assert.ok(cust.mcpServers.some((m) => m.name === 'local'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('git status, diff, stage, unstage, suggest, and commit in temp repo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-hub-git-'));
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmp });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmp });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmp });
    fs.writeFileSync(path.join(tmp, 'README.md'), '# Hello\n');
    execFileSync('git', ['add', 'README.md'], { cwd: tmp });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmp });

    fs.writeFileSync(path.join(tmp, 'README.md'), '# Hello\nWorld line\n');
    fs.writeFileSync(path.join(tmp, 'newfile.txt'), 'alpha\nbeta\n');

    const st1 = await getGitStatus(tmp);
    assert.equal(st1.isRepo, true);
    assert.equal(st1.branch, 'main');
    assert.equal(st1.files.length, 2);

    const diff = await getGitDiff(tmp, { mode: 'uncommitted' });
    assert.ok(diff.diffs.some((d) => d.path === 'README.md' && d.added === 1));
    assert.ok(diff.diffs.some((d) => d.path === 'newfile.txt' && d.status === 'U'));

    await stageFile(tmp, 'README.md');
    let st2 = await getGitStatus(tmp);
    assert.equal(st2.files.find((f) => f.path === 'README.md').staged, true);

    await unstageFile(tmp, 'README.md');
    st2 = await getGitStatus(tmp);
    assert.equal(st2.files.find((f) => f.path === 'README.md').staged, false);

    const msg = await suggestCommitMessage(tmp);
    assert.ok(msg.includes('README.md'));

    await commitChanges(tmp, { message: 'test commit', includeUnstaged: true });
    const st3 = await getGitStatus(tmp);
    assert.equal(st3.files.length, 0);

    const procs = await scanHubProcesses(process.pid);
    assert.ok(Array.isArray(procs));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
