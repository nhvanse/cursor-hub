import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeReadJson } from './config.mjs';

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.cache', '__pycache__', '.venv', 'target']);

export function resolveSafeWorkspacePath(rootDir, relPath) {
  const root = path.resolve(rootDir);
  const cleaned = String(relPath || '').replace(/^\/+/, '');
  const target = path.resolve(root, cleaned);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('Path traversal rejected: path escapes workspace root');
  }
  return target;
}

export function listWorkspaceTree(rootDir, maxDepth = 4, maxEntries = 500) {
  const root = path.resolve(rootDir);
  if (!fs.existsSync(root)) return [];
  let count = 0;

  function walk(dir, relBase, depth) {
    if (depth > maxDepth || count >= maxEntries) return [];
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const out = [];
    for (const ent of entries) {
      if (count >= maxEntries) break;
      if (IGNORED_DIRS.has(ent.name)) continue;
      if (ent.name === '.DS_Store') continue;
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const full = path.join(dir, ent.name);
      count++;
      if (ent.isDirectory()) {
        out.push({
          name: ent.name,
          path: rel,
          type: 'dir',
          children: walk(full, rel, depth + 1),
        });
      } else {
        let size = 0;
        try { size = fs.statSync(full).size; } catch { /* ignore */ }
        out.push({
          name: ent.name,
          path: rel,
          type: 'file',
          size,
        });
      }
    }
    return out;
  }

  return walk(root, '', 0);
}

export function searchWorkspaceFiles(rootDir, query = '', limit = 50) {
  const tree = listWorkspaceTree(rootDir, 6, 2000);
  const files = [];
  function flatten(nodes) {
    for (const n of nodes) {
      if (n.type === 'file') files.push(n);
      if (n.children) flatten(n.children);
    }
  }
  flatten(tree);
  const q = String(query || '').trim().toLowerCase();
  if (!q) return files.slice(0, limit);
  return files
    .filter((f) => f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))
    .slice(0, limit);
}

export function readWorkspaceFile(rootDir, relPath, maxBytes = 512 * 1024) {
  const target = resolveSafeWorkspacePath(rootDir, relPath);
  const st = fs.statSync(target);
  if (st.isDirectory()) {
    throw new Error('Target is a directory, not a file');
  }
  if (st.size > maxBytes) {
    const fd = fs.openSync(target, 'r');
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, 0);
    fs.closeSync(fd);
    return { path: relPath, size: st.size, truncated: true, content: buf.toString('utf8') };
  }
  return { path: relPath, size: st.size, truncated: false, content: fs.readFileSync(target, 'utf8') };
}

