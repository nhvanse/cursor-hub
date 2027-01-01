import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson, ensureDir, getPaths, safeReadJson } from './config.mjs';

export class HubStore {
  constructor() {
    this.threads = new Map();
    this.schedules = [];
    this.loaded = false;
  }

  ensureLoaded() {
    if (this.loaded) return;
    const paths = getPaths();
    ensureDir(paths.threadsDir, 0o700);
    ensureDir(paths.artifactsDir, 0o700);

    try {
      const files = fs.readdirSync(paths.threadsDir).filter((f) => f.endsWith('.json'));
      for (const f of files) {
        const data = safeReadJson(path.join(paths.threadsDir, f), null);
        if (data && data.id) {
          this.threads.set(data.id, data);
        }
      }
    } catch {
      // ignore
    }

    this.schedules = safeReadJson(paths.schedulesFile, []) || [];
    this.loaded = true;
  }

  _persistThread(thread) {
    const paths = getPaths();
    ensureDir(paths.threadsDir, 0o700);
    atomicWriteJson(path.join(paths.threadsDir, `${thread.id}.json`), thread, 0o600);
  }

  listThreads({ includeArchived = false } = {}) {
    this.ensureLoaded();
    return [...this.threads.values()]
      .filter((t) => includeArchived || !t.archived)
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      })
      .map((t) => ({
        id: t.id,
        title: t.title,
        workspace: t.workspace,
        model: t.model,
        mode: t.mode,
        effort: t.effort,
        permission: t.permission,
        backend: t.backend,
        pinned: Boolean(t.pinned),
        archived: Boolean(t.archived),
        status: t.status || 'idle',
        needsAttention: Boolean(t.needsAttention),
        messageCount: (t.messages || []).length,
        artifactCount: (t.artifacts || []).length,
        subagentCount: (t.subagents || []).length,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        sessionId: t.sessionId || null,
      }));
  }

  createThread({ title, workspace, model, mode, effort, permission, backend }) {
    this.ensureLoaded();
    const now = Date.now();
    const id = `thr-${crypto.randomBytes(6).toString('hex')}`;
    const thread = {
      id,
      title: title || 'New conversation',
      workspace: workspace || process.cwd(),
      model: model || 'auto',
      mode: mode || 'agent',
      effort: effort || 'high',
      permission: permission || 'auto-review',
      backend: backend || 'auto',
      pinned: false,
      archived: false,
      status: 'idle',
      needsAttention: false,
      sessionId: null,
      messages: [],
      artifacts: [],
      subagents: [],
      tasks: [],
      goals: [],
      comments: [],
      createdAt: now,
      updatedAt: now,
    };
    this.threads.set(id, thread);
    this._persistThread(thread);
    return thread;
  }

  getThread(id) {
    this.ensureLoaded();
    return this.threads.get(id) || null;
  }

  updateThread(id, patch) {
    const t = this.getThread(id);
    if (!t) return null;
    const allowed = ['title', 'workspace', 'model', 'mode', 'effort', 'permission', 'backend', 'pinned', 'archived', 'status', 'needsAttention', 'sessionId'];
    for (const k of allowed) {
      if (patch[k] !== undefined) t[k] = patch[k];
    }
    t.updatedAt = Date.now();
    this._persistThread(t);
    return t;
  }

  forkThread(id) {
    const src = this.getThread(id);
    if (!src) return null;
    const now = Date.now();
    const copy = structuredClone(src);
    copy.id = `thr-${crypto.randomBytes(6).toString('hex')}`;
    copy.title = `${src.title} (fork)`;
    copy.createdAt = now;
    copy.updatedAt = now;
    copy.pinned = false;
    copy.status = 'idle';
    this.threads.set(copy.id, copy);
    this._persistThread(copy);
    return copy;
  }

  deleteThread(id) {
    this.ensureLoaded();
    const existed = this.threads.delete(id);
    if (existed) {
      try {
        const p = path.join(getPaths().threadsDir, `${id}.json`);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch { /* ignore */ }
    }
    return existed;
  }

  appendMessage(threadId, message) {
    const t = this.getThread(threadId);
    if (!t) return null;
    const msg = {
      id: message.id || `msg-${crypto.randomBytes(6).toString('hex')}`,
      createdAt: message.createdAt || Date.now(),
      ...message,
    };
    t.messages.push(msg);
    if (t.title === 'New conversation' && msg.role === 'user' && msg.content) {
      t.title = msg.content.replace(/\s+/g, ' ').trim().slice(0, 52);
    }
    t.updatedAt = Date.now();
    this._persistThread(t);
    return msg;
  }

  upsertArtifact(threadId, artifact) {
    const t = this.getThread(threadId);
    if (!t) return null;
    const idx = t.artifacts.findIndex((a) => a.id === artifact.id || (artifact.filename && a.filename === artifact.filename));
    const full = {
      updatedAt: Date.now(),
      comments: [],
      ...artifact,
    };
    if (idx >= 0) {
      t.artifacts[idx] = { ...t.artifacts[idx], ...full };
    } else {
      t.artifacts.push(full);
    }
    // Also mirror artifact markdown to disk so Refresh from disk works
    try {
      const safeName = (full.filename || `${full.id}.md`).replace(/[^A-Za-z0-9._-]/g, '_');
      const dir = path.join(getPaths().artifactsDir, threadId);
      ensureDir(dir, 0o700);
      const diskPath = path.join(dir, safeName);
      fs.writeFileSync(diskPath, full.content || '', { mode: 0o600 });
      full.diskPath = diskPath;
    } catch { /* ignore */ }
    t.updatedAt = Date.now();
    this._persistThread(t);
    return full;
  }

  upsertSubagent(threadId, subagent) {
    const t = this.getThread(threadId);
    if (!t) return null;
    const idx = t.subagents.findIndex((s) => s.id === subagent.id);
    if (idx >= 0) {
      t.subagents[idx] = { ...t.subagents[idx], ...subagent, updatedAt: Date.now() };
    } else {
      t.subagents.push({ ...subagent, createdAt: Date.now(), updatedAt: Date.now() });
    }
    t.updatedAt = Date.now();
    this._persistThread(t);
    return subagent;
  }

  addComment(threadId, comment) {
    const t = this.getThread(threadId);
    if (!t) return null;
    const full = {
      id: `cmt-${crypto.randomBytes(4).toString('hex')}`,
      createdAt: Date.now(),
      sent: false,
      ...comment,
    };
    t.comments.push(full);
    t.updatedAt = Date.now();
    this._persistThread(t);
    return full;
  }

  removeComment(threadId, commentId) {
    const t = this.getThread(threadId);
    if (!t) return false;
    const before = t.comments.length;
    t.comments = t.comments.filter((c) => c.id !== commentId);
    if (t.comments.length !== before) {
      t.updatedAt = Date.now();
      this._persistThread(t);
      return true;
    }
    return false;
  }

  markCommentsSent(threadId) {
    const t = this.getThread(threadId);
    if (!t) return;
    t.comments = t.comments.filter((c) => !c.pending);
    for (const c of t.comments) c.sent = true;
    this._persistThread(t);
  }

  listSchedules() {
    this.ensureLoaded();
    return this.schedules;
  }

  getSchedule(id) {
    this.ensureLoaded();
    return this.schedules.find((s) => s.id === id) || null;
  }

  addSchedule(item) {
    this.ensureLoaded();
    const rec = {
      id: `sch-${crypto.randomBytes(4).toString('hex')}`,
      enabled: true,
      createdAt: Date.now(),
      ...item,
    };
    this.schedules.push(rec);
    atomicWriteJson(getPaths().schedulesFile, this.schedules, 0o600);
    return rec;
  }

  updateSchedule(id, patch) {
    this.ensureLoaded();
    const idx = this.schedules.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    this.schedules[idx] = { ...this.schedules[idx], ...patch, updatedAt: Date.now() };
    atomicWriteJson(getPaths().schedulesFile, this.schedules, 0o600);
    return this.schedules[idx];
  }

  deleteSchedule(id) {
    this.ensureLoaded();
    this.schedules = this.schedules.filter((s) => s.id !== id);
    atomicWriteJson(getPaths().schedulesFile, this.schedules, 0o600);
    return true;
  }
}

export const store = new HubStore();
