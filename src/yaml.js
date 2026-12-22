'use strict';

/**
 * Lightweight, zero-dependency YAML parser & serializer tailored for
 * Kubernetes manifests (single or multi-document, mappings, sequences,
 * inline arrays/objects, quoted strings, booleans, numbers, block scalars).
 */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const prev = i > 0 ? line[i - 1] : '';
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(prev)) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;

  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlow(inner).map(parseScalar);
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const obj = {};
    for (const pair of splitFlow(inner)) {
      const idx = findKeyColon(pair);
      if (idx === -1) continue;
      const k = parseScalar(pair.slice(0, idx));
      obj[String(k)] = parseScalar(pair.slice(idx + 1));
    }
    return obj;
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (Number.isSafeInteger(num) || s.includes('.')) return num;
  }
  return s;
}

function splitFlow(str) {
  const out = [];
  let cur = '';
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = i > 0 ? str[i - 1] : '';
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth++;
      else if (ch === ']' || ch === '}') depth--;
      else if (ch === ',' && depth === 0) {
        out.push(cur);
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function findKeyColon(str) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = i > 0 ? str[i - 1] : '';
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && prev !== '\\') inDouble = !inDouble;
    else if (ch === ':' && !inSingle && !inDouble) {
      if (i === str.length - 1 || /\s/.test(str[i + 1])) {
        return i;
      }
    }
  }
  return -1;
}

function preprocessLines(text) {
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const lines = [];
  for (const raw of rawLines) {
    const noComment = stripComment(raw);
    if (!noComment.trim()) {
      lines.push({ indent: -1, text: '', raw });
      continue;
    }
    const indent = noComment.search(/\S/);
    lines.push({ indent, text: noComment.trimEnd(), raw });
  }
  return lines;
}

function parseBlockScalar(lines, startIdx, baseIndent, style) {
  const parts = [];
  let scalarIndent = null;
  let i = startIdx;
  while (i < lines.length) {
    const ln = lines[i];
    if (ln.indent === -1) {
      if (scalarIndent === null) {
        parts.push('');
        i++;
        continue;
      }
      parts.push('');
      i++;
      continue;
    }
    if (ln.indent <= baseIndent) break;
    if (scalarIndent === null) scalarIndent = ln.indent;
    parts.push(ln.raw.slice(Math.min(scalarIndent, ln.raw.length)));
    i++;
  }
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  const joined = style.startsWith('>') ? parts.join(' ').trim() : parts.join('\n');
  return { value: style.endsWith('-') ? joined : joined + '\n', nextIdx: i };
}

function nextNonEmpty(lines, idx) {
  let i = idx;
  while (i < lines.length && lines[i].indent === -1) i++;
  return i;
}

function parseNode(lines, idx, expectedIndent) {
  const i = nextNonEmpty(lines, idx);
  if (i >= lines.length || lines[i].indent < expectedIndent) {
    return { value: null, nextIdx: i };
  }
  const line = lines[i];
  const content = line.text.trim();
  if (content === '-' || content.startsWith('- ')) {
    return parseSequence(lines, i, line.indent);
  }
  const colonIdx = findKeyColon(content);
  if (colonIdx !== -1) {
    return parseMapping(lines, i, line.indent);
  }
  return { value: parseScalar(content), nextIdx: i + 1 };
}

function parseSequence(lines, startIdx, seqIndent) {
  const arr = [];
  let i = startIdx;
  while (i < lines.length) {
    i = nextNonEmpty(lines, i);
    if (i >= lines.length) break;
    const ln = lines[i];
    if (ln.indent !== seqIndent) break;
    const trimmed = ln.text.trim();
    if (trimmed !== '-' && !trimmed.startsWith('- ')) break;

    const rest = trimmed.length === 1 ? '' : trimmed.slice(2);
    if (!rest.trim()) {
      const child = parseNode(lines, i + 1, seqIndent + 1);
      arr.push(child.value);
      i = child.nextIdx;
      continue;
    }

    if (rest.trim() === '|' || rest.trim() === '|-' || rest.trim() === '>' || rest.trim() === '>-') {
      const blk = parseBlockScalar(lines, i + 1, seqIndent, rest.trim());
      arr.push(blk.value);
      i = blk.nextIdx;
      continue;
    }

    const colonIdx = findKeyColon(rest);
    if (colonIdx !== -1) {
      const itemIndent = seqIndent + 2;
      const synthetic = [...lines];
      synthetic[i] = { indent: itemIndent, text: ' '.repeat(itemIndent) + rest, raw: ' '.repeat(itemIndent) + rest };
      const map = parseMapping(synthetic, i, itemIndent);
      arr.push(map.value);
      i = map.nextIdx;
      continue;
    }

    arr.push(parseScalar(rest));
    i++;
  }
  return { value: arr, nextIdx: i };
}