export function scanCustomizations(workspaceDir) {
  const root = path.resolve(workspaceDir || process.cwd());
  const home = os.homedir();

  const rules = [];
  const rulePaths = [
    { file: path.join(root, '.cursorrules'), scope: 'workspace', name: '.cursorrules' },
    { file: path.join(root, 'AGENTS.md'), scope: 'workspace', name: 'AGENTS.md' },
    { file: path.join(root, 'CLAUDE.md'), scope: 'workspace', name: 'CLAUDE.md' },
  ];
  for (const rp of rulePaths) {
    if (fs.existsSync(rp.file)) {
      rules.push({ name: rp.name, path: rp.file, scope: rp.scope, kind: 'rule' });
    }
  }
  for (const dirInfo of [
    { dir: path.join(root, '.cursor', 'rules'), scope: 'workspace' },
    { dir: path.join(root, '.agents', 'rules'), scope: 'workspace' },
    { dir: path.join(home, '.cursor', 'rules'), scope: 'global' },
  ]) {
    if (fs.existsSync(dirInfo.dir)) {
      try {
        for (const f of fs.readdirSync(dirInfo.dir)) {
          const full = path.join(dirInfo.dir, f);
          if (fs.statSync(full).isFile()) {
            rules.push({ name: f, path: full, scope: dirInfo.scope, kind: 'rule' });
          }
        }
      } catch { /* ignore */ }
    }
  }

  const workflows = [];
  for (const wfDir of [
    { dir: path.join(root, '.grok', 'workflows'), scope: 'workspace' },
    { dir: path.join(home, '.grok', 'workflows'), scope: 'global' },
  ]) {
    if (fs.existsSync(wfDir.dir)) {
      try {
        for (const f of fs.readdirSync(wfDir.dir)) {
          if (f.endsWith('.js') || f.endsWith('.ts') || f.endsWith('.rhai')) {
            workflows.push({
              name: f.replace(/\.(js|ts|rhai)$/, ''),
              filename: f,
              path: path.join(wfDir.dir, f),
              scope: wfDir.scope,
              command: `/${f.replace(/\.(js|ts|rhai)$/, '')}`,
            });
          }
        }
      } catch { /* ignore */ }
    }
  }

  const skills = [];
  for (const skDir of [
    { dir: path.join(root, '.agents', 'skills'), scope: 'workspace' },
    { dir: path.join(root, '.cursor', 'skills'), scope: 'workspace' },
    { dir: path.join(home, '.agents', 'skills'), scope: 'global' },
    { dir: path.join(home, '.cursor', 'skills'), scope: 'global' },
  ]) {
    if (fs.existsSync(skDir.dir)) {
      try {
        for (const ent of fs.readdirSync(skDir.dir, { withFileTypes: true })) {
          if (ent.isDirectory()) {
            const skillMd = path.join(skDir.dir, ent.name, 'SKILL.md');
            skills.push({
              name: ent.name,
              path: fs.existsSync(skillMd) ? skillMd : path.join(skDir.dir, ent.name),
              scope: skDir.scope,
              hasSkillMd: fs.existsSync(skillMd),
            });
          }
        }
      } catch { /* ignore */ }
    }
  }

  const mcpServers = [];
  for (const mcpFile of [
    { file: path.join(root, '.cursor', 'mcp.json'), scope: 'workspace' },
    { file: path.join(root, 'mcp.json'), scope: 'workspace' },
    { file: path.join(home, '.cursor', 'mcp.json'), scope: 'global' },
    { file: path.join(home, '.gemini', 'config', 'mcp_config.json'), scope: 'global' },
  ]) {
    if (fs.existsSync(mcpFile.file)) {
      const json = safeReadJson(mcpFile.file, {});
      const servers = json?.mcpServers || {};
      for (const [name, cfg] of Object.entries(servers)) {
        mcpServers.push({
          name,
          scope: mcpFile.scope,
          configPath: mcpFile.file,
          command: cfg?.command || cfg?.url || '(configured)',
          transport: cfg?.url ? 'http/sse' : 'stdio',
        });
      }
    }
  }

  return { rules, workflows, skills, mcpServers };
}

export function discoverWorkspaces(configuredDirs = [], ignoredDirs = []) {
  const discovered = [];
  const seen = new Set([...configuredDirs, ...ignoredDirs].map((d) => path.resolve(d)));
  const home = os.homedir();

  // Check Cursor globalStorage/storage.json (mirrors pengzuhao/agy-hub workspace auto-discovery)
  const storageCandidates = [
    path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'storage.json'),
    path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'storage.json'),
  ];
  for (const sPath of storageCandidates) {
    const json = safeReadJson(sPath, null);
    if (!json) continue;
    const assoc = json?.profileAssociations?.workspaces || {};
    for (const uri of Object.keys(assoc)) {
      if (uri.startsWith('file://')) {
        try {
          const p = decodeURIComponent(new URL(uri).pathname);
          if (!seen.has(p) && fs.existsSync(p)) {
            seen.add(p);
            discovered.push({ path: p, name: path.basename(p), source: 'cursor-ide-storage' });
          }
        } catch { /* ignore */ }
      }
    }
  }

  // Also check immediate subdirs of workspace parent if they are git repos
  const cwd = process.cwd();
  for (const base of [cwd, path.dirname(cwd)]) {
    if (!fs.existsSync(base)) continue;
    try {
      for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
        const full = path.join(base, ent.name);
        if (seen.has(full)) continue;
        if (fs.existsSync(path.join(full, '.git')) || fs.existsSync(path.join(full, 'package.json'))) {
          seen.add(full);
          discovered.push({ path: full, name: ent.name, source: 'local-repo-scan' });
        }
      }
    } catch { /* ignore */ }
  }

  return discovered.slice(0, 16);
}
