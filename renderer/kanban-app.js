(() => {
  'use strict';
  const M = window.MindmapModel, $ = id => document.getElementById(id);
  const surface = $('map'), board = $('board'), nodeLayer = $('nodes'), svg = $('edges'), menu = $('menu');
  let data = {...M.empty(), revision:0}, selected = new Set(), selectedEdge = null;
  let zoom = 1, tx = 100, ty = 140, busy = false, gesture = null, linkSource = null, space = false;
  let history = [], future = [], queue = Promise.resolve(), toastTimer, editing = null, refreshPending = false;
  const uuid = () => crypto.randomUUID();
  const node = id => data.nodes.find(n => n.id === id);
  const one = () => selected.size === 1 ? node([...selected][0]) : null;
  async function call(promise) { const result = await promise; if (!result?.ok) throw new Error(result?.error || '操作失败'); return result.data; }
  function toast(text, error = false) { clearTimeout(toastTimer); $('toast').textContent = text; $('toast').className = error ? 'error' : ''; $('toast').hidden = false; if (!error) toastTimer = setTimeout(() => $('toast').hidden = true, 2800); }
  function run(fn) {
    queue = queue.then(async () => { busy = true; try { return await fn(); } finally { busy = false; } }).catch(error => toast(error.message, true));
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
  function change(fn) { return run(async () => { const before = snapshot(); try { fn(data); M.validate(data); } catch (error) { data = before; render(); throw error; } await persist(before); }); }
  async function sync() { data = await call(window.studio.mindmapLoad()); render(); }
  function requestRefresh() { if (gesture || editing) { refreshPending = true; return; } run(sync); }
  function finishInteraction() { if (refreshPending) { refreshPending = false; requestRefresh(); } }
  const world = (x, y) => { const r = surface.getBoundingClientRect(); return {x:(x - r.left - tx)/zoom, y:(y - r.top - ty)/zoom}; };
  function transform() { board.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + zoom + ')'; }
  function setZoom(value, x = surface.clientWidth / 2, y = surface.clientHeight / 2) { value = Math.max(.2, Math.min(2.5, value)); tx = x - (x - tx) * value / zoom; ty = y - (y - ty) * value / zoom; zoom = value; transform(); }
  function fit() {
    const nodes = M.visible(data);
    if (!nodes.length) { zoom = 1; tx = surface.clientWidth/2-92; ty = surface.clientHeight/2-27; transform(); return; }
    const left = Math.min(...nodes.map(n=>n.x)), top = Math.min(...nodes.map(n=>n.y));
    const width = Math.max(...nodes.map(n=>n.x+184))-left, height = Math.max(...nodes.map(n=>n.y+72))-top;
    zoom = Math.max(.2,Math.min(1.15,(surface.clientWidth-120)/width,(surface.clientHeight-120)/height));
    tx = (surface.clientWidth-width*zoom)/2-left*zoom; ty = (surface.clientHeight-height*zoom)/2-top*zoom; transform();
  }
  function choose(id, additive = false) { selectedEdge = null; if (!additive) selected.clear(); if (id) additive && selected.has(id) ? selected.delete(id) : selected.add(id); selection(); }
  function selection() { for (const card of nodeLayer.children) { const yes = selected.has(card.dataset.id); card.classList.toggle('selected',yes); card.setAttribute('aria-selected',String(yes)); } drawEdges(); }
  function svgElement(tag, attrs) { const el = document.createElementNS('http://www.w3.org/2000/svg',tag); for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value); return el; }
  function curve(a,b) { const right = b.x >= a.x, sx = a.x + (right ? 184 : 0), ex = b.x + (right ? 0 : 184); const sy = a.y + height(a.id)/2, ey = b.y + height(b.id)/2; const bend = Math.max(50,Math.abs(ex-sx)*.5)*(right?1:-1); return 'M '+sx+' '+sy+' C '+(sx+bend)+' '+sy+' '+(ex-bend)+' '+ey+' '+ex+' '+ey; }
  function height(id) { return [...nodeLayer.children].find(c=>c.dataset.id===id)?.offsetHeight || 54; }
  function drawEdges() {
    svg.replaceChildren(); const visible = new Set(M.visible(data).map(n=>n.id));
    for (const n of data.nodes) if (visible.has(n.id) && visible.has(n.parentId)) svg.append(svgElement('path',{d:curve(node(n.parentId),n),class:'branch'}));
    for (const edge of data.edges) {
      if (!visible.has(edge.source) || !visible.has(edge.target)) continue;
      const a=node(edge.source),b=node(edge.target),d=curve(a,b);
      const hit=svgElement('path',{d,class:'edge-hit','data-edge':edge.id});
      const path=svgElement('path',{d,class:'relationship'+(selectedEdge===edge.id?' selected':''),'data-edge':edge.id});
      for (const el of [hit,path]) el.onclick=e=>{e.stopPropagation();selected.clear();selectedEdge=edge.id;selection();};
      svg.append(hit,path);
      if (edge.label) { const text=svgElement('text',{x:(a.x+b.x)/2+92,y:(a.y+b.y)/2+20,class:'edge-label','text-anchor':'middle'});text.textContent=edge.label;svg.append(text); }
    }
  }
  function render() {
    if (editing) return;
    const visible = M.visible(data), ids = new Set(visible.map(n=>n.id));
    selected = new Set([...selected].filter(id=>ids.has(id))); nodeLayer.replaceChildren();
    for (const n of visible) {
      const card=document.createElement('div');card.className='topic'+(!n.parentId?' root':'');card.dataset.id=n.id;card.dataset.color=n.color||'neutral';card.setAttribute('role','treeitem');card.tabIndex=0;card.setAttribute('aria-label',n.name);card.style.left=n.x+'px';card.style.top=n.y+'px';
      const label=document.createElement('span');label.className='topic-label';label.textContent=n.name;card.append(label);
      if (n.kind==='ai'||n.kind==='asset') { const badge=document.createElement('span');badge.className='page-mark';badge.textContent=n.kind==='ai'?'AI':'素材';card.append(badge); }
      if (n.pageId) { const mark=document.createElement('span');mark.className='page-mark';mark.textContent='HTML';card.append(mark); }
      if (n.note) { const mark=document.createElement('span');mark.className='note-mark';mark.textContent='≡';mark.title=n.note;card.append(mark); }
      const port=document.createElement('span');port.className='port';port.title='拖到其他节点建立关系连线';card.append(port);
      const kids=data.nodes.filter(k=>k.parentId===n.id);
      if (kids.length) { const fold=document.createElement('span');fold.className='fold'+(!n.collapsed?' expanded':'');fold.textContent=n.collapsed?String(M.descendants(data,n.id).size-1):'−';fold.title=n.collapsed?'展开分支':'折叠分支';fold.onclick=e=>{e.stopPropagation();change(()=>n.collapsed=!n.collapsed);};card.setAttribute('aria-expanded',String(!n.collapsed));card.append(fold); }
      card.ondblclick=e=>{ if(e.target.closest('.port,.fold')||busy)return;e.preventDefault();choose(n.id);rename(n.id); };
      nodeLayer.append(card);
    }
    $('empty').hidden=Boolean(data.nodes.length);selection();transform();
  }
  function closeMenu() { menu.hidden=true;document.querySelectorAll('[data-menu]').forEach(b=>b.setAttribute('aria-expanded','false')); }
  function showMenu(items,x,y) {
    closeMenu();menu.replaceChildren();
    for (const item of items) { if (!item) {menu.append(document.createElement('hr'));continue;} const [label,action,shortcut,enabled=true]=item;const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');button.disabled=!enabled;const name=document.createElement('span');name.textContent=label;button.append(name);if(shortcut){const hint=document.createElement('kbd');hint.textContent=shortcut;button.append(hint);}button.onclick=()=>{closeMenu();action();};menu.append(button); }
    menu.hidden=false;menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+'px';menu.querySelector('button:not(:disabled)')?.focus();
  }
  function create(parentId, position, sibling=false) {
    let createdId;
    run(async()=>{const before=snapshot();const parent=node(parentId);if(parent)parent.collapsed=false;const n={id:uuid(),name:parent?'分支主题':'中心主题',parentId:parentId||null,x:position.x,y:position.y,color:parent?.color||'neutral',note:''};
      while(data.nodes.some(k=>Math.abs(k.x-n.x)<190&&Math.abs(k.y-n.y)<65))n.y+=90;
      data.nodes.push(n);await persist(before);choose(n.id);createdId=n.id;
    }).then(()=>{if(createdId)rename(createdId);});
  }
  function rename(id) {
    if(busy||editing)return;const n=node(id),card=[...nodeLayer.children].find(c=>c.dataset.id===id);if(!n||!card)return;
    editing=id;const input=document.createElement('input');input.className='rename';input.maxLength=100;input.value=n.name;input.setAttribute('aria-label','节点名称');card.querySelector('.topic-label').replaceWith(input);input.focus();input.select();let done=false;
    const finish=cancel=>{if(done)return;done=true;const name=input.value.trim();editing=null;if(!cancel&&name&&name!==n.name)change(()=>node(id).name=name);else render();finishInteraction();};
    input.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();finish(false);}if(e.key==='Escape'){e.preventDefault();finish(true);}};input.onblur=()=>finish(false);
  }
  let flowDraft;
  function flowDialog(kind,point,existing=null,source=null) {
    flowDraft={kind,point,existing,source};
    const title={asset:'素材',ai:'AI 节点',html:'HTML 页面'}[kind];
    $('flow-title').textContent=(existing?'编辑':'新建')+title;
    $('flow-name').value=existing?.name||(source?(source.name+' · HTML 页面').slice(0,100):title);
    $('flow-caption').textContent={ai:'任务说明（手动填写）',asset:'输入素材（代码或资料）',html:'输出 HTML 正文（手动填写）'}[kind];
    $('flow-text').maxLength=kind==='html'?1000000:100000;
    $('flow-text').value=existing?.content||'';
    const inputs=data.edges.filter(e=>e.target===existing?.id&&e.targetPort==='input').map(e=>node(e.source)).filter(Boolean);
    $('flow-inputs').textContent=kind==='ai'?inputs.map(n=>n.name+'：'+n.content).join('\n\n'):'';
    $('flow-dialog').showModal();
    $('flow-name').focus();
    $('flow-name').select();
  }
  $('flow-cancel').onclick=()=>$('flow-dialog').close();
  $('flow-form').onsubmit=e=>{
    e.preventDefault();
    const {kind,existing,point,source}=flowDraft,name=$('flow-name').value.trim(),content=$('flow-text').value;
    if(!name||busy)return;
    run(async()=>{
      const before=snapshot();
      if(existing){Object.assign(node(existing.id),{name,content});}
      else {
        const n={id:uuid(),kind,name,parentId:null,...point,color:{ai:'purple',asset:'green',html:'blue'}[kind]};
        while(data.nodes.some(k=>Math.abs(k.x-n.x)<190&&Math.abs(k.y-n.y)<65))n.y+=90;
        if(kind==='html')n.pageId=await call(window.studio.createOutput({name,html:content}));
        else n.content=content;
        data.nodes.push(n);
        if(source)addFlowEdge(data,source.id,n.id);
      }
      await persist(before);
      $('flow-dialog').close();
      if(!existing)fit();
    });
  };
  function addFlowEdge(map,source,target){const edge=M.flowEdge(node(source),node(target));map.edges.push({id:uuid(),source,target,...edge});}
  function properties() { const n=one();if(!n)return;$('properties').dataset.id=n.id;$('node-name').value=n.name;$('node-color').value=n.color||'neutral';$('node-note').value=n.note||'';$('properties').showModal();$('node-name').focus(); }
  $('properties-cancel').onclick=()=>$('properties').close();
  $('properties-form').onsubmit=e=>{e.preventDefault();const id=$('properties').dataset.id,name=$('node-name').value.trim(),color=$('node-color').value,note=$('node-note').value;if(!name)return;change(()=>Object.assign(node(id),{name,color,note}));$('properties').close();};
  function erase() { const ids=[...selected],edgeId=selectedEdge;change(map=>{if(edgeId){map.edges=map.edges.filter(e=>e.id!==edgeId);selectedEdge=null;}else M.remove(map,ids);}); }
  function undo(redo=false) { run(async()=>{const from=redo?future:history,to=redo?history:future;if(!from.length)return;const before=snapshot(),target=from.at(-1);data={...M.clone(target),revision:data.revision};await persist(before,false);from.pop();to.push(before);}); }
  function connect(source,target) { if(!source||source===target)return;change(map=>{if(map.edges.some(e=>[e.source,e.target].includes(source)&&[e.source,e.target].includes(target)))return;addFlowEdge(map,source,target);}); }
  function beginLink(id) { linkSource=id;surface.classList.add('linking');toast('点击目标节点建立关系连线，Esc 取消'); }
  function cancelLink() {linkSource=null;surface.classList.remove('linking');drawEdges();}
  function openHtml(id) {
    run(async()=>{const original=node(id);if(!original)return;const result=await call(window.studio.openEditor(original.pageId?{action:'open',nodeId:original.pageId}:{action:'new',name:original.name}));if(result.status!=='ready')return;
      if(!original.pageId){const pages=await call(window.studio.libraryList());const page=pages.find(p=>p.path===result.path);if(page){const before=snapshot();node(id).pageId=page.id;await persist(before);}}
      await sync();
    });
  }
  function exportPages() {
    return run(async()=>{
      const value=await call(window.studio.bundleSnapshot(null));
      const rendered=await call(window.studio.renderItems(value.nodes.map(n=>({id:n.id,project:n.project}))));
      const result=await call(window.studio.bundleExport({selectedId:null,snapshotHash:value.snapshotHash,pages:rendered.map(n=>n.page)}));
      if(result)toast('HTML 工程包已保存');
    });
  }
  function menuItems(kind,point) {
    const n=one(),has=Boolean(n),canDelete=selected.size>0||Boolean(selectedEdge);
    const common=[['撤销',()=>undo(),'Ctrl Z',history.length>0],['重做',()=>undo(true),'Ctrl Shift Z',future.length>0],null,['删除所选',erase,'Delete',canDelete]];
    if(kind==='file')return [
      ['打开思维导图…',()=>run(async()=>{const value=await call(window.studio.mindmapImport());if(!value)return;const before=snapshot();data={...value,revision:data.revision};await persist(before);fit();})],
      ['保存副本…',()=>run(async()=>{const result=await call(window.studio.mindmapExport(data));data=result.document;if(result.exported)toast('思维导图已保存');})],null,
      ['打开 HTML 页面…',()=>run(async()=>{await call(window.studio.openEditor({action:'file'}));await sync();fit();})],
      ['导入 HTML 工程包…',()=>run(async()=>{await call(window.studio.bundleImport());await sync();fit();})],
      ['导出 HTML 工程包…',exportPages]
    ];
    if(kind==='edit')return [...common,null,['全选',()=>{selected=new Set(M.visible(data).map(n=>n.id));selection();},'Ctrl A'],['自动整理',()=>change(M.arrange).then(fit)],['断开父级连接',()=>change(()=>n.parentId=null),null,has&&Boolean(n.parentId)]];
    if(kind==='properties')return [['节点属性…',properties,null,has],['重命名',()=>rename(n.id),'F2',has],['折叠 / 展开分支',()=>change(()=>n.collapsed=!n.collapsed),null,has],null,['打开 HTML 编辑器',()=>openHtml(n.id),null,has]];
    if(kind==='view')return [['适应画布',fit,'Ctrl 0'],['实际大小',()=>setZoom(1),'Ctrl 1'],['放大',()=>setZoom(zoom*1.2),'Ctrl +'],['缩小',()=>setZoom(zoom/1.2),'Ctrl −'],null,['展开全部',()=>change(map=>map.nodes.forEach(n=>n.collapsed=false))],['重新载入',()=>run(sync)],null,['操作说明',()=>toast('右键新建 · 拖动节点移动，落在其他节点上调整父级 · 拖动圆点连线 · 空白拖动框选 · 空格 / 中键平移 · 滚轮缩放')]];
    if(selectedEdge&&!has)return [['删除关系连线',erase],null,...common.slice(0,2)];
    if(has)return [
      ...(n.kind==='ai'?[['编辑任务说明',()=>flowDialog('ai',n,n)],['新建 HTML 输出…',()=>flowDialog('html',{x:n.x+260,y:n.y},null,n)]]:n.kind==='asset'?[['编辑输入素材',()=>flowDialog('asset',n,n)]]:[]),
      ...(n.pageId?[['编辑 HTML 页面',()=>openHtml(n.id)]]:[]),
      ['新建子主题',()=>create(n.id,{x:n.x+260,y:n.y})],['新建同级主题',()=>create(n.parentId,{x:n.x,y:n.y+100})],null,
      ['重命名',()=>rename(n.id),'F2'],['节点属性…',properties],['连接到…',()=>beginLink(n.id)],['折叠 / 展开分支',()=>change(()=>n.collapsed=!n.collapsed)],['断开父级连接',()=>change(()=>n.parentId=null),null,Boolean(n.parentId)],null,
      ...(!n.kind&&!n.pageId?[['打开 HTML 编辑器',()=>openHtml(n.id)]]:[]),
      ['删除所选',erase,'Delete']
    ];
    return [['新建主题',()=>create(null,point)],['新建素材节点',()=>flowDialog('asset',point)],['新建 AI 节点',()=>flowDialog('ai',point)],null,...common,['适应画布',fit,'Ctrl 0']];
  }
  document.querySelectorAll('[data-menu]').forEach(button=>button.onclick=()=>{const active=button.getAttribute('aria-expanded')==='true';closeMenu();if(active)return;const r=button.getBoundingClientRect();showMenu(menuItems(button.dataset.menu),r.left,r.bottom+4);button.setAttribute('aria-expanded','true');});
  document.addEventListener('pointerdown',e=>{if(!e.target.closest('#menu,[data-menu]'))closeMenu();});
  surface.addEventListener('contextmenu',e=>{e.preventDefault();if(busy||editing)return;const card=e.target.closest('.topic'),edge=e.target.closest('[data-edge]');if(card){if(!selected.has(card.dataset.id))choose(card.dataset.id);}else if(edge){selected.clear();selectedEdge=edge.dataset.edge;selection();}else choose(null);showMenu(menuItems('context',world(e.clientX,e.clientY)),e.clientX,e.clientY);});
  menu.onkeydown=e=>{const buttons=[...menu.querySelectorAll('button:not(:disabled)')],i=buttons.indexOf(document.activeElement);if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();buttons[(i+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}if(e.key==='Escape'){closeMenu();surface.focus();}};
  document.querySelectorAll('[data-window]').forEach(button=>button.onclick=()=>run(()=>call(window.studio.windowAction(button.dataset.window))));
  window.studio.onWindowState(state=>document.querySelector('[data-window=maximize]').setAttribute('aria-label',state.maximized?'还原窗口':'最大化'));
  surface.addEventListener('wheel',e=>{if(editing)return;e.preventDefault();const r=surface.getBoundingClientRect();setZoom(zoom*Math.exp(-e.deltaY*.0015),e.clientX-r.left,e.clientY-r.top);},{passive:false});
  StudioSelection.install({surface,active:()=>!busy&&!editing&&!gesture&&!linkSource&&!document.querySelector('dialog[open]'),canStart:e=>!e.target.closest('.topic,[data-edge]'),selected:()=>[...selected],candidates:()=>[...nodeLayer.children].map(c=>({item:c.dataset.id,rect:c.getBoundingClientRect()})),select:ids=>{selected=new Set(ids);selectedEdge=null;selection();},click:()=>choose(null),escape:()=>{closeMenu();choose(null);},pan:{start:()=>({tx,ty}),move:(dx,dy,start)=>{tx=start.tx+dx;ty=start.ty+dy;transform();}}});
  surface.addEventListener('pointerdown',e=>{
    if(busy||editing||e.button!==0||space)return;
    const card=e.target.closest('.topic');if(!card||e.target.closest('.fold'))return;e.preventDefault();surface.focus();
    const id=card.dataset.id;if(linkSource){const source=linkSource;cancelLink();connect(source,id);return;}
    if(e.target.closest('.port')){gesture={type:'link',id,startX:e.clientX,startY:e.clientY};surface.classList.add('linking');}
    else {if(e.ctrlKey||e.metaKey||e.shiftKey){choose(id,true);return;}if(!selected.has(id))choose(id);const moving=new Set();for(const id of selected)for(const child of M.descendants(data,id))moving.add(child);gesture={type:'move',id,before:snapshot(),moving,startX:e.clientX,startY:e.clientY,moved:false};}
    surface.setPointerCapture(e.pointerId);
  });
  surface.addEventListener('pointermove',e=>{
    if(!gesture)return;const p=world(e.clientX,e.clientY);
    if(gesture.type==='link'){drawEdges();const n=node(gesture.id);svg.append(svgElement('path',{class:'ghost-line',d:'M '+(n.x+184)+' '+(n.y+height(n.id)/2)+' L '+p.x+' '+p.y}));return;}
    const dx=(e.clientX-gesture.startX)/zoom,dy=(e.clientY-gesture.startY)/zoom;
    if(Math.hypot(dx,dy)<3&&!gesture.moved)return;gesture.moved=true;
    for(const origin of gesture.before.nodes)if(gesture.moving.has(origin.id)){const n=node(origin.id);n.x=origin.x+dx;n.y=origin.y+dy;const el=[...nodeLayer.children].find(c=>c.dataset.id===n.id);if(el){el.style.left=n.x+'px';el.style.top=n.y+'px';}}
    gesture.target=M.visible(data).find(n=>!gesture.moving.has(n.id)&&p.x>=n.x&&p.x<=n.x+184&&p.y>=n.y&&p.y<=n.y+height(n.id))?.id;
    for(const el of nodeLayer.children)el.classList.toggle('drop-target',el.dataset.id===gesture.target);drawEdges();
  });
  surface.addEventListener('pointerup',e=>{
    if(!gesture)return;const g=gesture;gesture=null;if(surface.hasPointerCapture(e.pointerId))surface.releasePointerCapture(e.pointerId);
    if(g.type==='link'){surface.classList.remove('linking');const p=world(e.clientX,e.clientY),target=M.visible(data).find(n=>n.id!==g.id&&p.x>=n.x&&p.x<=n.x+184&&p.y>=n.y&&p.y<=n.y+height(n.id));if(target)connect(g.id,target.id);else drawEdges();}
    else if(g.moved)run(async()=>{
      if(g.target){
        const parent=node(g.target);parent.collapsed=false;
        const roots=[...selected].filter(id=>![...selected].some(other=>other!==id&&M.descendants(data,other).has(id)));
        for(const id of roots){
          const n=node(id),branch=M.descendants(data,id),x=parent.x+260;let y=parent.y;
          while(data.nodes.some(k=>!branch.has(k.id)&&Math.abs(k.x-x)<190&&Math.abs(k.y-y)<70))y+=100;
          const dx=x-n.x,dy=y-n.y;n.parentId=parent.id;
          for(const child of data.nodes)if(branch.has(child.id)){child.x+=dx;child.y+=dy;}
        }
      }
      try{M.validate(data);}catch(error){data=g.before;render();throw error;}await persist(g.before);
    });
    if(g.type==='move'&&!g.moved)choose(g.id);
    finishInteraction();
  });
  function cancelGesture(){if(!gesture)return;if(gesture.before)data=gesture.before;gesture=null;surface.classList.remove('linking');render();finishInteraction();}
  surface.addEventListener('pointercancel',cancelGesture);surface.addEventListener('lostpointercapture',cancelGesture);
  window.addEventListener('blur',()=>{space=false;cancelGesture();});
  document.addEventListener('keydown',e=>{
    if(e.target.closest('input,textarea,select')||document.querySelector('dialog[open]'))return;
    if(e.code==='Space')space=true;
    if(e.key==='Escape'){cancelGesture();cancelLink();closeMenu();return;}
    if(!menu.hidden||busy)return;const mod=e.ctrlKey||e.metaKey;
    if(mod&&e.key.toLowerCase()==='z'){e.preventDefault();undo(e.shiftKey);}
    else if(mod&&e.key.toLowerCase()==='y'){e.preventDefault();undo(true);}
    else if(mod&&e.key.toLowerCase()==='a'){e.preventDefault();selected=new Set(M.visible(data).map(n=>n.id));selection();}
    else if(mod&&e.key==='0'){e.preventDefault();fit();}
    else if(mod&&e.key==='1'){e.preventDefault();setZoom(1);}
    else if(mod&&['+','=','-'].includes(e.key)){e.preventDefault();setZoom(zoom*(e.key==='-'?1/1.2:1.2));}
    else if(mod&&e.key.toLowerCase()==='s'){e.preventDefault();run(()=>toast('已自动保存'));}
    else if(e.key==='Delete'||e.key==='Backspace'){e.preventDefault();erase();}
    else if(e.key==='F2'&&one()){e.preventDefault();rename(one().id);}
    else if(e.key==='Enter'&&one()){e.preventDefault();one().pageId?openHtml(one().id):rename(one().id);}
  });
  document.addEventListener('keyup',e=>{if(e.code==='Space')space=false;});
  window.studio.onKanbanChanged(requestRefresh);
  window.studio.onKanbanOffline(()=>toast('HUB 已断开；思维导图仍可编辑，HTML 编辑器需重新连接。',true));
  window.studio.onKanbanMenu?.(action=>{
    const field=document.activeElement?.closest?.('input,textarea');
    if(field){
      if(action==='select-all')field.select();
      else if(action==='undo'||action==='redo')document.execCommand(action);
      return;
    }
    if(busy||editing||document.querySelector('dialog[open]'))return;
    closeMenu();
    if(action==='undo')undo(false);
    else if(action==='redo')undo(true);
    else if(action==='select-all'){selected=new Set(M.visible(data).map(n=>n.id));selection();}
  });
  window.kanban={state:()=>M.clone(data),idle:()=>queue,fit};
  run(async()=>{await sync();fit();document.body.dataset.ready='true';await call(window.studio.kanbanReady());});
})();
