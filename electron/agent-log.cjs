const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const codes={UND_ERR_CONNECT_TIMEOUT:'连接服务商超时',ETIMEDOUT:'网络超时',ECONNRESET:'连接被重置',ENOTFOUND:'域名解析失败',EAI_AGAIN:'域名解析暂时失败',ECONNREFUSED:'连接被拒绝',CERT_HAS_EXPIRED:'TLS 证书已过期',UND_ERR_SOCKET:'网络连接中断'};
function requestFailure(error,host,signal) {
  let reason='未取得可识别的错误码，请检查网络及服务商的 Responses 流式接口';
  for(let depth=0,current=error;current && depth<6;depth++,current=current.cause) {
    if(Number.isInteger(current.statusCode) && current.statusCode>=400 && current.statusCode<=599) {reason='服务商返回 HTTP '+current.statusCode;break;}
    if(Object.hasOwn(codes,current.code)) {reason=codes[current.code]+' ('+current.code+')';break;}
    if(['AI_TypeValidationError','AI_JSONParseError'].includes(current.name)) {reason='服务商响应格式不符合 Responses 流协议';break;}
  }
  if(signal?.aborted) reason=signal.reason?.name==='TimeoutError'?'已达到 AI 节点的总超时时间':'请求已取消';
  return 'Agent 请求失败：'+host+'：'+reason+'。';
}
const clean=value=>String(value??'').replace(/[\x00-\x1f\x7f]/g,' ').replace(/Bearer\s+\S+|sk-[a-z\d_-]+/gi,'[已隐藏]').slice(0,300);
function createAgentLog(directory,limit=1024*1024) {
  const file=path.join(directory,'agent.jsonl'); let tail=Promise.resolve();
  function append(event) {
    tail=tail.then(async()=>{
      await fs.mkdir(directory,{recursive:true,mode:0o700});
      const line=JSON.stringify({time:new Date().toISOString(),...event})+'\n';
      const size=await fs.stat(file).then(stat=>stat.size).catch(error=>{if(error.code==='ENOENT') return 0;throw error;});
      if(size+Buffer.byteLength(line)>limit && size) await fs.rename(file,file+'.1');
      await fs.appendFile(file,line,{mode:0o600});
    }).catch(()=>console.warn('Kanban：无法写入 Agent 诊断日志。'));
    return tail;
  }
  return {file,ready:()=>append({event:'ready'}),start(config){
    const context={runId:randomUUID(),provider:clean(config?.providerId),model:clean(config?.model)};
    const record=(event,level='info',message='')=>append({...context,event,level,message:clean(message)});
    record('start'); return {id:context.runId,record};
  }};
}
module.exports={createAgentLog,requestFailure};
