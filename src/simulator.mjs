import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getGitStatus } from './git.mjs';
import { normalizeUsageResponse } from './grpc-client.mjs';

function sleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(t);
        resolve();
      }, { once: true });
    }
  });
}

export function getSimulatedUsage() {
  const now = Date.now();
  const cycleStart = now - 12 * 86_400_000;
  const cycleEnd = now + 18 * 86_400_000;
  const rawUsage = {
    billingCycleStart: String(cycleStart),
    billingCycleEnd: String(cycleEnd),
    planUsage: {
      autoPercentUsed: 24.6,
      apiPercentUsed: 41.2,
      totalPercentUsed: 32.9,
      includedSpend: 2000,
      bonusSpend: 1450,
      totalSpend: 3450,
      limit: 7000,
      remaining: 3550,
    },
    spendLimitUsage: {
      individualLimit: 10000,
      individualRemaining: 8740,
    },
    autoModelSelectedDisplayMessage: "You've used 24.6% of your included Cursor Models usage",
    displayMessage: 'Simulated preview payload (no live Cursor token configured on this host)',
  };
  const rawPlan = { planName: 'Pro+ (Simulated)', price: 60, tier: 'TIER_PRO_PLUS' };
  return {
    source: 'simulated',
    simulated: true,
    endpoint: 'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
    normalized: normalizeUsageResponse(rawUsage, rawPlan),
    rawUsage,
    rawPlan,
  };
}

/**
 * Interactive simulation run used only when no live CLI/token is configured
 * or when the user explicitly chooses the "sim" backend.
 * Reads real workspace directory entries and real git status to stay grounded.
 */
