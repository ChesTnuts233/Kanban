const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {PageLibrary}=require('../electron/library.cjs');
const {buildLinkedHtml}=require('../electron/interaction.cjs');
const {parseHTML}=require('linkedom');
const project=name=>({format:'html-studio-v2',name,data:{pages:[{component:'<button id="go">打开</button>'}],styles:[]},js:''});
async function setup(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-links-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return new PageLibrary(root);}
test('连接可持久化、修改、循环和自连；目录层级不受影响',async t=>{
  const lib=await setup(t),a=(await lib.create(project('A'))).node,b=(await lib.create(project('B'))).node;
  const edge=await lib.connect({sourceId:a.id,targetId:b.id,elementId:'go',label:'详情'});
  await lib.connect({sourceId:b.id,targetId:a.id,elementId:'go',label:'返回'});
  const updated=await lib.connect({sourceId:a.id,targetId:a.id,elementId:'go',label:'重开'});
  assert.equal(updated.id,edge.id);assert.equal((await lib.links()).length,2);assert.equal((await lib.find(a.id)).parentId,null);
  assert.equal((await new PageLibrary(lib.directory).links())[0].targetId,a.id);
  await lib.disconnect(edge.id);assert.equal((await lib.links()).length,1);
});
test('连接拒绝缺失页面与冲突，移除目标清理边但保留文件',async t=>{
  const lib=await setup(t),a=(await lib.create(project('A'))).node,b=(await lib.create(project('B'))).node;
  await assert.rejects(lib.connect({sourceId:a.id,targetId:'missing',elementId:'go',label:'x'}),/有效/);
  const first=await lib.connect({sourceId:a.id,targetId:b.id,elementId:'go',label:'打开'});
  await lib.connect({sourceId:a.id,targetId:b.id,elementId:'other',label:'另一个'});
  await assert.rejects(lib.connect({...first,elementId:'other'}),/已有连接/);
  await lib.remove(b.id);assert.deepEqual(await lib.links(),[]);assert.ok(await fs.stat(b.path));
});
const a={id:'a',name:'A',html:'<button id="go">详情</button>',css:'button{color:red}',js:''};
const b={id:'b',name:'B',html:'<h1>详情</h1>',css:'',js:''};
const edge={sourceId:'a',targetId:'b',elementId:'go',label:'详情'};
test('单文件打包含页面、脚本与样式，脚本字符串不会逃逸 HTML',()=>{
  const html=buildLinkedHtml({entryId:'a',pages:[{...a,name:'</script><script>throw 1</script>',js:'const text="</script>";'},b],links:[edge]});
  const {document}=parseHTML(html);assert.equal(document.querySelectorAll('script').length,1);
  new vm.Script(document.querySelector('script').textContent);
  assert.equal(document.querySelector('iframe').getAttribute('sandbox'),'allow-scripts');
  assert.ok(!html.includes('file:///'));assert.ok(html.includes('button{color:red}'));
});
test('导出拒绝断链、重复元素 ID、重复连接和无效入口',()=>{
  assert.throws(()=>buildLinkedHtml({entryId:'a',pages:[a],links:[edge]}),/目标页面缺失/);
  assert.throws(()=>buildLinkedHtml({entryId:'a',pages:[{...a,html:'<div></div>'},b],links:[edge]}),/已删除/);
  assert.throws(()=>buildLinkedHtml({entryId:'a',pages:[{...a,html:a.html+a.html},b],links:[edge]}),/ID 重复/);
  assert.throws(()=>buildLinkedHtml({entryId:'a',pages:[a,b],links:[edge,edge]}),/多个点击目标/);
  assert.throws(()=>buildLinkedHtml({entryId:'unknown',pages:[a,b],links:[]}),/起始/);
});
test('自定义元素 ID 中的替换符保持原样，不破坏跳转脚本',()=>{
  const html=buildLinkedHtml({entryId:'a',pages:[{...a,html:'<button id="trigger$&">打开</button>'},b],links:[{...edge,elementId:'trigger$&'}]});
  const script=parseHTML(html).document.querySelector('script').textContent;
  const pages=new vm.Script(script.split(',links=')[0]+';pages').runInNewContext();
  const bridge=parseHTML(pages[0].html).document.querySelector('script').textContent;
  assert.ok(bridge.includes('"elementId":"trigger$&"'));new vm.Script(bridge);
});
