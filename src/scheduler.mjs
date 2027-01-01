import { EventEmitter } from 'node:events';
import { logger } from './logger.mjs';
import { redactSensitive } from './config.mjs';

/**
 * Zero-dependency 5-field cron matcher (`min hour dom mon dow`), interval parser (`5m`, `2h`, `1d`),
 * and one-off ISO timestamp scheduler for Cursor Hub Scheduled Prompts.
 */
function parseCronField(field, min, max) {
  const values = new Set();
  const parts = String(field || '*').trim().split(',');
  for (const part of parts) {
    const p = part.trim();
    if (!p) continue;
    const [rangePart, stepPart] = p.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) values.add(v);
      continue;
    }
    if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
      for (let v = a; v <= b; v += step) values.add(v);
      continue;
    }
    const single = Number(rangePart);
    if (!Number.isInteger(single) || single < min || single > max) return null;
    if (stepPart) {
      for (let v = single; v <= max; v += step) values.add(v);
    } else {
      values.add(single);
    }
  }
  return values.size > 0 ? values : null;
}

export function parseCronExpression(expr) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const dom = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const dow = parseCronField(fields[4], 0, 6);
  if (!minutes || !hours || !dom || !months || !dow) return null;
  return { minutes, hours, dom, months, dow };
}

export function computeNextCronRun(expr, fromMs = Date.now()) {
  const parsed = parseCronExpression(expr);
  if (!parsed) return null;
  const d = new Date(fromMs);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  // Search up to 366 days ahead
  const limitMs = fromMs + 366 * 86_400_000;
  while (d.getTime() <= limitMs) {
    if (
      parsed.months.has(d.getMonth() + 1) &&
      parsed.dom.has(d.getDate()) &&
      parsed.dow.has(d.getDay()) &&
      parsed.hours.has(d.getHours()) &&
      parsed.minutes.has(d.getMinutes())
    ) {
      return d.getTime();
    }
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

export function parseIntervalMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.max(60_000, Math.round(raw * 60_000));
  }
  const s = String(raw || '').trim().toLowerCase();
  const m = s.match(/^(\d+)\s*(s|sec|secs|m|min|mins|h|hr|hrs|d|day|days)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || 'm';
  let ms = n * 60_000;
  if (unit.startsWith('s')) ms = n * 1000;
  else if (unit.startsWith('h')) ms = n * 3_600_000;
  else if (unit.startsWith('d')) ms = n * 86_400_000;
  // Minimum 60s matching grok 2.0.31 /loop spec
  return Math.max(60_000, ms);
}

export function computeNextRunAt(schedule, fromMs = Date.now()) {
  if (!schedule || schedule.enabled === false) return null;
  const kind = schedule.kind || (schedule.runAt ? 'once' : schedule.interval ? 'interval' : 'cron');
  if (kind === 'once') {
    const ts = typeof schedule.runAt === 'number' ? schedule.runAt : Date.parse(schedule.runAt || '');
    return Number.isFinite(ts) && ts > fromMs - 60_000 ? ts : null;
  }
  if (kind === 'interval') {
    const ms = parseIntervalMs(schedule.interval || schedule.intervalMinutes || '60m');
    return ms ? fromMs + ms : null;
  }
  return computeNextCronRun(schedule.cron || '0 9 * * 1-5', fromMs);
}

export function normalizeScheduleInput(input = {}, defaultWorkspace = process.cwd()) {
  const name = String(input.name || 'Scheduled Prompt').trim().slice(0, 120);
  const prompt = String(input.prompt || '').trim();
  const kind = input.kind || (input.runAt ? 'once' : input.interval || input.intervalMinutes ? 'interval' : 'cron');

  if (kind === 'cron' && !parseCronExpression(input.cron || '0 9 * * 1-5')) {
    throw new Error(`Invalid cron expression: "${input.cron}" (expected 5 fields: min hour dom mon dow)`);
  }
  if (kind === 'interval' && !parseIntervalMs(input.interval || input.intervalMinutes || '60m')) {
    throw new Error(`Invalid interval: "${input.interval}" (e.g. 5m, 1h, 1d)`);
  }
  if (kind === 'once') {
    const ts = typeof input.runAt === 'number' ? input.runAt : Date.parse(input.runAt || '');
    if (!Number.isFinite(ts)) {
      throw new Error(`Invalid one-off runAt timestamp: "${input.runAt}"`);
    }
  }

  const base = {
    name,
    prompt,
    kind,
    cron: kind === 'cron' ? String(input.cron || '0 9 * * 1-5').trim() : null,
    interval: kind === 'interval' ? String(input.interval || `${input.intervalMinutes || 60}m`).trim() : null,
    runAt: kind === 'once' ? (typeof input.runAt === 'number' ? new Date(input.runAt).toISOString() : String(input.runAt)) : null,
    workspace: input.workspace || defaultWorkspace,
    model: input.model || 'auto',
    mode: input.mode || 'agent',
    effort: input.effort || 'high',
    enabled: input.enabled !== false,
    runCount: 0,
    lastRunAt: null,
    lastStatus: 'never',
    lastError: null,
    lastThreadId: null,
  };
  base.nextRunAt = computeNextRunAt(base);
  return base;
}

export class PromptScheduler extends EventEmitter {
  constructor({ store, executePrompt, tickMs = 15_000 }) {
    super();
    this.store = store;
    this.executePrompt = executePrompt; // async (schedule) => { threadId, messageId, preview }
    this.tickMs = tickMs;
    this.timer = null;
    this.runningIds = new Set();
  }

  start() {
    if (this.timer) return;
    // Ensure every enabled schedule has a computed nextRunAt on startup
    for (const s of this.store.listSchedules()) {
      if (s.enabled !== false && !s.nextRunAt) {
        this.store.updateSchedule(s.id, { nextRunAt: computeNextRunAt(s) });
      }
    }
    this.timer = setInterval(() => {
      this.tick().catch((err) => logger.warn('scheduler', 'Tick error', { error: err.message }));
    }, this.tickMs);
    this.timer.unref?.();
    logger.info('scheduler', 'Scheduled prompt runner started', { tickMs: this.tickMs });
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunning(id) {
    return this.runningIds.has(id);
  }

  async tick(nowMs = Date.now()) {
    const due = this.store.listSchedules().filter(
      (s) => s.enabled !== false && !this.runningIds.has(s.id) && s.nextRunAt && s.nextRunAt <= nowMs
    );
    for (const sch of due) {
      this.runNow(sch.id, { scheduled: true }).catch((err) => {
        logger.error('scheduler', 'Scheduled run failed', { id: sch.id, error: err.message });
      });
    }
  }

  async runNow(scheduleId, { scheduled = false } = {}) {
    const sch = this.store.listSchedules().find((s) => s.id === scheduleId);
    if (!sch) throw new Error(`Schedule not found: ${scheduleId}`);
    if (this.runningIds.has(scheduleId)) {
      throw new Error(`Schedule "${sch.name}" is already running`);
    }
    this.runningIds.add(scheduleId);
    const startedAt = Date.now();
    this.store.updateSchedule(scheduleId, { lastStatus: 'running', lastError: null });
    this.emit('update', { type: 'started', scheduleId, name: sch.name, scheduled, startedAt });

    try {
      const result = await this.executePrompt(sch);
      const isOnce = sch.kind === 'once';
      const nextEnabled = isOnce ? false : sch.enabled !== false;
      const nextRunAt = nextEnabled ? computeNextRunAt({ ...sch, enabled: true }, Date.now()) : null;
      const updated = this.store.updateSchedule(scheduleId, {
        lastRunAt: Date.now(),
        lastStatus: 'ok',
        lastError: null,
        lastThreadId: result?.threadId || sch.lastThreadId || null,
        runCount: Number(sch.runCount || 0) + 1,
        enabled: nextEnabled,
        nextRunAt,
      });
      this.emit('update', {
        type: 'completed',
        scheduleId,
        name: sch.name,
        threadId: result?.threadId || null,
        preview: String(result?.preview || '').slice(0, 160),
        schedule: updated,
      });
      return { ok: true, schedule: updated, ...result };
    } catch (err) {
      const msg = redactSensitive(err.message);
      const nextRunAt = sch.enabled !== false && sch.kind !== 'once' ? computeNextRunAt(sch, Date.now()) : null;
      const updated = this.store.updateSchedule(scheduleId, {
        lastRunAt: Date.now(),
        lastStatus: 'error',
        lastError: msg,
        runCount: Number(sch.runCount || 0) + 1,
        nextRunAt,
      });
      this.emit('update', { type: 'error', scheduleId, name: sch.name, error: msg, schedule: updated });
      throw err;
    } finally {
      this.runningIds.delete(scheduleId);
    }
  }
}