export async function runSimulatedTurn({ prompt, cwd, model, mode, effort, signal }, onEvent) {
  const p = String(prompt || '').trim();
  const lower = p.toLowerCase();
  const runId = crypto.randomUUID();
  const isPlan = mode === 'plan' || lower.startsWith('/plan');
  const isUsage = lower.startsWith('/usage');
  const isDiff = lower.startsWith('/diff') || lower.includes('review') || lower.includes('diff');
  const isWorkflow = lower.startsWith('/workflow') || lower.includes('workflow') || lower.includes('subagent');

  onEvent({
    type: 'session_init',
    sessionId: `sim-${runId.slice(0, 8)}`,
    model: model || 'auto',
    simulated: true,
  });

  await sleep(160, signal);
  if (signal?.aborted) return { aborted: true };

  onEvent({
    type: 'thinking',
    text: `Analyzing request in ${mode || 'agent'} mode with ${model || 'auto'}${effort ? ` (${effort} effort)` : ''}. Inspecting workspace directory ${path.basename(cwd || '.')}, checking git status, and selecting the matching tool plan.`,
  });

  await sleep(220, signal);
  if (signal?.aborted) return { aborted: true };

  // Real workspace inspection tool call
  let entries = [];
  try {
    entries = fs.readdirSync(cwd || process.cwd()).filter((f) => !f.startsWith('.git')).slice(0, 12);
  } catch {
    entries = [];
  }

  onEvent({
    type: 'tool_call',
    id: `tc-ls-${runId.slice(0, 6)}`,
    subtype: 'completed',
    toolName: 'list_dir',
    args: { path: cwd || '.' },
    output: entries.length ? entries.join('\n') : '(empty directory)',
    durationMs: 14,
  });

  await sleep(180, signal);
  if (signal?.aborted) return { aborted: true };

  const git = await getGitStatus(cwd).catch(() => ({ isRepo: false, files: [], branch: 'n/a', totals: { added: 0, deleted: 0 } }));
  onEvent({
    type: 'tool_call',
    id: `tc-git-${runId.slice(0, 6)}`,
    subtype: 'completed',
    toolName: 'git_status',
    args: { cwd: path.basename(cwd || '.') },
    output: git.isRepo
      ? `branch: ${git.branch} | changed files: ${git.files.length} (+${git.totals.added} -${git.totals.deleted})`
      : 'Not a git repository',
    durationMs: 28,
  });

  if (isWorkflow) {
    const subId = `sub-${crypto.randomBytes(3).toString('hex')}`;
    onEvent({
      type: 'subagent',
      subagent: {
        id: subId,
        name: 'Audit & Benchmark Worker',
        status: 'running',
        role: 'Explorer',
        summary: 'Scanning repository layout and verifying workflow hooks',
      },
    });
    await sleep(280, signal);
    onEvent({
      type: 'agent_message',
      from: 'Audit & Benchmark Worker',
      to: 'coordinator',
      text: `Found ${entries.length} top-level entries in ${path.basename(cwd || '.')}. Ready for phase 2 report synthesis.`,
    });
    onEvent({
      type: 'subagent',
      subagent: {
        id: subId,
        name: 'Audit & Benchmark Worker',
        status: 'completed',
        role: 'Explorer',
        summary: `Completed scan (${entries.length} items)`,
      },
    });
  }

  let artifact = null;
  if (isPlan) {
    artifact = {
      id: `art-${runId.slice(0, 8)}`,
      title: 'Implementation Plan',
      kind: 'plan',
      filename: 'implementation_plan.md',
      status: 'pending_review',
      content: [
        `# Implementation Plan`,
        '',
        `> [!NOTE]`,
        `> Generated in **Simulation Mode** (connect a macOS Keychain token or install \`grok\` / \`cursor-agent\` CLI for live execution).`,
        '',
        `## Goal`,
        p.replace(/^\/plan\s*/i, '') || 'Refine workspace architecture and ship tested changes.',
        '',
        `## Workspace Snapshot`,
        `- **Path**: \`${cwd || '.'}\``,
        `- **Git branch**: \`${git.branch || 'none'}\``,
        `- **Top-level files**: ${entries.slice(0, 6).map((e) => `\`${e}\``).join(', ') || 'none'}`,
        '',
        `## Architecture Flow`,
        '```mermaid',
        'flowchart LR',
        '  UI["Browser Hub (:4400)"] --> Auth["macOS Keychain Auth"]',
        '  Auth --> RPC["Connect-RPC (api2.cursor.sh)"]',
        '  UI --> CLI["grok / cursor-agent CLI"]',
        '  CLI --> Git["Review Diffs & Commit"]',
        '```',
        '',
        `## Steps`,
        `1. Confirm credential source in **Auth & gRPC** inspector (\`cursor-access-token\` or \`Cursor Safe Storage\`).`,
        `2. Execute targeted edits and stream tool events into the verification canvas.`,
        `3. Inspect line-by-line diffs in the **Review** pane and attach inline comments if needed.`,
        `4. Run automated tests and commit staged changes directly from the Review header.`,
      ].join('\n'),
    };
    onEvent({ type: 'artifact', artifact });
  }

  let responseText;
  if (isUsage) {
    const u = getSimulatedUsage().normalized;
    responseText = [
      `### Cursor Usage Snapshot *(Simulated)*`,
      '',
      `- **Plan**: ${u.planName} (\`$${u.planPriceDollars}/mo\`)`,
      `- **Cursor Models (Auto)**: **${u.pools[0].percentUsed}% used** (${u.pools[0].percentLeft}% left)`,
      `- **Other Models (API Pool)**: **${u.pools[1].percentUsed}% used** (${u.pools[1].percentLeft}% left)`,
      `- **On-Demand**: \$${u.onDemand.usedDollars.toFixed(2)} / \$${u.onDemand.limitDollars.toFixed(2)}`,
      `- **Resets in**: ${u.resetsInLabel}`,
      '',
      `Open the **gRPC & Auth** tab in the right side panel to test live \`DashboardService/GetCurrentPeriodUsage\` calls once your macOS Keychain token is available.`,
    ].join('\n');
  } else if (isPlan) {
    responseText = [
      `I drafted an **Implementation Plan** artifact for your request and grounded it in \`${path.basename(cwd || '.')}\` (${entries.length} top-level entries).`,
      '',
      `Click **Open** or **Proceed** on the plan card below to inspect the rendered Markdown, Mermaid architecture diagram, and approve before editing.`,
      '',
      `> Running in **Simulation Mode** — switch backend to **CLI**, **ACP**, **gRPC**, or **SDK Bridge** in Settings once \`grok\`/\`cursor-agent\` or your macOS Keychain token is configured.`,
    ].join('\n');
  } else if (isDiff) {
    responseText = git.isRepo
      ? `Checked **${git.branch}** — found **${git.files.length}** changed file(s) (\`+${git.totals.added}\` \`-${git.totals.deleted}\`). Click **Review** in the Overview panel or the turn summary card to open the side-by-side diff viewer, comment on specific lines, stage files, and commit.`
      : `Checked \`${cwd || '.'}\` — it is not currently initialized as a Git repository. Switch to a Git workspace via the sidebar or \`--add-dir\` to inspect live diffs and commit changes.`;
  } else {
    responseText = [
      `**Simulation Mode response** (no live \`grok\` / \`cursor-agent\` CLI or Cursor token detected on this machine).`,
      '',
      `I inspected **\`${path.basename(cwd || '.')}\`** using real local tools:`,
      `- Top-level entries: ${entries.slice(0, 8).map((e) => `\`${e}\``).join(', ') || 'none'}`,
      `- Git status: ${git.isRepo ? `branch \`${git.branch}\`, ${git.files.length} changed file(s)` : 'not a git repo'}`,
      `- Active model: \`${model || 'auto'}\` · Mode: \`${mode || 'agent'}\``,
      '',
      `Try **\`/plan build auth refresh\`**, **\`/usage\`**, **\`/diff\`**, or **\`/workflow survey\`** — or connect your macOS Keychain token in **Settings → Auth & Keychain** to talk directly to Cursor's Connect-RPC API (\`api2.cursor.sh\`) and \`grok\`/\`cursor-agent\` CLI.`,
    ].join('\n');
  }

  const words = responseText.split(' ');
  for (let i = 0; i < words.length; i += 4) {
    if (signal?.aborted) return { aborted: true };
    const chunk = (i === 0 ? '' : ' ') + words.slice(i, i + 4).join(' ');
    onEvent({ type: 'delta', text: chunk });
    await sleep(32, signal);
  }

  if (git.isRepo && git.files.length > 0) {
    onEvent({
      type: 'turn_changes',
      files: git.files.slice(0, 10),
      totals: git.totals,
    });
  }

  onEvent({
    type: 'result',
    durationMs: 920,
    usage: { inputTokens: 1240, outputTokens: 210, costUsd: 0 },
    simulated: true,
  });
  return { sessionId: `sim-${runId.slice(0, 8)}`, simulated: true };
}
