const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWrite, validateProject, readProject } = require('./storage.cjs');
const idOK = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
class PageLibrary {
  constructor(directory) { this.directory=directory; this.file=path.join(directory,'page-library.json'); this.queue=Promise.resolve(); }
  async read() {
    let value; try { value=JSON.parse(await fs.readFile(this.file,'utf8')); } catch(error) { if(error.code==='ENOENT')return {version:1,nodes:[]}; throw new Error('页面目录损坏，已停止修改，请保留原文件以便恢复。'); }
    if(value.version!==1||!Array.isArray(value.nodes)||value.nodes.length>5000)throw new Error('页面目录格式无效。');
    const ids=new Set();const paths=new Set();
    for(const node of value.nodes){if(typeof node.id!=='string'||ids.has(node.id)||typeof node.name!=='string'||typeof node.path!=='string'||!path.isAbsolute(node.path)||paths.has(this.pathKey(node.path)))throw new Error('页面目录包含无效或重复节点。');ids.add(node.id);paths.add(this.pathKey(node.path));}
    for(const node of value.nodes){let current=node;const seen=new Set([node.id]);while(current.parentId){if(seen.has(current.parentId)||!ids.has(current.parentId))throw new Error('页面目录层级无效。');seen.add(current.parentId);current=value.nodes.find(n=>n.id===current.parentId);}}
    value.links ??= [];
    const linkIds=new Set(),sources=new Set();
    if(!Array.isArray(value.links)||value.links.length>10000)throw new Error('页面交互关系格式无效。');
    for(const link of value.links){
      const key=JSON.stringify([link.sourceId,link.elementId]);
      if(typeof link.id!=='string'||linkIds.has(link.id)||!ids.has(link.sourceId)||!ids.has(link.targetId)||typeof link.elementId!=='string'||!link.elementId.trim()||link.elementId.length>200||typeof link.label!=='string'||link.label.length>100||sources.has(key))throw new Error('页面交互关系包含无效或重复连接。');
      linkIds.add(link.id);sources.add(key);
    }
    return value;
  }
  pathKey(file){const normalized=path.resolve(file);return process.platform==='win32'?normalized.toLowerCase():normalized;}
  mutate(fn){const job=this.queue.catch(()=>{}).then(async()=>{const value=await this.read();const result=await fn(value);await atomicWrite(this.file,JSON.stringify(value,null,2),true);return result;});this.queue=job;return job;}
  async list(){await this.queue.catch(()=>{});const value=await this.read();return Promise.all(value.nodes.map(async node=>({...node,...(node.bundleId?{bundleName:(value.bundles||[]).find(bundle=>bundle.id===node.bundleId)?.name||'HTML 工程'}:{}),missing:!await fs.stat(node.path).then(s=>s.isFile()).catch(()=>false)})));}
  register(file,name,parentId=null){return this.mutate(value=>{
    let node=value.nodes.find(n=>this.pathKey(n.path)===this.pathKey(file));
    if(!node){if(parentId&&!value.nodes.some(n=>n.id===parentId))throw new Error('上级页面已不存在。');node={id:crypto.randomUUID(),name:String(name||'未命名页面').slice(0,100),path:path.resolve(file),parentId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),alias:false};const parent=value.nodes.find(n=>n.id===parentId);if(parent?.bundleId)node.bundleId=parent.bundleId;value.nodes.push(node);}
    else{if(!node.alias)node.name=String(name||node.name).slice(0,100);node.updatedAt=new Date().toISOString();}
    return {...node};
  });}
  async create(project,parentId=null){
    const valid=validateProject(project);const file=path.join(this.directory,'pages',crypto.randomUUID()+'.studio.json');
    // 先验证父级再落盘；注册失败时保留页面文件，不冒险删除用户内容。
    const value=await this.read();if(parentId&&!value.nodes.some(n=>n.id===parentId))throw new Error('上级页面已不存在。');
    await atomicWrite(file,JSON.stringify(valid,null,2));const node=await this.register(file,valid.name,parentId);return {node,...await readProject(file)};
  }
  update(id,project){return this.mutate(async value=>{
    const node=value.nodes.find(n=>n.id===id);if(!node)throw new Error('页面已不存在。');
    const valid=validateProject(project);await atomicWrite(node.path,JSON.stringify(valid,null,2),true);
    if(!node.alias)node.name=valid.name;node.updatedAt=new Date().toISOString();return {node:{...node},...await readProject(node.path)};
  });}
  rename(id,name){return this.mutate(value=>{const node=value.nodes.find(n=>n.id===id);if(!node)throw new Error('页面已不存在。');if(typeof name!=='string'||!name.trim())throw new Error('请填写节点名称。');node.name=name.trim().slice(0,100);node.alias=true;return {...node};});}
  move(id,parentId){return this.mutate(value=>{
    const node=value.nodes.find(n=>n.id===id);if(!node)throw new Error('页面已不存在。');let current=parentId;
    while(current){if(current===id)throw new Error('不能将页面移入自己或自己的子页面。');const parent=value.nodes.find(n=>n.id===current);if(!parent)throw new Error('上级页面已不存在。');current=parent.parentId;}
    node.parentId=parentId||null;return {...node};
  });}
  remove(id){return this.mutate(value=>{const node=value.nodes.find(n=>n.id===id);if(!node)throw new Error('页面已不存在。');for(const child of value.nodes)if(child.parentId===id)child.parentId=node.parentId;value.nodes=value.nodes.filter(n=>n.id!==id);value.links=(value.links||[]).filter(link=>link.sourceId!==id&&link.targetId!==id);return true;});}
  async links(){await this.queue.catch(()=>{});return (await this.read()).links||[];}
  importBundle(bundle){return this.mutate(async value=>{
    if(value.nodes.length+bundle.nodes.length>5000||(value.links||[]).length+bundle.links.length>10000)throw new Error('导入后页面或关系数量超限。');
    const bundleId=crypto.randomUUID(),map=new Map(bundle.nodes.map(node=>[node.id,crypto.randomUUID()]));
    const now=new Date().toISOString(),nodes=[];
    // 所有页面落入全新目录；目录清单最后一次性提交，失败不覆盖现有页面。
    for(const node of bundle.nodes){const id=map.get(node.id),file=path.join(this.directory,'bundles',bundleId,id+'.studio.json');await atomicWrite(file,JSON.stringify(validateProject(node.project)));nodes.push({id,name:node.name,parentId:node.parentId?map.get(node.parentId):null,path:file,alias:true,createdAt:now,updatedAt:now,bundleId});}
    await atomicWrite(path.join(this.directory,'bundles',bundleId,'source.json'),JSON.stringify(bundle.sources||{}));
    const links=bundle.links.map(link=>({...link,id:crypto.randomUUID(),sourceId:map.get(link.sourceId),targetId:map.get(link.targetId)}));
    value.nodes.push(...nodes);value.links=(value.links||[]).concat(links);value.bundles??=[];
    value.bundles.push({id:bundleId,name:bundle.name,entryId:map.get(bundle.entryId)});
    return {bundleId,entryId:map.get(bundle.entryId),pages:nodes.length,links:links.length,name:bundle.name};
  });}
  async bundleSnapshot(selectedId){
    await this.queue.catch(()=>{});const value=await this.read(),selected=value.nodes.find(node=>node.id===selectedId),group=(value.bundles||[]).find(item=>item.id===selected?.bundleId);
    const nodes=group?value.nodes.filter(node=>node.bundleId===group.id):value.nodes;
    if(!nodes.length)throw new Error('当前没有可保存的页面。');
    const ids=new Set(nodes.map(node=>node.id));
    const links=(value.links||[]).filter(link=>ids.has(link.sourceId));
    if(links.some(link=>!ids.has(link.targetId)))throw new Error('此工程连接到了包外页面，请先将相关页面加入同一工程，或取消选择后保存全部页面。');
    const sources=group?JSON.parse(await fs.readFile(path.join(this.directory,'bundles',group.id,'source.json'),'utf8')):{};
    if(!group)for(const bundle of value.bundles||[]){if(!nodes.some(node=>node.bundleId===bundle.id))continue;const attached=JSON.parse(await fs.readFile(path.join(this.directory,'bundles',bundle.id,'source.json'),'utf8'));for(const [name,content]of Object.entries(attached))sources['source/imports/'+bundle.id+'/'+name.slice(7)]=content;}
    return {name:group?.name||'我的 HTML 工程',entryId:ids.has(group?.entryId)?group.entryId:nodes[0].id,nodes:await Promise.all(nodes.map(async node=>({id:node.id,name:node.name,parentId:ids.has(node.parentId)?node.parentId:null,project:(await readProject(node.path)).project}))),links,sources};
  }
  connect(input){return this.mutate(value=>{
    if(!input||!value.nodes.some(n=>n.id===input.sourceId)||!value.nodes.some(n=>n.id===input.targetId))throw new Error('请选择有效的起点和目标页面。');
    if(typeof input.elementId!=='string'||!input.elementId.trim()||input.elementId.length>200)throw new Error('请选择带唯一 ID 的触发元素。');
    if(typeof input.label!=='string'||!input.label.trim()||input.label.length>100)throw new Error('请填写 1–100 字的交互名称。');
    value.links ||= [];
    let link=input.id?value.links.find(item=>item.id===input.id):value.links.find(item=>item.sourceId===input.sourceId&&item.elementId===input.elementId);
    if(input.id&&(!link||link.sourceId!==input.sourceId))throw new Error('连接已变化，请重新打开。');
    if(value.links.some(item=>item!==link&&item.sourceId===input.sourceId&&item.elementId===input.elementId))throw new Error('此元素已有连接，请先编辑或删除原连接。');
    if(!link){if(value.links.length>=10000)throw new Error('交互关系数量已达上限。');link={id:crypto.randomUUID()};value.links.push(link);}
    Object.assign(link,{sourceId:input.sourceId,targetId:input.targetId,elementId:input.elementId,label:input.label.trim()});return {...link};
  });}
  disconnect(id){return this.mutate(value=>{value.links=(value.links||[]).filter(link=>link.id!==id);return true;});}
  async find(id){await this.queue.catch(()=>{});const node=(await this.read()).nodes.find(n=>n.id===id);if(!node)throw new Error('页面不在目录中。');return node;}
  async migrateRecent(recent){if(await fs.stat(this.file).then(()=>true).catch(()=>false))return;for(const item of recent){if(typeof item.path==='string'&&path.isAbsolute(item.path))await this.register(item.path,item.name);}if(!recent.length)await this.mutate(()=>true);}
  async exportWorkspace(referencedIds=new Set()){
    await this.queue.catch(()=>{});
    const value=await this.read();
    const refSet=referencedIds instanceof Set?referencedIds:new Set(referencedIds||[]);
    const rawMap=new Map(value.nodes.map(n=>[n.id,n]));
    const kept=[];
    for(const node of value.nodes){
      const exists=await fs.stat(node.path).then(s=>s.isFile()).catch(()=>false);
      if(!exists){
        if(refSet.has(node.id))throw new Error('关联的 HTML 页面文件已丢失：'+node.name);
        continue;
      }
      const {project}=await readProject(node.path);
      kept.push({node,project});
    }
    const keptIds=new Set(kept.map(item=>item.node.id));
    const resolveParent=parentId=>{
      let cur=parentId;const seen=new Set();
      while(cur&&!keptIds.has(cur)&&!seen.has(cur)){seen.add(cur);cur=rawMap.get(cur)?.parentId||null;}
      return cur&&keptIds.has(cur)?cur:null;
    };
    const pages=kept.map(({node,project})=>({
      id:node.id,
      name:node.name,
      parentId:resolveParent(node.parentId),
      alias:Boolean(node.alias),
      bundleId:node.bundleId||null,
      createdAt:node.createdAt,
      updatedAt:node.updatedAt,
      project
    }));
    const links=(value.links||[]).filter(link=>keptIds.has(link.sourceId)&&keptIds.has(link.targetId)).map(link=>({...link,kind:link.kind||'navigate'}));
    const bundles=(value.bundles||[]).filter(b=>pages.some(p=>p.bundleId===b.id)).map(b=>({id:b.id,name:b.name,entryId:keptIds.has(b.entryId)?b.entryId:pages.find(p=>p.bundleId===b.id).id}));
    const bundleSources={};
    for(const bundle of bundles){
      try{bundleSources[bundle.id]=JSON.parse(await fs.readFile(path.join(this.directory,'bundles',bundle.id,'source.json'),'utf8'));}catch{}
    }
    let sources={};
    try{sources=JSON.parse(await fs.readFile(path.join(this.directory,'project-sources.json'),'utf8'))||{};}catch{}
    return {pages,links,bundles,bundleSources,sources};
  }
  replaceWorkspace(snapshot={}){
    const job=this.queue.catch(()=>{}).then(async()=>{
      await this.read();
      const rawPages=Array.isArray(snapshot.pages)?snapshot.pages:[];
      const rawLinks=Array.isArray(snapshot.links)?snapshot.links:[];
      const rawBundles=Array.isArray(snapshot.bundles)?snapshot.bundles:[];
      if(rawPages.length>5000||rawLinks.length>10000)throw new Error('页面或交互关系数量超限。');
      const now=new Date().toISOString(),ids=new Set();
      const preparedPages=rawPages.map(page=>{
        if(!page||!idOK(page.id)||ids.has(page.id))throw new Error('页面标识无效或重复。');
        if(page.bundleId&&!idOK(page.bundleId))throw new Error('页面分组标识无效。');
        ids.add(page.id);
        return {
          id:page.id,
          name:String(page.name||'未命名页面').trim().slice(0,100)||'未命名页面',
          parentId:page.parentId||null,
          alias:Boolean(page.alias),
          bundleId:page.bundleId||null,
          createdAt:typeof page.createdAt==='string'&&page.createdAt?page.createdAt:now,
          updatedAt:typeof page.updatedAt==='string'&&page.updatedAt?page.updatedAt:now,
          project:validateProject(page.project)
        };
      });
      const pageMap=new Map(preparedPages.map(p=>[p.id,p]));
      for(const page of preparedPages){
        let cur=page;const seen=new Set([page.id]);
        while(cur.parentId){
          if(!ids.has(cur.parentId)||seen.has(cur.parentId))throw new Error('页面目录层级无效。');
          seen.add(cur.parentId);cur=pageMap.get(cur.parentId);
        }
      }
      const linkIds=new Set(),triggers=new Set();
      const links=rawLinks.map(link=>{
        const key=JSON.stringify([link.sourceId,link.elementId]);
        if(!link||!idOK(link.id)||linkIds.has(link.id)||triggers.has(key)||!ids.has(link.sourceId)||!ids.has(link.targetId)||typeof link.elementId!=='string'||!link.elementId.trim()||link.elementId.length>200||typeof link.label!=='string'||link.label.length>100)throw new Error('页面交互关系包含无效或重复连接。');
        linkIds.add(link.id);triggers.add(key);
        return {id:link.id,sourceId:link.sourceId,targetId:link.targetId,elementId:link.elementId.trim(),label:link.label,kind:link.kind||'navigate'};
      });
      const bundles=rawBundles.filter(b=>b&&idOK(b.id)&&preparedPages.some(p=>p.bundleId===b.id)).map(b=>({
        id:b.id,
        name:String(b.name||'HTML 工程').slice(0,100),
        entryId:ids.has(b.entryId)?b.entryId:preparedPages.find(p=>p.bundleId===b.id).id
      }));
      const bundleIds=new Set(bundles.map(b=>b.id));
      const nodes=[];
      for(const page of preparedPages){
        const inBundle=page.bundleId&&bundleIds.has(page.bundleId);
        const file=inBundle
          ?path.join(this.directory,'bundles',page.bundleId,page.id+'.studio.json')
          :path.join(this.directory,'pages',page.id+'.studio.json');
        await atomicWrite(file,JSON.stringify(page.project,null,2),true);
        nodes.push({
          id:page.id,
          name:page.name,
          path:path.resolve(file),
          parentId:page.parentId,
          createdAt:page.createdAt,
          updatedAt:page.updatedAt,
          alias:page.alias,
          ...(inBundle?{bundleId:page.bundleId}:{})
        });
      }
      for(const bundle of bundles){
        const src=(snapshot.bundleSources&&snapshot.bundleSources[bundle.id])||{};
        await atomicWrite(path.join(this.directory,'bundles',bundle.id,'source.json'),JSON.stringify(src,null,2),true);
      }
      const projSources=(snapshot.sources&&typeof snapshot.sources==='object'&&!Array.isArray(snapshot.sources))?snapshot.sources:{};
      const projSourcesFile=path.join(this.directory,'project-sources.json');
      if(Object.keys(projSources).length>0||await fs.stat(projSourcesFile).then(()=>true).catch(()=>false)){
        await atomicWrite(projSourcesFile,JSON.stringify(projSources,null,2),true);
      }
      const nextValue={version:1,nodes,links,...(bundles.length?{bundles}:{})};
      await atomicWrite(this.file,JSON.stringify(nextValue,null,2),true);
      return {pages:nodes.length,links:links.length};
    });
    this.queue=job;return job;
  }
}
module.exports={PageLibrary};
