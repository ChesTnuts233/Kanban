const { parseHTML } = require('linkedom');
const { buildHtml } = require('./export.cjs');
const json = value => JSON.stringify(value).replace(/</g, String.fromCharCode(92)+'u003c');

// 关联页面在隔离的 iframe 中切换，不向页面提供任何 Electron 接口。
function buildLinkedHtml({ pages, links, entryId }) {
  if (!Array.isArray(pages) || !pages.length || pages.length > 200 || !Array.isArray(links) || links.length > 10000) throw new Error('交互导出需包含 1–200 个页面。');
  if (Buffer.byteLength(JSON.stringify({pages,links})) > 100 * 1024 * 1024) throw new Error('交互导出超过 100 MB，请减少页面或内嵌资源。');
  const ids = new Set();
  const documents = new Map();
  for (const page of pages) {
    if (typeof page.id !== 'string' || !page.id || ids.has(page.id)) throw new Error('导出页面 ID 无效或重复。');
    ids.add(page.id);
    documents.set(page.id, buildHtml(page, true));
  }
  if (!ids.has(entryId)) throw new Error('请选择起始页面。');
  const bound = new Set();
  for (const link of links) {
    if (!ids.has(link.sourceId) || !ids.has(link.targetId)) throw new Error('交互目标页面缺失，请修复连接后导出。');
    if (typeof link.elementId !== 'string' || !link.elementId || typeof link.label !== 'string') throw new Error('触发元素无效。');
    const key = JSON.stringify([link.sourceId, link.elementId]);
    if (bound.has(key)) throw new Error('同一元素不能绑定多个点击目标。');
    bound.add(key);
    const {document} = parseHTML(documents.get(link.sourceId));
    const matches = [...document.querySelectorAll('[id]')].filter(el => el.id === link.elementId);
    if (matches.length !== 1) throw new Error('“' + link.label + '”的触发元素 #' + link.elementId + ' 已删除或 ID 重复，请重新绑定。');
  }
  const runtimePages = pages.map(page => {
    const routes = links.filter(link => link.sourceId === page.id).map(({elementId,targetId}) => ({elementId,targetId}));
    const bridge = '(() => { const routes=' + json(routes) + '; window.addEventListener("click", event => { let el=event.target; while(el && el.nodeType===1){ const route=routes.find(r=>r.elementId===el.id); if(route){ if(el.disabled || el.getAttribute("aria-disabled")==="true")return; event.preventDefault(); event.stopImmediatePropagation(); parent.postMessage({type:"studio-page-link",sourceId:' + json(page.id) + ',targetId:route.targetId},"*"); return; } el=el.parentElement; } },true); })();';
    // 在正文脚本之前安装捕获监听，已绑定元素的点击以页面关系为准。
    const html = documents.get(page.id).replace('</head>', () => '<script>' + bridge + '</script></head>');
    return {id:page.id,name:page.name || '未命名页面',html};
  });
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\' https: http:; img-src data: blob: https: http:; font-src data: https: http:; frame-src about:; connect-src \'none\'; base-uri \'none\'; form-action \'none\'"><title>HTML Studio · 交互页面</title><style>html,body{height:100%;margin:0;font:14px system-ui}body{display:flex;flex-direction:column}nav{display:flex;gap:8px;align-items:center;padding:10px;background:#f3f5f4;border-bottom:1px solid #ccc}button{padding:7px 12px;cursor:pointer}#page-name{overflow-wrap:anywhere}iframe{width:100%;flex:1;border:0;min-height:0}</style></head><body><nav aria-label="页面导航"><button id="route-back" disabled>返回</button><button id="route-home">起始页</button><strong id="page-name"></strong></nav><iframe id="page-frame" title="交互页面" sandbox="allow-scripts"></iframe><script>' +
    'const pages=' + json(runtimePages) + ',links=' + json(links.map(({sourceId,targetId})=>({sourceId,targetId}))) + ',entryId=' + json(entryId) + ';' +
    'let frame=document.getElementById("page-frame");const nameEl=document.getElementById("page-name"),back=document.getElementById("route-back");let current,trail=[];' +
    'function show(id,push=true){const page=pages.find(p=>p.id===id);if(!page)return;if(push&&current)trail.push(current);current=id;nameEl.textContent=page.name;document.title=page.name+" · HTML Studio";const next=frame.cloneNode(false);next.style.visibility="hidden";next.onload=()=>{next.style.visibility="visible";};next.srcdoc=page.html;frame.replaceWith(next);frame=next;back.disabled=!trail.length;}' +
    'window.addEventListener("message",event=>{const d=event.data;if(event.source!==frame.contentWindow||!d||d.type!=="studio-page-link"||d.sourceId!==current||!links.some(l=>l.sourceId===current&&l.targetId===d.targetId))return;show(d.targetId);});' +
    'back.onclick=()=>{if(trail.length)show(trail.pop(),false);};document.getElementById("route-home").onclick=()=>{trail=[];show(entryId,false);};show(entryId,false);' +
    '</script></body></html>';
}
module.exports = { buildLinkedHtml };
