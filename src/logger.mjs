import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, getPaths, redactSensitive } from './config.mjs';

const MAX_LOG_BYTES = 5 * 1024 * 1024; // 5 MB rotation

class Logger {
  constructor() {
    this.listeners = new Set();
    this.buffer = [];
    this.maxBuffer = 300;
  }

  _write(level, component, message, meta = null) {
    const ts = new Date().toISOString();
    const safeMsg = redactSensitive(message);
    const metaStr = meta ? ` ${redactSensitive(meta)}` : '';
    const line = `[${ts}] [${level}] [${component}] ${safeMsg}${metaStr}`;
    this.buffer.push(line);
    if (this.buffer.length > this.maxBuffer) {
      this.buffer.shift();
    }

    try {
      const { log } = getPaths();
      ensureDir(path.dirname(log), 0o700);
      if (fs.existsSync(log)) {
        const st = fs.statSync(log);
        if (st.size > MAX_LOG_BYTES) {
          fs.renameSync(log, `${log}.1`);
        }
      }
      fs.appendFileSync(log, line + '\n', { mode: 0o600 });
    } catch {
      // ignore disk log errors in read-only environments
    }

    for (const fn of this.listeners) {
      try {
        fn(line);
      } catch {
        // ignore listener failure
      }
    }
    return line;
  }

  info(component, msg, meta) {
    return this._write('INFO', component, msg, meta);
  }

  warn(component, msg, meta) {
    return this._write('WARN', component, msg, meta);
  }

  error(component, msg, meta) {
    return this._write('ERROR', component, msg, meta);
  }

  debug(component, msg, meta) {
    return this._write('DEBUG', component, msg, meta);
  }

  onLine(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  tail(lines = 120) {
    const clamped = Math.max(10, Math.min(1000, Number(lines) || 120));
    try {
      const { log } = getPaths();
      if (fs.existsSync(log)) {
        const raw = fs.readFileSync(log, 'utf8');
        const all = raw.trim().split('\n').filter(Boolean);
        return all.slice(-clamped).map((l) => redactSensitive(l));
      }
    } catch {
      // fallback to memory buffer
    }
    return this.buffer.slice(-clamped);
  }

  clear() {
    this.buffer = [];
    try {
      const { log } = getPaths();
      if (fs.existsSync(log)) {
        fs.writeFileSync(log, '', { mode: 0o600 });
      }
    } catch {
      // ignore
    }
  }
}

export const logger = new Logger();
