import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSensitive } from './config.mjs';

const execFileAsync = promisify(execFile);

/**
 * Scan running OS processes for cursor-agent, grok CLI, or cursor-hub instances.
 * Flags stray processes (non-managed PIDs) and stale binaries (inode mismatch).
 */
export async function scanHubProcesses(managedPid = process.pid) {
  let stdout = '';
  try {
    const res = await execFileAsync('ps', ['-eo', 'pid,ppid,etime,command'], {
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch {
    return [];
  }

  const lines = stdout.split('\n').slice(1);
  const procs = [];

  for (const line of lines) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const elapsed = m[3];
    const cmd = m[4];

    // Skip shell wrappers, launcher wrappers, and our own inspector invocation
    if (/(?:^|\s)(?:sh|bash|zsh)\s+-l?c\s/.test(cmd) || cmd.includes('cmdlauncher') || cmd.includes('ps -eo')) continue;

    const isHubBin = /(?:^|\s)(?:node\s+\S*(?:cursor-hub|grok-hub)\.mjs|(?:\/[\w.-]+)*\/(?:cursor-hub|grok-hub)(?:\.mjs)?)(?:\s|$)/.test(cmd);
    const isOneShotSubcmd = /\b(?:status|auth|usage|models|rpc|logs|cleanup-stray|doctor|version|help|--help|-h|--version|-v)\b/.test(cmd);
    const isHub = isHubBin && !isOneShotSubcmd;
    const isCursorCli = /(^|\s|\/)(cursor-agent|grok)(\s|$)/.test(cmd) && !cmd.includes('grep') && !isHubBin;
    const isBridge = /cursor-sdk-bridge/.test(cmd);
    if (!isHub && !isCursorCli && !isBridge) continue;

    let kind = 'cursor-cli';
    if (isHub) kind = pid === managedPid ? 'managed-hub' : 'stray-hub';
    else if (isBridge) kind = 'sdk-bridge';

    procs.push({
      pid,
      ppid,
      elapsed,
      kind,
      isManaged: pid === managedPid,
      isStray: kind === 'stray-hub',
      staleBinary: false,
      command: redactSensitive(cmd.slice(0, 180)),
    });
  }

  // Check executable inode staleness on macOS/Linux for managed/stray processes if lsof exists
  for (const p of procs) {
    if (p.kind !== 'managed-hub' && p.kind !== 'stray-hub') continue;
    try {
      if (process.platform === 'linux') {
        const exeLink = fs.readlinkSync(`/proc/${p.pid}/exe`);
        if (exeLink.includes('(deleted)')) p.staleBinary = true;
      }
    } catch {
      // ignore permission errors
    }
  }
  return procs;
}

export async function terminateStrayProcesses(managedPid = process.pid) {
  const procs = await scanHubProcesses(managedPid);
  const strays = procs.filter((p) => p.isStray && p.pid !== managedPid && p.pid > 1);
  const killed = [];
  const failed = [];

  for (const s of strays) {
    try {
      process.kill(s.pid, 'SIGTERM');
      killed.push(s.pid);
    } catch (err) {
      failed.push({ pid: s.pid, error: err.message });
    }
  }
  return { scanned: procs.length, killed, failed };
}
