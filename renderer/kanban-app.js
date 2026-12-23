(() => {
  'use strict';
  const M = window.MindmapModel, MD = window.MarkdownView, R = window.OrthogonalRouter, $ = id => document.getElementById(id);
  const i18n = window.KanbanI18n.createTranslator('zh-CN');
  const t = (key, params) => i18n.t(key, params);
  const surface = $('map'), board = $('board'), nodeLayer = $('nodes'), svg = $('edges'), menu = $('menu');
  const nodeTooltip = $('node-tooltip'), wbSubnodeTooltip = $('wb-subnode-tooltip');
  let data = { ...M.empty(), revision: 0 }, selected = new Set(), selectedEdge = null;
  let providersCache = [], lastRouting = null, windowMaximized = false;
  let activeProjectFile = null, activeProjectName = null;
  const workingAi = new Set();
  let documentEpoch = 0;
  let zoom = 1, tx = 100, ty = 140, busy = false, gesture = null, linkSource = null, space = false;
  let history = [], future = [], queue = Promise.resolve(), toastTimer, editing = null, refreshPending = false;
  const uuid = () => crypto.randomUUID();
  const node = id => data.nodes.find(n => n.id === id);
  const one = () => selected.size === 1 ? node([...selected][0]) : null;

  async function call(promise) {
    const result = await promise;
    if (!result?.ok) throw new Error(result?.error || t('toast.operationFailed'));
    return result.data;
  }

  function logEntry(text, level = 'info') {
    const isError = level === true || level === 'error';
    const normalizedLevel = isError ? 'error' : (typeof level === 'string' && level ? level : 'info');
    const rows = $('console-rows'), row = document.createElement('div');
    const follow = rows.hidden || rows.scrollTop + rows.clientHeight >= rows.scrollHeight - 4;
    row.className = 'console-entry';
    row.dataset.level = normalizedLevel;
    const safe = String(text).replace(/Bearer\s+[^\s,;]+|\bsk-[a-zA-Z0-9_-]+/gi, t('console.redacted')).slice(0, 1500);
    const tag = isError ? 'ERROR' : (normalizedLevel === 'summary' || normalizedLevel === 'thought' ? 'THINK' : 'INFO');
    row.textContent = new Date().toLocaleTimeString() + '  ' + tag + '  ' + safe;
    rows.append(row);
    if (rows.childElementCount > 300) rows.firstChild.remove();
    $('console-summary').textContent = row.textContent.replace(/\s+/g, ' ');
    $('console-summary').dataset.level = row.dataset.level;
    if (follow) rows.scrollTop = rows.scrollHeight;
  }

  $('console-toggle').onclick = () => {
    const open = document.body.classList.toggle('console-open');
    $('console-rows').hidden = !open;
    $('console-toggle').setAttribute('aria-expanded', String(open));
    $('console-toggle').textContent = open ? 'Console ▾' : 'Console ▴';
    if (open) $('console-rows').scrollTop = $('console-rows').scrollHeight;
  };
  $('console-clear').onclick = () => {
    $('console-rows').replaceChildren();
    $('console-summary').textContent = t('console.empty');
    delete $('console-summary').dataset.level;
  };

  function toast(text, error = false) {
    logEntry(text, error);
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    $('toast').className = error ? 'error' : '';
    $('toast').hidden = false;
    if (!error) toastTimer = setTimeout(() => $('toast').hidden = true, 2800);
  }

  function run(fn, onError = error => toast(error.message, true)) {
    queue = queue.then(async () => {
      busy = true;
      try { return await fn(); }
      finally { busy = false; }
    }).catch(onError);
    return queue;
  }

  function snapshot() { return M.clone(data); }

  window.studio.onAgentRead(({ message, level }) => {
    const prefix = level === 'summary' ? t('console.prefixSummary') : level === 'thought' ? t('console.prefixThought') : t('console.prefixAgent');
    logEntry(prefix + message, level || 'info');
  });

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
  function transform() {
    board.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + zoom + ')';
    if (!nodeTooltip.hidden) {
      if (gesture || space || editing || linkSource || !hoveredNode) hideNodeTooltip();
      else showNodeTooltip(hoveredNode);
    }
  }
  function setZoom(value, x = surface.clientWidth / 2, y = surface.clientHeight / 2) {
    value = Math.max(.2, Math.min(2.5, value));
    tx = x - (x - tx) * value / zoom;
    ty = y - (y - ty) * value / zoom;
    zoom = value;
    transform();
  }

  function fit() {
    const nodes = M.visible(data);
    if (!nodes.length) { zoom = 1; tx = 80; ty = surface.clientHeight / 2 - 22; transform(); return; }
    const left = Math.min(...nodes.map(n => n.x)), top = Math.min(...nodes.map(n => n.y));
    const right = Math.max(...nodes.map(n => n.x + 184)), bottom = Math.max(...nodes.map(n => n.y + height(n.id)));
    const width = right - left, heightMax = bottom - top;
    zoom = Math.max(.2, Math.min(1.08, (surface.clientWidth - 110) / width, (surface.clientHeight - 96) / Math.max(76, heightMax)));
    tx = Math.max(52, (surface.clientWidth - width * zoom) / 2) - left * zoom;
    ty = Math.max(36, (surface.clientHeight - Math.max(76, heightMax) * zoom) / 2) - top * zoom;
    transform();
  }

  let hoveredNode = null, hoveredEdge = null;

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
    applyFocusSpotlight();
  }

  function svgElement(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  }

  function nodeMeta(n) {
    let depth = 0, cur = n, topBranch = n;
    const seen = new Set();
    while (cur?.parentId && !seen.has(cur.id)) {
      seen.add(cur.id);
      const p = node(cur.parentId);
      if (!p) break;
      topBranch = cur;
      cur = p;
      depth++;
    }
    const parent = n?.parentId ? node(n.parentId) : null;
    const side = !parent ? 'root' : 'right';
    const color = (n?.color && n.color !== 'neutral') ? n.color : (topBranch?.color || 'neutral');
    return { depth, side, color };
  }

  function height(id) { return [...nodeLayer.children].find(c => c.dataset.id === id)?.offsetHeight || 44; }

  function appendArrowDefs() {
    const defs = svgElement('defs', {});
    const mk = (id, fill) => {
      const marker = svgElement('marker', { id, viewBox: '0 0 10 10', refX: '8.5', refY: '5', markerWidth: '6.5', markerHeight: '6.5', orient: 'auto' });
      marker.append(svgElement('path', { d: 'M 0 1.5 L 9 5 L 0 8.5 z', fill }));
      return marker;
    };
    defs.append(mk('rel-arrow', '#7b8ba8'), mk('rel-arrow-active', '#526bd6'));
    svg.append(defs);
  }

  function drawEdges() {
    svg.replaceChildren();
    appendArrowDefs();
    const visibleNodes = M.visible(data);
    const visibleIds = new Set(visibleNodes.map(n => n.id));
    const visibleEdges = data.edges.filter(e => visibleIds.has(e.source) && visibleIds.has(e.target));
    const routed = R.routeMindmap(visibleNodes, visibleEdges, height);
    lastRouting = routed;

    for (const bp of routed.branchPaths) {
      const child = node(bp.childId);
      if (!child) continue;
      const meta = nodeMeta(child);
      svg.append(svgElement('path', {
        d: bp.d,
        class: 'branch' + (meta.depth === 1 ? ' trunk' : ''),
        'data-color': meta.color,
        'data-child': bp.childId,
        'data-parent': bp.parentId
      }));
    }

    const edgeById = new Map(visibleEdges.map(e => [e.id, e]));
    for (const rp of routed.relationshipPaths) {
      const edge = edgeById.get(rp.id);
      if (!edge) continue;
      const { d, mx, my } = rp;
      const hit = svgElement('path', { d, class: 'edge-hit', 'data-edge': edge.id });
      const path = svgElement('path', {
        d,
        class: 'relationship' + (selectedEdge === edge.id ? ' selected' : ''),
        'data-edge': edge.id,
        'marker-end': selectedEdge === edge.id ? 'url(#rel-arrow-active)' : 'url(#rel-arrow)'
      });
      for (const el of [hit, path]) {
        el.onclick = e => { e.stopPropagation(); selected.clear(); selectedEdge = edge.id; selection(); };
        el.onpointerenter = () => { hoveredEdge = edge.id; applyFocusSpotlight(); };
        el.onpointerleave = () => { if (hoveredEdge === edge.id) { hoveredEdge = null; applyFocusSpotlight(); } };
      }
      svg.append(hit, path);
      if (edge.label) {
        const text = svgElement('text', { x: mx, y: my, class: 'edge-label', 'text-anchor': 'middle', 'data-edge-label': edge.id });
        text.textContent = edge.label;
        svg.append(text);
      }
    }
  }

  function applyFocusSpotlight() {
    if (gesture || linkSource || editing) {
      surface.classList.remove('has-focus');
      return;
    }
    const focusId = (hoveredNode && node(hoveredNode)) ? hoveredNode : (selected.size === 1 ? [...selected][0] : null);
    const activeEdgeId = hoveredEdge || selectedEdge;
    if (!focusId && !activeEdgeId) {
      surface.classList.remove('has-focus');
      for (const card of nodeLayer.children) card.classList.remove('focus-keep', 'related-peer');
      for (const rel of svg.querySelectorAll('.relationship')) {
        const isSel = rel.dataset.edge === selectedEdge;
        rel.classList.toggle('active-rel', isSel);
        rel.setAttribute('marker-end', isSel ? 'url(#rel-arrow-active)' : 'url(#rel-arrow)');
      }
      for (const hit of svg.querySelectorAll('.edge-hit')) hit.classList.toggle('active-rel', hit.dataset.edge === selectedEdge);
      for (const lbl of svg.querySelectorAll('.edge-label')) lbl.classList.toggle('active-rel', lbl.dataset.edgeLabel === selectedEdge);
      return;
    }

    const keepNodes = new Set(), peerNodes = new Set(), keepBranchChildren = new Set(), activeRels = new Set();
    if (focusId && node(focusId)) {
      let cur = node(focusId);
      while (cur) {
        keepNodes.add(cur.id);
        if (cur.parentId) keepBranchChildren.add(cur.id);
        cur = cur.parentId ? node(cur.parentId) : null;
      }
      for (const descId of M.descendants(data, focusId)) {
        keepNodes.add(descId);
        if (descId !== focusId) keepBranchChildren.add(descId);
      }
      for (const edge of data.edges) {
        if (edge.source === focusId || edge.target === focusId) {
          activeRels.add(edge.id);
          const other = edge.source === focusId ? edge.target : edge.source;
          keepNodes.add(other);
          peerNodes.add(other);
        }
      }
    }
    if (activeEdgeId) {
      const e = data.edges.find(item => item.id === activeEdgeId);
      if (e) {
        activeRels.add(e.id);
        keepNodes.add(e.source);
        keepNodes.add(e.target);
        peerNodes.add(e.source);
        peerNodes.add(e.target);
      }
    }

    surface.classList.add('has-focus');
    for (const card of nodeLayer.children) {
      const cid = card.dataset.id;
      card.classList.toggle('focus-keep', keepNodes.has(cid));
      card.classList.toggle('related-peer', peerNodes.has(cid) && cid !== focusId);
    }
    for (const br of svg.querySelectorAll('.branch')) {
      br.classList.toggle('focus-keep', keepBranchChildren.has(br.dataset.child));
    }
    for (const rel of svg.querySelectorAll('.relationship')) {
      const on = activeRels.has(rel.dataset.edge);
      rel.classList.toggle('active-rel', on);
      rel.setAttribute('marker-end', on ? 'url(#rel-arrow-active)' : 'url(#rel-arrow)');
    }
    for (const hit of svg.querySelectorAll('.edge-hit')) {
      hit.classList.toggle('active-rel', activeRels.has(hit.dataset.edge));
    }
    for (const lbl of svg.querySelectorAll('.edge-label')) {
      lbl.classList.toggle('active-rel', activeRels.has(lbl.dataset.edgeLabel));
    }
  }

  function badgeTextFor(n) {
    return workingAi.has(n.id) ? t('node.working') : '';
  }

  function positionPopover(el, anchorRect, preferSide = 'bottom') {
    const isCanvas = el === nodeTooltip;
    const topBound = isCanvas ? 50 : 12;
    const consoleH = isCanvas ? ($('console-bar')?.offsetHeight || 32) : 0;
    const bottomBound = innerHeight - consoleH - 10;
    const leftBound = 10;
    const rightBound = innerWidth - 10;

    el.style.left = leftBound + 'px';
    el.style.top = topBound + 'px';
    el.style.maxHeight = Math.max(120, bottomBound - topBound) + 'px';
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left, top;

    if (preferSide === 'right') {
      if (anchorRect.right + 12 + w <= rightBound) {
        left = anchorRect.right + 12;
        top = anchorRect.top - 4;
      } else if (anchorRect.left - 12 - w >= leftBound) {
        left = anchorRect.left - 12 - w;
        top = anchorRect.top - 4;
      } else {
        preferSide = 'bottom';
      }
    }

    if (preferSide !== 'right') {
      left = anchorRect.left + (anchorRect.width - w) / 2;
      if (anchorRect.bottom + 8 + h <= bottomBound) {
        top = anchorRect.bottom + 8;
      } else if (anchorRect.top - 8 - h >= topBound) {
        top = anchorRect.top - 8 - h;
      } else if (anchorRect.right + 10 + w <= rightBound) {
        left = anchorRect.right + 10;
        top = anchorRect.top;
      } else if (anchorRect.left - 10 - w >= leftBound) {
        left = anchorRect.left - 10 - w;
        top = anchorRect.top;
      } else {
        top = bottomBound - h;
      }
    }

    left = Math.max(leftBound, Math.min(left, rightBound - w));
    top = Math.max(topBound, Math.min(top, bottomBound - h));
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  function hideNodeTooltip() {
    nodeTooltip.hidden = true;
    nodeTooltip.replaceChildren();
    delete nodeTooltip.dataset.forNode;
  }

  function hideWbSubnodeTooltip() {
    wbSubnodeTooltip.hidden = true;
    wbSubnodeTooltip.replaceChildren();
    delete wbSubnodeTooltip.dataset.forSubnode;
  }

  function showNodeTooltip(id) {
    if (gesture || space || editing || linkSource || !menu.hidden || document.querySelector('dialog[open]')) {
      hideNodeTooltip();
      return;
    }
    const n = node(id);
    const summary = n?.summary?.trim() || '';
    const note = n?.note?.trim() || '';
    const card = [...nodeLayer.children].find(c => c.dataset.id === id);
    if (!n || !card || (!summary && !note)) {
      hideNodeTooltip();
      return;
    }

    nodeTooltip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'hover-popover-title';
    head.textContent = n.name;
    nodeTooltip.append(head);

    if (summary) {
      const body = document.createElement('p');
      body.className = 'hover-popover-body';
      body.textContent = summary;
      nodeTooltip.append(body);
    }
    if (note) {
      const noteEl = document.createElement(summary ? 'div' : 'p');
      noteEl.className = summary ? 'hover-popover-note' : 'hover-popover-body';
      noteEl.textContent = summary ? t('node.notePrefix') + note : note;
      nodeTooltip.append(noteEl);
    }

    nodeTooltip.dataset.forNode = n.id;
    nodeTooltip.hidden = false;
    positionPopover(nodeTooltip, card.getBoundingClientRect(), 'bottom');
  }

  function showWbSubnodeTooltip(item, cardEl) {
    const content = (item?.content || '').trim();
    if (!content || !cardEl || !$('workbench-dialog').open) {
      hideWbSubnodeTooltip();
      return;
    }
    wbSubnodeTooltip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'hover-popover-title';
    const roleText = i18n.roleLabel(item.role);
    const titleSpan = document.createElement('span');
    titleSpan.textContent = roleText + ' · ' + ((item.name || '').trim() || roleText);
    const metaSpan = document.createElement('span');
    metaSpan.className = 'hover-popover-meta';
    metaSpan.textContent = t('wb.charCount', { count: item.content.length });
    head.append(titleSpan, metaSpan);

    const body = document.createElement('p');
    body.className = 'hover-popover-body';
    const maxPreview = 3200;
    body.textContent = content.length > maxPreview
      ? content.slice(0, maxPreview) + t('wb.subnodeTruncated', { count: item.content.length })
      : content;
    wbSubnodeTooltip.append(head, body);
    wbSubnodeTooltip.dataset.forSubnode = item.id;
    wbSubnodeTooltip.hidden = false;
    positionPopover(wbSubnodeTooltip, cardEl.getBoundingClientRect(), 'right');
  }

  function render() {
    if (editing) return;
    const visible = M.visible(data), ids = new Set(visible.map(n => n.id));
    selected = new Set([...selected].filter(id => ids.has(id)));
    hoveredNode = null;
    hoveredEdge = null;
    hideNodeTooltip();
    nodeLayer.replaceChildren();
    for (const n of visible) {
      const meta = nodeMeta(n);
      const card = document.createElement('div');
      card.className = 'topic' + (!n.parentId ? ' root' : '');
      card.dataset.id = n.id;
      card.dataset.depth = String(meta.depth);
      card.dataset.side = meta.side;
      card.setAttribute('aria-busy', String(workingAi.has(n.id)));
      card.dataset.color = n.color || 'neutral';
      card.setAttribute('role', 'treeitem');
      card.tabIndex = 0;
      card.setAttribute('aria-label', n.name);
      card.style.left = n.x + 'px';
      card.style.top = n.y + 'px';
      card.onpointerenter = e => {
        hoveredNode = n.id;
        applyFocusSpotlight();
        if (!e.target.closest('.port,.fold')) showNodeTooltip(n.id);
      };
      card.onpointermove = e => {
        if (e.target.closest('.port,.fold')) hideNodeTooltip();
        else if (hoveredNode === n.id && nodeTooltip.hidden) showNodeTooltip(n.id);
      };
      card.onpointerleave = () => {
        if (hoveredNode === n.id) {
          hoveredNode = null;
          applyFocusSpotlight();
        }
        if (nodeTooltip.dataset.forNode === n.id) hideNodeTooltip();
      };

      const label = document.createElement('span');
      label.className = 'topic-label';
      label.textContent = n.name;
      card.append(label);

      const badge = badgeTextFor(n);
      if (badge) {
        const mark = document.createElement('span');
        mark.className = 'page-mark';
        mark.textContent = badge;
        card.append(mark);
      }
      const port = document.createElement('span');
      port.className = 'port';
      port.title = t('node.portTitle');
      card.append(port);

      const kids = data.nodes.filter(k => k.parentId === n.id);
      if (kids.length) {
        const fold = document.createElement('span');
        fold.className = 'fold' + (!n.collapsed ? ' expanded' : '');
        fold.textContent = n.collapsed ? String(M.descendants(data, n.id).size - 1) : '−';
        fold.title = n.collapsed ? t('node.expandBranch') : t('node.collapseBranch');
        fold.onclick = e => { e.stopPropagation(); change(() => n.collapsed = !n.collapsed); };
        card.setAttribute('aria-expanded', String(!n.collapsed));
        card.append(fold);
      }

      card.ondblclick = e => {
        if (e.target.closest('.port,.fold') || busy) return;
        e.preventDefault();
        choose(n.id);
        if (n.pageId) openGeneratedHtml(n.id);
        else openWorkbench(n.id);
      };
      nodeLayer.append(card);
    }
    $('empty').hidden = Boolean(data.nodes.length);
    selection();
    transform();
  }

  function closeMenu() { menu.hidden = true; document.querySelectorAll('[data-menu]').forEach(b => b.setAttribute('aria-expanded', 'false')); }
  function showMenu(items, x, y) {
    hideNodeTooltip();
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
      button.setAttribute('aria-label', label);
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
    while (data.nodes.some(k => Math.abs(k.x - p.x) < 190 && Math.abs(k.y - p.y) < 58)) p.y += 76;
    return p;
  }

  function create(parentId, position) {
    let createdId;
    run(async () => {
      const before = snapshot();
      const parent = node(parentId);
      if (parent) parent.collapsed = false;
      const spot = nextFreeSpot(position);
      const n = { id: uuid(), name: parent ? t('node.branchDefault') : t('node.rootDefault'), parentId: parentId || null, x: spot.x, y: spot.y, color: parent?.color || 'neutral', note: '' };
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
    hideNodeTooltip();
    const input = document.createElement('input');
    input.className = 'rename';
    input.maxLength = 100;
    input.value = n.name;
    input.setAttribute('aria-label', t('node.renameAria'));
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
    $('provider-models-status').textContent = models.length
      ? t('provider.modelsCount', { count: models.length })
      : t('provider.modelsEmptyHint');
  }

  function populateProviderForm(id) {
    currentProviderId = id;
    const existing = providersCache.find(p => p.id === id);
    if (existing) {
      $('provider-name').value = existing.name;
      $('provider-protocol').value = existing.protocol || 'openai';
      $('provider-base-url').value = existing.baseUrl || '';
      $('provider-api-key').value = '';
      $('provider-api-key').placeholder = existing.hasKey ? t('provider.apiKeySavedPlaceholder') : t('provider.apiKeyPlaceholder');
      $('provider-clear-key').disabled = !existing.hasKey;
      $('provider-delete').disabled = Boolean(existing.builtin);
      draftModels = [...(existing.models || [])];
    } else {
      $('provider-name').value = '';
      $('provider-protocol').value = 'openai';
      $('provider-base-url').value = '';
      $('provider-api-key').value = '';
      $('provider-api-key').placeholder = t('provider.apiKeyPlaceholder');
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
        opt.textContent = p.name + (p.hasKey ? t('provider.hasKeySuffix') : '');
        return opt;
      }),
      Object.assign(document.createElement('option'), { value: '__new__', textContent: t('provider.newOption') })
    );
    sel.value = selectedId && (selectedId === '__new__' || providersCache.some(p => p.id === selectedId))
      ? selectedId
      : (providersCache[0]?.id || '__new__');
    populateProviderForm(sel.value === '__new__' ? '' : sel.value);
  }

  async function openProviderSettings(preferId = null) {
    await loadProviders();
    rebuildProviderSelect(preferId || providersCache[0]?.id);
    if (!$('provider-dialog').open) {
      hideNodeTooltip();
      $('provider-dialog').showModal();
    }
    $('provider-name').focus();
  }

  $('provider-select').onchange = () => populateProviderForm($('provider-select').value === '__new__' ? '' : $('provider-select').value);
  $('provider-cancel').onclick = () => $('provider-dialog').close();

  $('provider-fetch-models').onclick = () => run(async () => {
    $('provider-models-status').textContent = t('provider.modelsFetching');
    const result = await call(window.studio.providersModels({
      providerId: currentProviderId || undefined,
      protocol: $('provider-protocol').value,
      baseUrl: $('provider-base-url').value.trim(),
      apiKey: $('provider-api-key').value.trim() || undefined
    }));
    draftModels = result.models || [];
    await loadProviders();
    renderModelChips(draftModels);
    if ($('workbench-dialog').open) refreshWbProviderDropdown($('wb-provider').value);
    toast(t('toast.modelsFetched', { count: draftModels.length }));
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
    toast(t('toast.keyCleared'));
  });

  $('provider-delete').onclick = () => run(async () => {
    if (!currentProviderId) return;
    const res = await call(window.studio.providersRemove(currentProviderId));
    providersCache = res.providers;
    rebuildProviderSelect(providersCache[0]?.id);
    if ($('workbench-dialog').open) refreshWbProviderDropdown();
    render();
    toast(t('toast.providerDeleted'));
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
      if ($('workbench-dialog').open) refreshWbProviderDropdown(saved.provider.id);
      render();
      $('provider-dialog').close();
      toast(t('toast.providerSaved'));
    });
  };

  // ==================== 节点内嵌三段式工作台（多输入子节点 → AI 模型 → 输出与简介） ====================
  let wbState = null;
  const roleCaptionFor = role => t(role === 'prompt' ? 'wb.caption.prompt' : role === 'text' ? 'wb.caption.text' : 'wb.caption.task');

  function activeWbSubnode() {
    if (!wbState || !wbState.activeInputId) return null;
    return wbState.inputs.find(item => item.id === wbState.activeInputId) || null;
  }

  function nextSubnodeName(role) {
    const base = i18n.roleLabel(role);
    if (!wbState) return base;
    const used = new Set(wbState.inputs.map(i => (i.name || '').trim()));
    if (!used.has(base)) return base;
    let idx = 2;
    while (used.has(base + ' ' + idx)) idx++;
    return base + ' ' + idx;
  }

  function flushActiveSubnode() {
    const item = activeWbSubnode();
    if (!item) return;
    const nextRole = M.inputRoles.includes($('wb-input-role').value) ? $('wb-input-role').value : 'task';
    item.role = nextRole;
    item.name = $('wb-input-name').value.trim() || i18n.roleLabel(nextRole);
    item.content = $('wb-input-content').value;
  }

  function populateSubnodeEditor() {
    const item = activeWbSubnode();
    if (!item) {
      $('wb-subnode-editor').hidden = true;
      return;
    }
    $('wb-subnode-editor').hidden = false;
    $('wb-input-name').value = item.name || i18n.roleLabel(item.role);
    $('wb-input-role').value = item.role;
    $('wb-input-caption').textContent = roleCaptionFor(item.role);
    $('wb-input-content').value = item.content || '';
    $('wb-input-count').textContent = t('wb.charCount', { count: item.content.length });
  }

  function renderWbSubnodes() {
    if (!wbState) return;
    hideWbSubnodeTooltip();
    const count = wbState.inputs.length;
    $('wb-subnode-summary').textContent = t('wb.subnodeCount', { count });
    $('wb-subnode-canvas').hidden = count === 0;
    $('wb-subnode-empty').hidden = count > 0;
    $('wb-subnode-editor').hidden = !activeWbSubnode();
    const listEl = $('wb-subnode-list');
    listEl.dataset.multi = String(count > 1);
    listEl.replaceChildren(...wbState.inputs.map(item => {
      const isSelected = item.id === wbState.activeInputId;
      const roleText = i18n.roleLabel(item.role);
      const card = document.createElement('div');
      card.className = 'wb-subnode' + (isSelected ? ' active' : '');
      card.dataset.subnodeId = item.id;
      card.dataset.role = item.role;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', String(isSelected));
      card.tabIndex = 0;

      const top = document.createElement('div');
      top.className = 'wb-subnode-top';
      const badge = document.createElement('span');
      badge.className = 'wb-subnode-badge';
      badge.textContent = roleText;
      const title = document.createElement('span');
      title.className = 'wb-subnode-title';
      title.textContent = (item.name || '').trim() || roleText;
      const len = document.createElement('span');
      len.className = 'wb-subnode-len';
      len.textContent = item.content.trim() ? t('wb.charCount', { count: item.content.length }) : t('wb.subnodeEmptyTag');
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'wb-subnode-del';
      del.setAttribute('aria-label', t('wb.deleteSubnodeAria', { name: title.textContent }));
      del.title = t('wb.deleteSubnodeTitle');
      del.textContent = '×';
      del.onclick = e => {
        e.stopPropagation();
        removeWbSubnode(item.id);
      };
      top.append(badge, title, len, del);

      card.append(top);
      card.onpointerenter = e => { if (!e.target.closest('.wb-subnode-del')) showWbSubnodeTooltip(item, card); };
      card.onpointerleave = () => { if (wbSubnodeTooltip.dataset.forSubnode === item.id) hideWbSubnodeTooltip(); };
      card.onclick = () => selectWbSubnode(item.id);
      card.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectWbSubnode(item.id, true);
        }
      };
      return card;
    }));
  }

  function syncActiveSubnodeCard() {
    const item = activeWbSubnode();
    if (!item) return;
    const role = M.inputRoles.includes($('wb-input-role').value) ? $('wb-input-role').value : 'task';
    const roleText = i18n.roleLabel(role);
    item.role = role;
    item.name = $('wb-input-name').value;
    item.content = $('wb-input-content').value;
    $('wb-input-caption').textContent = roleCaptionFor(role);
    $('wb-input-count').textContent = t('wb.charCount', { count: item.content.length });

    const card = [...$('wb-subnode-list').children].find(el => el.dataset.subnodeId === item.id);
    if (!card) return;
    card.dataset.role = role;
    card.querySelector('.wb-subnode-badge').textContent = roleText;
    card.querySelector('.wb-subnode-title').textContent = item.name.trim() || roleText;
    card.querySelector('.wb-subnode-len').textContent = item.content.trim() ? t('wb.charCount', { count: item.content.length }) : t('wb.subnodeEmptyTag');
    if (wbSubnodeTooltip.dataset.forSubnode === item.id) showWbSubnodeTooltip(item, card);
  }

  function selectWbSubnode(subId, focusEditor = false) {
    if (!wbState) return;
    flushActiveSubnode();
    wbState.activeInputId = wbState.inputs.some(i => i.id === subId) ? subId : (wbState.inputs[0]?.id || null);
    populateSubnodeEditor();
    renderWbSubnodes();
    if (focusEditor && !$('wb-subnode-editor').hidden) $('wb-input-content').focus();
  }

  function addWbSubnode(role = 'task', initial = {}) {
    if (!wbState) return;
    flushActiveSubnode();
    if (wbState.inputs.length >= 50) {
      toast(t('toast.maxSubnodes'), true);
      return;
    }
    const validRole = M.inputRoles.includes(role) ? role : 'task';
    const created = {
      id: 'in-' + uuid().slice(0, 8),
      role: validRole,
      name: (initial.name || '').trim().slice(0, 100) || nextSubnodeName(validRole),
      content: typeof initial.content === 'string' ? initial.content : ''
    };
    wbState.inputs.push(created);
    wbState.activeInputId = created.id;
    populateSubnodeEditor();
    renderWbSubnodes();
    $('wb-subnode-list').lastElementChild?.scrollIntoView({ block: 'nearest' });
    $('wb-input-content').focus();
  }

  function removeWbSubnode(subId) {
    if (!wbState) return;
    flushActiveSubnode();
    const idx = wbState.inputs.findIndex(i => i.id === subId);
    if (idx < 0) return;
    wbState.inputs.splice(idx, 1);
    if (wbState.activeInputId === subId) {
      wbState.activeInputId = wbState.inputs[Math.min(idx, wbState.inputs.length - 1)]?.id || null;
    }
    populateSubnodeEditor();
    renderWbSubnodes();
  }

  function setMdMode(mode) {
    $('md-workspace').dataset.mode = mode;
    document.querySelectorAll('[data-md-mode]').forEach(btn => btn.classList.toggle('active', btn.dataset.mdMode === mode));
    if (mode !== 'edit') $('md-preview').innerHTML = MD.renderMarkdown($('md-source').value);
  }

  function syncWbOutputFormatUI(format, hasPageId = false) {
    const isHtml = format === 'html';
    $('wb-output-format').value = isHtml ? 'html' : 'markdown';
    $('wb-out-markdown').hidden = isHtml;
    $('wb-md-controls').hidden = isHtml;
    $('wb-out-html').hidden = !isHtml;
    $('wb-html-controls').hidden = !isHtml;
    if ($('wb-open-html-preview')) $('wb-open-html-preview').hidden = !hasPageId;
    $('wb-html-status').textContent = hasPageId ? t('wb.htmlStatusLinked') : t('wb.htmlStatusEmpty');
    syncWbRunButtonState(wbState?.id, hasPageId);
  }

  function syncWbRunButtonState(id, hasPageId = Boolean(id && node(id)?.pageId)) {
    if (!id || wbState?.id !== id) return;
    const running = workingAi.has(id);
    const fmt = $('wb-output-format').value === 'html' ? t('wb.formatHtml') : t('wb.formatMarkdown');
    const hasExisting = $('wb-output-format').value === 'html' ? hasPageId : Boolean($('md-source').value.trim());
    $('wb-busy-badge').hidden = !running;
    $('wb-run-ai').disabled = running;
    $('wb-run-ai').textContent = running
      ? t('wb.runBusy')
      : t(hasExisting ? 'wb.runUpdate' : 'wb.runGenerate', { format: fmt });
  }

  function refreshWbModelDropdown(providerId, currentModel = '') {
    const provider = providersCache.find(p => p.id === providerId);
    const models = provider?.models || [];
    const sel = $('wb-model-select');
    sel.replaceChildren(
      Object.assign(document.createElement('option'), {
        value: '',
        textContent: models.length ? t('wb.quickModelChoose', { count: models.length }) : t('wb.quickModelNone')
      }),
      ...models.map(m => Object.assign(document.createElement('option'), { value: m, textContent: m }))
    );
    sel.value = currentModel && models.includes(currentModel) ? currentModel : '';
  }

  function refreshWbProviderDropdown(preferProviderId = null) {
    const sel = $('wb-provider');
    sel.replaceChildren(...providersCache.map(p => Object.assign(document.createElement('option'), {
      value: p.id,
      textContent: p.name
    })));
    const target = preferProviderId && providersCache.some(p => p.id === preferProviderId)
      ? preferProviderId
      : (providersCache[0]?.id || 'openai');
    sel.value = target;
    refreshWbModelDropdown(target, $('wb-model').value.trim());
  }

  function openWorkbench(id, initialRole = null) {
    run(async () => {
      await loadProviders();
      const target = node(id);
      if (!target) return;
      const fallbackProvider = providersCache[0]?.id || 'openai';
      const ai = M.defaultNodeAi(target.ai || { outputFormat: target.pageId ? 'html' : 'markdown' }, fallbackProvider);
      let items = M.normalizeInputs(ai.inputs).map(item => ({ ...item }));
      const preferRole = initialRole && M.inputRoles.includes(initialRole) ? initialRole : null;
      if (!items.length) {
        const startRole = preferRole || 'task';
        items = [{ id: 'in-' + uuid().slice(0, 8), role: startRole, name: i18n.roleLabel(startRole), content: '' }];
      }
      const startItem = (preferRole && items.find(i => i.role === preferRole)) || items[0];

      wbState = {
        id: target.id,
        activeInputId: startItem?.id || null,
        inputs: items
      };

      $('wb-error').textContent = '';
      $('wb-save').disabled = false;
      $('wb-node-name').value = target.name;
      $('wb-node-color').value = target.color || 'neutral';
      $('wb-node-note').value = target.note || '';
      $('wb-note-fold').open = Boolean(target.note && target.note.trim());
      $('wb-summary').value = target.summary || '';
      $('wb-model').value = ai.config.model || '';
      refreshWbProviderDropdown(ai.config.providerId);
      $('wb-temperature').value = ai.config.temperature ?? '';
      $('wb-top-p').value = ai.config.topP ?? '';
      $('wb-max-tokens').value = ai.config.maxTokens ?? '';
      $('wb-reasoning').value = ai.config.reasoningEffort || '';
      $('wb-timeout').value = ai.config.timeoutSeconds ?? 120;

      $('md-source').value = ai.markdown || '';
      setMdMode(ai.markdown ? 'preview' : 'split');
      $('wb-html-source').value = '';

      populateSubnodeEditor();
      renderWbSubnodes();
      syncWbOutputFormatUI(ai.outputFormat, Boolean(target.pageId));

      if (!$('workbench-dialog').open) {
        hideNodeTooltip();
        $('workbench-dialog').showModal();
      }
      $('wb-input-content').focus();
    });
  }

  function readWorkbenchForm() {
    flushActiveSubnode();
    const parseOptNum = raw => raw.trim() === '' ? null : Number(raw);
    const parseOptInt = raw => raw.trim() === '' ? null : Number.parseInt(raw, 10);
    const name = $('wb-node-name').value.trim();
    if (!name) throw new Error(t('toast.nodeNameRequired'));
    const config = M.validateAiConfig({
      providerId: $('wb-provider').value || providersCache[0]?.id || 'openai',
      model: $('wb-model').value.trim(),
      temperature: parseOptNum($('wb-temperature').value),
      topP: parseOptNum($('wb-top-p').value),
      maxTokens: parseOptInt($('wb-max-tokens').value),
      reasoningEffort: $('wb-reasoning').value,
      timeoutSeconds: parseOptInt($('wb-timeout').value) ?? 120
    });
    const outputFormat = $('wb-output-format').value === 'html' ? 'html' : 'markdown';
    const markdown = $('md-source').value;
    const persistedInputs = wbState.inputs
      .filter(item => item.content.trim().length > 0 || ((item.name || '').trim() && !i18n.isDefaultRoleName(item.name, item.role)))
      .map(item => ({
        id: item.id,
        role: item.role,
        name: (item.name || '').trim() || i18n.roleLabel(item.role),
        content: item.content
      }));
    const ai = M.validateNodeAi({
      inputs: persistedInputs,
      config,
      outputFormat,
      markdown
    });
    return {
      name,
      color: $('wb-node-color').value,
      note: $('wb-node-note').value,
      summary: $('wb-summary').value.trim(),
      manualHtml: $('wb-html-source').value,
      ai
    };
  }

  function shouldPersistAiObject(target, ai, hasManualHtml) {
    if (target.ai || target.pageId || hasManualHtml) return true;
    return Boolean(
      ai.inputs.length > 0 ||
      ai.config.model.trim() ||
      ai.config.temperature !== null ||
      ai.config.topP !== null ||
      ai.config.maxTokens !== null ||
      ai.config.reasoningEffort ||
      ai.config.timeoutSeconds !== 120 ||
      ai.outputFormat === 'html' ||
      ai.markdown.trim()
    );
  }

  async function saveWorkbenchToNode(stateRef, closeAfter = false) {
    const draft = readWorkbenchForm();
    const target = node(stateRef.id);
    if (!target) throw new Error(t('toast.nodeDeleted'));
    const hasManualHtml = draft.ai.outputFormat === 'html' && draft.manualHtml.trim().length > 0;
    const nextPageId = hasManualHtml
      ? await call(window.studio.createOutput({ name: draft.name, html: draft.manualHtml, targetPageId: target.pageId }))
      : target.pageId;
    const before = snapshot();
    target.name = draft.name;
    target.color = draft.color;
    target.note = draft.note;
    if (draft.summary) target.summary = draft.summary;
    else if (hasManualHtml && !target.summary) target.summary = M.summarizeContent(draft.manualHtml, 'html');
    else delete target.summary;
    if (nextPageId) target.pageId = nextPageId;
    if (shouldPersistAiObject(target, draft.ai, hasManualHtml)) {
      target.ai = draft.ai;
    }
    await persist(before);
    if (hasManualHtml && wbState === stateRef) {
      $('wb-html-source').value = '';
      syncWbOutputFormatUI('html', true);
    }
    if (closeAfter && wbState === stateRef && $('workbench-dialog').open) {
      $('workbench-dialog').close();
    }
  }

  document.querySelectorAll('[data-add-subnode]').forEach(btn => {
    btn.onclick = () => addWbSubnode(btn.dataset.addSubnode);
  });
  $('wb-input-name').oninput = syncActiveSubnodeCard;
  $('wb-input-name').onblur = () => {
    const item = activeWbSubnode();
    if (item && !$('wb-input-name').value.trim()) {
      $('wb-input-name').value = i18n.roleLabel(item.role);
      syncActiveSubnodeCard();
    }
  };
  $('wb-input-role').onchange = () => {
    const item = activeWbSubnode();
    if (!item) return;
    const nextRole = $('wb-input-role').value;
    const curName = $('wb-input-name').value.trim();
    if (!curName || i18n.isDefaultRoleName(curName, item.role)) {
      $('wb-input-name').value = i18n.roleLabel(nextRole);
    }
    syncActiveSubnodeCard();
  };
  $('wb-input-content').oninput = syncActiveSubnodeCard;
  $('wb-provider').onchange = () => refreshWbModelDropdown($('wb-provider').value, $('wb-model').value.trim());
  $('wb-model-select').onchange = () => { if ($('wb-model-select').value) $('wb-model').value = $('wb-model-select').value; };
  $('wb-manage-providers').onclick = () => openProviderSettings($('wb-provider').value);
  $('wb-refresh-models').onclick = () => run(async () => {
    const providerId = $('wb-provider').value;
    const result = await call(window.studio.providersModels({ providerId }));
    await loadProviders();
    refreshWbModelDropdown(providerId, $('wb-model').value.trim() || result.models?.[0] || '');
    if (!$('wb-model').value.trim() && result.models?.[0]) $('wb-model').value = result.models[0];
    toast(t('toast.modelsRefreshed', { count: result.models.length }));
  });
  $('wb-output-format').onchange = () => {
    const target = wbState && node(wbState.id);
    syncWbOutputFormatUI($('wb-output-format').value, Boolean(target?.pageId));
  };

  document.querySelectorAll('[data-md-mode]').forEach(btn => {
    btn.onclick = () => setMdMode(btn.dataset.mdMode);
  });
  $('md-source').oninput = () => {
    if ($('md-workspace').dataset.mode !== 'edit') {
      $('md-preview').innerHTML = MD.renderMarkdown($('md-source').value);
    }
    syncWbRunButtonState(wbState?.id);
  };
  $('wb-export-md').onclick = () => run(async () => {
    const res = await call(window.studio.exportMarkdown({
      name: $('wb-node-name').value.trim() || t('toast.mdFallbackName'),
      content: $('md-source').value
    }));
    if (res?.exported) toast(t('toast.mdExported', { path: res.path }));
  });

  if ($('wb-open-html-preview')) {
    $('wb-open-html-preview').onclick = () => {
      if (!wbState) return;
      const stateRef = wbState;
      const id = stateRef.id;
      if ($('wb-output-format').value === 'html' && $('wb-html-source').value.trim()) {
        run(() => saveWorkbenchToNode(stateRef, false)).then(() => {
          if (node(id)?.pageId) openGeneratedHtml(id);
        });
        return;
      }
      openGeneratedHtml(id);
    };
  }

  $('wb-open-html-editor').onclick = () => {
    if (!wbState) return;
    const stateRef = wbState;
    const id = stateRef.id;
    if ($('wb-output-format').value === 'html' && $('wb-html-source').value.trim()) {
      run(() => saveWorkbenchToNode(stateRef, false)).then(() => {
        if (node(id)?.pageId) openHtmlEditor(id);
      });
      return;
    }
    openHtmlEditor(id);
  };

  $('wb-import-file').onclick = () => run(async () => {
    const imported = await call(window.studio.importText({}));
    if (!imported || !wbState) return;
    flushActiveSubnode();
    const cur = activeWbSubnode();
    const fileTitle = (imported.fileName || imported.name || t('wb.importedFileDefault')).slice(0, 100);
    if (cur && !cur.content.trim() && i18n.isDefaultRoleName(cur.name, cur.role)) {
      cur.role = 'text';
      cur.name = fileTitle;
      cur.content = imported.content;
      populateSubnodeEditor();
      renderWbSubnodes();
    } else {
      addWbSubnode('text', { name: fileTitle, content: imported.content });
    }
    toast(t('toast.fileImported', { name: fileTitle }));
  });

  $('wb-import-project').onclick = () => run(async () => {
    const imported = await call(window.studio.importProject({}));
    if (!imported || !wbState) return;
    flushActiveSubnode();
    const cur = activeWbSubnode();
    const projTitle = (t('wb.importedProjectPrefix') + (imported.name || t('wb.importedProjectFallback'))).slice(0, 100);
    if (cur && !cur.content.trim() && i18n.isDefaultRoleName(cur.name, cur.role)) {
      cur.role = 'text';
      cur.name = projTitle;
      cur.content = imported.content;
      populateSubnodeEditor();
      renderWbSubnodes();
    } else {
      addWbSubnode('text', { name: projTitle, content: imported.content });
    }
    toast(t('toast.projectImported', { included: imported.includedCount, total: imported.fileCount }));
  });

  $('wb-subnode-canvas').addEventListener('scroll', hideWbSubnodeTooltip, { passive: true });
  $('wb-cancel').onclick = () => $('workbench-dialog').close();
  $('workbench-dialog').addEventListener('close', () => {
    if ($('workbench-dialog').open) return;
    hideWbSubnodeTooltip();
    wbState = null;
    surface.focus();
  });

  $('workbench-form').onsubmit = e => {
    e.preventDefault();
    const current = wbState;
    if (!current || $('wb-save').disabled) return;
    $('wb-error').textContent = '';
    $('wb-save').disabled = true;
    run(async () => {
      if (wbState !== current || !$('workbench-dialog').open) return;
      await saveWorkbenchToNode(current, true);
    }, error => {
      if (wbState === current && $('workbench-dialog').open) {
        $('wb-error').textContent = t('toast.saveFailedLong', { message: error.message });
      }
      toast(error.message, true);
    }).finally(() => { if (wbState === current) $('wb-save').disabled = false; });
  };

  function setNodeWorking(id, working) {
    if (working) workingAi.add(id); else workingAi.delete(id);
    const n = node(id);
    const card = [...nodeLayer.children].find(item => item.dataset.id === id);
    if (card && n) {
      card.setAttribute('aria-busy', String(working));
      const badgeText = badgeTextFor(n);
      let mark = card.querySelector('.page-mark');
      if (badgeText) {
        if (!mark) {
          mark = document.createElement('span');
          mark.className = 'page-mark';
          card.append(mark);
        }
        mark.textContent = badgeText;
      } else if (mark) {
        mark.remove();
      }
    }
    syncWbRunButtonState(id);
  }

  async function runNodeAi(id, overrideFormat = null) {
    if (workingAi.has(id)) return;
    const target = node(id);
    if (!target) return;
    const ai = M.defaultNodeAi(target.ai || { outputFormat: target.pageId ? 'html' : 'markdown' }, providersCache[0]?.id || 'openai');
    const effectiveFormat = overrideFormat || ai.outputFormat || (target.pageId ? 'html' : 'markdown');
    const hasInput = M.hasInputContent(ai.inputs);
    if (!hasInput) {
      openWorkbench(id, 'task');
      toast(t('toast.missingInputs'), true);
      return;
    }

    setNodeWorking(id, true);
    const epoch = documentEpoch;
    const initialMarkdown = ai.markdown;
    const initialPageId = target.pageId;
    try {
      const formatLabel = effectiveFormat === 'html' ? t('wb.formatHtml') : t('wb.formatMarkdown');
      toast(t('toast.runningAi', { model: ai.config.model || '', name: target.name, format: formatLabel }));
      const generated = await call(window.studio.runAi({
        name: target.name,
        outputFormat: effectiveFormat,
        aiConfig: ai.config,
        inputs: ai.inputs,
        deferOutput: true
      }));
      await run(async () => {
        const cur = node(id);
        if (epoch !== documentEpoch || !cur || cur.pageId !== initialPageId || (cur.ai?.markdown ?? '') !== initialMarkdown) {
          toast(t('toast.conflictSkipped'));
          return;
        }
        const before = snapshot();
        const pageId = generated.outputFormat === 'html'
          ? await call(window.studio.createOutput({ name: cur.name, html: generated.content, targetPageId: cur.pageId }))
          : cur.pageId;
        if (pageId) cur.pageId = pageId;
        const nextAi = M.defaultNodeAi(cur.ai, ai.config.providerId);
        nextAi.outputFormat = generated.outputFormat;
        if (generated.outputFormat === 'markdown') {
          nextAi.markdown = generated.content;
        }
        cur.ai = M.validateNodeAi(nextAi);
        const summaryText = (generated.summary || M.summarizeContent(generated.content, generated.outputFormat)).slice(0, 500);
        if (summaryText) cur.summary = summaryText;
        await persist(before);

        if (wbState?.id === id && $('workbench-dialog').open) {
          $('wb-summary').value = cur.summary || '';
          if (generated.outputFormat === 'markdown') {
            $('md-source').value = cur.ai.markdown;
            setMdMode('preview');
          }
          syncWbOutputFormatUI(generated.outputFormat, Boolean(cur.pageId));
        }
        const doneFormat = generated.outputFormat === 'html' ? t('wb.formatHtml') : t('wb.formatMarkdown');
        toast(t('toast.aiCompleted', { name: cur.name, format: doneFormat }));
      });
    } catch (error) {
      toast(error.message, true);
    } finally {
      setNodeWorking(id, false);
    }
  }

  $('wb-run-ai').onclick = () => {
    const current = wbState;
    if (!current || workingAi.has(current.id)) return;
    $('wb-error').textContent = '';
    run(async () => {
      await saveWorkbenchToNode(current, false);
    }, error => {
      if (wbState === current && $('workbench-dialog').open) {
        $('wb-error').textContent = t('toast.saveFailedShort', { message: error.message });
      }
      toast(error.message, true);
      throw error;
    }).then(() => runNodeAi(current.id)).catch(() => {});
  };

  function exportMarkdownNode(id) {
    run(async () => {
      const n = node(id);
      if (!n?.ai?.markdown) return;
      const res = await call(window.studio.exportMarkdown({ name: n.name, content: n.ai.markdown }));
      if (res?.exported) toast(t('toast.mdExported', { path: res.path }));
    });
  }

  // ==================== 通用思维导图操作与菜单 ====================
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
      map.edges.push({ id: uuid(), source, target, label: '' });
    });
  }

  function beginLink(id) { linkSource = id; surface.classList.add('linking'); toast(t('toast.linkingHint')); }
  function cancelLink() { linkSource = null; surface.classList.remove('linking'); drawEdges(); }

  function openGeneratedHtml(id) {
    run(async () => {
      const original = node(id);
      if (!original || !original.pageId) return;
      const result = await call(window.studio.openGeneratedHtml({ nodeId: original.pageId }));
      if (result?.status === 'ready') {
        toast(t('toast.openedGeneratedHtml', { name: original.name }));
      }
    });
  }

  function openHtmlEditor(id) {
    run(async () => {
      const original = node(id);
      if (!original) return;
      const hasPage = Boolean(original.pageId);
      const result = await call(window.studio.openEditor(
        hasPage
          ? { action: 'open', nodeId: original.pageId }
          : { action: 'new', name: original.name }
      ));
      if (result.status !== 'ready') return;
      if (result.mode === 'browser') {
        toast(t('toast.openedInBrowser', { name: original.name }));
        return;
      }
      if (!hasPage) {
        const pages = await call(window.studio.libraryList());
        const page = pages.find(p => p.path === result.path || (result.pageId && p.id === result.pageId));
        if (page) { const before = snapshot(); node(id).pageId = page.id; await persist(before); }
      }
      await sync();
      if (wbState?.id === id && $('workbench-dialog').open) {
        syncWbOutputFormatUI($('wb-output-format').value, Boolean(node(id)?.pageId));
      }
    });
  }

  function setProjectMeta(filePath = null, fileName = null) {
    activeProjectFile = typeof filePath === 'string' && filePath ? filePath : null;
    activeProjectName = typeof fileName === 'string' && fileName ? fileName : null;
    const titleText = activeProjectName ? 'Kanban — ' + activeProjectName : 'Kanban';
    document.title = titleText;
    const titleEl = document.querySelector('#titlebar .window-title');
    if (titleEl) {
      titleEl.textContent = titleText;
      if (activeProjectFile) titleEl.title = activeProjectFile;
      else titleEl.removeAttribute('title');
    }
  }

  function newProject() {
    return run(async () => {
      const res = await call(window.studio.projectNew({}));
      if (!res) return;
      data = res.document;
      history = [];
      future = [];
      selected.clear();
      selectedEdge = null;
      documentEpoch++;
      setProjectMeta(res.projectFile, res.projectFileName);
      render();
      fit();
      toast(t('toast.projectCreated'));
    });
  }

  function openProject(fromFinder = false) {
    return run(async () => {
      const res = await call(window.studio.projectOpen({ fromFinder }));
      if (!res) return;
      data = res.document;
      history = [];
      future = [];
      selected.clear();
      selectedEdge = null;
      documentEpoch++;
      setProjectMeta(res.projectFile, res.projectFileName);
      render();
      fit();
      toast(t('toast.projectOpened', { name: res.projectFileName || 'Kanban', pages: res.pages ?? 0 }));
    });
  }

  function saveProject(saveAs = false) {
    return run(async () => {
      const res = await call(window.studio.projectSave({ document: data, saveAs }));
      data = res.document;
      setProjectMeta(res.projectFile, res.projectFileName);
      render();
      if (res.saved) toast(t('toast.projectSaved', { name: res.projectFileName || 'Kanban' }));
    });
  }

  function exportPages() {
    return run(async () => {
      const value = await call(window.studio.bundleSnapshot(null));
      const rendered = await call(window.studio.renderItems(value.nodes.map(n => ({ id: n.id, project: n.project }))));
      const result = await call(window.studio.bundleExport({ selectedId: null, snapshotHash: value.snapshotHash, pages: rendered.map(n => n.page) }));
      if (result) toast(t('toast.bundleSaved'));
    });
  }

  function applyLocaleUI() {
    i18n.apply(document);
    document.querySelector('[data-window=maximize]')?.setAttribute('aria-label', t(windowMaximized ? 'win.restore' : 'win.maximize'));
    if ($('console-rows').childElementCount === 0) {
      $('console-summary').textContent = t('console.empty');
    }
    if ($('provider-dialog').open) {
      rebuildProviderSelect(currentProviderId || '__new__');
    }
    if ($('workbench-dialog').open && wbState) {
      flushActiveSubnode();
      for (const item of wbState.inputs) {
        if (i18n.isDefaultRoleName(item.name, item.role)) item.name = i18n.roleLabel(item.role);
      }
      populateSubnodeEditor();
      renderWbSubnodes();
      refreshWbProviderDropdown($('wb-provider').value);
      syncWbOutputFormatUI($('wb-output-format').value, Boolean(node(wbState.id)?.pageId));
    }
    render();
  }

  async function switchLocale(nextLocale, announce = true) {
    const saved = await call(window.studio.settingsSetLocale(nextLocale));
    i18n.setLocale(saved.locale);
    applyLocaleUI();
    if (announce) toast(t('toast.switchedLocale'));
  }

  function menuItems(kind, point = { x: 160, y: 140 }) {
    const n = one(), has = Boolean(n), canDelete = selected.size > 0 || Boolean(selectedEdge);
    const common = [[t('menu.undo'), () => undo(), 'Ctrl Z', history.length > 0], [t('menu.redo'), () => undo(true), 'Ctrl Shift Z', future.length > 0], null, [t('menu.deleteSelected'), erase, 'Delete', canDelete]];
    if (kind === 'file') return [
      [t('menu.newProject'), () => newProject(), 'Ctrl N'],
      [t('menu.openProject'), () => openProject(), 'Ctrl O'],
      [t('menu.saveProject'), () => saveProject(false), 'Ctrl S'],
      [t('menu.saveProjectAs'), () => saveProject(true), 'Ctrl Shift S'], null,
      [t('menu.openHtmlFile'), () => run(async () => { await call(window.studio.openEditor({ action: 'file' })); await sync(); fit(); })],
      [t('menu.importBundle'), () => run(async () => { await call(window.studio.bundleImport()); await sync(); fit(); })],
      [t('menu.exportBundle'), exportPages]
    ];
    if (kind === 'edit') return [...common, null, [t('menu.selectAll'), () => { selected = new Set(M.visible(data).map(n => n.id)); selection(); }, 'Ctrl A'], [t('menu.autoArrange'), () => change(M.arrange).then(fit)], [t('menu.detachParent'), () => change(() => n.parentId = null), null, has && Boolean(n.parentId)]];
    if (kind === 'properties') return [
      [t('menu.openWorkbench'), () => openWorkbench(n.id), 'Enter', has],
      [t('menu.rename'), () => rename(n.id), 'F2', has],
      [t('menu.toggleFold'), () => change(() => n.collapsed = !n.collapsed), null, has], null,
      [t('menu.editHtml'), () => openGeneratedHtml(n.id), t('menu.dblclick'), has && Boolean(n.pageId)],
      [t('menu.openHtmlEditor'), () => openHtmlEditor(n.id), null, has],
      [t('menu.exportMd'), () => exportMarkdownNode(n.id), null, has && Boolean(n?.ai?.markdown)]
    ];
    if (kind === 'view') return [[t('menu.fit'), fit, 'Ctrl 0'], [t('menu.actualSize'), () => setZoom(1), 'Ctrl 1'], [t('menu.zoomIn'), () => setZoom(zoom * 1.2), 'Ctrl +'], [t('menu.zoomOut'), () => setZoom(zoom / 1.2), 'Ctrl −'], null, [t('menu.expandAll'), () => change(map => map.nodes.forEach(n => n.collapsed = false))], [t('menu.reload'), () => run(sync)], null, [t('menu.guide'), () => toast(t('toast.guide'))]];
    if (kind === 'ai') return [
      [t('menu.providerSettings'), () => openProviderSettings()],
      null,
      [t('menu.openSelectedWorkbench'), () => openWorkbench(n.id), null, has],
      [t('menu.newMindmapNode'), () => create(null, world(innerWidth * 0.45, innerHeight * 0.45))]
    ];
    if (kind === 'language') return [
      [(i18n.locale === 'zh-CN' ? '✓ ' : '') + t('menu.langZh'), () => run(() => switchLocale('zh-CN'))],
      [(i18n.locale === 'en' ? '✓ ' : '') + t('menu.langEn'), () => run(() => switchLocale('en'))]
    ];

    if (selectedEdge && !has) return [[t('menu.deleteEdge'), erase], null, ...common.slice(0, 2)];

    if (has) {
      const hasInputs = M.hasInputContent(n.ai?.inputs);
      const isWorking = workingAi.has(n.id);
      return [
        ...(n.pageId ? [[t('menu.editHtml'), () => openGeneratedHtml(n.id), t('menu.dblclick')]] : []),
        [t('menu.openWorkbench'), () => openWorkbench(n.id), n.pageId ? 'Enter' : t('menu.dblclick')],
        ...(isWorking
          ? [[t('menu.aiWorking'), () => {}, null, false]]
          : hasInputs
            ? [[t('menu.runAi'), () => runNodeAi(n.id)]]
            : []),
        [t('menu.openHtmlEditor'), () => openHtmlEditor(n.id)],
        ...(n.ai?.markdown?.trim() ? [[t('menu.exportMd'), () => exportMarkdownNode(n.id)]] : []),
        null,
        [t('menu.newSubtopic'), () => create(n.id, { x: n.x + 286, y: n.y })],
        [t('menu.newSibling'), () => create(n.parentId, { x: n.x, y: n.y + 72 })],
        [t('menu.connectTo'), () => beginLink(n.id)],
        [t('menu.toggleFold'), () => change(() => n.collapsed = !n.collapsed)],
        [t('menu.detachParent'), () => change(() => n.parentId = null), null, Boolean(n.parentId)],
        null,
        [t('menu.rename'), () => rename(n.id), 'F2'],
        [t('menu.deleteSelected'), erase, 'Delete']
      ];
    }

    return [
      [t('menu.newTopic'), () => create(null, point)],
      null,
      [t('menu.providerSettings'), () => openProviderSettings()],
      null,
      ...common,
      [t('menu.fit'), fit, 'Ctrl 0']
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
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#menu,[data-menu]')) closeMenu(); }, true);

  function openCanvasContext(e) {
    const id = e.target.closest('.topic')?.dataset.id, edge = e.target.closest('[data-edge]')?.dataset.edge;
    const x = e.clientX, y = e.clientY, point = world(x, y), epoch = documentEpoch;
    const wasEditing = Boolean(editing);
    if (wasEditing) nodeLayer.querySelector('.rename')?.blur();
    function showTarget() {
      if (document.querySelector('dialog[open]') || epoch !== documentEpoch || (id && !node(id)) || (edge && !data.edges.some(item => item.id === edge))) { closeMenu(); return; }
      if (id) { if (!selected.has(id)) choose(id); }
      else if (edge) { selected.clear(); selectedEdge = edge; selection(); }
      else choose(null);
      showMenu(menuItems('context', point), x, y);
    }
    if (!busy && !wasEditing) { showTarget(); return; }
    showMenu([[t('menu.busyCanvas'), null, null, false]], x, y);
    const placeholder = menu.firstChild;
    queue.then(() => { if (!menu.hidden && menu.firstChild === placeholder) showTarget(); });
  }

  let secondaryPress = null;
  surface.addEventListener('pointerdown', e => {
    secondaryPress = null;
    if (e.target.closest('input,textarea')) return;
    if (e.button === 2 || (e.button === 0 && e.ctrlKey && /Mac/.test(navigator.platform))) {
      e.preventDefault(); e.stopImmediatePropagation();
      secondaryPress = { x: e.clientX, y: e.clientY };
      openCanvasContext(e);
    }
  }, true);
  surface.addEventListener('contextmenu', e => {
    if (e.target.closest('input,textarea')) return;
    e.preventDefault();
    const samePress = !menu.hidden && secondaryPress?.x === e.clientX && secondaryPress?.y === e.clientY;
    secondaryPress = null;
    if (!samePress) openCanvasContext(e);
  });
  menu.addEventListener('contextmenu', e => e.preventDefault());
  menu.onkeydown = e => {
    const buttons = [...menu.querySelectorAll('button:not(:disabled)')], i = buttons.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    if (e.key === 'Escape') { closeMenu(); surface.focus(); }
  };

  document.querySelectorAll('[data-window]').forEach(button => button.onclick = () => run(() => call(window.studio.windowAction(button.dataset.window))));
  window.studio.onWindowState(state => {
    windowMaximized = Boolean(state.maximized);
    document.querySelector('[data-window=maximize]')?.setAttribute('aria-label', t(windowMaximized ? 'win.restore' : 'win.maximize'));
  });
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
    click: () => { closeMenu(); choose(null); },
    escape: () => { closeMenu(); choose(null); },
    pan: { start: () => ({ tx, ty }), move: (dx, dy, start) => { tx = start.tx + dx; ty = start.ty + dy; transform(); } }
  });

  surface.addEventListener('pointerdown', e => {
    hideNodeTooltip();
    if (busy || editing || e.button !== 0 || space) return;
    const card = e.target.closest('.topic');
    if (!card || e.target.closest('.fold')) return;
    e.preventDefault();
    surface.focus();
    const id = card.dataset.id;
    if (linkSource) { const source = linkSource; cancelLink(); connect(source, id); return; }
    if (e.target.closest('.port')) {
      gesture = { type: 'link', id, startX: e.clientX, startY: e.clientY };
      surface.classList.add('linking');
      surface.setPointerCapture(e.pointerId);
    } else {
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
      const h = height(n.id);
      const srcRect = { x: n.x, y: n.y, right: n.x + 184, bottom: n.y + h, cy: Math.round(n.y + h / 2) };
      svg.append(svgElement('path', { class: 'ghost-line', d: R.routeGhostLine(srcRect, p) }));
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
    gesture.target = M.visible(data).find(n => !gesture.moving.has(n.id) && p.x >= n.x && p.x <= n.x + 184 && p.y >= n.y && p.y <= n.y + height(n.id))?.id;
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
          const n = node(id), branch = M.descendants(data, id), x = parent.x + 286;
          let y = parent.y;
          while (data.nodes.some(k => !branch.has(k.id) && Math.abs(k.x - x) < 190 && Math.abs(k.y - y) < 58)) y += 72;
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
  window.addEventListener('blur', () => { space = false; hideNodeTooltip(); hideWbSubnodeTooltip(); cancelGesture(); });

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
    else if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newProject(); }
    else if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); openProject(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(e.shiftKey); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); erase(); }
    else if (e.key === 'F2' && one()) { e.preventDefault(); rename(one().id); }
    else if (e.key === 'Enter' && one()) {
      e.preventDefault();
      openWorkbench(one().id);
    }
  });
  document.addEventListener('keyup', e => { if (e.code === 'Space') space = false; });
  window.studio.onKanbanChanged(requestRefresh);
  window.studio.onKanbanOffline(() => toast(t('toast.hubOffline'), true));
  window.studio.onHubStatus?.(({ stage }) => {
    if (stage === 'starting') toast(t('toast.hubStarting'));
    else if (stage === 'started') logEntry(t('toast.hubStarted'), 'info');
  });
  window.studio.onKanbanMenu?.(action => {
    if (action === 'open-finder-project') {
      if (document.querySelector('dialog[open]') || editing || gesture) {
        toast(t('toast.finishEditingFirst'), true);
        return;
      }
      openProject(true);
      return;
    }
    if (typeof action === 'string' && action.startsWith('locale:')) {
      i18n.setLocale(action.slice('locale:'.length));
      applyLocaleUI();
      toast(t('toast.switchedLocale'));
      return;
    }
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
  window.kanban = { state: () => M.clone(data), idle: () => queue, fit, locale: () => i18n.locale, projectFile: () => activeProjectFile };
  run(async () => {
    const uiCfg = await call(window.studio.settingsGet()).catch(() => ({ locale: 'zh-CN' }));
    i18n.setLocale(uiCfg?.locale || 'zh-CN');
    setProjectMeta(uiCfg?.projectFile, uiCfg?.projectFileName);
    applyLocaleUI();
    await sync();
    fit();
    document.body.dataset.ready = 'true';
    call(window.studio.kanbanReady()).catch(error => toast(error.message, true));
  });
})();
