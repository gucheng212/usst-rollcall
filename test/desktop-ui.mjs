import {createRequire} from 'node:module';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {dateKey,shift} from '../web/agenda.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const data=await mkdtemp(path.join(os.tmpdir(),'usst-ui-'));
console.log(data);
process.env.USST_DATA_DIR=data;
process.env.PORT='18634';
const {createServer}=await import('../server/app.mjs');
const {session}=await import('../server/session.mjs');
const {TronClient}=await import('../server/tron.mjs');
const {monitor}=await import('../server/monitor.mjs');
session.prepareLogin=async()=>({status:'pending'});
const people={id:42,name:'林同学',username:'test'};
const courses=['理论力学','电工电子学','计算方法','概率论与数理统计'].map((name,id)=>({name,shortName:name,id:id+1,semesterId:1}));
const today=dateKey(),start=new Date().getDay()||7;
const cells=courses.flatMap(({id,shortName},i)=>[0,1].map(j=>({
  courseId:id,courseName:shortName,dayOfWeek:start,slot:2*i+j+1,dates:[today,shift(today,14)],startTime:['08:00','08:50','10:00','10:50','13:00','13:50','15:00','15:50'][i*2+j],endTime:['08:40','09:30','10:40','11:30','13:40','14:30','15:40','16:30'][i*2+j]
})));
const fake=new TronClient();
const answered=[];
fake.answer=async item=>{answered.push(item.type);return {ok:true}};

Object.assign(fake,{
 courses:async()=>courses,semesters:async()=>[{active:true,id:1}],api:async()=>({activities:[]}),
 activeRollcalls:async()=>[],timetable:async()=>({semester:{name:'秋季学期'},cells,fetchedAt:new Date()}),
 todos:async()=>courses.map((c,i)=>({id:c.id,title:['运动学作业','模拟电路实验报告','插值法上机练习','第八章习题'][i],courseName:c.name,dueAt:new Date(Date.now()+[12,28,30,35][i]*3600000).toISOString()})),
 rollcallHistory:async()=>({items:['signed','leave','unknown','absent'].map((attendance,i)=>({id:i,attendance,courseId:i===3?2:1,courseName:'课程',type:'number'}))})
});
session.login=async()=>{session.tron=fake;session.profile=people;return {ok:true,profile:people}};
const server=createServer();await new Promise(r=>server.listen(18634,'127.0.0.1',r));
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1280,height:850},colorScheme:'light'});
 page.setDefaultTimeout(4500);
 const errors=[];
 page.on('pageerror',err=>{errors.push(err.message);console.log('pageerror',err.message)});
 page.on('console',msg=>{if(msg.type()==='error')console.log(msg.text())});
 const click=selector=>page.locator(selector).first().click();
 const snap=name=>page.screenshot({path:path.join(data,name+'.png')});
 await page.goto('http://127.0.0.1:18634/');
 await page.waitForTimeout(360);await snap('login');
 await page.fill('#login-user','test');await page.fill('#login-pass','offline');await click('#btn-login');
 await page.waitForSelector('.agenda');await page.waitForTimeout(2800);await snap('home');
 const tab=id=>click('[data-tab="'+id+'"]');
 await tab('settings');await page.waitForFunction(()=>document.querySelector('#poll-on').checked);
 await page.fill('#set-interval','30');await click('#settings-form button[type=submit]');
 await page.waitForFunction(()=>document.querySelector('#settings-msg').textContent==='已保存');
 assert.equal(monitor.running,true);
 await tab('timetable');await snap('table');assert.equal(await page.locator('.lesson').count(),4);
 await click('#next');assert.equal(await page.locator('.lesson').count(),0);
 await click('#prev');await click('.lesson');await page.fill('#room','实验楼 203');await click('#lesson-form button.primary');
 await page.waitForSelector('.lesson:has-text("实验楼")');
 const save=page.waitForEvent('download');await click('#ics');assert.match((await save).suggestedFilename(),/ics$/);
 await tab('history');await page.selectOption('#filter-course','1');await page.waitForSelector('#history-summary:has-text("100%")');
 await tab('library');await click('#lib-summary');await page.waitForSelector('#lib-choices input');await click('#lib-auto');await click('#lib-form button.primary');
 await page.waitForSelector('#lib-summary:has-text("每小时")');
 await click('#sync');await page.waitForSelector('#lib-status:has-text("跳过")');
 await tab('active');await click('#btn-poll');await tab('homework');await tab('logs');await tab('home');
 await page.setViewportSize({width:390,height:840});await page.waitForTimeout(200);await snap('mobile');
 assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
 await page.setViewportSize({width:1200,height:850});await page.emulateMedia({colorScheme:'dark'});await page.waitForTimeout(400);await snap('dark');
 for(const [i,type] of ['number','radar','qr'].entries()){
   const item={id:777+i,type,courseName:'模拟课程'};
   monitor.emit('active',[item]);
   await page.waitForSelector('.card.live');
   if(type==='number')await page.fill('input[name=numberCode]','1234');
   if(type==='qr')await page.fill('input[name=qrData]','offline-test');
   await click('.card.live button');
   await page.waitForSelector('.card.live',{state:'detached'});
 }
 assert.deepEqual(answered,['number','radar','qr']);
 await click('#btn-logout');await page.waitForSelector('#login-form');
 assert.deepEqual(errors,[]);console.log('UI passed');
}finally{await browser.close();monitor.stop();server.closeAllConnections();server.close();}
