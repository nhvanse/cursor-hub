import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

class TerminalManager {
  constructor() {
    this.sessions = new Map();
  }

  create(cwd) {
    const id = `term-${crypto.randomBytes(4).toString('hex')}`;
    const startDir = cwd && fs.existsSync(cwd) ? path.resolve(cwd) : process.cwd();
    const session = {
      id,
      title: `Terminal ${this.sessions.size + 1}`,
      cwd: startDir,
      runningChild: null,
      history: [],
      createdAt: Date.now(),
    };
    this.sessions.set(id, session);
    return this.info(id);
  }

  list() {
    return [...this.sessions.values()].map((s) => this.info(s.id));
  }

  info(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    return {
      id: s.id,
      title: s.title,
      cwd: s.cwd,
      running: Boolean(s.runningChild),
      historyCount: s.history.length,
      createdAt: s.createdAt,
    };
  }

  kill(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    if (s.runningChild) {
      try { s.runningChild.kill('SIGTERM'); } catch { /* ignore */ }
      s.runningChild = null;
      return true;
    }
    return false;
  }

  close(id) {
    this.kill(id);
    return this.sessions.delete(id);
  }

  exec(id, command, onData, onExit) {
    let s = this.sessions.get(id);
    if (!s) {
      s = this.sessions.get(this.create(process.cwd()).id);
    }
    const trimmed = String(command || '').trim();
    if (!trimmed) {
      onExit({ code: 0, cwd: s.cwd });
      return;
    }

    // Handle pure `cd <dir>` cleanly so shell cwd persists across commands
    const cdMatch = trimmed.match(/^cd(?:\s+(.+))?$/);
    if (cdMatch) {
      const target = (cdMatch[1] || process.env.HOME || '/').trim().replace(/^["']|["']$/g, '');
      const resolved = path.resolve(s.cwd, target);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        s.cwd = resolved;
        onData({ stream: 'stdout', text: `cwd -> ${s.cwd}\n` });
        onExit({ code: 0, cwd: s.cwd });
      } else {
        onData({ stream: 'stderr', text: `cd: no such directory: ${target}\n` });
        onExit({ code: 1, cwd: s.cwd });
      }
      return;
    }

    if (s.runningChild) {
      try { s.runningChild.kill('SIGTERM'); } catch { /* ignore */ }
    }

    s.history.push(trimmed);
    const shell = process.env.SHELL || '/bin/bash';
    const child = spawn(shell, ['-lc', trimmed], {
      cwd: s.cwd,
      env: { ...process.env, TERM: 'xterm-256color', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    s.runningChild = child;

    child.stdout.on('data', (chunk) => onData({ stream: 'stdout', text: chunk.toString('utf8') }));
    child.stderr.on('data', (chunk) => onData({ stream: 'stderr', text: chunk.toString('utf8') }));
    child.on('close', (code) => {
      if (s.runningChild === child) s.runningChild = null;
      onExit({ code: code ?? 0, cwd: s.cwd });
    });
    child.on('error', (err) => {
      if (s.runningChild === child) s.runningChild = null;
      onData({ stream: 'stderr', text: `${err.message}\n` });
      onExit({ code: 1, cwd: s.cwd });
    });
  }
}

export const terminals = new TerminalManager();
