const { layoutDiagram } = require('./layout.js');
const { generateTemplateElements } = require('./templates.js');

function parseMermaidNodeToken(rawToken) {
  const token = rawToken.trim();
  const patterns = [
    { re: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/, shape: 'ellipse' },
    { re: /^([A-Za-z0-9_.-]+)\[\((.+)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_.-]+)\{(.+)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\((.+)\)$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_.-]+)\[(.+)\]$/, shape: 'rect' }
  ];
  for (const p of patterns) {
    const m = token.match(p.re);
    if (m) {
      return { id: m[1], label: m[2].replace(/^["']|["']$/g, '').trim(), shape: p.shape };
    }
  }
  const idOnly = token.match(/^([A-Za-z0-9_.-]+)$/);
  if (idOnly) return { id: idOnly[1], label: idOnly[1], shape: 'rect' };
  return null;
}

function parseMermaidFlowchart(lines, header) {
  const dirMatch = header.match(/^(?:graph|flowchart)\s+(TD|TB|LR|RL|BT)/i);
  const layout = dirMatch ? dirMatch[1].toUpperCase() : 'TB';

  const nodeMap = new Map();
  const containers = [];
  const edges = [];
  let currentSubgraph = null;

  const ensureNode = (parsed) => {
    if (!parsed) return null;
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      const node = {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        ...(currentSubgraph ? { container: currentSubgraph } : {})
      };
      nodeMap.set(parsed.id, node);
      return node;
    }
    if (parsed.label !== parsed.id) existing.label = parsed.label;
    if (parsed.shape !== 'rect') existing.shape = parsed.shape;
    if (currentSubgraph && !existing.container) existing.container = currentSubgraph;
    return existing;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;

    const subMatch = line.match(/^subgraph\s+([^\s\[]+)(?:\s*\[(.+)\])?$/i) || line.match(/^subgraph\s+(.+)$/i);
    if (subMatch) {
      const cid = subMatch[1].trim();
      const title = (subMatch[2] || subMatch[1]).replace(/^["']|["']$/g, '').trim();
      currentSubgraph = cid;
      containers.push({ id: cid, title });
      continue;
    }
    if (/^end$/i.test(line)) {
      currentSubgraph = null;
      continue;
    }
    if (/^(classDef|class|style|linkStyle)\b/i.test(line)) continue;

    // Match edges with optional inline labels: A -->|lbl| B, A -.-> B, A <--> B, A -- lbl --> B, A --- B
    const edgeRe = /^(.+?)\s+(<-->|-\.->|-.-\>|-->|---|==>|->)\s*(?:\|([^|]+)\|)?\s*(.+)$/;
    const labeledRe = /^(.+?)\s+--\s+([^-]+?)\s+(-->|->|-\.->)\s+(.+)$/;

    let m = line.match(labeledRe);
    if (m) {
      const left = ensureNode(parseMermaidNodeToken(m[1]));
      const right = ensureNode(parseMermaidNodeToken(m[4]));
      if (left && right) {
        edges.push({
          from: left.id,
          to: right.id,
          label: m[2].trim(),
          dashed: m[3].includes('.')
        });
      }
      continue;
    }

    m = line.match(edgeRe);
    if (m) {
      const left = ensureNode(parseMermaidNodeToken(m[1]));
      const op = m[2];
      const lbl = m[3] ? m[3].trim() : undefined;
      const right = ensureNode(parseMermaidNodeToken(m[4]));
      if (left && right) {
        edges.push({
          from: left.id,
          to: right.id,
          ...(lbl ? { label: lbl } : {}),
          dashed: op.includes('.'),
          bidirectional: op === '<-->',
          kind: op === '---' ? 'line' : 'arrow'
        });
      }
      continue;
    }

    const solo = parseMermaidNodeToken(line.replace(/;$/, ''));
    if (solo) ensureNode(solo);
  }

  return layoutDiagram({
    layout,
    containers,
    nodes: Array.from(nodeMap.values()),
    edges
  });
}

function parseMermaidSequence(lines) {
  const participants = [];
  const pSet = new Set();
  const messages = [];
  let step = 1;

  const ensureP = (name, shape = 'rect') => {
    const id = name.trim();
    if (!id || pSet.has(id)) return;
    pSet.add(id);
    participants.push({ id, label: id, shape });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const pMatch = line.match(/^(participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
    if (pMatch) {
      const id = pMatch[2].trim();
      const label = (pMatch[3] || id).trim();
      if (!pSet.has(id)) {
        pSet.add(id);
        participants.push({ id, label, shape: pMatch[1].toLowerCase() === 'actor' ? 'actor' : 'rect' });
      }
      continue;
    }

    const msgMatch = line.match(/^([A-Za-z0-9_.-]+?)\s*(-->>|->>|-->|->)\s*([A-Za-z0-9_.-]+)\s*:\s*(.+)$/);
    if (msgMatch) {
      ensureP(msgMatch[1]);
      ensureP(msgMatch[3]);
      messages.push({
        from: msgMatch[1],
        to: msgMatch[3],
        label: msgMatch[4].trim(),
        dashed: msgMatch[2].startsWith('--'),
        step: step++,
        animate: true
      });
    }
  }

  return generateTemplateElements('sequence', { participants, messages });
}

function parseMermaidMindmap(lines) {
  const items = [];
  for (const raw of lines) {
    if (!raw.trim() || raw.trim().startsWith('%%')) continue;
    const indent = raw.search(/\S/);
    const label = raw.trim().replace(/^root\s*/, '').replace(/^\(\((.+)\)\)$/, '$1').replace(/^\[(.+)\]$/, '$1').trim();
    if (label) items.push({ indent, label });
  }
  const root = items.length ? items[0].label : 'Mind Map';
  const branches = [];
  let current = null;
  const baseIndent = items.length > 1 ? items[1].indent : 2;
  for (let i = 1; i < items.length; i++) {
    if (items[i].indent <= baseIndent) {
      current = { label: items[i].label, children: [] };
      branches.push(current);
    } else if (current) {
      current.children.push(items[i].label);
    }
  }
  return generateTemplateElements('mindmap', { root, branches });
}

/**
 * Convert Mermaid diagram source (flowchart/graph, sequenceDiagram, mindmap) into native whiteboard elements.
 */
function importMermaidToElements(mermaidText) {
  const rawLines = String(mermaidText || '').split(/\r?\n/);
  const firstNonEmptyIdx = rawLines.findIndex((l) => l.trim() && !l.trim().startsWith('%%'));
  if (firstNonEmptyIdx === -1) {
    throw new Error('Mermaid input is empty.');
  }
  const header = rawLines[firstNonEmptyIdx].trim();
  const body = rawLines.slice(firstNonEmptyIdx + 1);

  if (/^sequenceDiagram\b/i.test(header)) {
    return parseMermaidSequence(body);
  }
  if (/^mindmap\b/i.test(header)) {
    return parseMermaidMindmap(body);
  }
  if (/^(?:graph|flowchart)\b/i.test(header)) {
    return parseMermaidFlowchart(body, header);
  }
  throw new Error(`Unsupported Mermaid diagram header "${header}". Supported: flowchart/graph, sequenceDiagram, mindmap.`);
}

module.exports = {
  importMermaidToElements
};
