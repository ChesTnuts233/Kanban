const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {createFiles} = require('./agent-files.cjs');

const schema = (properties,required) => ({type:'object',properties,required,additionalProperties:false});
const rel = {type:'string',description:'Relative path; use . for the root.'};
const tools = [
  {name:'list_directory',description:'List authorized source files',inputSchema:schema({path:rel},['path'])},
  {name:'read_file',description:'Read up to 100 lines',inputSchema:schema({path:rel,start:{type:'integer',minimum:1}},['path'])},
  {name:'search_text',description:'Search literal text in a directory or file',inputSchema:schema({path:rel,query:{type:'string',minLength:1,maxLength:200}},['path','query'])}
];

// Stateless MCP endpoint. The process never runs in the user's project, nor gets native file/shell tools.
async function serveFiles(scope,report) {
  const files=createFiles(scope), token=randomUUID();
  let failure;
  const server=http.createServer(async(req,res)=>{
    if(req.url!=='/'+token || req.headers.origin || req.method!=='POST') {res.writeHead(405).end();return;}
    try {
      let raw=''; for await(const chunk of req) { raw+=chunk; if(raw.length>65536) throw Error(); }
      const {method,params,id}=JSON.parse(raw);
      if(id==null) { res.writeHead(202).end(); return; }
      let result;
      if(method==='initialize') result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'kanban-readonly',version:'1'}};
      else if(method==='tools/list') result={tools};
      else if(method==='tools/call') {
        const name=params.name,args=params.arguments || {};
        if(!tools.some(t=>t.name===name) || typeof args.path!=='string' || (name==='read_file' && args.start!==undefined && (!Number.isSafeInteger(args.start) || args.start<1)) || (name==='search_text' && (typeof args.query!=='string' || !args.query.length || args.query.length>200))) throw Error();
        const label=name+' · '+args.path.replace(/[\r\n]/g,' ').slice(0,200);
        report?.('开始 '+label);
        try { const value=await files.execute(name,args);result={content:[{type:'text',text:value}]}; report?.('完成 '+label); }
        catch(error) { failure=label+'：'+(error.code || error.message);report?.(failure,'error');result={isError:true,content:[{type:'text',text:failure}]}; }
      } else if(method==='ping') result={};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result?{jsonrpc:'2.0',id,result}:{jsonrpc:'2.0',id,error:{code:-32601,message:'Method not supported'}}));
    } catch {res.writeHead(400).end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {url:'http://127.0.0.1:'+server.address().port+'/'+token,get successes(){return files.successes;},get failure(){return failure;},close(){server.close();server.closeAllConnections();}};
}

function executable() {
  const pkg='opencode-'+(process.platform==='win32'?'windows':process.platform)+'-'+process.arch;
  const file=path.join(path.dirname(require.resolve(pkg+'/package.json')),'bin',process.platform==='win32'?'opencode.exe':'opencode');
  return file.replace(/app\.asar([/\\])/,'app.asar.unpacked$1');
}

const ANTHROPIC_BUDGETS = {minimal:1024,low:2048,medium:4096,high:8192,xhigh:12000,max:16000,ultra:24000};
const SUB2API_DEFAULT_REASONING_RE = /^(?:gpt-(?:[5-9]|reserve)|o[1-9]|claude-(?!3-|haiku-4-5|sonnet-4-5)|deepseek-r|qwq)/i;

function buildModelOptions(protocol, cfg) {
  if (protocol === 'sub2api') {
    const effort = cfg.reasoningEffort || (SUB2API_DEFAULT_REASONING_RE.test(cfg.model) ? 'medium' : '');
    return {
      ...(effort ? {reasoningEffort: effort} : {}),
      reasoningSummary: 'auto',
      store: false,
      ...(cfg.maxTokens ? {maxOutputTokens: cfg.maxTokens} : {})
    };
  }
  if (protocol === 'anthropic') {
    const budget = cfg.reasoningEffort ? (ANTHROPIC_BUDGETS[cfg.reasoningEffort] || 4096) : 0;
    return budget ? {thinking: {type: 'enabled', budgetTokens: budget}} : {};
  }
  return {
    ...(cfg.reasoningEffort ? {reasoningEffort: cfg.reasoningEffort} : {}),
    ...(cfg.maxTokens ? {maxCompletionTokens: cfg.maxTokens} : {})
  };
}

