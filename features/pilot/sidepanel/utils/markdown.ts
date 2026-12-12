function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function sanitizeUrl(value: string): string {
  const url = value.trim();
  return /^(https?:\/\/|mailto:|\/)/i.test(url) && !/[\u0000-\u0020\u007f]/.test(url) ? url : '#';
}

// Decode only the entities introduced by escapeHtml, never user-supplied entities.
function unescapeText(value: string): string {
  return value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** A compact, dependency-free Markdown renderer. Raw HTML is always displayed as text. */
export function parseMarkdown(text: string): string {
  if (!text) return '';
  let source = text.replace(/\r\n?/g, '\n');
  // An input-specific token prefix prevents literal user text from impersonating saved HTML.
  let prefix = '\u0000MD';
  while (source.includes(prefix)) prefix += '_';
  const saved: string[] = [];
  const blocks = new Map<string, string>();
  const save = (html: string): string => `${prefix}${saved.push(html) - 1}\u0000`;
  const restore = (value: string): string => value.replace(
    new RegExp(`${prefix}(\\d+)\u0000`, 'g'),
    (_match, index: string) => saved[Number(index)],
  );

  // Save raw code BEFORE escaping the prose. data-code therefore copies literal <div/>.
  source = source.replace(/^ {0,3}```([^\n]*)\n([\s\S]*?)^ {0,3}```[ \t]*$/gm,
    (_match, info: string, code: string) => {
      const language = info.trim().replace(/[^a-zA-Z0-9_+-]/g, '') || 'text';
      const rawCode = code.replace(/\n$/, '');
      const html = `<div class="code-block-container"><div class="code-block-header"><span class="code-language">${escapeHtml(language)}</span><button type="button" class="copy-button" data-code="${escapeAttribute(rawCode)}" title="复制代码" aria-label="复制代码">复制</button></div><pre class="code-block"><code class="language-${escapeAttribute(language)}">${escapeHtml(rawCode)}</code></pre></div>`;
      const token = save(html);
      blocks.set(token, html);
      return token;
    });
  source = source.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    save(`<code class="inline-code">${escapeHtml(code)}</code>`));
  source = escapeHtml(source);

  const inline = (value: string): string => {
    // Save generated links/images so emphasis cannot rewrite their attribute values.
    let html = value.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_match, alt: string, url: string) =>
      save(`<img class="markdown-image" src="${escapeAttribute(sanitizeUrl(unescapeText(url)))}" alt="${escapeAttribute(unescapeText(alt))}" loading="lazy">`));
    html = html.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_match, label: string, url: string) =>
      save(`<a class="markdown-link" href="${escapeAttribute(sanitizeUrl(unescapeText(url)))}" target="_blank" rel="noopener noreferrer">${inline(label)}</a>`));
    html = html.replace(/&lt;(https?:\/\/[^&\s]+)&gt;/g, (_match, url: string) =>
      save(`<a class="markdown-link auto-link" href="${escapeAttribute(sanitizeUrl(unescapeText(url)))}" target="_blank" rel="noopener noreferrer">${url}</a>`));
    html = html.replace(/~~([^\n]+?)~~/g, '<del>$1</del>')
      .replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<!\*)\*(?!\*)([^*\n]+)\*(?!\*)/g, '<em>$1</em>')
      .replace(/==([^\n]+?)==/g, '<mark>$1</mark>');
    return restore(html);
  };

  const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '')
    .split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
  const tableAt = (lines: string[], i: number): boolean => {
    if (!lines[i]?.includes('|') || !lines[i + 1]?.includes('|')) return false;
    const separator = cells(lines[i + 1]);
    return separator.length === cells(lines[i]).length && separator.every((cell) => /^:?-{3,}:?$/.test(cell));
  };
  const listMatch = (line: string) => line.match(/^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/);
  const headingMatch = (line: string) => line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
  const isRule = (line: string): boolean => /^ {0,3}(?:-\s*){3,}$/.test(line)
    || /^ {0,3}(?:\*\s*){3,}$/.test(line) || /^ {0,3}(?:_\s*){3,}$/.test(line);

  const renderBlocks = (input: string): string => {
    const lines = input.split('\n');
    const output: string[] = [];
    let paragraph: string[] = [];
    const flush = () => {
      if (paragraph.length) output.push(`<p class="markdown-paragraph">${paragraph.map(inline).join('<br>')}</p>`);
      paragraph = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) { flush(); continue; }
      const block = blocks.get(line.trim());
      if (block) { flush(); output.push(block); continue; }
      const heading = headingMatch(line);
      if (heading) {
        flush(); const level = heading[1].length;
        output.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue;
      }
      if (isRule(line)) { flush(); output.push('<hr class="markdown-divider">'); continue; }
      if (/^ {0,3}&gt;(?:\s|$)/.test(line)) {
        flush(); const quote: string[] = [];
        while (i < lines.length && /^ {0,3}&gt;(?:\s|$)/.test(lines[i])) {
          quote.push(lines[i].replace(/^ {0,3}&gt; ?/, '')); i++;
        }
        i--; output.push(`<blockquote class="markdown-quote">${renderBlocks(quote.join('\n'))}</blockquote>`); continue;
      }
      if (tableAt(lines, i)) {
        flush(); const header = cells(line); const separator = cells(lines[++i]);
        const alignment = separator.map((cell) => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : 'left');
        const row = (values: string[], tag: 'th' | 'td') => `<tr>${header.map((_cell, column) => `<${tag} class="align-${alignment[column]}">${inline(values[column] || '')}</${tag}>`).join('')}</tr>`;
        const rows: string[] = [];
        while (i + 1 < lines.length && lines[i + 1].trim() && lines[i + 1].includes('|') && !headingMatch(lines[i + 1]) && !listMatch(lines[i + 1]) && !blocks.has(lines[i + 1].trim())) rows.push(row(cells(lines[++i]), 'td'));
        output.push(`<div class="markdown-table-wrap"><table class="markdown-table"><thead>${row(header, 'th')}</thead><tbody>${rows.join('')}</tbody></table></div>`); continue;
      }
      const list = listMatch(line);
      if (list) {
        flush(); const type = list[2] ? 'ol' : 'ul'; const items: string[] = [];
        while (i < lines.length) {
          const item = listMatch(lines[i]);
          if (!item || (item[2] ? 'ol' : 'ul') !== type || isRule(lines[i])) break;
          const number = item[2] ? ` data-number="${escapeAttribute(item[2])}"` : '';
          items.push(`<li${number}>${inline(item[3])}</li>`); i++;
        }
        i--; output.push(`<${type} class="markdown-list">${items.join('')}</${type}>`); continue;
      }
      paragraph.push(line);
    }
    flush(); return output.join('');
  };
  return renderBlocks(source);
}

/** Called only by the Markdown container's delegated click handler. */
export async function copyCode(button: HTMLButtonElement): Promise<void> {
  const code = button.getAttribute('data-code');
  if (code === null || button.disabled) return;
  button.disabled = true;
  let copied = false;
  try {
    await navigator.clipboard.writeText(code);
    copied = true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = code;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    const focused = document.activeElement;
    document.body.appendChild(textarea);
    try { textarea.select(); copied = document.execCommand('copy'); } catch { copied = false; }
    finally { textarea.remove(); if (focused instanceof HTMLElement) focused.focus(); }
  }
  button.textContent = copied ? '已复制' : '复制失败';
  button.setAttribute('aria-label', copied ? '代码已复制' : '复制失败，请重试');
  setTimeout(() => {
    button.textContent = '复制';
    button.setAttribute('aria-label', '复制代码');
    button.disabled = false;
  }, 2000);
}
