import {session,changes} from './session.mjs';
import {monitor} from './monitor.mjs';
import {accountFile,loadSettings,readJson,writeJson} from './store.mjs';
import {library} from './archive.mjs';
import {reminders} from '../web/agenda.mjs';
import {SessionExpired} from './tron.mjs';
import {log} from './logger.mjs';
import {jsonBody} from './httpserver.mjs';
const planFile=t=>accountFile(t.cacheKey,'plan.json');
const getPlan=t=>readJson(planFile(t),{rooms:{},changes:{}});
const desktop=process.env.USST_DESKTOP==='1';
const native=data=>{ if(desktop) console.log('USST_EVENT '+JSON.stringify(data)); };
let owner=null, timer=null;
export function campus(route,broadcast){
  const auth=(method,url,fn)=>route(method,url,req=>session.withSession(t=>fn(t,req)));
  auth('GET','/api/plan',getPlan);
  auth('POST','/api/plan',async(t,req)=>{
    const p=await getPlan(t);
    const {id,change,courseId,room}=await jsonBody(req);
    if(!/^[a-z0-9_-]{1,100}$/i.test(id)||id==='__proto__')throw Error('无效课时');
    if(change){
      if(!change.skip&&(!/^\d{4}-\d\d-\d\d$/.test(change.day)||!/^\d\d:\d\d$/.test(change.start)||!/^\d\d:\d\d$/.test(change.end)||change.start>=change.end))throw Error('请检查上课时间');
      p.changes[id]=change;
    }else delete p.changes[id];
    if(room!==undefined&&/^\d+$/.test(courseId))p.rooms[courseId]=String(room).slice(0,70);
    await writeJson(planFile(t),p);return p;
  });
  auth('GET','/api/library',(t,req)=>library(t).list(req.query.get('q')||''));
  auth('POST','/api/library',async(t,req)=>{
    const b=await jsonBody(req),lib=library(t);
    if(b.action==='settings')await lib.configure(b);
    else if(b.action==='open')await lib.open(b.id,b.folder);
    else if(b.action==='sync')sync(lib);
    else if(b.action==='cancel')lib.cancel();
    else throw Error('不支持的操作');
    return {ok:true};
  });
  function sync(lib){
    if(lib.job)return;
    lib.start().then(r=>{
      if(lib.active())broadcast('library',{added:r.added,failed:r.errors.length});
    }).catch(e=>log.warn('library',e.message));
  }
  function send(title,body,kind){
    native({title,body,kind});
    if(kind!=='active')broadcast('reminder',{title,body,kind});
  }
  function start(){
    const t=session.tron;
    if(!t||t===owner)return;
    owner=t;
    const file=accountFile(t.cacheKey,'reminders.json');
    let seen={},todos,table,nextTodo=0,nextTable=0,busy=false,nextSync=0;
    const valid=()=>session.tron===t;
    async function cycle(){
      if(!valid()||busy)return;
      busy=true;
      try{
        const settings=await loadSettings();
        const lib=library(t);await lib.ready;
        if(!valid())return;
        if(lib.data.auto&&Date.now()>nextSync&&!lib.job){
          nextSync=Date.now()+3600000;
          const remaining=(Date.parse(lib.data.last?.at)||0)+3600000-Date.now();
          if(remaining<=0)sync(lib);
          else nextSync=Date.now()+remaining;
        }
        async function refresh(){
          const jobs=[];
          if(settings.homeworkNotify&&Date.now()>=nextTodo){
            jobs.push(t.todos().then(list=>{todos=list;nextTodo=Date.now()+300000}));
          }
          if(settings.classNotify&&Date.now()>=nextTable){
            jobs.push(t.timetable().then(data=>{table=data;nextTable=Date.now()+(data.failed?.length?120000:1800000)}));
          }
          for(const answer of await Promise.allSettled(jobs)){
            if(answer.status==='rejected'){
              if(answer.reason instanceof SessionExpired)throw answer.reason;
              log.warn('提醒','待办或课表刷新失败，稍后重试');
            }
          }
        }
        await refresh();
        const plan=await getPlan(t);
        if(!valid())return;
        let changed=false;
        for(const item of reminders(todos,table,plan)){
          if(!settings[item.kind+'Notify']||seen[item.key])continue;
          seen[item.key]=Date.now();changed=true;
          send(item.title,item.body,item.kind);
        }
        if(changed){
          seen=Object.fromEntries(Object.entries(seen).filter(([,at])=>Date.now()-at<86400000*14));
          await writeJson(file,seen);
        }
      }catch(e){
        if(e instanceof SessionExpired&&valid())await session.logout(true);
        else log.warn('提醒',e.message);
      }finally{busy=false}
    }
    readJson(file,{}).then(data=>{
      if(!valid())return;
      seen=data;
      timer=setInterval(cycle,30000);timer.unref();cycle();
    });
  }
  changes.on('login',start);
  changes.on('restored',()=>{
    broadcast('session',session.snapshot());
    start();monitor.start().catch(e=>log.warn('monitor',e.message));
  });
  changes.on('expired',()=>native({title:'登录已失效',body:'请重新登录畅课助手',kind:'login'}));
  changes.on('logout',()=>{
    owner?.library?.cancel();clearInterval(timer);owner=null;
    monitor.stop();monitor.handled.clear();monitor.lastActive=[];monitor.lastError=null;monitor.lastPollAt=null;
    broadcast('session',session.snapshot());
  });
  monitor.on('active',async items=>{
    const t=session.tron;if(!t||!desktop)return;
    const settings=await loadSettings();if(!settings.notify||session.tron!==t)return;
    t.alerts??=new Set();
    for(const i of items){
      if(i.settled||t.alerts.has(i.id))continue;
      t.alerts.add(i.id);send('新签到 · '+(i.courseName||i.title),i.typeLabel+'，请打开助手查看','active');
    }
  });
}
