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

test('从左到右自动排版将根节点固定在左侧、同层垂直对齐并拉开不同子树分组间距', () => {
  const map = {
    ...M.empty(),
    nodes: [
      { ...topic('root'), summary: '根摘要' },
      { ...topic('b1', 'root'), summary: '分支一' },
      { ...topic('c1', 'b1'), summary: '子项一' },
      { ...topic('c2', 'b1'), summary: '子项二' },
      { ...topic('b2', 'root'), summary: '分支二' },
      { ...topic('c3', 'b2'), summary: '子项三' },
      { ...topic('c4', 'b2'), summary: '子项四' }
    ]
  };
  M.arrange(map);
  const byId = id => map.nodes.find(n => n.id === id);
  assert.equal(byId('root').x, 0);
  assert.equal(byId('b1').x, byId('b2').x);
  assert.ok(byId('b1').x > 0);
  assert.equal(byId('c1').x, byId('c3').x);
  assert.ok(byId('c1').x > byId('b1').x);
  assert.ok(map.nodes.every(n => n.x >= 0));
  const siblingStep = byId('c2').y - byId('c1').y;
  const groupStep = byId('c3').y - byId('c2').y;
  assert.ok(siblingStep >= 60 && siblingStep <= 88);
  assert.ok(groupStep > siblingStep, '不同子树之间的分组间距应大于同组兄弟间距');
  assert.ok(byId('b2').y > byId('b1').y);
});

test('正交路由仅使用直角拐弯，且从左到右树形结构下跨子树/同列多关系线零穿节点、零穿树枝', () => {
  const R = require('../renderer/orthogonal-router.js');
  const map = {
    ...M.empty(),
    nodes: [
      topic('root'),
      topic('rb1', 'root'), topic('rc1', 'rb1'), topic('rc2', 'rb1'), topic('rc3', 'rb1'),
      topic('lb1', 'root'), topic('lc1', 'lb1'), topic('lc2', 'lb1'), topic('lc3', 'lb1'),
      topic('rb2', 'root'), topic('rc4', 'rb2'), topic('rc5', 'rb2'),
      topic('lb2', 'root'), topic('lc4', 'lb2'), topic('lc5', 'lb2')
    ],
    edges: [
      { id: 'e1', source: 'rc2', target: 'lc4', label: 'IPC' },
      { id: 'e2', source: 'lc1', target: 'lc2', label: '进程' },
      { id: 'e3', source: 'lc2', target: 'lc3', label: '沙箱' },
      { id: 'e4', source: 'rc4', target: 'lc4', label: '存储' }
    ]
  };
  M.arrange(map);
  const routed = R.routeMindmap(map.nodes, map.edges, () => 44);
  assert.equal(routed.branchPaths.length, map.nodes.length - 1);
  assert.equal(routed.relationshipPaths.length, map.edges.length);

  for (const p of [...routed.branchPaths, ...routed.relationshipPaths]) {
    assert.doesNotMatch(p.d, /[CQSTA]/i);
    for (let i = 0; i < p.points.length - 1; i++) {
      const [x1, y1] = p.points[i], [x2, y2] = p.points[i + 1];
      assert.ok(x1 === x2 || y1 === y2, '必须全部为水平或垂直直角线段');
    }
  }

  const branchSegs = routed.branchPaths.flatMap(b => R.polySegments(b.points));
  const seenRelSegs = [];
  for (const rel of routed.relationshipPaths) {
    const segs = R.polySegments(rel.points);
    for (const s of segs) {
      for (const [nid, rect] of routed.rects.entries()) {
        if (nid === rel.source || nid === rel.target) continue;
        assert.equal(R.segIntersectsBox(s, { x1: rect.x, y1: rect.y, x2: rect.right, y2: rect.bottom }), false, '不得穿过无关节点');
      }
      for (const bs of branchSegs) {
        assert.equal(R.segmentsCross(s, bs), false, '不得穿过父子连接线');
      }
      for (const prev of seenRelSegs) {
        assert.equal(R.segmentsCross(s, prev), false, '关系线之间不得相互交叉');
      }
    }
    seenRelSegs.push(...segs);
  }

  const ghost = R.routeGhostLine({ x: 0, y: 100, right: 184, bottom: 144, cy: 122 }, { x: -120, y: 260 });
  assert.doesNotMatch(ghost, /[CQSTA]/i);
});
