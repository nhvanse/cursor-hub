// Safe Markdown + GitHub Alert + Table + SVG Mermaid Flowchart renderer (no external deps)

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMermaidFlowchartSvg(source) {
  const lines = source.split('\n').map((l) => l.trim()).filter(Boolean);
  const edges = [];
  const nodeMap = new Map();
  const ensureNode = (id, label) => {
    if (!nodeMap.has(id)) nodeMap.set(id, { id, label: label || id });
    else if (label && nodeMap.get(id).label === id) nodeMap.get(id).label = label;
  };
  const parseNode = (raw) => {
    const m = raw.trim().match(/^([A-Za-z0-9_]+)(?:\["?([^"\]]+)"?\])?$/);
    if (!m) return { id: raw.trim().slice(0, 12), label: raw.trim() };
    return { id: m[1], label: m[2] || m[1] };
  };

  for (const l of lines) {
    if (/^(flowchart|graph)\s/i.test(l)) continue;
    const em = l.match(/^(.+?)\s*-->\s*(.+)$/);
    if (em) {
      const a = parseNode(em[1]);
      const b = parseNode(em[2]);
      ensureNode(a.id, a.label);
      ensureNode(b.id, b.label);
      edges.push({ from: a.id, to: b.id });
    }
  }

  const nodes = [...nodeMap.values()];
  if (nodes.length === 0) {
    return `<pre class="code-block-sm">${escapeHtml(source)}</pre>`;
  }

  const boxW = 134;
  const boxH = 42;
  const gap = 28;
  const padX = 10;
  const totalW = nodes.length * boxW + Math.max(0, nodes.length - 1) * gap + padX * 2;
  const totalH = boxH + 28;

  const pos = new Map();
  nodes.forEach((n, i) => {
    pos.set(n.id, { x: padX + i * (boxW + gap), y: 14 });
  });

  const edgeSvg = edges
    .map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const x1 = a.x + boxW;
      const y1 = a.y + boxH / 2;
      const x2 = b.x - 4;
      const y2 = b.y + boxH / 2;
      if (x2 <= x1) {
        return `<path d="M ${a.x + boxW / 2} ${a.y + boxH} Q ${(a.x + b.x) / 2 + boxW / 2} ${a.y + boxH + 16} ${b.x + boxW / 2} ${b.y + boxH}" fill="none" stroke="var(--accent)" stroke-width="1.5" opacity="0.7"/>`;
      }
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--accent)" stroke-width="1.6" marker-end="url(#arrow)" />`;
    })
    .join('');

  const nodeSvg = nodes
    .map((n) => {
      const p = pos.get(n.id);
      const lbl = escapeHtml(n.label.length > 22 ? n.label.slice(0, 20) + '…' : n.label);
      return `<g>
        <rect x="${p.x}" y="${p.y}" width="${boxW}" height="${boxH}" rx="7" fill="var(--bg-elevated)" stroke="var(--border-strong)" stroke-width="1.2"/>
        <text x="${p.x + boxW / 2}" y="${p.y + boxH / 2 + 4}" text-anchor="middle" fill="var(--text-primary)" font-family="var(--font-sans)" font-size="10.5" font-weight="500">${lbl}</text>
      </g>`;
    })
    .join('');

  return `<div class="mermaid-box"><svg viewBox="0 0 ${totalW} ${totalH}" style="width:100%;max-width:${totalW}px;height:auto;display:block;margin:0 auto;" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="var(--accent)"/></marker></defs>
    ${edgeSvg}${nodeSvg}
  </svg></div>`;
}

function renderInline(raw) {
  let s = escapeHtml(raw);
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return s;
}

export function renderMarkdown(md) {
  if (!md) return '';
  const codeBlocks = [];
  let text = String(md).replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    if (lang.toLowerCase() === 'mermaid') {
      codeBlocks.push(renderMermaidFlowchartSvg(code.trim()));
    } else {
      codeBlocks.push(`<pre><code class="lang-${escapeHtml(lang)}">${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    }
    return `\u0000CODE${idx}\u0000`;
  });

  const lines = text.split('\n');
  const out = [];
  let inList = null;
  let inTable = false;

  const closeList = () => { if (inList) { out.push(`</${inList}>`); inList = null; } };
  const closeTable = () => { if (inTable) { out.push('</tbody></table>'); inTable = false; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\u0000CODE(\d+)\u0000$/.test(line.trim())) {
      closeList(); closeTable();
      const idx = Number(line.trim().match(/\d+/)[0]);
      out.push(codeBlocks[idx]);
      continue;
    }
    if (!line.trim()) {
      closeList(); closeTable();
      continue;
    }
    // Alerts / Blockquotes
    if (line.startsWith('>')) {
      closeList(); closeTable();
      const inner = line.replace(/^>\s?/, '');
      const alertMatch = inner.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
      if (alertMatch) {
        const kind = alertMatch[1].toUpperCase();
        const cls = kind === 'WARNING' || kind === 'CAUTION' ? 'warn' : kind === 'TIP' ? 'ok' : '';
        const nextLine = (lines[i + 1] || '').startsWith('>') ? lines[++i].replace(/^>\s?/, '') : '';
        out.push(`<div class="md-alert ${cls}"><strong>${kind}</strong> ${renderInline(nextLine || inner.replace(alertMatch[0], '').trim())}</div>`);
      } else {
        out.push(`<blockquote>${renderInline(inner)}</blockquote>`);
      }
      continue;
    }
    // Headings
    const hm = line.match(/^(#{1,3})\s+(.+)$/);
    if (hm) {
      closeList(); closeTable();
      const lvl = hm[1].length;
      out.push(`<h${lvl}>${renderInline(hm[2])}</h${lvl}>`);
      continue;
    }
    // Tables
    if (line.includes('|') && line.trim().startsWith('|')) {
      closeList();
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
      if (/^[-:\s|]+$/.test(cells.join('|'))) continue;
      if (!inTable) {
        out.push('<table><thead><tr>' + cells.map((c) => `<th>${renderInline(c)}</th>`).join('') + '</tr></thead><tbody>');
        inTable = true;
      } else {
        out.push('<tr>' + cells.map((c) => `<td>${renderInline(c)}</td>`).join('') + '</tr>');
      }
      continue;
    }
    closeTable();

    // Lists
    const ul = line.match(/^[-*]\s+(.+)$/);
    if (ul) {
      if (inList !== 'ul') { closeList(); out.push('<ul>'); inList = 'ul'; }
      out.push(`<li>${renderInline(ul[1])}</li>`);
      continue;
    }
    const ol = line.match(/^\d+\.\s+(.+)$/);
    if (ol) {
      if (inList !== 'ol') { closeList(); out.push('<ol>'); inList = 'ol'; }
      out.push(`<li>${renderInline(ol[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p>${renderInline(line)}</p>`);
  }
  closeList();
  closeTable();

  return out.join('\n').replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)]);
}
