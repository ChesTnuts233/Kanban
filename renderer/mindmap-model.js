(function (root, factory) {
  const model = factory();
  if (typeof module === 'object' && module.exports) module.exports = model;
  else root.MindmapModel = model;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const colors = ['neutral', 'blue', 'green', 'orange', 'purple'];
  const inputRoles = ['task', 'prompt', 'text'];
  const roleLabels = { task: '任务说明', prompt: '提示词', text: '文本 / 源码' };
  const outputFormats = ['html', 'markdown'];
  const effortLevels = ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const allowedAiConfigKeys = new Set(['providerId', 'model', 'temperature', 'topP', 'maxTokens', 'reasoningEffort', 'timeoutSeconds']);
  const allowedNodeAiKeys = new Set(['inputs', 'config', 'outputFormat', 'markdown']);
  const allowedInputKeys = new Set(inputRoles);
  const allowedInputItemKeys = new Set(['id', 'role', 'name', 'content']);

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

  function normalizeInputs(raw) {
    if (!raw || typeof raw !== 'object') return [];
    if (Array.isArray(raw)) {
      const usedIds = new Set();
      return raw
        .filter(item => item && typeof item === 'object' && !Array.isArray(item))
        .map((item, idx) => {
          const role = inputRoles.includes(item.role) ? item.role : 'task';
          let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 100) : `in-${idx + 1}`;
          while (usedIds.has(id)) id = `${id}-${idx + 1}`;
          usedIds.add(id);
          const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 100) : roleLabels[role];
          return {
            id,
            role,
            name,
            content: typeof item.content === 'string' ? item.content : ''
          };
        });
    }
    const list = [];
    for (const role of inputRoles) {
      const val = typeof raw[role] === 'string' ? raw[role] : '';
      if (val.length > 0) {
        list.push({
          id: 'in-' + role,
          role,
          name: roleLabels[role],
          content: val
        });
      }
    }
    return list;
  }

  function defaultInputs(partial = []) {
    return normalizeInputs(partial);
  }

  function hasInputContent(inputs) {
    return normalizeInputs(inputs).some(item => item.content.trim().length > 0);
  }

  function defaultNodeAi(partial = {}, fallbackProviderId = 'openai') {
    const cfg = partial?.config || partial?.aiConfig || { providerId: fallbackProviderId };
    return {
      inputs: defaultInputs(partial?.inputs),
      config: defaultAiConfig(cfg),
      outputFormat: outputFormats.includes(partial?.outputFormat) ? partial.outputFormat : 'markdown',
      markdown: typeof partial?.markdown === 'string' ? partial.markdown : ''
    };
  }

  function hasAiSetup(node) {
    if (!node?.ai) return false;
    const { inputs, config, markdown } = node.ai;
    return Boolean(
      hasInputContent(inputs) ||
      config?.model?.trim() ||
      markdown?.trim()
    );
  }

  function summarizeContent(raw, format = 'markdown') {
    const text = String(raw ?? '');
    if (!text.trim()) return '';
    const cleaned = format === 'html'
      ? text
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
      : text
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^\s*\|.*\|\s*$/gm, ' ')
        .replace(/^\s*#{1,6}\s+/gm, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`>~-]+/g, ' ');
    return cleaned.replace(/\s+/g, ' ').trim().slice(0, 120);
  }

  function validateAiConfig(cfg) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('节点 AI 模型参数配置无效。');
    for (const key of Object.keys(cfg)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedAiConfigKeys.has(key)) {
        throw new Error('AI 模型配置仅允许保存提供商、模型与模型相关参数，禁止包含密钥或未知属性。');
      }
    }
    if (typeof cfg.providerId !== 'string' || cfg.providerId.length > 100) throw new Error('AI 模型提供商无效。');
    if (typeof cfg.model !== 'string' || cfg.model.length > 200) throw new Error('AI 模型名称无效。');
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

  function validateInputs(raw) {
    const inputs = raw ?? [];
    if (!inputs || typeof inputs !== 'object') throw new Error('节点输入内容结构无效。');
    if (!Array.isArray(inputs)) {
      for (const key of Object.keys(inputs)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedInputKeys.has(key)) {
          throw new Error('节点输入仅支持 task、prompt 与 text 三类角色。');
        }
        const val = inputs[key] ?? '';
        if (typeof val !== 'string' || val.length > 200000) {
          throw new Error('单个输入子节点内容不能超过 200000 字。');
        }
      }
      return normalizeInputs(inputs);
    }
    if (inputs.length > 50) throw new Error('单个节点的输入子节点不能超过 50 个。');
    const seenIds = new Set();
    let totalChars = 0;
    const normalizedInputs = [];
    for (const item of inputs) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('输入子节点结构无效。');
      }
      for (const key of Object.keys(item)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedInputItemKeys.has(key)) {
          throw new Error('输入子节点包含未允许的属性。');
        }
      }
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id || id.length > 100 || seenIds.has(id)) {
        throw new Error('输入子节点标识无效或重复。');
      }
      if (!inputRoles.includes(item.role)) {
        throw new Error('节点输入仅支持 task、prompt 与 text 三类角色。');
      }
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : roleLabels[item.role];
      if (name.length > 100) {
        throw new Error('输入子节点名称不能超过 100 字。');
      }
      const content = item.content ?? '';
      if (typeof content !== 'string' || content.length > 200000) {
        throw new Error('单个输入子节点内容不能超过 200000 字。');
      }
      totalChars += content.length;
      if (totalChars > 600000) {
        throw new Error('节点输入总字数不能超过 600000 字。');
      }
      seenIds.add(id);
      normalizedInputs.push({ id, role: item.role, name, content });
    }
    return normalizedInputs;
  }

  function validateNodeAi(ai) {
    if (!ai || typeof ai !== 'object' || Array.isArray(ai)) throw new Error('节点内部 AI 结构无效。');
    for (const key of Object.keys(ai)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedNodeAiKeys.has(key)) {
        throw new Error('节点内部 AI 结构包含未允许的属性。');
      }
    }
    const normalizedInputs = validateInputs(ai.inputs);
    const outputFormat = ai.outputFormat ?? 'markdown';
    if (!outputFormats.includes(outputFormat)) {
      throw new Error('节点输出目前仅限 HTML 页面或 Markdown 文档。');
    }
    const markdown = ai.markdown ?? '';
    if (typeof markdown !== 'string' || markdown.length > 500000) {
      throw new Error('Markdown 输出文档内容无效或超过 500000 字。');
    }
    return {
      inputs: normalizedInputs,
      config: validateAiConfig(ai.config ?? defaultAiConfig()),
      outputFormat,
      markdown
    };
  }

  // 将旧版拆分在画布上的 input / asset / ai / html / markdown 流程节点自动合并迁移为统一的思维导图节点
  function migrateLegacy(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return raw;
    const value = clone(raw);
    const hasLegacyKind = value.nodes.some(n => n && n.kind != null);
    const hasLegacyPorts = value.edges.some(e => e && (e.sourcePort || e.targetPort));
    if (!hasLegacyKind && !hasLegacyPorts) return value;

    for (const n of value.nodes) {
      if (n?.kind === 'asset') {
        n.kind = 'input';
        n.inputRole = 'text';
        n.content = typeof n.content === 'string' ? n.content : '';
      }
    }

    const index = new Map(value.nodes.map(n => [n.id, n]));
    const absorbedIds = new Set();
    const aiNodes = value.nodes.filter(n => n?.kind === 'ai');

    for (const aiNode of aiNodes) {
      const subNodes = [];
      const usedSubIds = new Set();
      const allocSubId = rawId => {
        let candidate = typeof rawId === 'string' && rawId.trim() ? rawId.trim().slice(0, 90) : `in-${subNodes.length + 1}`;
        let seq = 2;
        while (usedSubIds.has(candidate)) candidate = `${candidate.slice(0, 84)}-${seq++}`;
        usedSubIds.add(candidate);
        return candidate;
      };
      if (typeof aiNode.content === 'string' && aiNode.content.trim()) {
        subNodes.push({ id: allocSubId(aiNode.id + '-task'), role: 'task', name: '任务说明', content: aiNode.content.trim() });
      }
      const inEdges = value.edges.filter(e => e.target === aiNode.id && index.get(e.source)?.kind === 'input');
      for (const edge of inEdges) {
        const src = index.get(edge.source);
        const role = inputRoles.includes(src.inputRole) ? src.inputRole : 'text';
        if (typeof src.content === 'string' && src.content.trim()) {
          subNodes.push({
            id: allocSubId(src.id),
            role,
            name: (typeof src.name === 'string' && src.name.trim() ? src.name.trim() : roleLabels[role]).slice(0, 100),
            content: src.content.trim()
          });
        }
        const otherRefs = value.edges.some(other => other !== edge && (other.source === src.id || other.target === src.id) && index.get(other.target)?.kind === 'ai');
        if (!otherRefs) absorbedIds.add(src.id);
      }

      let outputFormat = aiNode.pageId ? 'html' : 'markdown';
      let markdown = '';
      const outEdge = value.edges.find(e => e.source === aiNode.id && ['html', 'markdown'].includes(index.get(e.target)?.kind));
      if (outEdge) {
        const outNode = index.get(outEdge.target);
        if (outNode.kind === 'html' && outNode.pageId && !aiNode.pageId) {
          aiNode.pageId = outNode.pageId;
          outputFormat = 'html';
          if ((!aiNode.name || aiNode.name === 'AI 节点') && outNode.name && outNode.name !== 'HTML 页面') {
            aiNode.name = outNode.name;
          }
          absorbedIds.add(outNode.id);
        } else if (outNode.kind === 'markdown') {
          outputFormat = 'markdown';
          markdown = typeof outNode.content === 'string' ? outNode.content : '';
          if ((!aiNode.name || aiNode.name === 'AI 节点') && outNode.name && outNode.name !== 'Markdown 文档') {
            aiNode.name = outNode.name;
          }
          absorbedIds.add(outNode.id);
        }
      }

      aiNode.ai = {
        inputs: subNodes,
        config: defaultAiConfig(aiNode.aiConfig || {}),
        outputFormat,
        markdown
      };
      if (!aiNode.summary && markdown) {
        aiNode.summary = summarizeContent(markdown, 'markdown');
      }
      delete aiNode.kind;
      delete aiNode.aiConfig;
      delete aiNode.content;
      delete aiNode.inputRole;
    }

    // 处理未连接到 AI 节点的独立旧节点（input / html / markdown）
    for (const node of value.nodes) {
      if (absorbedIds.has(node.id) || !node.kind) continue;
      if (node.kind === 'input') {
        const role = inputRoles.includes(node.inputRole) ? node.inputRole : 'text';
        const content = typeof node.content === 'string' ? node.content : '';
        node.ai = defaultNodeAi({
          inputs: content.trim()
            ? [{ id: 'in-' + role, role, name: (typeof node.name === 'string' && node.name.trim() ? node.name.trim() : roleLabels[role]).slice(0, 100), content }]
            : []
        });
      } else if (node.kind === 'markdown') {
        const md = typeof node.content === 'string' ? node.content : '';
        node.ai = defaultNodeAi({ outputFormat: 'markdown', markdown: md });
        if (!node.summary && md) node.summary = summarizeContent(md, 'markdown');
      } else if (node.kind === 'html') {
        node.ai = defaultNodeAi({ outputFormat: 'html' });
      } else {
        throw new Error('节点类型无效；输出目前仅限 HTML 页面或 Markdown 文档。');
      }
      delete node.kind;
      delete node.inputRole;
      delete node.content;
      delete node.aiConfig;
    }

    value.nodes = value.nodes.filter(n => !absorbedIds.has(n.id));
    const remainingIds = new Set(value.nodes.map(n => n.id));
    const seenPairs = new Set();
    const cleanedEdges = [];
    for (const edge of value.edges) {
      if (!remainingIds.has(edge.source) || !remainingIds.has(edge.target) || edge.source === edge.target) continue;
      const pair = [edge.source, edge.target].sort().join(':');
      if (seenPairs.has(pair)) continue;
      seenPairs.add(pair);
      const isLegacyPortLabel = typeof edge.label === 'string' && /→$/.test(edge.label.trim());
      cleanedEdges.push({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: isLegacyPortLabel ? '' : (edge.label || '')
      });
    }
    value.edges = cleanedEdges;
    return value;
  }

  function empty() { return { version: 1, nodes: [], edges: [], hiddenPages: [] }; }

  function validate(input) {
    if (!input || input.version !== 1 || !Array.isArray(input.nodes) || input.nodes.length > 2000 || !Array.isArray(input.edges) || input.edges.length > 4000) {
      throw new Error('思维导图格式无效或节点过多。');
    }
    const value = clone(input), ids = new Set(), pageIds = new Set();
    const allowedNodeKeys = new Set(['id', 'name', 'parentId', 'x', 'y', 'color', 'collapsed', 'note', 'summary', 'pageId', 'ai']);

    for (const node of value.nodes) {
      if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error('节点结构无效。');
      for (const key of Object.keys(node)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key) || !allowedNodeKeys.has(key)) {
          throw new Error('节点包含未允许的属性（请通过内嵌 ai 字段保存输入、模型参数与输出）。');
        }
      }
      if (typeof node.id !== 'string' || !node.id || node.id.length > 100 || ids.has(node.id) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 100 || !Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 100000 || Math.abs(node.y) > 100000) {
        throw new Error('节点名称、位置或标识无效。');
      }
      if (node.pageId != null && (typeof node.pageId !== 'string' || !node.pageId || pageIds.has(node.pageId))) {
        throw new Error('页面关联无效或重复。');
      }
      if (node.pageId) pageIds.add(node.pageId);
      if (node.ai !== undefined) {
        node.ai = validateNodeAi(node.ai);
      }
      if (node.summary != null && (typeof node.summary !== 'string' || node.summary.length > 500)) {
        throw new Error('节点简介不能超过 500 字。');
      }
      if (node.note != null && (typeof node.note !== 'string' || node.note.length > 5000)) {
        throw new Error('备注不能超过 5000 字。');
      }
      if (node.color != null && !colors.includes(node.color)) {
        throw new Error('节点颜色无效。');
      }
      ids.add(node.id);
    }

    const index = new Map(value.nodes.map(n => [n.id, n]));
    for (const node of value.nodes) {
      let parent = node.parentId;
      const seen = new Set([node.id]);
      while (parent != null) {
        if (!ids.has(parent) || seen.has(parent)) throw new Error('不能将节点连接到自己或自己的后代。');
        seen.add(parent);
        parent = index.get(parent).parentId;
      }
    }

    const edgeIds = new Set(), pairs = new Set();
    for (const edge of value.edges) {
      const pair = [edge.source, edge.target].sort().join(':');
      if (typeof edge.id !== 'string' || !edge.id || edgeIds.has(edge.id) || !ids.has(edge.source) || !ids.has(edge.target) || edge.source === edge.target || pairs.has(pair)) {
        throw new Error('关系连线无效或重复。');
      }
      if (edge.label != null && (typeof edge.label !== 'string' || edge.label.length > 100)) {
        throw new Error('连线名称不能超过 100 字。');
      }
      delete edge.sourcePort;
      delete edge.targetPort;
      edgeIds.add(edge.id);
      pairs.add(pair);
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
    const H_GAP = 286;
    const BRANCH_GAP = 42;
    const ROOT_GAP = 110;
    const slotHeight = node => (String(node.name || '').length > 11 ? 82 : 68);

    function subtreeWeight(node) {
      const kids = map.nodes.filter(n => n.parentId === node.id);
      if (!kids.length || node.collapsed) return slotHeight(node);
      return kids.reduce((sum, k) => sum + subtreeWeight(k), 0);
    }

    function placeSubtree(node, depth, side, startY) {
      node.x = side * depth * H_GAP;
      const kids = map.nodes.filter(n => n.parentId === node.id);
      if (!kids.length || node.collapsed) {
        const h = slotHeight(node);
        node.y = Math.round(startY);
        return startY + h;
      }
      let cursorY = startY;
      for (const kid of kids) {
        cursorY = placeSubtree(kid, depth + 1, side, cursorY);
      }
      node.y = Math.round((kids[0].y + kids.at(-1).y) / 2);
      return Math.max(cursorY, node.y + slotHeight(node));
    }

    let rootOffsetY = 0;
    const roots = map.nodes.filter(n => !n.parentId);
    for (const root of roots) {
      root.x = 0;
      const branches = map.nodes.filter(n => n.parentId === root.id);
      if (!branches.length || root.collapsed) {
        root.y = Math.round(rootOffsetY);
        rootOffsetY += slotHeight(root) + ROOT_GAP;
        continue;
      }

      const rightBranches = [];
      const leftBranches = [];
      let rightWeight = 0;
      let leftWeight = 0;
      for (const br of branches) {
        const w = subtreeWeight(br) + BRANCH_GAP;
        if (rightWeight <= leftWeight) {
          rightBranches.push(br);
          rightWeight += w;
        } else {
          leftBranches.push(br);
          leftWeight += w;
        }
      }

      const layoutSide = (list, side, baseTop) => {
        let y = baseTop;
        for (let i = 0; i < list.length; i++) {
          y = placeSubtree(list[i], 1, side, y);
          if (i < list.length - 1) y += BRANCH_GAP;
        }
        return y;
      };

      const totalHeight = Math.max(rightWeight, leftWeight, slotHeight(root)) - BRANCH_GAP;
      const rightSpan = Math.max(0, rightWeight - BRANCH_GAP);
      const leftSpan = Math.max(0, leftWeight - BRANCH_GAP);

      const rightTop = rootOffsetY + Math.max(0, (totalHeight - rightSpan) / 2);
      const leftTop = rootOffsetY + Math.max(0, (totalHeight - leftSpan) / 2);

      if (rightBranches.length) layoutSide(rightBranches, 1, rightTop);
      if (leftBranches.length) layoutSide(leftBranches, -1, leftTop);

      const allPlaced = [...rightBranches, ...leftBranches];
      const minCenter = Math.min(...allPlaced.map(b => b.y));
      const maxCenter = Math.max(...allPlaced.map(b => b.y));
      root.y = Math.round((minCenter + maxCenter) / 2);
      rootOffsetY += Math.max(totalHeight, slotHeight(root)) + ROOT_GAP;
    }
  }

  return {
    defaultAiConfig,
    normalizeInputs,
    defaultInputs,
    validateInputs,
    hasInputContent,
    defaultNodeAi,
    validateAiConfig,
    validateNodeAi,
    hasAiSetup,
    summarizeContent,
    migrateLegacy,
    inputRoles,
    roleLabels,
    outputFormats,
    effortLevels,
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
