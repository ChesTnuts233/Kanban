const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {createPermissions,createFiles}=require('../electron/agent-files.cjs');

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'kanban agent ')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const marker=randomUUID(); await fs.writeFile(path.join(root,'sample.md'),marker);
  return {root,marker};
}
test('授权绑定实际工程和服务地址，拒绝链接和越界读取',async t=>{
  const {root,marker}=await fixture(t), auth=createPermissions(),provider={id:'demo',baseUrl:'https://example.test/v1'};
  const prompt=content=>[{role:'prompt',content}];
  const input=prompt('读取 "'+root+'"');
  assert.equal(await auth([{role:'text',content:root}],provider,()=>false),null);
  await assert.rejects(auth(input,provider,()=>false),/取消/);
  const scope=await auth(input,provider,()=>true);
  assert.deepEqual(await auth(input,provider,()=>false),scope);
  await assert.rejects(auth(input,{...provider,baseUrl:'https://other.test'},()=>false),/取消/);
  const single=await auth(prompt('./sample.md'),provider,()=>false);
  await fs.writeFile(path.join(root,'other.md'),'other'); await fs.writeFile(path.join(root,'.env'),'secret');
  try {
    await fs.symlink(path.join(root,'other.md'),path.join(root,'link.md'));
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      await fs.link(path.join(root,'other.md'),path.join(root,'link.md'));
    } else {
      throw err;
    }
  }
  const files=createFiles(scope);
  for(const denied of ['../sample.md','.env','link.md']) await assert.rejects(files.execute('read_file',{path:denied}));
  await assert.rejects(createFiles(single).execute('read_file',{path:'other.md'}));
  assert.match(await files.execute('search_text',{path:'.',query:marker}),/sample\.md:1/);
  assert.match(await files.execute('search_text',{path:'sample.md',query:marker}),/sample\.md:1/);
  await assert.rejects(createFiles(single).execute('search_text',{path:'other.md',query:'other'}));
});
