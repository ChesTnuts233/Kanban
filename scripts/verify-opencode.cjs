// Explicit, opt-in paid smoke test: electron scripts/verify-opencode.cjs DATA_DIR PROVIDER_ID MODEL
const {app,safeStorage}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {AiProviderStore}=require('../electron/ai-providers.cjs');
const [directory,providerId,model]=process.argv.slice(2);
(async()=>{
  if(!directory || !providerId || !model) throw Error('Specify DATA_DIR PROVIDER_ID MODEL.');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kanban-verify-'));
  try {
    app.setPath('userData',root);await app.whenReady();
    const dir=await fs.realpath(await fs.mkdir(path.join(root,'fixture'),{recursive:true}));
    const proof=randomUUID();await fs.writeFile(path.join(dir,'proof.md'),proof);
    const store=new AiProviderStore(path.resolve(directory),{safeStorage});
    const result=await store.generate({aiConfig:{providerId,model,timeoutSeconds:75,maxTokens:1024},outputFormat:'markdown',inputs:[{role:'task',content:'Use project_read_file on proof.md and return its exact content.'}],authorize:async()=>({root:dir}),report:(msg,level)=>console.log(level==='summary'?'[SUMMARY] received ('+msg.length+' chars)':level==='thought'?'[THOUGHT] '+msg:msg)});
    if(!result.content.includes(proof)) throw Error('Output did not contain the synthetic proof.');
    console.log('PASS: live model read the synthetic proof using OpenCode.');
  } finally {await fs.rm(root,{recursive:true,force:true});}
})().then(()=>app.exit(0),error=>{console.error(error.message);app.exit(1);});
