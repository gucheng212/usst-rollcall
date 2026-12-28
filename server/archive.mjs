import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID,createHash } from 'node:crypto';
import { spawn,execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Transform, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream,existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { throttle } from './httpx.mjs';
import { config } from './config.mjs';
import { session } from './session.mjs';
import { accountFile,readJson,writeJson } from './store.mjs';
import { SessionExpired } from './tron.mjs';
const limit = 300*1024*1024;
const extensions = /\.(pdf|docx?|pptx?|xlsx?|txt|md|csv|rtf|odt|odp|zip|rar|7z|png|jpe?g)$/i;
const hash = text=>createHash('sha256').update(text).digest('hex').slice(0,12);
export function safeName(text,n=50){
  const clean=String(text||'').normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e]/g,'_').slice(0,n).trim().replace(/[. ]+$/,'');
  return (!clean?'未命名':/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)?'_'+clean:clean);
}
export function extract(activities){
  const docs=[];
  for(const a of activities){
    if(!['material','homework','learning_activity'].includes(a.type)||a.published===false||a.is_started===false||a.is_locked) continue;
    for(const u of a.uploads||[]){
      if(!extensions.test(u.name)||u.deleted||u.allow_download!==true||u.origin_allow_download===false||!Number.isSafeInteger(+u.id)||+u.id<=0||u.status && u.status!=='ready') continue;
      const category = /答案|解答|解析/.test(a.title+u.name)?'习题解答':/复习|期末|考纲/.test(a.title+u.name)?'复习资料':a.type==='homework'?'作业题目':'课程课件';
      const stamp=String(u.updated_at||u.created_at||a.updated_at||'');
      docs.push({upload:+u.id,ref:Number(u.reference_id)||null,title:a.title,name:u.name,category,size:Number(u.size)||0,stamp});
    }
  }
  return docs;
}
export async function download(tron,doc,target,signal){
  if(doc.size>limit) throw Error('超过 300 MB');
  let url=new URL('/api/uploads/'+doc.upload+'/blob',config.tenantBase);
  const stop=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
  for(let n=0;n<5;n++){
    const local=url.origin===new URL(config.tenantBase).origin;
    const headers=local?{cookie:tron.http.jar.headerFor(url.href),'user-agent':config.userAgent}:{};
    const res=await throttle.run(()=>fetch(url,{headers,signal:stop,redirect:'manual'}));
    if(res.status>=300&&res.status<400 && res.headers.get('location')){
      await res.body?.cancel();
      url=new URL(res.headers.get('location'),url);
      if(url.protocol!=='https:'||url.username||url.password||/\/(login|authserver)(\/|$)/i.test(url.pathname))throw Error('下载跳转受限，请检查登录状态');
      continue;
    }
    if(res.status!==200||!res.body||/html|json|application\/xml|text\/xml/i.test(res.headers.get('content-type')||'')){
      await res.body?.cancel();throw Error('未取得附件 ('+res.status+')');
    }
    let size=0;
    const digest=createHash('sha256');
    const check=new Transform({transform(chunk,enc,done){
      if(!size && /^\s*(?:<!doctype html|<html)/i.test(chunk.subarray(0,160).toString()))return done(Error('响应为网页'));
      size+=chunk.length;
      if(size>limit)return done(Error('超过 300 MB'));
      digest.update(chunk);done(null,chunk);
    }});
    await pipeline(Readable.fromWeb(res.body),check,createWriteStream(target,{flags:'wx'}),{signal:stop});
    if(!size||doc.size && size!==doc.size)throw Error('文件长度与平台不一致');
    return {size,digest:digest.digest('hex')};
  }
  throw Error('下载重定向次数过多');
}
const py = path.join(process.env.USERPROFILE||'', '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
const extractor=fileURLToPath(new URL('./index-text.py',import.meta.url));
async function indexText(file,key,id){
  if(!/\.(pdf|docx|pptx|xlsx|md|csv|txt)$/i.test(file))return false;
  try{
    const {stdout}=await promisify(execFile)(existsSync(py)?py:'python',['-I','-X','utf8',extractor,file],{windowsHide:true,timeout:45000,maxBuffer:4500000});
    if(!stdout.trim())return false;
    await writeJson(accountFile(key,'index/'+id+'.json'),stdout.trim());return true;
  }catch{return false}
}
export function defaultRoot(){return path.resolve('课程资料')}
const cleanRoot=dir=>{
  if(!dir)return defaultRoot();
  if(!/^[a-z]:[\\/]/i.test(dir)||dir.includes('\0')) throw Error('请选择本机磁盘目录');
  return path.resolve(dir);
};
function fileOf(row){
  const root=cleanRoot(row.root);
  const file=path.resolve(root,row.rel);
  if(!file.startsWith(root+path.sep)||!extensions.test(file))throw Error('无效的归档路径');
  return file;
}
async function verifyDir(root,dir){
  let parent=root;
  await fs.mkdir(root,{recursive:true});
  for(const part of path.relative(root,dir).split(path.sep)){
    parent=path.join(parent,part);
    if(!parent.startsWith(root+path.sep))throw Error('无效目录');
    await fs.mkdir(parent,{recursive:true});
    if((await fs.lstat(parent)).isSymbolicLink())throw Error('跳过重定向文件夹');
  }
}
export class Library {
  constructor(tron,active=()=>session.tron===tron){
    this.tron=tron;this.active=active;this.key=tron.cacheKey;
    this.file=accountFile(this.key,'archive.json');
    this.ready=readJson(this.file,{rows:[],auto:false,root:defaultRoot(),courses:[]}).then(data=>this.data=data);
  }
  async list(query=''){
    await this.ready;
    let rows=this.data.rows.slice().reverse();
    const q=query.trim().toLowerCase();
    if(q){
      const matches=[];
      for(const r of rows){
        if([r.name,r.course,r.title,r.category,r.term].join(' ').toLowerCase().includes(q)){matches.push(r);continue;}
        if(!r.indexed)continue;
        const body=await readJson(accountFile(this.key,'index/'+r.id+'.json'),'');
        const i=body.toLowerCase().indexOf(q);
        if(i>=0)matches.push({...r,snippet:body.slice(Math.max(0,i-20),i+55)});
      }
      rows=matches;
    }
    return {...this.data,rows,running:!!this.job,progress:this.progress||'',total:this.data.rows.length};
  }
  async configure({auto,root,courses}){
    await this.ready;
    if(this.job)throw Error('请等待归档结束');
    const next={...this.data,auto:!!auto,root:cleanRoot(root),courses:Array.isArray(courses)?courses.map(String):[]};
    await writeJson(this.file,next);this.data=next;
  }
  async open(id,folder){
    await this.ready;
    const row=this.data.rows.find(x=>x.id===id);
    let file;
    if(id){
      if(!row)throw Error('资料不存在');
      file=fileOf(row);
      if(!(await fs.lstat(file)).isFile())throw Error('请重新同步');
      if(folder)file=path.dirname(file);
    }else{
      file=path.join(this.data.root,this.key.slice(0,8));await fs.mkdir(file,{recursive:true});
    }
    if(process.platform!=='win32')throw Error('请从归档目录打开');
    const child=spawn(path.join(process.env.SystemRoot,'explorer.exe'),[file],{windowsHide:true,stdio:'ignore'});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
    child.unref();
  }
  cancel(){this.controller?.abort()}
  start(){
    if(this.job)return this.job;
    this.controller=new AbortController();
    this.job=this.run(this.controller.signal).finally(()=>{this.job=null;this.progress=''});
    return this.job;
  }
  async run(signal){
    await this.ready;
    const state=this.data;
    const summary={added:0,skipped:0,errors:[],scanned:0};
    const check=()=>{if(signal.aborted||!this.active())throw Error('同步已停止')};
    try{
      const semesters=await this.tron.semesters();
      const current=semesters.find(s=>s.active);
      if(!current&&!state.courses.length)throw Error('未找到当前学期，请选择指定课程');
      const all=await this.tron.courses({force:true});
      const courses=all.filter(c=>state.courses.length?state.courses.includes(String(c.id)):String(c.semesterId)===String(current.id));
      if(!courses.length)throw Error('没有匹配的课程，请检查同步范围');
      for(const course of courses){
        check();
        const term=semesters.find(s=>String(s.id)===String(course.semesterId))?.name||course.semesterCode||'其他学期';
        const name=course.shortName||course.name;
        this.progress=(summary.scanned+1)+' / '+courses.length+' · '+name;
        try{
          const {activities}=await this.tron.api('/api/courses/'+encodeURIComponent(course.id)+'/activities?sub_course_id=0');
          if(!Array.isArray(activities))throw Error('无法解析课程活动');
          summary.scanned++;
          for(const doc of extract(activities)){
            check();
            const version=hash(JSON.stringify([course.id,doc.upload,doc.stamp,doc.size,doc.name]));
            const prev=state.rows.findLast(r=>r.version===version&&r.root===state.root);
            if(prev && await fs.lstat(fileOf(prev)).then(s=>s.isFile()&&s.size===prev.size).catch(()=>false)){
              summary.skipped++;continue;
            }
            const dir=path.join(state.root,this.key.slice(0,8),safeName(term,28),safeName(name,35)+'_'+safeName(course.id,12),doc.category);
            const tmp=path.join(dir,'.'+randomUUID()+'.part');
            try{
              await verifyDir(state.root,dir);
              const info=await download(this.tron,doc,tmp,signal);
              check();
              const ext=path.extname(doc.name);
              const stem=safeName(path.basename(doc.name,ext),55);
              let file;
              for(let i=0;i<=999;i++){
                file=path.join(dir,stem+(i?' ('+(i+1)+')':'')+ext);
                try{await fs.copyFile(tmp,file,fs.constants.COPYFILE_EXCL);break}
                catch(e){if(e.code!=='EEXIST'||i===999)throw e}
              }
              const id=randomUUID();
              const row={...doc,...info,id,version,course:name,courseId:course.id,term,root:state.root,rel:path.relative(state.root,file),saved:new Date().toISOString()};
              state.rows.push(row);summary.added++;
              await writeJson(this.file,state);
              row.indexed=await indexText(file,this.key,id);
            }catch(e){summary.errors.push(doc.name+' · '+e.message)}
            finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
          }
        }catch(e){if(e instanceof SessionExpired)throw e;summary.errors.push(name+' · '+e.message)}
      }
    }catch(e){summary.errors.push(e.message);if(e instanceof SessionExpired&&this.active())await session.logout(true)}
    finally{state.last={...summary,at:new Date().toISOString()};await writeJson(this.file,state)}
    return summary;
  }
}
export const library=tron=>tron.library??=new Library(tron);
