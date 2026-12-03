const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const M = require('../renderer/mindmap-model.js');
const { MindmapStore } = require('../electron/mindmap-store.cjs');
const topic = (id,parentId=null) => ({id,parentId,name:id,x:0,y:0});
test('父子树拒绝回环；关系线可以跨分支且不能重复', () => {
  const map={...M.empty(),nodes:[topic('a'),topic('b','a'),topic('c')]};
  map.edges.push({id:'e',source:'b',target:'c'});assert.equal(M.validate(map).edges.length,1);
  map.nodes[0].parentId='b';assert.throws(()=>M.validate(map),/后代/);map.nodes[0].parentId=null;
  map.edges.push({id:'f',source:'c',target:'b'});assert.throws(()=>M.validate(map),/重复/);
});
test('折叠保留后代，移除父节点提升子节点并保留 HTML 文件关联隐藏记录', () => {
  const map={...M.empty(),nodes:[{...topic('a'),pageId:'page-a',collapsed:true},topic('b','a'),topic('c','b')]};
  assert.deepEqual(M.visible(map).map(n=>n.id),['a']);
  M.remove(map,['a']);assert.equal(map.nodes[0].parentId,null);assert.deepEqual(map.hiddenPages,['page-a']);assert.equal(map.nodes.length,2);
});
test('持久化保留坐标，拒绝过期写入；隐藏页面不被同步重新添加',async()=>{
  const dir=path.resolve('.runtime-test','mindmap-store-'+Date.now());await fs.mkdir(dir,{recursive:true});
  const store=new MindmapStore(dir,{list:async()=>[{id:'page-a',name:'已有页面'}]});
  let map=await store.load();assert.equal(map.nodes.length,1);const stale=M.clone(map);
  map.nodes[0].x=430;map=await store.save(map);assert.equal((await store.load()).nodes[0].x,430);
  await assert.rejects(store.save(stale),/已更新/);
  M.remove(map,[map.nodes[0].id]);await store.save(map);assert.equal((await store.load()).nodes.length,0);
});
test('拒绝无效位置和损坏文件，保留原始文件',async()=>{
  assert.throws(()=>M.validate({...M.empty(),nodes:[{...topic('a'),x:Infinity}]}),/位置/);
  const dir=path.resolve('.runtime-test','mindmap-corrupt-'+Date.now());await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,'mindmap.json');await fs.writeFile(file,'broken');const store=new MindmapStore(dir,{list:async()=>[]});
  await assert.rejects(store.load(),/原文件已保留/);assert.equal(await fs.readFile(file,'utf8'),'broken');
});
