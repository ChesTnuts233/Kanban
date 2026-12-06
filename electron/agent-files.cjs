const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {constants} = require('node:fs');
const {isTextCandidate} = require('./project-context.cjs');

const denied = name => name.startsWith('.') || /^(node_modules|vendor|dist|build|coverage|release|userdata|keychains)$/i.test(name) || /(?:^|[-_.])(?:credentials?|secrets?|tokens?|api[-_]?keys?|private[-_]?keys?)(?:$|[-_.])/i.test(name);
function inside(root,file) { const rel=path.relative(root,file); return rel!=='..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel); }
function references(inputs) {
  const result=new Set();
  for(const item of inputs.filter(i=>['task','prompt'].includes(i?.role))) {
    const text=String(item.content).replaceAll(String.fromCharCode(96),'"');
    const pattern=/(?:^|[\s：，(（]|(?=["']))(?:["']((?:\/|[A-Za-z]:[\\/]|\.\.?[\\/])[^"'\n]+)["']|((?:\/(?!\/)|[A-Za-z]:[\\/]|\.\.?[\\/])[^\s，。；：！？"')）]+))/gu;
    for(const found of text.matchAll(pattern)) result.add(found[1] || found[2]);
  }
  return [...result];
}
function createPermissions() {
  const grants=new Map(), last=new Map();
  return async (inputs,provider,confirm)=>{
    const refs=references(inputs); if(!refs.length) return null;
    if(refs.length!==1) throw new Error('每次运行请指定一个工程目录或文件。');
    const key=JSON.stringify([provider.id,provider.baseUrl]), previous=last.get(key), ref=refs[0];
    if(!path.isAbsolute(ref) && !previous) throw new Error('首次运行请指定工程绝对路径。');
    const file=await fs.realpath(path.resolve(previous || '.',ref)).catch(()=>{throw new Error('工程路径不存在；带空格的路径请用双引号括起。');});
    if(!path.isAbsolute(ref) && !inside(previous,file)) throw new Error('相对路径超出工程范围。');
    if(file===path.parse(file).root || file===os.homedir() || file.split(path.sep).some(denied)) throw new Error('请指定具体的非敏感工程目录。');
    const stat=await fs.stat(file);
    if(!stat.isDirectory() && !(stat.isFile() && isTextCandidate(path.basename(file)))) throw new Error('请选择工程目录或源码文本文件。');
    const roots=grants.get(key) || new Set();
    if(![...roots].some(root=>inside(root,file))) {
      if(!await confirm(file,provider)) throw new Error('未授权读取工程，本次运行已取消。');
      roots.add(file); grants.set(key,roots);
    }
    if(stat.isDirectory()) last.set(key,file);
    return {root:stat.isDirectory()?file:path.dirname(file), only:stat.isDirectory()?null:path.basename(file)};
  };
}
function createFiles({root,only},report=()=>{}) {
  let calls=0,remaining=64000,scanned=0,successes=0;
  async function resolve(rel) {
    if(typeof rel!=='string' || rel.length>1024) throw new Error('路径参数无效。');
    if(path.isAbsolute(rel)) throw new Error('工具需要相对路径；工程根目录请用「.」。');
    if(rel.split(/[\\/]/).some(part=>part==='..' || (part!=='.' && denied(part)))) throw new Error('路径越界或命中了受限文件规则。');
    const file=path.resolve(root,rel);
    if(!inside(root,file) || (only && file!==root && file!==path.join(root,only)) || await fs.realpath(file)!==file) throw new Error('路径不在授权范围，或为符号链接。');
    return file;
  }
  async function* entries(dir) {
    for await(const entry of await fs.opendir(await resolve(dir))) {
      if(++scanned>8000) throw new Error('工程过大，请缩小读取范围。');
      if(denied(entry.name) || entry.name==='target' || entry.isSymbolicLink() || (only && entry.name!==only)) continue;
      if(entry.isDirectory() || (entry.isFile() && isTextCandidate(entry.name))) yield entry;
    }
  }
  async function read(rel) {
    const file=await resolve(rel);
    if(!isTextCandidate(path.basename(file))) throw new Error('仅允许读取源码文本。');
    const handle=await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const stat=await handle.stat(), current=await fs.stat(file);
      const devMismatch=current.dev!==0 && stat.dev!==0 && current.dev!==stat.dev;
      if(!stat.isFile() || stat.nlink!==1 || stat.size>524288 || current.ino!==stat.ino || devMismatch || await fs.realpath(file)!==file) throw new Error('文件不可读或过大。');
      const buf=Buffer.alloc(stat.size); const {bytesRead}=await handle.read(buf,0,buf.length,0);
      if(buf.includes(0)) throw new Error('跳过二进制文件。');
      return buf.toString('utf8',0,bytesRead).split(/\r?\n/);
    } finally { await handle.close(); }
  }
  return {get successes(){return successes;},async execute(name,args) {
    if(++calls>24 || remaining<=0) throw new Error('工程读取预算已用完。');
    const dir=args.path || '.'; let lines=[];
    if(name==='read_file') { const start=args.start || 1; lines=(await read(dir)).slice(start-1,start+99); }
    else if(name==='list_directory') { for await(const entry of entries(dir)) { lines.push(entry.name+(entry.isDirectory()?'/':'')); if(lines.length>=200) break; } }
    else if(name==='search_text') {
      const target=await fs.stat(await resolve(dir));
      const matchLines=(relPath,content)=>{
        for(let i=0;i<content.length && lines.length<40;i++) {
          if(content[i].includes(args.query)) lines.push(relPath+':'+(i+1)+': '+content[i].slice(0,300));
        }
      };
      if(target.isFile()) {
        matchLines(dir,await read(dir));
      } else {
        const queue=[dir]; let count=0;
        while(queue.length && count<80 && lines.length<40) {
          const current=queue.shift();
          for await(const entry of entries(current)) {
            const rel=path.join(current,entry.name);
            if(entry.isDirectory()) queue.push(rel);
            else { const content=await read(rel).catch(()=>[]); count++; matchLines(rel,content); }
            if(count>=80 || lines.length>=40) break;
          }
        }
      }
    } else throw new Error('未知工具。');
    const result=lines.join('\n').slice(0,Math.min(remaining,12000)); remaining-=result.length; successes++;
    report(name+' · '+dir); return result || '（无结果）';
  }};
}
module.exports={references,createPermissions,createFiles};
