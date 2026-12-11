// .editorhtml 是可移植 ZIP 工程；不把包内路径用于磁盘解压，不执行源码附件。
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');
const crypto = require('node:crypto');
const { validateProject } = require('./storage.cjs');
const { buildHtml } = require('./export.cjs');
const MAX_ZIP = 64 * 1024 * 1024, MAX_TOTAL = 120 * 1024 * 1024, MAX_FILE = 30 * 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const idOK = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
const pathOK = name => typeof name === 'string' && /^[a-zA-Z0-9_./-]+$/.test(name) && !name.startsWith('/') && name.split('/').every(part => part && part !== '.' && part !== '..');
function validateGraph(input) {
  if (!input || !Array.isArray(input.nodes) || !input.nodes.length || input.nodes.length > 200 || !Array.isArray(input.links) || input.links.length > 2000) throw new Error('工程应包含 1–200 个页面，最多 2000 条连接。');
  const ids = new Set();
  for (const node of input.nodes) {
    if (!idOK(node.id) || ids.has(node.id) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 100) throw new Error('工程节点 ID 或名称无效。');
    ids.add(node.id);
  }
  if (!ids.has(input.entryId)) throw new Error('工程入口页面不存在。');
  const map = new Map(input.nodes.map(node => [node.id,node]));
  for (const node of input.nodes) {
    let current = node; const visited = new Set([node.id]);
    while (current.parentId) {
      if (!ids.has(current.parentId) || visited.has(current.parentId)) throw new Error('工程目录层级缺失或存在循环。');
      visited.add(current.parentId); current = map.get(current.parentId);
    }
  }
  const links = new Set(), triggers = new Set();
  for (const edge of input.links) {
    const trigger = JSON.stringify([edge.sourceId,edge.elementId]);
    if (!idOK(edge.id) || links.has(edge.id) || triggers.has(trigger) || !ids.has(edge.sourceId) || !ids.has(edge.targetId) || typeof edge.elementId !== 'string' || !edge.elementId.trim() || edge.elementId.length>200 || typeof edge.label !== 'string' || edge.label.length>100 || (edge.kind && !['navigate','dialog','state'].includes(edge.kind))) throw new Error('工程包含重复、缺失或无效的交互连接。');
    links.add(edge.id); triggers.add(trigger);
  }
}
function normalize(input) {
  validateGraph(input);
  return { name: String(input.name || 'HTML 工程').slice(0,100), entryId: input.entryId,
    nodes: input.nodes.map(node => ({id:node.id,name:node.name,parentId:node.parentId||null,project:validateProject(node.project)})),
    links: input.links.map(edge => ({id:edge.id,sourceId:edge.sourceId,targetId:edge.targetId,elementId:edge.elementId,label:edge.label,kind:edge.kind||'navigate'})),
    sources: input.sources || {} };
}
function encode(input) {
  const clean = normalize(input), files = Object.create(null), inventory = Object.create(null); let total = 0;
  function put(name,text) {
    if (!pathOK(name) || typeof text !== 'string') throw new Error('工程文件路径或内容无效。');
    const bytes = strToU8(text); total += bytes.length;
    if (bytes.length>MAX_FILE || total>MAX_TOTAL) throw new Error('工程解压后大小超过限制。');
    files[name]=bytes;inventory[name]={bytes:bytes.length,sha256:hash(bytes)};
  }
  const nodes = clean.nodes.map((node,index) => {
    const page = input.nodes[index].page;
    if (!page || typeof page.html !== 'string') throw new Error('缺少页面 HTML 快照。');
    const projectFile='pages/'+node.id+'/project.json', htmlFile='pages/'+node.id+'/index.html';
    put(projectFile,JSON.stringify(node.project)); put(htmlFile,buildHtml({...page,name:node.name}));
    return {id:node.id,name:node.name,parentId:node.parentId,projectFile,htmlFile};
  });
  for (const [name,content] of Object.entries(clean.sources)) {
    if (!name.startsWith('source/') || !pathOK(name)) throw new Error('源码附件路径无效。');
    put(name,content);
  }
  put('relations.json',JSON.stringify(clean.links,null,2));
  const manifest={format:'editorhtml',version:1,name:clean.name,entryId:clean.entryId,nodes,relationsFile:'relations.json',files:inventory};
  files['manifest.json']=strToU8(JSON.stringify(manifest,null,2));
  if (Object.keys(files).length>1500) throw new Error('工程文件数量超过限制。');
  const zipped=Buffer.from(zipSync(files,{level:6}));
  if(zipped.length>MAX_ZIP)throw new Error('工程压缩包超过 64 MB。');
  return zipped;
}
function inspectZip(data, maxEntries = 1500) {
  const b=Buffer.from(data);if(b.length<22||b.length>MAX_ZIP)throw new Error('工程压缩包大小无效。');
  let end=-1;for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){end=i;break;}
  if(end<0||b.readUInt16LE(end+4)||b.readUInt16LE(end+6))throw new Error('不是完整的单卷 ZIP 工程。');
  const count=b.readUInt16LE(end+10);let pos=b.readUInt32LE(end+16),total=0;const names=new Set();
  if(count<1||count>maxEntries||b.readUInt16LE(end+8)!==count||pos+b.readUInt32LE(end+12)!==end)throw new Error('ZIP 工程目录无效。');
  for(let i=0;i<count;i++){
    if(pos+46>end||b.readUInt32LE(pos)!==0x02014b50)throw new Error('ZIP 工程目录损坏。');
    const flags=b.readUInt16LE(pos+8),method=b.readUInt16LE(pos+10),size=b.readUInt32LE(pos+24),nameLength=b.readUInt16LE(pos+28),length=46+nameLength+b.readUInt16LE(pos+30)+b.readUInt16LE(pos+32);
    if(pos+length>end)throw new Error('ZIP 工程目录截断。');
    const name=b.subarray(pos+46,pos+46+nameLength).toString('utf8');total+=size;
    if(!pathOK(name)||names.has(name)||flags&1||![0,8].includes(method)||size>MAX_FILE||total>MAX_TOTAL||((b.readUInt32LE(pos+38)>>>16)&0xf000)===0xa000)throw new Error('ZIP 包含危险路径、重复文件、加密内容或超限数据。');
    const local=b.readUInt32LE(pos+42);
    if(local+30>pos||b.readUInt32LE(local)!==0x04034b50)throw new Error('ZIP 文件头无效。');
    const localName=b.subarray(local+30,local+30+b.readUInt16LE(local+26)).toString('utf8');
    if(localName!==name)throw new Error('ZIP 文件名不一致。');
    names.add(name);pos+=length;
  }
  if(pos!==end)throw new Error('ZIP 目录长度不一致。');return names;
}
function decode(data) {
  const expected=inspectZip(data);let total=0;
  const files=unzipSync(new Uint8Array(data),{filter:file=>{total+=file.originalSize;if(!expected.has(file.name)||file.originalSize>MAX_FILE||total>MAX_TOTAL)throw new Error('工程解压大小无效。');return true;}});
  const json=name=>{if(!files[name])throw new Error('工程缺少文件：'+name);try{return JSON.parse(strFromU8(files[name]));}catch{throw new Error('工程 JSON 损坏：'+name);}};
  const manifest=json('manifest.json');
  if(manifest.format!=='editorhtml'||manifest.version!==1||manifest.relationsFile!=='relations.json'||!manifest.files||Array.isArray(manifest.files))throw new Error('不支持此 .editorhtml 工程格式。');
  if(Object.keys(files).length!==Object.keys(manifest.files).length+1)throw new Error('工程文件清单不一致。');
  for(const [name,info] of Object.entries(manifest.files))if(!pathOK(name)||!files[name]||info.bytes!==files[name].length||info.sha256!==hash(files[name]))throw new Error('工程文件校验失败：'+name);
  if(!Array.isArray(manifest.nodes))throw new Error('工程缺少节点清单。');
  const nodes=manifest.nodes.map(node=>{
    if(!idOK(node.id)||node.projectFile!=='pages/'+node.id+'/project.json'||node.htmlFile!=='pages/'+node.id+'/index.html'||!files[node.htmlFile])throw new Error('工程页面路径不合法。');
    return {...node,project:json(node.projectFile),html:strFromU8(files[node.htmlFile])};
  });
  const sources=Object.fromEntries(Object.entries(files).filter(([name])=>name.startsWith('source/')).map(([name,bytes])=>[name,strFromU8(bytes)]));
  const result=normalize({...manifest,nodes,links:json('relations.json'),sources});
  return {...result,nodes:result.nodes.map((node,index)=>({...node,html:nodes[index].html}))};
}
module.exports={encode,decode,validateGraph,inspectZip,idOK,pathOK,MAX_ZIP,MAX_TOTAL,MAX_FILE};
