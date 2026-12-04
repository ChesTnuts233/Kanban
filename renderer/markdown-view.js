(function (root, factory) {
  const md = factory();
  if (typeof module === 'object' && module.exports) module.exports = md;
  else root.MarkdownView = md;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  'use strict';

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('#')) return escapeHtml(trimmed);
    try {
      const u = new URL(trimmed);
      if (['http:', 'https:', 'mailto:'].includes(u.protocol)) return escapeHtml(u.toString());
    } catch {
      return '';
    }
    return '';
  }

  function renderInline(line) {
    const codeTokens = [];
    let escaped = escapeHtml(line).replace(/`([^`]+)`/g, (_m, code) => {
      const idx = codeTokens.push('<code>' + code + '</code>') - 1;
      return '\u0000CODE' + idx + '\u0000';
    });
    escaped = escaped
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, href) => {
        const clean = safeUrl(href.replace(/&amp;/g, '&'));
        return clean ? '<a href="' + clean + '" target="_blank" rel="noopener noreferrer">' + label + '</a>' : label;
      })
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_]+)__/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>');
    return escaped.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeTokens[Number(i)] || '');
  }

  function splitTableRow(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
  }

  function renderMarkdown(source) {
    const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      const fenceMatch = line.match(/^```([\w-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] ? ' data-lang="' + escapeHtml(fenceMatch[1]) + '"' : '';
        const buf = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          buf.push(escapeHtml(lines[i]));
          i++;
        }
        if (i < lines.length) i++;
        out.push('<pre' + lang + '><code>' + buf.join('\n') + '</code></pre>');
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
      if (heading) {
        const level = heading[1].length;
        out.push('<h' + level + '>' + renderInline(heading[2]) + '</h' + level + '>');
        i++;
        continue;
      }

      if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
        out.push('<hr>');
        i++;
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/.test(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        out.push(
          '<table><thead><tr>' +
          headers.map(h => '<th>' + renderInline(h) + '</th>').join('') +
          '</tr></thead><tbody>' +
          rows.map(r => '<tr>' + headers.map((_h, idx) => '<td>' + renderInline(r[idx] || '') + '</td>').join('') + '</tr>').join('') +
          '</tbody></table>'
        );
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(renderInline(lines[i].replace(/^\s*>\s?/, '')));
          i++;
        }
        out.push('<blockquote>' + quoteLines.join('<br>') + '</blockquote>');
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(lines[i].replace(/^\s*[-*+]\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ul>' + items.join('') + '</ul>');
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push('<li>' + renderInline(lines[i].replace(/^\s*\d+\.\s+/, '')) + '</li>');
          i++;
        }
        out.push('<ol>' + items.join('') + '</ol>');
        continue;
      }

      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^```/.test(lines[i]) &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^(?:---|\*\*\*|___)\s*$/.test(lines[i].trim()) &&
        !/^\s*>\s?/.test(lines[i]) &&
        !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])
      ) {
        para.push(renderInline(lines[i]));
        i++;
      }
      out.push('<p>' + para.join('<br>') + '</p>');
    }
    return out.join('\n');
  }

  return { renderMarkdown, escapeHtml };
});
