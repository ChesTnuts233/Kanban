const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {zipSync,unzipSync,strToU8}=require('fflate');
const {encode,decode}=require('../electron/editorhtml.cjs');
const {PageLibrary}=require('../electron/library.cjs');
const project=name=>({format:'html-studio-v2',name,data:{pages:[{component:'<h1>'+name+'</h1>'}]},js:'',activity:[]});
const fixture=()=>({name:'前端工程',entryId:'a',nodes:[{id:'a',name:'首页',parentId:null,project:project('首页'),page:{html:'<button id="go">打开 B</button>',css:'button{color:red}',js:''}},{id:'b',name:'设置',parentId:'a',project:project('设置'),page:{html:'<button id="back">返回</button>',css:'',js:''}}],links:[{id:'ab',sourceId:'a',targetId:'b',elementId:'go',label:'打开设置',kind:'dialog'},{id:'ba',sourceId:'b',targetId:'a',elementId:'back',label:'返回',kind:'navigate'}],sources:{'source/renderer/app.js':'// 只读基线附件'}});
test('.editorhtml 是真实 ZIP，往返保留完整工程、HTML、层级、循环交互和源码',()=>{
  const input=fixture(),bytes=encode(input);assert.equal(bytes.subarray(0,2).toString(),'PK');
  const zip=unzipSync(bytes);assert.ok(zip['manifest.json']);assert.ok(zip['relations.json']);assert.ok(zip['pages/a/index.html']);
  const result=decode(bytes);assert.equal(result.nodes[1].parentId,'a');assert.deepEqual(result.links,input.links);assert.deepEqual(result.nodes[0].project,input.nodes[0].project);assert.match(result.nodes[0].html,/color:red/);assert.deepEqual(result.sources,input.sources);
});
test('拒绝截断、目录越界、重复文件、完整性损坏与缺失关系',()=>{
  const bytes=encode(fixture());assert.throws(()=>decode(bytes.subarray(0,bytes.length-12)));
  const files=unzipSync(bytes);files['pages/a/project.json']=strToU8('{}');assert.throws(()=>decode(zipSync(files)),/校验失败/);
  assert.throws(()=>decode(zipSync({'../escape':strToU8('x')})),/危险路径/);
  assert.throws(()=>decode(zipSync({'a/b':strToU8('x'),'a/c':strToU8('y')})).nodes);
  const dup=Buffer.from(zipSync({'a':strToU8('x'),'b':strToU8('y')}));for(let i=0;i<dup.length-46;i++)if(dup.readUInt32LE(i)===0x02014b50&&dup[i+46]===98){dup[i+46]=97;break;}assert.throws(()=>decode(dup));
  const invalid=fixture();invalid.links[0].targetId='missing';assert.throws(()=>encode(invalid),/无效/);invalid.links=[];invalid.nodes[0].parentId='b';assert.throws(()=>encode(invalid),/循环/);
});
test('超限 ZIP 在解压前拒绝，不按包内路径写磁盘',()=>{
  const bad=Buffer.from(encode(fixture()));for(let i=0;i<bad.length-46;i++)if(bad.readUInt32LE(i)===0x02014b50){bad.writeUInt32LE(0x7fffffff,i+24);break;}assert.throws(()=>decode(bad),/超限/);
});
test('导入重映射节点和关系不覆盖原工程；新增子页随整包保存；重开恢复',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'editorhtml-'));
  try{
    const library=new PageLibrary(dir);await library.create(project('原来的页面'));
    const bundle=decode(encode(fixture())),receipt=await library.importBundle(bundle);let nodes=await library.list();assert.equal(nodes.length,3);
    const parent=nodes.find(n=>n.id===receipt.entryId),child=nodes.find(n=>n.bundleId===receipt.bundleId&&n.id!==parent.id);
    assert.equal(child.parentId,parent.id);assert.equal((await library.links())[0].sourceId,parent.id);
    await library.create(project('新增页'),parent.id);
    let snapshot=await library.bundleSnapshot(parent.id);assert.equal(snapshot.nodes.length,3);assert.deepEqual(snapshot.sources,bundle.sources);
    await library.importBundle(bundle);assert.equal((await library.list()).length,6);assert.equal((await new PageLibrary(dir).links()).length,4);
    await library.connect({sourceId:parent.id,targetId:(await library.list()).find(n=>!n.bundleId).id,elementId:'other',label:'外部页面'});
    await assert.rejects(library.bundleSnapshot(parent.id),/包外页面/);snapshot=await library.bundleSnapshot(null);assert.equal(snapshot.nodes.length,6);assert.equal(Object.keys(snapshot.sources).length,2);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
