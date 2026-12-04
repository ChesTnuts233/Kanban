(() => {
  'use strict';
  const M = window.MindmapModel, MD = window.MarkdownView, $ = id => document.getElementById(id);
  const surface = $('map'), board = $('board'), nodeLayer = $('nodes'), svg = $('edges'), menu = $('menu');
  let data = { ...M.empty(), revision: 0 }, selected = new Set(), selectedEdge = null;
  let providersCache = [];
  let zoom = 1, tx = 100, ty = 140, busy = false, gesture = null, linkSource = null, space = false;
  let history = [], future = [], queue = Promise.resolve(), toastTimer, editing = null, refreshPending = false;
  const uuid = () => crypto.randomUUID();
  const node = id => data.nodes.find(n => n.id === id);
  const one = () => selected.size === 1 ? node([...selected][0]) : null;

  async function call(promise) {
    const result = await promise;
    if (!result?.ok) throw new Error(result?.error || '操作失败');
    return result.data;
  }
  function toast(text, error = false) {
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    $('toast').className = error ? 'error' : '';
    $('toast').hidden = false;
    if (!error) toastTimer = setTimeout(() => $('toast').hidden = true, 2800);
  }
  function run(fn) {
    queue = queue.then(async () => {
      busy = true;
      try { return await fn(); }
      finally { busy = false; }
    }).catch(error => toast(error.message, true));
    return queue;
  }
  function snapshot() { return M.clone(data); }

  async function persist(before, remember = true) {
    try {
      data = await call(window.studio.mindmapSave(data));
      if (remember) { history.push(before); if (history.length > 80) history.shift(); future = []; }
      render();
    } catch (error) { data = before; render(); throw error; }
  }
  function change(fn) {
    return run(async () => {
      const before = snapshot();
      try { fn(data); M.validate(data); }
      catch (error) { data = before; render(); throw error; }
      await persist(before);
    });
  }
  async function loadProviders() {
    const info = await call(window.studio.providersList());
    providersCache = info.providers || [];
    return providersCache;
  }
  async function sync() {
    await loadProviders();
    data = await call(window.studio.mindmapLoad());
    render();
  }
  function requestRefresh() { if (gesture || editing) { refreshPending = true; return; } run(sync); }
  function finishInteraction() { if (refreshPending) { refreshPending = false; requestRefresh(); } }
  const world = (x, y) => { const r = surface.getBoundingClientRect(); return { x: (x - r.left - tx) / zoom, y: (y - r.top - ty) / zoom }; };
  function transform() { board.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + zoom + ')'; }
  function setZoom(value, x = surface.clientWidth / 2, y = surface.clientHeight / 2) {
    value = Math.max(.2, Math.min(2.5, value));
    tx = x - (x - tx) * value / zoom;
    ty = y - (y - ty) * value / zoom;
    zoom = value;
    transform();
  }
  function fit() {
    const nodes = M.visible(data);
    if (!nodes.length) { zoom = 1; tx = surface.clientWidth / 2 - 92; ty = surface.clientHeight / 2 - 27; transform(); return; }
    const left = Math.min(...nodes.map(n => n.x)), top = Math.min(...nodes.map(n => n.y));
    const width = Math.max(...nodes.map(n => n.x + 184)) - left, height = Math.max(...nodes.map(n => n.y + 76)) - top;
    zoom = Math.max(.2, Math.min(1.15, (surface.clientWidth - 120) / width, (surface.clientHeight - 120) / height));
    tx = (surface.clientWidth - width * zoom) / 2 - left * zoom;
    ty = (surface.clientHeight - height * zoom) / 2 - top * zoom;
    transform();
  }
  function choose(id, additive = false) {
    selectedEdge = null;
    if (!additive) selected.clear();
    if (id) additive && selected.has(id) ? selected.delete(id) : selected.add(id);
    selection();
  }
  function selection() {
    for (const card of nodeLayer.children) {
      const yes = selected.has(card.dataset.id);
      card.classList.toggle('selected', yes);
      card.setAttribute('aria-selected', String(yes));
    }
    drawEdges();
  }
  function svgElement(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }
  function height(id) { return [...nodeLayer.children].find(c => c.dataset.id === id)?.offsetHeight || 54; }
  function curve(a, b) {
    const right = b.x >= a.x, sx = a.x + (right ? 184 : 0), ex = b.x + (right ? 0 : 184);
    const sy = a.y + height(a.id) / 2, ey = b.y + height(b.id) / 2;
    const bend = Math.max(50, Math.abs(ex - sx) * .5) * (right ? 1 : -1);
    return 'M ' + sx + ' ' + sy + ' C ' + (sx + bend) + ' ' + sy + ' ' + (ex - bend) + ' ' + ey + ' ' + ex + ' ' + ey;
  }
  function drawEdges() {
    svg.replaceChildren();
    const visible = new Set(M.visible(data).map(n => n.id));
    for (const n of data.nodes) if (visible.has(n.id) && visible.has(n.parentId)) svg.append(svgElement('path', { d: curve(node(n.parentId), n), class: 'branch' }));
    for (const edge of data.edges) {
      if (!visible.has(edge.source) || !visible.has(edge.target)) continue;
      const a = node(edge.source), b = node(edge.target), d = curve(a, b);
      const hit = svgElement('path', { d, class: 'edge-hit', 'data-edge': edge.id });
      const path = svgElement('path', { d, class: 'relationship' + (selectedEdge === edge.id ? ' selected' : ''), 'data-edge': edge.id });
      for (const el of [hit, path]) el.onclick = e => { e.stopPropagation(); selected.clear(); selectedEdge = edge.id; selection(); };
      svg.append(hit, path);
      if (edge.label) {
        const text = svgElement('text', { x: (a.x + b.x) / 2 + 92, y: (a.y + b.y) / 2 + 20, class: 'edge-label', 'text-anchor': 'middle' });
        text.textContent = edge.label;
        svg.append(text);
      }
    }
  }

  function badgeTextFor(n) {
    if (n.kind === 'ai') return 'AI';
    if (n.kind === 'input') return M.roleLabels[n.inputRole] || '文本输入';
    if (n.kind === 'markdown') return 'MD';
    if (n.kind === 'html' || n.pageId) return 'HTML';
    return '';
  }

  function subtitleFor(n) {
    if (n.kind === 'ai') {
      const cfg = n.aiConfig || {};
      const providerName = providersCache.find(p => p.id === cfg.providerId)?.name || cfg.providerId || '未选服务商';
      return cfg.model ? providerName + ' · ' + cfg.model : providerName + ' · 待选模型';
    }
    if (n.kind === 'input' && n.content) {
      return n.content.trim().replace(/\s+/g, ' ').slice(0, 26);
    }
    if (n.kind === 'markdown') {
      const len = (n.content || '').length;
      return 'Markdown · ' + len + ' 字';
    }
    return '';
  }

  function render() {
    if (editing) return;
    const visible = M.visible(data), ids = new Set(visible.map(n => n.id));
    selected = new Set([...selected].filter(id => ids.has(id)));
    nodeLayer.replaceChildren();
    for (const n of visible) {
      const card = document.createElement('div');
      card.className = 'topic' + (!n.parentId ? ' root' : '');
      card.dataset.id = n.id;
      if (n.kind) card.dataset.kind = n.kind;
      card.dataset.color = n.color || 'neutral';
      card.setAttribute('role', 'treeitem');
      card.tabIndex = 0;
      card.setAttribute('aria-label', n.name);
      card.style.left = n.x + 'px';
      card.style.top = n.y + 'px';

      const label = document.createElement('span');
      label.className = 'topic-label';
      label.textContent = n.name;
      card.append(label);

      const sub = subtitleFor(n);
      if (sub) {
        const subEl = document.createElement('span');
        subEl.className = 'topic-sub';
        subEl.textContent = sub;
        card.append(subEl);
      }

      const badge = badgeTextFor(n);
      if (badge) {
        const mark = document.createElement('span');
        mark.className = 'page-mark';
        mark.textContent = badge;
        card.append(mark);
      }
      if (n.note) {
        const mark = document.createElement('span');
        mark.className = 'note-mark';
        mark.textContent = '≡';
        mark.title = n.note;
        card.append(mark);
      }
      const port = document.createElement('span');
      port.className = 'port';
      port.title = '拖到目标节点建立连线';
      card.append(port);

      const kids = data.nodes.filter(k => k.parentId === n.id);
      if (kids.length) {
        const fold = document.createElement('span');
        fold.className = 'fold' + (!n.collapsed ? ' expanded' : '');
        fold.textContent = n.collapsed ? String(M.descendants(data, n.id).size - 1) : '−';
        fold.title = n.collapsed ? '展开分支' : '折叠分支';
        fold.onclick = e => { e.stopPropagation(); change(() => n.collapsed = !n.collapsed); };
        card.setAttribute('aria-expanded', String(!n.collapsed));
        card.append(fold);
      }

      card.ondblclick = e => {
        if (e.target.closest('.port,.fold') || busy) return;
        e.preventDefault();
        choose(n.id);
        if (n.kind === 'ai') openAiDialog(n, n);
        else if (n.kind === 'input') openInputDialog(n.inputRole, n, n);
        else if (n.kind === 'markdown') openMarkdownDialog(n);
        else rename(n.id);
      };
      nodeLayer.append(card);
    }
    $('empty').hidden = Boolean(data.nodes.length);
    selection();
    transform();
  }

  function closeMenu() { menu.hidden = true; document.querySelectorAll('[data-menu]').forEach(b => b.setAttribute('aria-expanded', 'false')); }
  function showMenu(items, x, y) {
    closeMenu();
    menu.replaceChildren();
    for (const item of items) {
      if (!item) { menu.append(document.createElement('hr')); continue; }
      const [label, action, shortcut, enabled = true] = item;
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'menuitem');
      button.disabled = !enabled;
      const name = document.createElement('span');
      name.textContent = label;
      button.append(name);
      if (shortcut) { const hint = document.createElement('kbd'); hint.textContent = shortcut; button.append(hint); }
      button.onclick = () => { closeMenu(); action(); };
      menu.append(button);
    }
    menu.hidden = false;
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.querySelector('button:not(:disabled)')?.focus();
  }

  function nextFreeSpot(point) {
    const p = { x: Math.round(point.x), y: Math.round(point.y) };
    while (data.nodes.some(k => Math.abs(k.x - p.x) < 190 && Math.abs(k.y - p.y) < 70)) p.y += 96;
    return p;
  }

  function create(parentId, position) {
    let createdId;
    run(async () => {
      const before = snapshot();
      const parent = node(parentId);
      if (parent) parent.collapsed = false;
      const spot = nextFreeSpot(position);
      const n = { id: uuid(), name: parent ? '分支主题' : '中心主题', parentId: parentId || null, x: spot.x, y: spot.y, color: parent?.color || 'neutral', note: '' };
      data.nodes.push(n);
      await persist(before);
      choose(n.id);
      createdId = n.id;
    }).then(() => { if (createdId) rename(createdId); });
  }

  function rename(id) {
    if (busy || editing) return;
    const n = node(id), card = [...nodeLayer.children].find(c => c.dataset.id === id);
    if (!n || !card) return;
    editing = id;
    const input = document.createElement('input');
    input.className = 'rename';
    input.maxLength = 100;
    input.value = n.name;
    input.setAttribute('aria-label', '节点名称');
    card.querySelector('.topic-label').replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = cancel => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      editing = null;
      if (!cancel && name && name !== n.name) change(() => node(id).name = name);
      else render();
      finishInteraction();
    };
    input.onkeydown = e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(false); }
      if (e.key === 'Escape') { e.preventDefault(); finish(true); }
    };
    input.onblur = () => finish(false);
  }

  // ==================== 全局模型服务商设置 ====================
  let currentProviderId = 'openai';
  let draftModels = [];

  function renderModelChips(models) {
    $('provider-models-preview').replaceChildren(
      ...models.slice(0, 40).map(m => {
        const span = document.createElement('span');
        span.className = 'model-chip';
        span.textContent = m;
        return span;
      })
    );
    $('provider-models-status').textContent = models.length ? `已获取 ${models.length} 个可用模型` : '尚未拉取模型列表（也可在 AI 节点直接手填模型名）';
  }

  function populateProviderForm(id) {
    currentProviderId = id;
    const existing = providersCache.find(p => p.id === id);
    if (existing) {
      $('provider-name').value = existing.name;
      $('provider-protocol').value = existing.protocol || 'openai';
      $('provider-base-url').value = existing.baseUrl;
      $('provider-api-key').value = '';
      $('provider-api-key').placeholder = existing.hasKey ? '已加密保存（留空保持不变，输入新值可更新）' : '填写 API Key（本地免密服务可留空）';
      $('provider-clear-key').disabled = !existing.hasKey;
      $('provider-delete').disabled = Boolean(existing.builtin);
      draftModels = [...(existing.models || [])];
    } else {
      $('provider-name').value = '';
      $('provider-protocol').value = 'openai';
      $('provider-base-url').value = '';
      $('provider-api-key').value = '';
      $('provider-api-key').placeholder = '填写 API Key';
      $('provider-clear-key').disabled = true;
      $('provider-delete').disabled = true;
      draftModels = [];
    }
    renderModelChips(draftModels);
  }

  function rebuildProviderSelect(selectedId) {
    const sel = $('provider-select');
    sel.replaceChildren(
      ...providersCache.map(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name + (p.hasKey ? '（已配密钥）' : '');
        return opt;
      }),
      Object.assign(document.createElement('option'), { value: '__new__', textContent: '+ 新增自定义服务商…' })
    );
    sel.value = selectedId && (selectedId === '__new__' || providersCache.some(p => p.id === selectedId))
      ? selectedId
      : (providersCache[0]?.id || '__new__');
    populateProviderForm(sel.value === '__new__' ? '' : sel.value);
  }

  async function openProviderSettings(preferId = null) {
    await loadProviders();
    rebuildProviderSelect(preferId || providersCache[0]?.id);
    if (!$('provider-dialog').open) $('provider-dialog').showModal();
    $('provider-name').focus();
  }

  $('provider-select').onchange = () => populateProviderForm($('provider-select').value === '__new__' ? '' : $('provider-select').value);
  $('provider-cancel').onclick = () => $('provider-dialog').close();

  $('provider-fetch-models').onclick = () => run(async () => {
    $('provider-models-status').textContent = '正在获取模型列表…';
    const result = await call(window.studio.providersModels({
      providerId: currentProviderId || undefined,
      protocol: $('provider-protocol').value,
      baseUrl: $('provider-base-url').value.trim(),
      apiKey: $('provider-api-key').value.trim() || undefined
    }));
    draftModels = result.models || [];
    await loadProviders();
    renderModelChips(draftModels);
    if ($('ai-dialog').open) refreshAiProviderDropdown($('ai-provider').value);
    toast(`已获取 ${draftModels.length} 个模型`);
  });

  $('provider-clear-key').onclick = () => run(async () => {
    if (!currentProviderId) return;
    const saved = await call(window.studio.providersSave({
      id: currentProviderId,
      name: $('provider-name').value.trim(),
      protocol: $('provider-protocol').value,
      baseUrl: $('provider-base-url').value.trim(),
      clearKey: true
    }));
    providersCache = saved.providers;
    rebuildProviderSelect(currentProviderId);
    toast('已清空该服务商的保存密钥');
  });

  $('provider-delete').onclick = () => run(async () => {
    if (!currentProviderId) return;
    const res = await call(window.studio.providersRemove(currentProviderId));
    providersCache = res.providers;
    rebuildProviderSelect(providersCache[0]?.id);
    if ($('ai-dialog').open) refreshAiProviderDropdown();
    render();
    toast('已删除自定义服务商');
  });

  $('provider-form').onsubmit = e => {
    e.preventDefault();
    run(async () => {
      const saved = await call(window.studio.providersSave({
        id: currentProviderId || undefined,
        name: $('provider-name').value.trim(),
        protocol: $('provider-protocol').value,
        baseUrl: $('provider-base-url').value.trim(),
        apiKey: $('provider-api-key').value.trim() || undefined,
        models: draftModels
      }));
      providersCache = saved.providers;
      rebuildProviderSelect(saved.provider.id);
      if ($('ai-dialog').open) refreshAiProviderDropdown(saved.provider.id);
      render();
      $('provider-dialog').close();
      toast('模型服务商已保存');
    });
  };

  // ==================== AI 节点配置（仅提供商 + 模型 + 模型参数） ====================
  let aiDraft = null, aiSubmitting = false;

  function refreshAiModelDropdown(providerId, currentModel = '') {
    const provider = providersCache.find(p => p.id === providerId);
    const models = provider?.models || [];
    const sel = $('ai-model-select');
    sel.replaceChildren(
      Object.assign(document.createElement('option'), {
        value: '',
        textContent: models.length ? `-- 从 ${models.length} 个已拉取模型中选择 --` : '-- 暂无缓存列表（可点右侧刷新或下方手填） --'
      }),
      ...models.map(m => Object.assign(document.createElement('option'), { value: m, textContent: m }))
    );
    if (currentModel && models.includes(currentModel)) sel.value = currentModel;
    else sel.value = '';
  }

  function refreshAiProviderDropdown(preferProviderId = null) {
    const sel = $('ai-provider');
    sel.replaceChildren(...providersCache.map(p => Object.assign(document.createElement('option'), {
      value: p.id,
      textContent: p.name
    })));
    const target = preferProviderId && providersCache.some(p => p.id === preferProviderId)
      ? preferProviderId
      : (providersCache[0]?.id || 'openai');
    sel.value = target;
    refreshAiModelDropdown(target, $('ai-model').value.trim());
  }

  function connectedInputsFor(aiId) {
    if (!aiId) return [];
    return data.edges
      .filter(e => e.target === aiId && e.targetPort === 'input')
      .map(e => node(e.source))
      .filter(n => n && n.kind === 'input');
  }

  function openAiDialog(point, existing = null) {
    run(async () => {
      await loadProviders();
      aiDraft = { point, existing };
      const cfg = M.defaultAiConfig(existing?.aiConfig || { providerId: providersCache[0]?.id || 'openai' });
      $('ai-dialog-title').textContent = existing ? '配置 AI 节点（提供商 · 模型 · 参数）' : '新建 AI 节点';
      $('ai-node-name').value = existing?.name || 'AI 节点';
      $('ai-model').value = cfg.model || '';
      refreshAiProviderDropdown(cfg.providerId);
      $('ai-temperature').value = cfg.temperature ?? '';
      $('ai-top-p').value = cfg.topP ?? '';
      $('ai-max-tokens').value = cfg.maxTokens ?? '';
      $('ai-reasoning').value = cfg.reasoningEffort || '';
      $('ai-timeout').value = cfg.timeoutSeconds ?? 120;

      const inputs = connectedInputsFor(existing?.id);
      $('ai-connected-summary').textContent = inputs.length
        ? `已连入 ${inputs.length} 个输入节点：${inputs.map(i => `${i.name}（${M.roleLabels[i.inputRole] || '文本'}）`).join('、')}。输出限定为 HTML 或 Markdown 文档。`
        : '任务说明、提示词与文本内容均作为独立输入节点连入；AI 节点内部仅保存提供商、模型及模型参数。';

      $('ai-dialog').showModal();
      $('ai-node-name').focus();
      $('ai-node-name').select();
    });
  }

  $('ai-provider').onchange = () => refreshAiModelDropdown($('ai-provider').value, $('ai-model').value.trim());
  $('ai-model-select').onchange = () => { if ($('ai-model-select').value) $('ai-model').value = $('ai-model-select').value; };
  $('ai-manage-providers').onclick = () => openProviderSettings($('ai-provider').value);
  $('ai-refresh-models').onclick = () => run(async () => {
    const providerId = $('ai-provider').value;
    const result = await call(window.studio.providersModels({ providerId }));
    await loadProviders();
    refreshAiModelDropdown(providerId, $('ai-model').value.trim() || result.models?.[0] || '');
    if (!$('ai-model').value.trim() && result.models?.[0]) $('ai-model').value = result.models[0];
    toast(`已刷新 ${result.models.length} 个模型`);
  });
  $('ai-cancel').onclick = () => $('ai-dialog').close();

  $('ai-form').onsubmit = e => {
    e.preventDefault();
    if (!aiDraft || aiSubmitting) return;
    const name = $('ai-node-name').value.trim();
    if (!name) return;
    const parseOptNum = raw => raw.trim() === '' ? null : Number(raw);
    const parseOptInt = raw => raw.trim() === '' ? null : Number.parseInt(raw, 10);

    aiSubmitting = true;
    run(async () => {
      const aiConfig = M.validateAiConfig({
        providerId: $('ai-provider').value,
        model: $('ai-model').value.trim(),
        temperature: parseOptNum($('ai-temperature').value),
        topP: parseOptNum($('ai-top-p').value),
        maxTokens: parseOptInt($('ai-max-tokens').value),
        reasoningEffort: $('ai-reasoning').value,
        timeoutSeconds: parseOptInt($('ai-timeout').value) ?? 120
      });
      const before = snapshot();
      if (aiDraft.existing) {
        const target = node(aiDraft.existing.id);
        target.name = name;
        target.aiConfig = aiConfig;
      } else {
        const spot = nextFreeSpot(aiDraft.point);
        const created = { id: uuid(), kind: 'ai', name, parentId: null, x: spot.x, y: spot.y, color: 'purple', aiConfig };
        data.nodes.push(created);
        choose(created.id);
      }
      await persist(before);
      $('ai-dialog').close();
      if (!aiDraft.existing) fit();
    }).finally(() => { aiSubmitting = false; });
  };

  // ==================== 输入节点（任务说明 / 提示词 / 文本素材） ====================
  let inputDraft = null;
  const roleDefaultTitles = { task: '任务说明', prompt: '系统提示词', text: '文本素材' };
  const roleCaptions = {
    task: '任务说明内容（描述目标与输出要求）',
    prompt: '提示词内容（角色设定、风格规范或约束）',
    text: '输入文本内容（资料、代码或原始文档）'
  };

  function updateInputCharCount() {
    $('input-char-count').textContent = $('input-content').value.length + ' 字';
  }

  function openInputDialog(role = 'task', point = { x: 0, y: 0 }, existing = null) {
    inputDraft = { point, existing };
    const effectiveRole = M.inputRoles.includes(existing?.inputRole || role) ? (existing?.inputRole || role) : 'task';
    $('input-dialog-title').textContent = existing ? '编辑输入节点' : '新建输入节点';
    $('input-role').value = effectiveRole;
    $('input-caption').textContent = roleCaptions[effectiveRole];
    $('input-name').value = existing?.name || roleDefaultTitles[effectiveRole];
    $('input-content').value = existing?.content || '';
    updateInputCharCount();
    $('input-dialog').showModal();
    $('input-name').focus();
    $('input-name').select();
  }

  $('input-role').onchange = () => {
    const r = $('input-role').value;
    $('input-caption').textContent = roleCaptions[r] || '输入内容';
    if (!inputDraft?.existing && Object.values(roleDefaultTitles).includes($('input-name').value.trim())) {
      $('input-name').value = roleDefaultTitles[r];
    }
  };
  $('input-content').oninput = updateInputCharCount;
  $('input-cancel').onclick = () => $('input-dialog').close();
  $('input-import-file').onclick = () => run(async () => {
    const imported = await call(window.studio.importText({}));
    if (!imported) return;
    $('input-content').value = imported.content;
    if (!$('input-name').value.trim() || Object.values(roleDefaultTitles).includes($('input-name').value.trim())) {
      $('input-name').value = imported.name;
    }
    updateInputCharCount();
    toast('已导入文本文件：' + imported.fileName);
  });
  $('input-import-project').onclick = () => run(async () => {
    const imported = await call(window.studio.importProject({}));
    if (!imported) return;
    $('input-role').value = 'text';
    $('input-caption').textContent = roleCaptions.text;
    $('input-content').value = imported.content;
    if (!$('input-name').value.trim() || Object.values(roleDefaultTitles).includes($('input-name').value.trim())) {
      $('input-name').value = (imported.name + ' · 工程源码').slice(0, 100);
    }
    updateInputCharCount();
    toast('已导入工程源码：' + imported.includedCount + '/' + imported.fileCount + ' 个文件正文');
  });

  $('input-form').onsubmit = e => {
    e.preventDefault();
    if (!inputDraft || busy) return;
    const name = $('input-name').value.trim();
    const inputRole = $('input-role').value;
    const content = $('input-content').value;
    if (!name) return;
    run(async () => {
      const before = snapshot();
      if (inputDraft.existing) {
        const target = node(inputDraft.existing.id);
        target.name = name;
        target.inputRole = inputRole;
        target.content = content;
        // 同步更新连出边的角色端口与标签
        for (const edge of data.edges) {
          if (edge.source === target.id && node(edge.target)?.kind === 'ai') {
            Object.assign(edge, M.flowEdge(target, node(edge.target)));
          }
        }
      } else {
        const spot = nextFreeSpot(inputDraft.point);
        const colorMap = { task: 'orange', prompt: 'blue', text: 'green' };
        const created = { id: uuid(), kind: 'input', inputRole, name, content, parentId: null, x: spot.x, y: spot.y, color: colorMap[inputRole] || 'green' };
        data.nodes.push(created);
        choose(created.id);
      }
      await persist(before);
      $('input-dialog').close();
      if (!inputDraft.existing) fit();
    });
  };

  // ==================== AI 运行生成与手动新建 HTML/Markdown 输出 ====================
  function connectedOutputFor(aiId, map = data) {
    const edge = map.edges.find(item => item.source === aiId && item.sourcePort === 'output');
    const target = edge && map.nodes.find(item => item.id === edge.target);
    return target?.kind === 'html' || target?.kind === 'markdown' ? target : null;
  }

  function addFlowEdge(map, sourceId, targetId) {
    const source = map.nodes.find(n => n.id === sourceId), target = map.nodes.find(n => n.id === targetId);
    if (source?.kind === 'ai' && (target?.kind === 'html' || target?.kind === 'markdown') && connectedOutputFor(sourceId, map)) {
      throw new Error('每个 AI 节点只能连接一个输出节点；请先断开原输出。');
    }
    const edge = M.flowEdge(source, target);
    map.edges.push({ id: uuid(), source: sourceId, target: targetId, ...edge });
  }

  function runAiNode(aiId, outputFormat) {
    run(async () => {
      const aiNode = node(aiId);
      if (!aiNode || aiNode.kind !== 'ai') return;
      const existingOutput = connectedOutputFor(aiId);
      const effectiveFormat = existingOutput?.kind === 'markdown' ? 'markdown' : existingOutput?.kind === 'html' ? 'html' : outputFormat;
      const inputs = connectedInputsFor(aiId).map(n => ({
        role: n.inputRole,
        name: n.name,
        content: n.content
      }));
      if (!inputs.length) {
        throw new Error('请先将至少一个输入节点（任务说明、提示词或文本内容）连接到该 AI 节点。');
      }
      const suffix = effectiveFormat === 'markdown' ? ' · Markdown' : ' · HTML 页面';
      const outName = existingOutput?.name || (aiNode.name + suffix).slice(0, 100);
      toast('正在调用模型 ' + (aiNode.aiConfig?.model || '') + ' ' + (existingOutput ? '更新' : '生成') + ' ' + (effectiveFormat === 'markdown' ? 'Markdown' : 'HTML') + '…');
      const generated = await call(window.studio.runAi({
        name: outName,
        outputFormat: effectiveFormat,
        aiConfig: aiNode.aiConfig,
        inputs,
        ...(existingOutput?.kind === 'html' ? { targetPageId: existingOutput.pageId } : {})
      }));
      const before = snapshot();
      if (existingOutput) {
        if (existingOutput.kind === 'markdown') existingOutput.content = generated.content;
        existingOutput.name = generated.name;
        await persist(before);
        choose(existingOutput.id);
        toast(existingOutput.kind === 'markdown' ? '已更新 Markdown 输出文档' : '已更新已连接的 HTML 页面');
        return;
      }
      const spot = nextFreeSpot({ x: aiNode.x + 280, y: aiNode.y });
      const outNode = generated.outputFormat === 'html'
        ? { id: uuid(), kind: 'html', name: generated.name, pageId: generated.pageId, parentId: null, x: spot.x, y: spot.y, color: 'blue' }
        : { id: uuid(), kind: 'markdown', name: generated.name, content: generated.content, parentId: null, x: spot.x, y: spot.y, color: 'neutral' };
      data.nodes.push(outNode);
      addFlowEdge(data, aiNode.id, outNode.id);
      await persist(before);
      choose(outNode.id);
      fit();
      toast(outputFormat === 'markdown' ? 'Markdown 文档已生成' : 'HTML 页面已生成，右键可在 HTML Editor 中编辑');
    });
  }

  let manualHtmlSourceId = null, manualHtmlPoint = null;
  function openManualHtmlDialog(sourceAiNode = null, point = null) {
    if (sourceAiNode && connectedOutputFor(sourceAiNode.id)) { toast('该 AI 节点已有输出，请直接运行以更新现有输出。'); return; }
    manualHtmlSourceId = sourceAiNode?.id || null;
    manualHtmlPoint = point;
    $('manual-html-name').value = sourceAiNode ? (sourceAiNode.name + ' · HTML 页面').slice(0, 100) : 'HTML 页面';
    $('manual-html-text').value = '';
    $('manual-html-dialog').showModal();
    $('manual-html-name').focus();
    $('manual-html-name').select();
  }
  $('manual-html-cancel').onclick = () => $('manual-html-dialog').close();
  $('manual-html-form').onsubmit = e => {
    e.preventDefault();
    if (busy) return;
    const name = $('manual-html-name').value.trim();
    const html = $('manual-html-text').value;
    if (!name) return;
    run(async () => {
      const pageId = await call(window.studio.createOutput({ name, html }));
      const before = snapshot();
      const src = node(manualHtmlSourceId);
      const spot = nextFreeSpot(src ? { x: src.x + 280, y: src.y } : (manualHtmlPoint || { x: 300, y: 120 }));
      const outNode = { id: uuid(), kind: 'html', name, pageId, parentId: null, x: spot.x, y: spot.y, color: 'blue' };
      data.nodes.push(outNode);
      if (src) addFlowEdge(data, src.id, outNode.id);
      await persist(before);
      $('manual-html-dialog').close();
      choose(outNode.id);
      fit();
    });
  };

  // ==================== Markdown 输出文档（预览 + 编辑 + 导出 .md） ====================
  let mdTargetId = null, mdSourceAiId = null, mdPoint = null;

  function setMdMode(mode) {
    $('md-workspace').dataset.mode = mode;
    document.querySelectorAll('[data-md-mode]').forEach(btn => btn.classList.toggle('active', btn.dataset.mdMode === mode));
    if (mode !== 'edit') $('md-preview').innerHTML = MD.renderMarkdown($('md-source').value);
  }

  function openMarkdownDialog(existingNode = null, sourceAiNode = null, point = null) {
    if (sourceAiNode && connectedOutputFor(sourceAiNode.id)) { toast('该 AI 节点已有输出，请直接运行以更新现有输出。'); return; }
    mdTargetId = existingNode?.id || null;
    mdSourceAiId = sourceAiNode?.id || null;
    mdPoint = point;
    $('md-name').value = existingNode?.name || (sourceAiNode ? (sourceAiNode.name + ' · Markdown').slice(0, 100) : 'Markdown 文档');
    $('md-source').value = existingNode?.content || '';
    setMdMode(existingNode?.content ? 'preview' : 'split');
    $('markdown-dialog').showModal();
    (existingNode ? $('md-name') : $('md-source')).focus();
  }

  document.querySelectorAll('[data-md-mode]').forEach(btn => {
    btn.onclick = () => setMdMode(btn.dataset.mdMode);
  });
  $('md-source').oninput = () => {
    if ($('md-workspace').dataset.mode !== 'edit') {
      $('md-preview').innerHTML = MD.renderMarkdown($('md-source').value);
    }
  };
  $('md-cancel').onclick = () => $('markdown-dialog').close();
  $('md-export').onclick = () => run(async () => {
    const res = await call(window.studio.exportMarkdown({
      name: $('md-name').value.trim() || '文档',
      content: $('md-source').value
    }));
    if (res?.exported) toast('已导出 Markdown：' + res.path);
  });
  $('markdown-form').onsubmit = e => {
    e.preventDefault();
    if (busy) return;
    const name = $('md-name').value.trim();
    const content = $('md-source').value;
    if (!name) return;
    run(async () => {
      const before = snapshot();
      if (mdTargetId && node(mdTargetId)) {
        Object.assign(node(mdTargetId), { name, content });
      } else {
        const src = node(mdSourceAiId);
        const spot = nextFreeSpot(src ? { x: src.x + 280, y: src.y } : (mdPoint || { x: 300, y: 120 }));
        const created = { id: uuid(), kind: 'markdown', name, content, parentId: null, x: spot.x, y: spot.y, color: 'neutral' };
        data.nodes.push(created);
        if (src) addFlowEdge(data, src.id, created.id);
        choose(created.id);
      }
      await persist(before);
      $('markdown-dialog').close();
      if (!mdTargetId) fit();
    });
  };

  function exportMarkdownNode(id) {
    run(async () => {
      const n = node(id);
      if (!n || n.kind !== 'markdown') return;
      const res = await call(window.studio.exportMarkdown({ name: n.name, content: n.content }));
      if (res?.exported) toast('已导出 Markdown：' + res.path);
    });
  }

  // ==================== 通用节点操作与菜单 ====================
  function properties() {
    const n = one();
    if (!n) return;
    if (n.kind === 'ai') { openAiDialog(n, n); return; }
    if (n.kind === 'input') { openInputDialog(n.inputRole, n, n); return; }
    if (n.kind === 'markdown') { openMarkdownDialog(n); return; }
    $('properties').dataset.id = n.id;
    $('node-name').value = n.name;
    $('node-color').value = n.color || 'neutral';
    $('node-note').value = n.note || '';
    $('properties').showModal();
    $('node-name').focus();
  }
  $('properties-cancel').onclick = () => $('properties').close();
  $('properties-form').onsubmit = e => {
    e.preventDefault();
    const id = $('properties').dataset.id, name = $('node-name').value.trim(), color = $('node-color').value, note = $('node-note').value;
    if (!name) return;
    change(() => Object.assign(node(id), { name, color, ...(node(id).kind ? {} : { note }) }));
    $('properties').close();
  };
  function erase() {
    const ids = [...selected], edgeId = selectedEdge;
    change(map => {
      if (edgeId) { map.edges = map.edges.filter(e => e.id !== edgeId); selectedEdge = null; }
      else M.remove(map, ids);
    });
  }
  function undo(redo = false) {
    run(async () => {
      const from = redo ? future : history, to = redo ? history : future;
      if (!from.length) return;
      const before = snapshot(), target = from.at(-1);
      data = { ...M.clone(target), revision: data.revision };
      await persist(before, false);
      from.pop();
      to.push(before);
    });
  }
  function connect(source, target) {
    if (!source || source === target) return;
    change(map => {
      if (map.edges.some(e => [e.source, e.target].includes(source) && [e.source, e.target].includes(target))) return;
      addFlowEdge(map, source, target);
    });
  }
  function beginLink(id) { linkSource = id; surface.classList.add('linking'); toast('点击目标节点建立连线，Esc 取消'); }
  function cancelLink() { linkSource = null; surface.classList.remove('linking'); drawEdges(); }

  function openHtml(id) {
    run(async () => {
      const original = node(id);
      if (!original) return;
      const result = await call(window.studio.openEditor(original.pageId ? { action: 'open', nodeId: original.pageId } : { action: 'new', name: original.name }));
      if (result.status !== 'ready') return;
      if (!original.pageId) {
        const pages = await call(window.studio.libraryList());
        const page = pages.find(p => p.path === result.path);
        if (page) { const before = snapshot(); node(id).pageId = page.id; await persist(before); }
      }
      await sync();
    });
  }
  function exportPages() {
    return run(async () => {
      const value = await call(window.studio.bundleSnapshot(null));
      const rendered = await call(window.studio.renderItems(value.nodes.map(n => ({ id: n.id, project: n.project }))));
      const result = await call(window.studio.bundleExport({ selectedId: null, snapshotHash: value.snapshotHash, pages: rendered.map(n => n.page) }));
      if (result) toast('HTML 工程包已保存');
    });
  }

  function menuItems(kind, point = { x: 160, y: 140 }) {
    const n = one(), has = Boolean(n), canDelete = selected.size > 0 || Boolean(selectedEdge);
    const common = [['撤销', () => undo(), 'Ctrl Z', history.length > 0], ['重做', () => undo(true), 'Ctrl Shift Z', future.length > 0], null, ['删除所选', erase, 'Delete', canDelete]];
    if (kind === 'file') return [
      ['打开思维导图…', () => run(async () => { const value = await call(window.studio.mindmapImport()); if (!value) return; const before = snapshot(); data = { ...value, revision: data.revision }; await persist(before); fit(); })],
      ['保存副本…', () => run(async () => { const result = await call(window.studio.mindmapExport(data)); data = result.document; if (result.exported) toast('思维导图已保存'); })], null,
      ['打开 HTML 页面…', () => run(async () => { await call(window.studio.openEditor({ action: 'file' })); await sync(); fit(); })],
      ['导入 HTML 工程包…', () => run(async () => { await call(window.studio.bundleImport()); await sync(); fit(); })],
      ['导出 HTML 工程包…', exportPages]
    ];
    if (kind === 'edit') return [...common, null, ['全选', () => { selected = new Set(M.visible(data).map(n => n.id)); selection(); }, 'Ctrl A'], ['自动整理', () => change(M.arrange).then(fit)], ['断开父级连接', () => change(() => n.parentId = null), null, has && Boolean(n.parentId)]];
    if (kind === 'properties') return [
      ['节点属性 / 配置…', properties, null, has],
      ['重命名', () => rename(n.id), 'F2', has],
      ['折叠 / 展开分支', () => change(() => n.collapsed = !n.collapsed), null, has && !n.kind], null,
      ['编辑 HTML 页面', () => openHtml(n.id), null, has && Boolean(n.pageId)],
      ['查看 / 编辑 Markdown…', () => openMarkdownDialog(n), null, has && n.kind === 'markdown']
    ];
    if (kind === 'view') return [['适应画布', fit, 'Ctrl 0'], ['实际大小', () => setZoom(1), 'Ctrl 1'], ['放大', () => setZoom(zoom * 1.2), 'Ctrl +'], ['缩小', () => setZoom(zoom / 1.2), 'Ctrl −'], null, ['展开全部', () => change(map => map.nodes.forEach(n => n.collapsed = false))], ['重新载入', () => run(sync)], null, ['操作说明', () => toast('输入节点（任务说明/提示词/文本）连入 AI 节点 → 运行生成 HTML 或 Markdown 输出文档')]];
    if (kind === 'ai') return [
      ['模型服务商设置…', () => openProviderSettings()],
      null,
      ['新建任务说明输入…', () => openInputDialog('task', world(innerWidth * 0.28, innerHeight * 0.4))],
      ['新建提示词输入…', () => openInputDialog('prompt', world(innerWidth * 0.28, innerHeight * 0.52))],
      ['新建文本内容输入…', () => openInputDialog('text', world(innerWidth * 0.28, innerHeight * 0.64))],
      ['新建 AI 节点…', () => openAiDialog(world(innerWidth * 0.52, innerHeight * 0.48))],
      null,
      ['新建 HTML 输出节点…', () => openManualHtmlDialog(null, world(innerWidth * 0.76, innerHeight * 0.44))],
      ['新建 Markdown 输出节点…', () => openMarkdownDialog(null, null, world(innerWidth * 0.76, innerHeight * 0.58))]
    ];

    if (selectedEdge && !has) return [['删除关系连线', erase], null, ...common.slice(0, 2)];

    if (has) {
      if (n.kind === 'ai') {
        const existingOutput = connectedOutputFor(n.id);
        return [
          ...(existingOutput
            ? [['运行并更新已连接的 ' + (existingOutput.kind === 'markdown' ? 'Markdown' : 'HTML') + ' 输出', () => runAiNode(n.id, existingOutput.kind)]]
            : [['运行生成 HTML 页面', () => runAiNode(n.id, 'html')], ['运行生成 Markdown 文档', () => runAiNode(n.id, 'markdown')]]),
          null,
          ['配置模型与参数…', () => openAiDialog(n, n)],
          ['连接到…', () => beginLink(n.id)],
          null,
          ['手动新建 HTML 输出…', () => openManualHtmlDialog(n)],
          ['手动新建 Markdown 输出…', () => openMarkdownDialog(null, n)],
          null,
          ['重命名', () => rename(n.id), 'F2'],
          ['删除所选', erase, 'Delete']
        ];
      }
      if (n.kind === 'input') {
        return [
          ['编辑输入内容…', () => openInputDialog(n.inputRole, n, n)],
          ['连接到…', () => beginLink(n.id)],
          null,
          ['重命名', () => rename(n.id), 'F2'],
          ['删除所选', erase, 'Delete']
        ];
      }
      if (n.kind === 'markdown') {
        return [
          ['查看 / 编辑 Markdown…', () => openMarkdownDialog(n)],
          ['导出 Markdown (.md)…', () => exportMarkdownNode(n.id)],
          null,
          ['重命名', () => rename(n.id), 'F2'],
          ['删除所选', erase, 'Delete']
        ];
      }
      if (n.kind === 'html') {
        return [
          ['编辑 HTML 页面', () => openHtml(n.id)],
          null,
          ['重命名', () => rename(n.id), 'F2'],
          ['删除所选', erase, 'Delete']
        ];
      }
      return [
        ...(n.pageId ? [['编辑 HTML 页面', () => openHtml(n.id)]] : []),
        ['新建子主题', () => create(n.id, { x: n.x + 260, y: n.y })],
        ['新建同级主题', () => create(n.parentId, { x: n.x, y: n.y + 100 })],
        null,
        ['重命名', () => rename(n.id), 'F2'],
        ['节点属性…', properties],
        ['连接到…', () => beginLink(n.id)],
        ['折叠 / 展开分支', () => change(() => n.collapsed = !n.collapsed)],
        ['断开父级连接', () => change(() => n.parentId = null), null, Boolean(n.parentId)],
        null,
        ...(!n.pageId ? [['打开 HTML 编辑器', () => openHtml(n.id)]] : []),
        ['删除所选', erase, 'Delete']
      ];
    }

    return [
      ['新建主题', () => create(null, point)],
      null,
      ['新建输入节点（任务说明）…', () => openInputDialog('task', point)],
      ['新建输入节点（提示词）…', () => openInputDialog('prompt', point)],
      ['新建输入节点（文本内容）…', () => openInputDialog('text', point)],
      ['新建 AI 节点…', () => openAiDialog(point)],
      null,
      ['新建 HTML 输出节点…', () => openManualHtmlDialog(null, point)],
      ['新建 Markdown 输出节点…', () => openMarkdownDialog(null, null, point)],
      null,
      ['模型服务商设置…', () => openProviderSettings()],
      null,
      ...common,
      ['适应画布', fit, 'Ctrl 0']
    ];
  }

  document.querySelectorAll('[data-menu]').forEach(button => button.onclick = () => {
    const active = button.getAttribute('aria-expanded') === 'true';
    closeMenu();
    if (active) return;
    const r = button.getBoundingClientRect();
    showMenu(menuItems(button.dataset.menu), r.left, r.bottom + 4);
    button.setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu,[data-menu]')) closeMenu(); });
  surface.addEventListener('contextmenu', e => {
    e.preventDefault();
    if (busy || editing) return;
    const card = e.target.closest('.topic'), edge = e.target.closest('[data-edge]');
    if (card) { if (!selected.has(card.dataset.id)) choose(card.dataset.id); }
    else if (edge) { selected.clear(); selectedEdge = edge.dataset.edge; selection(); }
    else choose(null);
    showMenu(menuItems('context', world(e.clientX, e.clientY)), e.clientX, e.clientY);
  });
  menu.onkeydown = e => {
    const buttons = [...menu.querySelectorAll('button:not(:disabled)')], i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    if (e.key === 'Escape') { closeMenu(); surface.focus(); }
  };
  document.querySelectorAll('[data-window]').forEach(button => button.onclick = () => run(() => call(window.studio.windowAction(button.dataset.window))));
  window.studio.onWindowState(state => document.querySelector('[data-window=maximize]').setAttribute('aria-label', state.maximized ? '还原窗口' : '最大化'));
  surface.addEventListener('wheel', e => {
    if (editing) return;
    e.preventDefault();
    const r = surface.getBoundingClientRect();
    setZoom(zoom * Math.exp(-e.deltaY * .0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  StudioSelection.install({
    surface,
    active: () => !busy && !editing && !gesture && !linkSource && !document.querySelector('dialog[open]'),
    canStart: e => !e.target.closest('.topic,[data-edge]'),
    selected: () => [...selected],
    candidates: () => [...nodeLayer.children].map(c => ({ item: c.dataset.id, rect: c.getBoundingClientRect() })),
    select: ids => { selected = new Set(ids); selectedEdge = null; selection(); },
    click: () => choose(null),
    escape: () => { closeMenu(); choose(null); },
    pan: { start: () => ({ tx, ty }), move: (dx, dy, start) => { tx = start.tx + dx; ty = start.ty + dy; transform(); } }
  });
  surface.addEventListener('pointerdown', e => {
    if (busy || editing || e.button !== 0 || space) return;
    const card = e.target.closest('.topic');
    if (!card || e.target.closest('.fold')) return;
    e.preventDefault();
    surface.focus();
    const id = card.dataset.id;
    if (linkSource) { const source = linkSource; cancelLink(); connect(source, id); return; }
    if (e.target.closest('.port')) { gesture = { type: 'link', id, startX: e.clientX, startY: e.clientY }; surface.classList.add('linking'); surface.setPointerCapture(e.pointerId); }
    else {
      if (e.ctrlKey || e.metaKey || e.shiftKey) { choose(id, true); return; }
      if (!selected.has(id)) choose(id);
      const moving = new Set();
      for (const sid of selected) for (const child of M.descendants(data, sid)) moving.add(child);
      gesture = { type: 'move', id, before: snapshot(), moving, startX: e.clientX, startY: e.clientY, moved: false };
    }
  });
  surface.addEventListener('pointermove', e => {
    if (!gesture) return;
    const p = world(e.clientX, e.clientY);
    if (gesture.type === 'link') {
      drawEdges();
      const n = node(gesture.id);
      svg.append(svgElement('path', { class: 'ghost-line', d: 'M ' + (n.x + 184) + ' ' + (n.y + height(n.id) / 2) + ' L ' + p.x + ' ' + p.y }));
      return;
    }
    const dx = (e.clientX - gesture.startX) / zoom, dy = (e.clientY - gesture.startY) / zoom;
    if (Math.hypot(dx, dy) < 3 && !gesture.moved) return;
    if (!gesture.moved) { gesture.moved = true; try { surface.setPointerCapture(e.pointerId); } catch {} }
    for (const origin of gesture.before.nodes) {
      if (gesture.moving.has(origin.id)) {
        const n = node(origin.id);
        n.x = origin.x + dx;
        n.y = origin.y + dy;
        const el = [...nodeLayer.children].find(c => c.dataset.id === n.id);
        if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
      }
    }
    const movingFlow = [...gesture.moving].some(mid => Boolean(node(mid)?.kind));
    gesture.target = movingFlow ? null : M.visible(data).find(n => !n.kind && !gesture.moving.has(n.id) && p.x >= n.x && p.x <= n.x + 184 && p.y >= n.y && p.y <= n.y + height(n.id))?.id;
    for (const el of nodeLayer.children) el.classList.toggle('drop-target', el.dataset.id === gesture.target);
    drawEdges();
  });
  surface.addEventListener('pointerup', e => {
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    if (surface.hasPointerCapture(e.pointerId)) surface.releasePointerCapture(e.pointerId);
    if (g.type === 'link') {
      surface.classList.remove('linking');
      const p = world(e.clientX, e.clientY);
      const target = M.visible(data).find(n => n.id !== g.id && p.x >= n.x && p.x <= n.x + 184 && p.y >= n.y && p.y <= n.y + height(n.id));
      if (target) connect(g.id, target.id);
      else drawEdges();
    } else if (g.moved) run(async () => {
      if (g.target) {
        const parent = node(g.target);
        parent.collapsed = false;
        const roots = [...selected].filter(id => ![...selected].some(other => other !== id && M.descendants(data, other).has(id)));
        for (const id of roots) {
          const n = node(id), branch = M.descendants(data, id), x = parent.x + 260;
          let y = parent.y;
          while (data.nodes.some(k => !branch.has(k.id) && Math.abs(k.x - x) < 190 && Math.abs(k.y - y) < 70)) y += 100;
          const dx = x - n.x, dy = y - n.y;
          n.parentId = parent.id;
          for (const child of data.nodes) if (branch.has(child.id)) { child.x += dx; child.y += dy; }
        }
      }
      try { M.validate(data); } catch (error) { data = g.before; render(); throw error; }
      await persist(g.before);
    });
    if (g.type === 'move' && !g.moved) choose(g.id);
    finishInteraction();
  });
  function cancelGesture() { if (!gesture) return; if (gesture.before) data = gesture.before; gesture = null; surface.classList.remove('linking'); render(); finishInteraction(); }
  surface.addEventListener('pointercancel', cancelGesture);
  surface.addEventListener('lostpointercapture', cancelGesture);
  window.addEventListener('blur', () => { space = false; cancelGesture(); });
  document.addEventListener('keydown', e => {
    if (e.target.closest('input,textarea,select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') space = true;
    if (e.key === 'Escape') { cancelGesture(); cancelLink(); closeMenu(); return; }
    if (!menu.hidden || busy) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(e.shiftKey); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); undo(true); }
    else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selected = new Set(M.visible(data).map(n => n.id)); selection(); }
    else if (mod && e.key === '0') { e.preventDefault(); fit(); }
    else if (mod && e.key === '1') { e.preventDefault(); setZoom(1); }
    else if (mod && ['+', '=', '-'].includes(e.key)) { e.preventDefault(); setZoom(zoom * (e.key === '-' ? 1 / 1.2 : 1.2)); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); run(() => toast('已自动保存')); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); erase(); }
    else if (e.key === 'F2' && one()) { e.preventDefault(); rename(one().id); }
    else if (e.key === 'Enter' && one()) {
      e.preventDefault();
      const cur = one();
      if (cur.kind === 'markdown') openMarkdownDialog(cur);
      else if (cur.pageId) openHtml(cur.id);
      else rename(cur.id);
    }
  });
  document.addEventListener('keyup', e => { if (e.code === 'Space') space = false; });
  window.studio.onKanbanChanged(requestRefresh);
  window.studio.onKanbanOffline(() => toast('HUB 已断开；思维导图仍可编辑，HTML 编辑器需重新连接。', true));
  window.studio.onKanbanMenu?.(action => {
    const field = document.activeElement?.closest?.('input,textarea');
    if (field) {
      if (action === 'select-all') field.select();
      else if (action === 'undo' || action === 'redo') document.execCommand(action);
      return;
    }
    if (busy || editing || document.querySelector('dialog[open]')) return;
    closeMenu();
    if (action === 'undo') undo(false);
    else if (action === 'redo') undo(true);
    else if (action === 'select-all') { selected = new Set(M.visible(data).map(n => n.id)); selection(); }
  });
  window.kanban = { state: () => M.clone(data), idle: () => queue, fit };
  run(async () => { await sync(); fit(); document.body.dataset.ready = 'true'; await call(window.studio.kanbanReady()); });
})();
