import { escapeHtml } from './markdown.js';

export function renderDiffFileHtml(file, { viewMode = 'stacked', query = '' } = {}) {
  const q = query.trim().toLowerCase();
  const hunksHtml = (file.hunks || [])
    .map((hunk) => {
      const lines = q
        ? hunk.lines.filter((l) => l.content.toLowerCase().includes(q))
        : hunk.lines;
      if (q && lines.length === 0) return '';

      if (viewMode === 'split') {
        const rows = buildSplitRows(lines);
        const body = rows
          .map((r) => {
            const leftCls = r.left?.type === 'del' ? 'diff-del' : '';
            const rightCls = r.right?.type === 'add' ? 'diff-add' : '';
            const targetLine = r.right?.newLine || r.left?.oldLine || 1;
            return `<tr>
              <td class="diff-ln ${leftCls}">${r.left?.oldLine ?? ''}</td>
              <td class="${leftCls}">${escapeHtml(r.left?.content ?? '')}</td>
              <td class="diff-ln ${rightCls}">${r.right?.newLine ?? ''}</td>
              <td class="${rightCls}">
                <button class="diff-cmt-btn" data-file="${escapeHtml(file.path)}" data-line="${targetLine}" title="Add inline comment">+</button>
                ${escapeHtml(r.right?.content ?? '')}
              </td>
            </tr>`;
          })
          .join('');
        return `<div class="diff-hunk-header">${escapeHtml(hunk.header)}</div><table class="diff-table"><tbody>${body}</tbody></table>`;
      }

      const body = lines
        .map((l) => {
          const cls = l.type === 'add' ? 'diff-add' : l.type === 'del' ? 'diff-del' : '';
          const sign = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
          const lineNum = l.newLine || l.oldLine || 1;
          return `<tr class="${cls}">
            <td class="diff-ln">${l.oldLine ?? ''}</td>
            <td class="diff-ln">${l.newLine ?? ''}</td>
            <td style="width:18px;padding:1px 2px;"><button class="diff-cmt-btn" data-file="${escapeHtml(file.path)}" data-line="${lineNum}" title="Add inline comment">+</button></td>
            <td>${sign}${escapeHtml(l.content)}</td>
          </tr>`;
        })
        .join('');
      return `<div class="diff-hunk-header">${escapeHtml(hunk.header)}</div><table class="diff-table"><tbody>${body}</tbody></table>`;
    })
    .join('');

  if (q && !hunksHtml) return '';

  return `<div class="diff-file-card" data-diff-path="${escapeHtml(file.path)}">
    <div class="diff-file-header">
      <span><span class="git-status-badge ${escapeHtml(file.status)}">${escapeHtml(file.status)}</span> ${escapeHtml(file.path)}</span>
      <span class="delta-pair"><span class="add">+${file.added || 0}</span> <span class="del">-${file.deleted || 0}</span></span>
    </div>
    ${hunksHtml || '<div class="muted" style="padding:10px;font-size:11.5px;">No textual diff hunks</div>'}
  </div>`;
}

function buildSplitRows(lines) {
  const rows = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.type === 'ctx') {
      rows.push({ left: l, right: l });
      i++;
    } else {
      const dels = [];
      const adds = [];
      while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
      while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
      const max = Math.max(dels.length, adds.length);
      for (let k = 0; k < max; k++) {
        rows.push({ left: dels[k] || null, right: adds[k] || null });
      }
    }
  }
  return rows;
}
