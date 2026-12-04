(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.MindmapModel = model;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const colors = ['neutral', 'blue', 'green', 'orange', 'purple'];
  const inputRoles = ['task', 'prompt', 'text'];
  const roleLabels = { task: '任务说明', prompt: '提示词', text: '文本输入' };
  const effortLevels = ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const allowedAiConfigKeys = new Set(['providerId', 'model', 'temperature', 'topP', 'maxTokens', 'reasoningEffort', 'timeoutSeconds']);
  const isOutput = node => node?.kind === 'html' || node?.kind === 'markdown';

  function defaultAiConfig(partial = {}) {
    return {
      providerId: typeof partial.providerId === 'string' ? partial.providerId : 'openai',
      model: typeof partial.model === 'string' ? partial.model : '',
      temperature: partial.temperature === null || partial.temperature === undefined || partial.temperature === '' ? null : Number(partial.temperature),
      topP: partial.topP === null || partial.topP === undefined || partial.topP === '' ? null : Number(partial.topP),
      maxTokens: partial.maxTokens === null || partial.maxTokens === undefined || partial.maxTokens === '' ? null : Number(partial.maxTokens),
      reasoningEffort: typeof partial.reasoningEffort === 'string' ? partial.reasoningEffort : '',
      timeoutSeconds: partial.timeoutSeconds === null || partial.timeoutSeconds === undefined || partial.timeoutSeconds === '' ? 120 : Number(partial.timeoutSeconds)
    };
  }

  function validateAiConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('AI 节点缺少模型参数配置。');
    for (const key of Object.keys(cfg)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedAiConfigKeys.has(key)) {
        throw new Error('AI 节点内部仅允许配置模型提供商、模型与模型相关参数。');
      }
    }
    if (typeof cfg.providerId !== 'string' || cfg.providerId.length > 100) throw new Error('AI 节点模型提供商无效。');
    if (typeof cfg.model !== 'string' || cfg.model.length > 200) throw new Error('AI 节点模型名称无效。');
    if (cfg.temperature !== null && cfg.temperature !== undefined && (!Number.isFinite(cfg.temperature) || cfg.temperature < 0 || cfg.temperature > 2)) {
      throw new Error('Temperature 必须在 0 到 2 之间。');
    }
    if (cfg.topP !== null && cfg.topP !== undefined && (!Number.isFinite(cfg.topP) || cfg.topP <= 0 || cfg.topP > 1)) {
      throw new Error('Top P 必须在 (0, 1] 之间。');
    }
    if (cfg.maxTokens !== null && cfg.maxTokens !== undefined && (!Number.isInteger(cfg.maxTokens) || cfg.maxTokens < 1 || cfg.maxTokens > 200000)) {
      throw new Error('最大输出 Tokens 必须为 1–200000 的整数。');
    }
    if (cfg.reasoningEffort !== undefined && !effortLevels.includes(cfg.reasoningEffort)) {
      throw new Error('推理强度参数无效。');
    }
    const timeout = cfg.timeoutSeconds ?? 120;
    if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600) {
      throw new Error('超时时间必须为 10–600 秒的整数。');
    }
    return {
      providerId: cfg.providerId,
      model: cfg.model,
      temperature: cfg.temperature ?? null,
      topP: cfg.topP ?? null,
      maxTokens: cfg.maxTokens ?? null,
      reasoningEffort: cfg.reasoningEffort || '',
      timeoutSeconds: timeout
    };
  }

  function flowEdge(a, b) {
    if (a?.kind === 'input' && b?.kind === 'ai') {
      const role = inputRoles.includes(a.inputRole) ? a.inputRole : 'text';
      return { sourcePort: role, targetPort: 'input', label: roleLabels[role] + ' →' };
    }
    if (a?.kind === 'ai') {
      if (b?.kind === 'html' || (!b?.kind && b?.pageId)) {
        return { sourcePort: 'output', targetPort: 'html', label: 'HTML 输出 →' };
      }
      if (b?.kind === 'markdown') {
        return { sourcePort: 'output', targetPort: 'markdown', label: 'Markdown 输出 →' };
      }
      throw new Error('AI 节点的输出目前仅限 HTML 页面或 Markdown 文档。');
    }
    if (a?.kind || b?.kind) {
      throw new Error('请将输入节点（任务说明/提示词/文本）连到 AI 节点，并将 AI 节点连到 HTML 或 Markdown 输出文档。');
    }
    return { label: '' };
  }

  function migrateLegacy(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return raw;
    const value = clone(raw);
    const extraNodes = [];
    const extraEdges = [];
    for (const node of value.nodes) {
      if (node.kind === 'asset') {
        node.kind = 'input';
        node.inputRole = 'text';
        node.content = typeof node.content === 'string' ? node.content : '';
      } else if (node.kind === 'ai' && !node.aiConfig) {
        const oldContent = typeof node.content === 'string' ? node.content.trim() : '';
        delete node.content;
        delete node.note;
        node.aiConfig = defaultAiConfig();
        if (oldContent) {
          const inputId = 'migrated-task-' + node.id;
          if (!value.nodes.some(n => n.id === inputId) && !extraNodes.some(n => n.id === inputId)) {
            extraNodes.push({
              id: inputId,
              kind: 'input',
              inputRole: 'task',
              name: (String(node.name || 'AI') + ' · 任务说明').slice(0, 100),
              content: oldContent,
              parentId: null,
              x: (Number(node.x) || 0) - 260,
              y: Number(node.y) || 0,
              color: 'green'
            });
            extraEdges.push({
              id: 'migrated-edge-' + node.id,
              source: inputId,
              target: node.id,
              sourcePort: 'task',
              targetPort: 'input',
              label: '任务说明 →'
            });
          }
        }
      }
    }
    value.nodes.push(...extraNodes);
    value.edges.push(...extraEdges);
    const index = new Map(value.nodes.map(n => [n.id, n]));
    for (const edge of value.edges) {
      const a = index.get(edge.source), b = index.get(edge.target);
      if (a && b && (a.kind || b.kind)) {
        try {
          const next = flowEdge(a, b);
          edge.sourcePort = next.sourcePort;
          edge.targetPort = next.targetPort;
          edge.label = next.label;
        } catch {
          // 交由后续 validate 报告具体错误
        }
      }
    }
    const outputSources = new Set();
    value.edges = value.edges.filter(edge => {
      const source = index.get(edge.source), target = index.get(edge.target);
      if (source?.kind !== 'ai' || !isOutput(target)) return true;
      if (outputSources.has(source.id)) return false;
      outputSources.add(source.id); return true;
    });
    return value;
  }

  function empty() { return { version: 1, nodes: [], edges: [], hiddenPages: [] }; }

  function validate(input) {
    if (!input || input.version !== 1 || !Array.isArray(input.nodes) || input.nodes.length > 2000 || !Array.isArray(input.edges) || input.edges.length > 4000) {
      throw new Error('思维导图格式无效或节点过多。');
    }
    const value = clone(input), ids = new Set(), pageIds = new Set();
    for (const node of value.nodes) {
      if (typeof node.id !== 'string' || !node.id || node.id.length > 100 || ids.has(node.id) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 100 || !Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 100000 || Math.abs(node.y) > 100000) {
        throw new Error('节点名称、位置或标识无效。');
      }
      if (node.pageId != null && (typeof node.pageId !== 'string' || !node.pageId || pageIds.has(node.pageId))) {
        throw new Error('页面关联无效或重复。');
      }
      if (node.pageId) pageIds.add(node.pageId);

      if (node.kind != null) {
        if (node.kind === 'input') {
          if (!inputRoles.includes(node.inputRole) || typeof node.content !== 'string' || node.content.length > 200000 || node.pageId != null || node.aiConfig != null) {
            throw new Error('输入节点角色或文本内容无效。');
          }
        } else if (node.kind === 'ai') {
          if (node.content !== undefined || node.pageId != null || node.inputRole !== undefined || (node.note !== undefined && node.note !== '')) {
            throw new Error('AI 节点内部仅保存模型提供商、选择的模型与模型参数，任务说明与提示词请作为输入节点连接。');
          }
          delete node.note;
          node.aiConfig = validateAiConfig(node.aiConfig);
        } else if (node.kind === 'html') {
          if (!node.pageId || node.content !== undefined || node.aiConfig !== undefined) {
            throw new Error('HTML 输出节点必须关联有效页面。');
          }
        } else if (node.kind === 'markdown') {
          if (typeof node.content !== 'string' || node.content.length > 500000 || node.pageId != null || node.aiConfig !== undefined) {
            throw new Error('Markdown 输出文档内容无效。');
          }
        } else {
          throw new Error('节点类型无效；输出目前仅限 HTML 页面或 Markdown 文档。');
        }
      } else if (node.aiConfig !== undefined || node.inputRole !== undefined || node.content !== undefined) {
        throw new Error('普通主题节点包含未声明的流程属性。');
      }

      if (node.note != null && (typeof node.note !== 'string' || node.note.length > 5000)) throw new Error('备注不能超过 5000 字。');
      if (node.color != null && !colors.includes(node.color)) throw new Error('节点颜色无效。');
      ids.add(node.id);
    }
    const index = new Map(value.nodes.map(n => [n.id, n]));
    for (const node of value.nodes) {
      if (node.kind && node.parentId != null) throw new Error('输入、AI 与输出文档节点通过端口连线组织，不能挂载为普通父子分支。');
      let parent = node.parentId; const seen = new Set([node.id]);
      while (parent != null) {
        if (!ids.has(parent) || seen.has(parent)) throw new Error('不能将节点连接到自己或自己的后代。');
        if (index.get(parent).kind) throw new Error('普通主题不能挂载在流程节点下。');
        seen.add(parent); parent = index.get(parent).parentId;
      }
    }
    const edgeIds = new Set(), pairs = new Set(), outputSources = new Set();
    for (const edge of value.edges) {
      const pair = [edge.source, edge.target].sort().join(':');
      if (typeof edge.id !== 'string' || !edge.id || edgeIds.has(edge.id) || !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target || pairs.has(pair)) {
        throw new Error('关系连线无效或重复。');
      }
      if (edge.sourcePort || edge.targetPort || index.get(edge.source).kind || index.get(edge.target).kind) {
        const expected = flowEdge(index.get(edge.source), index.get(edge.target));
        if (edge.sourcePort !== expected.sourcePort || edge.targetPort !== expected.targetPort) throw new Error('端口不匹配。');
      }
      if (index.get(edge.source)?.kind === 'ai' && isOutput(index.get(edge.target))) {
        if (outputSources.has(edge.source)) throw new Error('每个 AI 节点只能连接一个输出节点。');
        outputSources.add(edge.source);
      }
      if (edge.label != null && (typeof edge.label !== 'string' || edge.label.length > 100)) throw new Error('连线名称不能超过 100 字。');
      edgeIds.add(edge.id); pairs.add(pair);
    }
    value.hiddenPages ??= [];
    if (!Array.isArray(value.hiddenPages) || value.hiddenPages.length > 10000 || value.hiddenPages.some(id => typeof id !== 'string')) {
      throw new Error('页面隐藏记录无效。');
    }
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
    for (const node of map.nodes.filter(n => !n.parentId && !n.kind)) { place(node, 0); row++; }
    const inputs = map.nodes.filter(n => n.kind === 'input');
    const ais = map.nodes.filter(n => n.kind === 'ai');
    const outputs = map.nodes.filter(n => n.kind === 'html' || n.kind === 'markdown');
    const baseY = row * 100;
    inputs.forEach((n, i) => { n.x = 0; n.y = baseY + i * 110; });
    ais.forEach((n, i) => { n.x = 280; n.y = baseY + i * 130; });
    outputs.forEach((n, i) => { n.x = 560; n.y = baseY + i * 110; });
  }

  return {
    flowEdge,
    defaultAiConfig,
    validateAiConfig,
    migrateLegacy,
    inputRoles,
    roleLabels,
    empty,
    clone,
    validate,
    descendants,
    visible,
    remove,
    arrange,
    colors
  };
});