async function runOpenCode({directory,scope,protocol,baseUrl,apiKey,cfg,systemText,userText,report,signal}) {
  if(!/^[a-z0-9._:/-]+$/i.test(cfg.model) || /[{}]/.test(baseUrl)) throw Error('模型名称或地址不适用于 OpenCode。');
  const bin=executable(); await fs.mkdir(directory,{recursive:true});
  const root=await fs.mkdtemp(path.join(directory,'opencode-'));
  let bridge, stepText='', stepReported=false, hasThought=false;
  const flushThought=()=>{
    const text=stepText.trim();
    if(text && !stepReported) {
      stepReported=true;
      hasThought=true;
      report?.(text.slice(0,1200),'thought');
    }
  };
  try {
    if(scope) bridge=await serveFiles(scope,(msg,level)=>{flushThought();report?.(msg,level);});
    const cwd=path.join(root,'work');await fs.mkdir(cwd);
    // Use an explicit attachment, never interpolate user text into OpenCode config or command syntax.
    const input=path.join(cwd,'task.txt'); await fs.writeFile(input,systemText+'\n\n'+userText,{mode:0o600});
    const permission={'*':'deny',...(bridge?{project_list_directory:'allow',project_read_file:'allow',project_search_text:'allow'}:{})};
    const modelOptions=buildModelOptions(protocol,cfg);
    const agentPrompt=bridge
      ? 'Follow the attached task. Use project read-only tools to verify source facts; paths are relative to the authorized root (use . for root; search_text accepts either a directory or a file). Before calling tools in each step, briefly state your current reasoning, findings, and next check in 1-2 concise Chinese sentences. When ready to finish (with no tool calls), output ONLY the requested final document with no extra commentary or outer code fences.'
      : 'Return only the final document. Follow the attached task. No project access is authorized.';
    const config={share:'disabled',autoupdate:false,enabled_providers:['kanban'],permission,
      provider:{kanban:{npm:protocol==='sub2api'?'@ai-sdk/openai':protocol==='anthropic'?'@ai-sdk/anthropic':'@ai-sdk/openai-compatible',name:'Kanban',options:{baseURL:baseUrl,apiKey:'{env:KANBAN_PROVIDER_KEY}'},models:{selected:{id:cfg.model,name:'Selected',temperature:true,reasoning:true,options:modelOptions,...(cfg.maxTokens?{limit:{context:128000,output:cfg.maxTokens}}:{})}}}},
      agent:{canvas:{mode:'primary',permission,...(cfg.temperature!=null?{temperature:cfg.temperature}:{}),...(cfg.topP!=null?{top_p:cfg.topP}:{}),description:'Produce the requested document',prompt:agentPrompt}},
      ...(bridge?{mcp:{project:{type:'remote',url:bridge.url,oauth:false}}}:{})};
    const env={HOME:root,USERPROFILE:root,PATH:path.dirname(bin),XDG_DATA_HOME:path.join(root,'data'),XDG_CACHE_HOME:path.join(root,'cache'),XDG_CONFIG_HOME:path.join(root,'config'),XDG_STATE_HOME:path.join(root,'state'),TMPDIR:root,
      OPENCODE_CONFIG_CONTENT:JSON.stringify(config),KANBAN_PROVIDER_KEY:apiKey || 'not-configured',OPENCODE_DISABLE_MODELS_FETCH:'1',OPENCODE_DISABLE_AUTOUPDATE:'1',OPENCODE_DISABLE_PROJECT_CONFIG:'1',OPENCODE_DISABLE_CLAUDE_CODE:'1',OPENCODE_DISABLE_EXTERNAL_SKILLS:'1',...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root}:{})};
    report?.('OpenCode 已启动'+(bridge?' · 已授权只读工程工具':' · 无工程工具'));
    const child=spawn(bin,['run','--pure','--agent','canvas','--format','json','--thinking','--title','Kanban','-m','kanban/selected','--file',input,'--','Produce the requested document.'],{cwd,env,stdio:['ignore','pipe','pipe'],signal});
    const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    closed.catch(()=>{});child.stderr.resume();
    let output='',reason='',error='',step=0;
    for await(const line of createInterface({input:child.stdout})) {
      let e;try{e=JSON.parse(line);}catch{continue;}
      if(e.type==='step_start') {step++;stepText='';stepReported=false;report?.('第 '+step+' 轮：正在思考与处理…');}
      if(e.type==='reasoning' && e.part?.text?.trim()) {report?.(e.part.text.trim().slice(0,1200),'summary');hasThought=true;}
      if(e.type==='text') {
        stepText+=e.part?.text || '';
        if(stepText.length>1000000) {child.kill();error='生成文档过大';}
      }
      if(e.type==='tool_use') flushThought();
      if(e.type==='step_finish') {
        reason=e.part?.reason;
        if(reason==='stop') output=stepText;
        else if(reason) flushThought();
      }
      if(e.type==='error') error='OpenCode 请求失败：'+(e.error?.name || '未知错误')+(e.error?.data?.statusCode?'（HTTP '+e.error.data.statusCode+'）':'');
    }
    let code;
    try {code=await closed;} finally {if(signal?.aborted) throw Error(signal.reason?.name==='TimeoutError'?'OpenCode 生成超时；已保留原输出。':'已取消 OpenCode 生成；已保留原输出。');}
    if(bridge && !bridge.successes) throw Error(bridge.failure || 'OpenCode 未核实工程内容；已保留原输出。');
    if(error || code!==0 || reason!=='stop' || !output.trim()) throw Error(error || bridge?.failure || 'OpenCode 未完成生成（'+(reason || code)+'）；已保留原输出。');
    if(!hasThought) report?.('本次未收到公开推理摘要。');
    return output;
  } finally {bridge?.close();await fs.rm(root,{recursive:true,force:true});}
}
module.exports={runOpenCode,serveFiles,buildModelOptions};
