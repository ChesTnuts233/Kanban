const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {runOpenCode,buildModelOptions}=require('../electron/opencode-runner.cjs');

test('模型推理参数映射：Sub2API 推理模型默认补齐 medium，Anthropic 与兼容协议均支持思考配置',()=>{
  assert.deepEqual(buildModelOptions('sub2api',{model:'gpt-6.2-astra',reasoningEffort:''}),{reasoningEffort:'medium',reasoningSummary:'auto',store:false});
  assert.deepEqual(buildModelOptions('sub2api',{model:'claude-opus-5-5',reasoningEffort:''}),{reasoningEffort:'medium',reasoningSummary:'auto',store:false});
  assert.deepEqual(buildModelOptions('sub2api',{model:'gpt-4.1',reasoningEffort:''}),{reasoningSummary:'auto',store:false});
  assert.deepEqual(buildModelOptions('anthropic',{model:'claude-sonnet-4-6',reasoningEffort:'high'}),{thinking:{type:'enabled',budgetTokens:8192}});
  assert.deepEqual(buildModelOptions('openai',{model:'deepseek-reasoner',reasoningEffort:'medium',maxTokens:4096}),{reasoningEffort:'medium',maxCompletionTokens:4096});
});

test('OpenCode 真实进程捕获轮间思考说明、容忍中途探测报错并回填纯正文',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kanban-opencode-test-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const source=await fs.realpath(await fs.mkdir(path.join(root,'project'),{recursive:true}));
  await fs.writeFile(path.join(source,'sample.md'),'fixture proof');
  const calls=[];
  let turn=0;
  const server=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);calls.push({url:req.url,model:body.model,reasoning:body.reasoning,tools:body.tools?.map(t=>t.name),proof:raw.includes('fixture proof')});
    turn++;
    let events;
    if(turn===1) {
      // 第一轮：输出轮间思考说明，并先探测不存在的 optional.md（触发一次可恢复工具错误）
      const thought={type:'message',id:'msg_t1',role:'assistant',content:[{type:'output_text',text:'先探测可选配置文件是否存在。',annotations:[]}]};
      const fc={type:'function_call',id:'fc_1',call_id:'call_1',name:'project_read_file',arguments:JSON.stringify({path:'optional.md',start:1})};
      events=[
        {type:'response.output_item.added',output_index:0,item:thought},
        {type:'response.output_text.delta',item_id:thought.id,output_index:0,content_index:0,delta:'先探测可选配置文件是否存在。'},
        {type:'response.output_item.done',output_index:0,item:{...thought,status:'completed'}},
        {type:'response.output_item.added',output_index:1,item:fc},
        {type:'response.output_item.done',output_index:1,item:{...fc,status:'completed'}},
        {type:'response.completed',response:{id:'resp_1',model:'gpt-6.2-astra',created_at:1,status:'completed',output:[thought,fc],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}
      ];
    } else if(turn===2) {
      // 第二轮：模型自行纠正并读取 sample.md
      const thought={type:'message',id:'msg_t2',role:'assistant',content:[{type:'output_text',text:'可选配置不存在，改读 sample.md 核实正文。',annotations:[]}]};
      const fc={type:'function_call',id:'fc_2',call_id:'call_2',name:'project_search_text',arguments:JSON.stringify({path:'sample.md',query:'fixture'})};
      events=[
        {type:'response.output_item.added',output_index:0,item:thought},
        {type:'response.output_text.delta',item_id:thought.id,output_index:0,content_index:0,delta:'可选配置不存在，改读 sample.md 核实正文。'},
        {type:'response.output_item.done',output_index:0,item:{...thought,status:'completed'}},
        {type:'response.output_item.added',output_index:1,item:fc},
        {type:'response.output_item.done',output_index:1,item:{...fc,status:'completed'}},
        {type:'response.completed',response:{id:'resp_2',model:'gpt-6.2-astra',created_at:2,status:'completed',output:[thought,fc],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}
      ];
    } else {
      const msg={type:'message',id:'msg_final',role:'assistant',content:[{type:'output_text',text:'verified',annotations:[]}]};
      events=[
        {type:'response.output_item.added',output_index:0,item:msg},
        {type:'response.output_text.delta',item_id:msg.id,output_index:0,content_index:0,delta:'verified'},
        {type:'response.output_item.done',output_index:0,item:{...msg,status:'completed'}},
        {type:'response.completed',response:{id:'resp_3',model:'gpt-6.2-astra',created_at:3,status:'completed',output:[msg],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}
      ];
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const logs=[];
  const args={directory:root,scope:{root:source},protocol:'sub2api',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',cfg:{model:'gpt-6.2-astra',reasoningEffort:''},systemText:'Read sample.md.',userText:'verify',report:(m,level)=>logs.push({m,level}),signal:AbortSignal.timeout(25000)};
  let result;try {result=await runOpenCode(args);}catch(e){throw Error(e.message+' '+JSON.stringify({calls:calls.slice(0,4),logs:logs.slice(0,15)}));}
  assert.equal(result,'verified');
  assert.equal(calls[0].url,'/v1/responses');
  assert.deepEqual(calls[0].reasoning,{effort:'medium',summary:'auto'});
  assert.equal(calls[0].proof,false);
  assert.equal(calls.at(-1).proof,true);
  assert.deepEqual(calls[0].tools.sort(),['project_list_directory','project_read_file','project_search_text']);
  const thoughts=logs.filter(l=>l.level==='thought').map(l=>l.m);
  assert.deepEqual(thoughts,['先探测可选配置文件是否存在。','可选配置不存在，改读 sample.md 核实正文。']);
  assert.ok(!logs.some(l=>l.m==='verified'));
});

test('OpenCode 真实进程支持非 Sub2API（OpenAI 兼容 / DeepSeek）原生 reasoning_content 思考输出',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'kanban-opencode-compat-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const server=http.createServer(async(req,res)=>{
    for await(const _ of req){}
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const chunks=[
      {id:'c1',object:'chat.completion.chunk',created:1,model:'deepseek-reasoner',choices:[{index:0,delta:{role:'assistant',reasoning_content:'先梳理文档章节脉络'},finish_reason:null}]},
      {id:'c1',object:'chat.completion.chunk',created:1,model:'deepseek-reasoner',choices:[{index:0,delta:{content:'# 结构化结论'},finish_reason:null}]},
      {id:'c1',object:'chat.completion.chunk',created:1,model:'deepseek-reasoner',choices:[{index:0,delta:{},finish_reason:'stop'}]}
    ];
    res.end(chunks.map(c=>'data: '+JSON.stringify(c)+'\n\n').join('')+'data: [DONE]\n\n');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const logs=[];
  const out=await runOpenCode({directory:root,protocol:'openai',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',cfg:{model:'deepseek-reasoner'},systemText:'s',userText:'u',report:(m,level)=>logs.push({m,level}),signal:AbortSignal.timeout(20000)});
  assert.equal(out,'# 结构化结论');
  assert.ok(logs.some(l=>l.level==='summary' && l.m.includes('先梳理文档章节脉络')));
});
