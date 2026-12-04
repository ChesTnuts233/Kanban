(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.MindmapModel = model;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const colors = ['neutral', 'blue', 'green', 'orange', 'purple'];
  function flowEdge(a, b) {
    if (a?.kind === 'asset' && b?.kind === 'ai') return { sourcePort: 'material', targetPort: 'input', label: '输入 →' };
    if (a?.kind === 'ai' && b?.pageId) return { sourcePort: 'html', targetPort: 'page', label: '输出 →' };
    if (a?.kind || b?.kind) throw new Error('请从素材连到 AI，或从 AI 连到 HTML 页面。');
    return { label: '' };
  }
  function empty() { return { version: 1, nodes: [], edges: [], hiddenPages: [] }; }
  function validate(input) {
    if (!input || input.version !== 1 || !Array.isArray(input.nodes) || input.nodes.length > 2000 || !Array.isArray(input.edges) || input.edges.length > 4000) throw new Error('思维导图格式无效或节点过多。');
    const value = clone(input), ids = new Set(), pageIds = new Set();
    for (const node of value.nodes) {
      if (typeof node.id !== 'string' || !node.id || node.id.length > 100 || ids.has(node.id) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 100 || !Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 100000 || Math.abs(node.y) > 100000) throw new Error('节点名称、位置或标识无效。');
      if (node.pageId != null && (typeof node.pageId !== 'string' || pageIds.has(node.pageId))) throw new Error('页面关联无效或重复。');
      if (node.pageId) pageIds.add(node.pageId);
      if (node.kind != null && (!['ai', 'asset', 'html'].includes(node.kind) || (node.kind === 'html' ? !node.pageId : typeof node.content !== 'string' || node.content.length > 100000))) throw new Error('流程节点内容无效。');
      if (node.note != null && (typeof node.note !== 'string' || node.note.length > 5000)) throw new Error('备注不能超过 5000 字。');
      if (node.color != null && !colors.includes(node.color)) throw new Error('节点颜色无效。');
      ids.add(node.id);
    }
    const index = new Map(value.nodes.map(n => [n.id, n]));
    for (const node of value.nodes) {
      let parent = node.parentId; const seen = new Set([node.id]);
      while (parent != null) {
        if (!ids.has(parent) || seen.has(parent)) throw new Error('不能将节点连接到自己或自己的后代。');
        seen.add(parent); parent = index.get(parent).parentId;
      }
    }
    const edgeIds = new Set(), pairs = new Set();
    for (const edge of value.edges) {
      const pair = [edge.source, edge.target].sort().join(':');
      if (typeof edge.id !== 'string' || !edge.id || edgeIds.has(edge.id) || !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target || pairs.has(pair)) throw new Error('关系连线无效或重复。');
      if (edge.sourcePort || edge.targetPort || index.get(edge.source).kind || index.get(edge.target).kind) {
        const expected = flowEdge(index.get(edge.source), index.get(edge.target));
        if (edge.sourcePort !== expected.sourcePort || edge.targetPort !== expected.targetPort) throw new Error('端口不匹配。');
      }
      if (edge.label != null && (typeof edge.label !== 'string' || edge.label.length > 100)) throw new Error('连线名称不能超过 100 字。');
      edgeIds.add(edge.id); pairs.add(pair);
    }
    value.hiddenPages ??= [];
    if (!Array.isArray(value.hiddenPages) || value.hiddenPages.length > 10000 || value.hiddenPages.some(id => typeof id !== 'string')) throw new Error('页面隐藏记录无效。');
    return { version: 1, nodes: value.nodes, edges: value.edges, hiddenPages: value.hiddenPages };
  }
  function descendants(map, id) {
    const ids = new Set([id]); let changed = true;
    while (changed) { changed = false; for (const n of map.nodes) if (ids.has(n.parentId) && !ids.has(n.id)) { ids.add(n.id); changed = true; } }
    return ids;
  }
  function visible(map) {
    const hidden = new Set();
    for (const node of map.nodes) if (node.collapsed) for (const id of descendants(map, node.id)) if (id !== node.id) hidden.add(id);
    return map.nodes.filter(n => !hidden.has(n.id));
  }
  function remove(map, ids) {
    const removed = new Set(ids);
    for (const node of map.nodes) {
      if (removed.has(node.id) && node.pageId) map.hiddenPages.push(node.pageId);
      if (!removed.has(node.id)) {
        let parent = node.parentId;
        while (removed.has(parent)) parent = map.nodes.find(n => n.id === parent)?.parentId ?? null;
        node.parentId = parent;
      }
    }
    map.nodes = map.nodes.filter(n => !removed.has(n.id));
    map.edges = map.edges.filter(e => !removed.has(e.source) && !removed.has(e.target));
    map.hiddenPages = [...new Set(map.hiddenPages)];
  }
  function arrange(map) {
    let row = 0;
    const place = (node, depth) => {
      const kids = map.nodes.filter(n => n.parentId === node.id);
      node.x = depth * 260;
      if (!kids.length) { node.y = row * 100; row++; }
      else { kids.forEach(n => place(n, depth + 1)); node.y = (kids[0].y + kids.at(-1).y) / 2; }
    };
    for (const node of map.nodes.filter(n => !n.parentId)) { place(node, 0); row++; }
  }
  return { flowEdge, empty, clone, validate, descendants, visible, remove, arrange, colors };
});
