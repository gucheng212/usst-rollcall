export function dateKey(d=new Date()){
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
export function shift(day,n){
  const d=new Date(day+'T12:00:00');d.setDate(d.getDate()+n);return dateKey(d);
}
export const monday=day=>shift(day,1-(new Date(day+'T12:00').getDay()||7));
export function clock(value){
  const match=String(value||'').match(/(?:^|T| )(\d{1,2}):(\d\d)/);
  return match?match[1].padStart(2,'0')+':'+match[2]:'';
}
export function sessions(table,plan={},day=dateKey()){
  const weekday=new Date(day+'T12:00').getDay()||7;
  const hits=(table?.cells||[]).filter(c=>c.dates?.length?c.dates.includes(day):c.dayOfWeek===weekday)
    .sort((a,b)=>String(a.courseId).localeCompare(String(b.courseId))||a.slot-b.slot);
  const rows=[];
  for(const c of hits){
    const prev=rows.at(-1);
    const start=clock(c.startTime),end=clock(c.endTime);
    const gap=prev?(Date.parse(day+'T'+start)-Date.parse(day+'T'+prev.end))/60000:Infinity;
    if(prev?.courseId===c.courseId&&prev.last+1===c.slot&&(!Number.isFinite(gap)||gap<=25)){
      prev.last=c.slot;prev.end=end;continue;
    }
    rows.push({...c,id:[day,c.courseId,c.slot].join('_'),day,start,end,last:c.slot,room:plan.rooms?.[c.courseId]||c.classroom||'',undated:!c.dates?.length});
  }
  const result=rows.filter(r=>!plan.changes?.[r.id]);
  for(const [id,r] of Object.entries(plan.changes||{})){
    if(!r.skip&&r.day===day)result.push({...r,id,changed:true,room:r.room||plan.rooms?.[r.courseId]||''});
  }
  return result.sort((a,b)=>a.start.localeCompare(b.start)||a.slot-b.slot);
}
export function reminders(todos,table,plan,now=new Date()){
  const result=[];
  for(const t of todos||[]){
    const left=Date.parse(t.dueAt)-now;
    const level=[0.5,3,24,72].find(h=>left>0&&left<=h*36e5);
    if(level&&!t.locked)result.push({kind:'homework',key:['hw',t.id,t.dueAt,level].join('_'),title:'待办即将截止 · '+t.courseName,body:t.title+' · 剩余 '+(left<3600000?Math.ceil(left/60000)+' 分钟':Math.ceil(left/360000)/10+' 小时')});
  }
  for(const r of sessions(table,plan,dateKey(now))){
    const left=Date.parse(r.day+'T'+r.start)-now;
    if(left>0&&left<=600000)result.push({kind:'class',key:'class_'+r.id+r.day+r.start,title:'即将上课 · '+r.courseName,body:[r.start,r.room].filter(Boolean).join('  ')});
  }
  return result;
}
const quote=s=>String(s||'').replace(/([\\,;])/g,'\\$1').replace(/\r?\n/g,'\\n');
export function calendar(rows,now=new Date()){
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//USST Study//CN//ZH','CALSCALE:GREGORIAN'];
  const stamp=now.toISOString().replace(/[-:]/g,'').slice(0,15)+'Z';
  for(const r of rows){
    if(!r.start||!r.end)continue;
    const ts=t=>r.day.replaceAll('-','')+'T'+t.replace(':','')+'00';
    lines.push('BEGIN:VEVENT','UID:'+r.id+'@usst-local','DTSTAMP:'+stamp,'DTSTART;TZID=Asia/Shanghai:'+ts(r.start),'DTEND;TZID=Asia/Shanghai:'+ts(r.end),'SUMMARY:'+quote(r.courseName),'LOCATION:'+quote(r.room),'END:VEVENT');
  }
  lines.push('END:VCALENDAR','');
  return lines.join('\r\n');
}
