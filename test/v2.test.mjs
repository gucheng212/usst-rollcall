import test from 'node:test';
import assert from 'node:assert/strict';
import {TronClient, SessionExpired} from '../server/tron.mjs';
import {Library,safeName,extract} from '../server/archive.mjs';
import {sessions,reminders,calendar} from '../web/agenda.mjs';
import {mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from '../server/app.mjs';
import {session} from '../server/session.mjs';
import {saveSettings,loadSettings,selectAccount} from '../server/store.mjs';
import {monitor} from '../server/monitor.mjs';

const active=async api=>{
  const t=new TronClient();t.api=api;
  return t.activeRollcalls({courseIds:[1]});
};
test('签到：两个接口同时失败不返回空列表',async()=>{
  await assert.rejects(active(async()=>{throw Error('offline')}),/暂时不可用/);
});
test('签到：一个来源失败保留另一个来源的提醒及失败标记',async()=>{
  const t=new TronClient();
  t.api=async p=>p.includes('radar')?{rollcalls:[{id:13}]}:Promise.reject(Error('offline'));
  t.rollcallDetail=async()=>({});
  const rows=await t.activeRollcalls({courseIds:[1]});
  assert.equal(rows[0].id,13);assert.match(rows.warning,/部分/);
});
test('签到：学校返回两个空列表表示确实没有签到',async()=>{
  assert.deepEqual(await active(async()=>({rollcalls:[]})),[]);
});
test('会话过期不能被空列表吞掉',async()=>{
  await assert.rejects(active(async()=>{throw new SessionExpired()}),SessionExpired);
});
const day='2026-11-23';
const t={cells:[1,2].map(slot=>({courseId:23,courseName:'课程',dates:[day,'2026-12-07'],dayOfWeek:1,slot,startTime:slot===1?'08:00':'08:50',endTime:slot===1?'08:40':'09:30'}))};
test('课表：隔周、跨周与连堂合并',()=>{
  assert.equal(sessions(t,{},day).length,1);
  assert.equal(sessions(t,{},day)[0].end,'09:30');
  assert.equal(sessions(t,{},'2026-11-30').length,0);
  assert.equal(sessions(t,{},'2026-12-07').length,1);
});
test('课表：调课后只出现一次，停课不发提醒',()=>{
  const r=sessions(t,{},day)[0],p={changes:{[r.id]:{...r,day:'2026-11-24'}}};
  assert.equal(sessions(t,p,day).length,0);
  assert.equal(sessions(t,p,'2026-11-24').length,1);
  p.changes[r.id].skip=true;
  assert.equal(sessions(t,p,'2026-11-24').length,0);
  assert.equal(reminders([],t,p,new Date(day+'T07:55')).length,0);
});
test('日历：时间、教室和去重标识',()=>{
  const ics=calendar(sessions(t,{rooms:{23:'A,1'}},day));
  assert.match(ics,/DTSTART;TZID=Asia\/Shanghai:20261123T080000/);
  assert.ok(ics.includes('LOCATION:A\\,1'));
  assert.match(ics,/UID:2026-11-23_23_1@/);
});
test('作业提醒：进入下一级时键名改变，过期不提醒',()=>{
  const todo=[{id:9,dueAt:day+'T10:00'}];
  const items=time=>reminders(todo,t,{},new Date(day+'T'+time));
  assert.equal(items('07:52').length,2);
  assert.equal(items('07:52')[0].key,items('08:00')[0].key);
  assert.notEqual(items('08:00')[0].key,items('09:40')[0].key);
  assert.equal(items('10:00').length,0);
});
const file={id:123,allow_download:true,status:'ready',name:'讲义.pdf',size:8};
const material={published:true,is_started:true,type:'material',title:'课程课件',uploads:[file]};
test('归档：仅收允许下载的已发布文档',()=>{
  assert.equal(extract([material]).length,1);
  for(const changes of [{deleted:true},{status:'waiting'},{allow_download:false},{origin_allow_download:false},{name:'文件.exe'}])
    assert.equal(extract([{...material,uploads:[{...file,...changes}]}]).length,0);
  assert.equal(extract([{...material,published:false}]).length,0);
  assert.equal(extract([{...material,is_started:false}]).length,0);
});
test('文件名适配 Windows 路径',()=>{
  assert.equal(safeName('CON'),'_CON');
  assert.ok(!/[\\/:]/.test(safeName('../a:1')));
});
test('归档：增量、索引查询、同名保留、失败重试、无校外凭据',async()=>{
  const root=await mkdtemp(join(tmpdir(),'usst-lib-'));
  const t=new TronClient(),lib=new Library(t,()=>true);
  t.semesters=async()=>[{active:true,id:1,name:'秋季'}];
  t.courses=async()=>[{id:3,semesterId:1,name:'测试课程'}];
  let stamp='a';
  t.api=async()=>({activities:[{...material,uploads:[{...file,updated_at:stamp,name:'sample.txt'}]}]});
  await lib.configure({root,auto:true,courses:[]});
  const old=global.fetch;let calls=0;
  try{
    t.http.jar.headerFor=()=> 'test=value';
    global.fetch=async(url,{headers})=>{
      if(url.hostname!=='cdn.example.org')return new Response(null,{status:302,headers:{location:'https://cdn.example.org/file'}});
      assert.equal(headers.cookie,undefined);
      calls++;return new Response(stamp==='a'?'contents':stamp==='b'?'version2':'short');
    };
    await Promise.all([lib.start(),lib.start()]);
    assert.equal(calls,1);
    assert.equal((await lib.start()).skipped,1);
    if(lib.data.rows[0].indexed)assert.equal((await lib.list('contents')).rows.length,1);
    stamp='b';await lib.start();
    const [v1,v2]=lib.data.rows;assert.notEqual(v1.rel,v2.rel);
    assert.equal(await readFile(join(root,v1.rel),'utf8'),'contents');
    stamp='c';assert.equal((await lib.start()).errors.length,1);
    assert.equal(lib.data.rows.length,2);
    await writeFile(join(root,v1.rel),'local');
    stamp='a';await lib.start();assert.equal(await readFile(join(root,v1.rel),'utf8'),'local');
  }finally{global.fetch=old}
});
test('不同账号的课程缓存和自动签到选项彼此隔离',async()=>{
  const a=new TronClient(),b=new TronClient();
  a.api=async()=>({courses:[{id:1}]});b.api=async()=>({courses:[{id:2}]});
  assert.equal((await a.courses())[0].id,1);
  assert.equal((await b.courses())[0].id,2);
  selectAccount(a.cacheKey);await saveSettings({autoAnswer:true});
  selectAccount(b.cacheKey);assert.equal((await loadSettings()).autoAnswer,false);
  selectAccount('guest');
});
test('只开提醒时保存设置不关巡检，课程出勤率按筛选并排除未知',async()=>{
  const t=new TronClient();session.tron=t;session.profile={id:123};
  selectAccount(t.cacheKey);
  t.courses=async()=>[];t.activeRollcalls=async()=>[];
  t.rollcallHistory=async()=>({items:['signed','leave','absent','unknown'].map((attendance,i)=>({attendance,courseId:i===2?2:1}))});
  const server=createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const api=async(p,body)=>fetch('http://127.0.0.1:'+server.address().port+'/api/'+p,body?{method:'POST',body:JSON.stringify(body)}:{}).then(r=>r.json());
  try{
    await monitor.start();
    await api('settings',{autoAnswer:false,pollIntervalMs:30000});
    assert.equal(monitor.running,true);
    const data=await api('rollcalls?course=1');
    assert.equal(data.summary.total,3);assert.equal(data.summary.rate,100);
    assert.equal((await api('rollcalls')).summary.rate,66.7);
    await api('settings',{pollEnabled:false});assert.equal(monitor.running,false);
  }finally{monitor.stop();session.tron=null;session.profile=null;selectAccount('guest');server.close()}
});