function parseMapping(lines, startIdx, mapIndent) {
  const obj = {};
  let i = startIdx;
  while (i < lines.length) {
    i = nextNonEmpty(lines, i);
    if (i >= lines.length) break;
    const ln = lines[i];
    if (ln.indent !== mapIndent) break;
    const trimmed = ln.text.trim();
    if (trimmed === '-' || trimmed.startsWith('- ')) break;

    const colonIdx = findKeyColon(trimmed);
    if (colonIdx === -1) {
      throw new Error(`Invalid YAML mapping line: "${trimmed}"`);
    }
    const key = String(parseScalar(trimmed.slice(0, colonIdx)));
    const valPart = trimmed.slice(colonIdx + 1).trim();

    if (valPart === '|' || valPart === '|-' || valPart === '>' || valPart === '>-') {
      const blk = parseBlockScalar(lines, i + 1, mapIndent, valPart);
      obj[key] = blk.value;
      i = blk.nextIdx;
      continue;
    }

    if (valPart === '') {
      const peek = nextNonEmpty(lines, i + 1);
      if (peek >= lines.length) {
        obj[key] = null;
        i = peek;
      } else if (lines[peek].indent > mapIndent) {
        const child = parseNode(lines, peek, lines[peek].indent);
        obj[key] = child.value;
        i = child.nextIdx;
      } else if (lines[peek].indent === mapIndent && /^-\s|^-$/.test(lines[peek].text.trim())) {
        // YAML allows unindented sequence directly beneath a mapping key
        const child = parseSequence(lines, peek, mapIndent);
        obj[key] = child.value;
        i = child.nextIdx;
      } else {
        obj[key] = null;
        i = peek;
      }
      continue;
    }

    obj[key] = parseScalar(valPart);
    i++;
  }
  return { value: obj, nextIdx: i };
}

function parseYamlDocuments(text) {
  const rawDocs = String(text || '')
    .replace(/\r\n/g, '\n')
    .split(/^---\s*$/m);
  const docs = [];
  for (const chunk of rawDocs) {
    const cleaned = chunk.replace(/^\.\.\.\s*$/m, '');
    const lines = preprocessLines(cleaned);
    const start = nextNonEmpty(lines, 0);
    if (start >= lines.length) continue;
    const result = parseNode(lines, start, lines[start].indent);
    if (result.value !== null && result.value !== undefined) {
      docs.push(result.value);
    }
  }
  return docs;
}

function formatScalar(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  const s = String(val);
  if (s === '') return '""';
  if (
    /^(true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(s) ||
    /[:#\[\]{},&*!|>'"%@`\n]/.test(s) ||
    /^\s|\s$/.test(s)
  ) {
    return JSON.stringify(s);
  }
  return s;
}

function toYaml(value, indent = 0) {
  const pad = '  '.repeat(indent);
  if (value === null || value === undefined || typeof value !== 'object') {
    return formatScalar(value);
  }
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return value
      .map((item) => {
        if (item !== null && typeof item === 'object') {
          if (Array.isArray(item)) {
            return `${pad}- ${toYaml(item, indent + 1).trimStart()}`;
          }
          const keys = Object.keys(item);
          if (!keys.length) return `${pad}- {}`;
          const inner = toYaml(item, indent + 1).split('\n');
          return `${pad}- ${inner[0].trimStart()}\n${inner.slice(1).join('\n')}`.trimEnd();
        }
        return `${pad}- ${formatScalar(item)}`;
      })
      .join('\n');
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (!entries.length) return '{}';
  return entries
    .map(([k, v]) => {
      const safeKey = /[:#\s\[\]{},'"@`]/.test(k) ? JSON.stringify(k) : k;
      if (v !== null && typeof v === 'object') {
        if (Array.isArray(v) && v.length === 0) return `${pad}${safeKey}: []`;
        if (!Array.isArray(v) && Object.keys(v).length === 0) return `${pad}${safeKey}: {}`;
        return `${pad}${safeKey}:\n${toYaml(v, indent + 1)}`;
      }
      if (typeof v === 'string' && v.includes('\n')) {
        const body = v
          .replace(/\n$/, '')
          .split('\n')
          .map((l) => `${pad}  ${l}`)
          .join('\n');
        return `${pad}${safeKey}: |\n${body}`;
      }
      return `${pad}${safeKey}: ${formatScalar(v)}`;
    })
    .join('\n');
}

module.exports = { parseYamlDocuments, toYaml };
