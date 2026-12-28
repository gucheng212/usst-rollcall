/**
 * 上理畅课助手 — 前端（零依赖 ES Module）。
 *
 * 只做三件事：调本地 /api/*、把结果渲染成卡片/表格、接 /events 的实时推送。
 * 所有业务规则都在服务端，这里不重复实现。
 */

import { dateKey,shift,monday,sessions,calendar } from './agenda.mjs';
const native=window.chrome?.webview;
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  session: null,
  view: 'home', plan:{}, todos:null, library:null,
  courses: [],
  active: [],
  history: { items: [], summary: null },
  timetable: null,
  settings: null,
  monitor: null,
};

/* ------------------------------------------------------------ 基础工具 */

async function api(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : null,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    if (res.status === 401) {
      showLogin();
      throw new Error(data?.message ?? '请先登录');
    }
    throw new Error(data?.message ?? `请求失败（${res.status}）`);
  }
  return data;
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, isError ? 4200 : 2600);
}

const pad = (n) => String(n).padStart(2, '0');

function fmtTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtRelative(value) {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(diff)) return '';
  const min = Math.round(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}

function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/* ------------------------------------------------------------ 登录 */

function showLogin() {
  if(state.session?.loggedIn){state.session=null;location.reload();return}
  document.body.classList.remove('inside');
  $('#view-login').hidden = false;
  $('#view-app').hidden = true;
  $('#user-chip').hidden = true;
}

function showApp() {
  document.body.classList.add('inside');
  $('#view-login').hidden = true;
  $('#view-app').hidden = false;
  $('#user-chip').hidden = false;
  const name = state.session?.profile?.name ?? state.session?.username ?? '';
  $('#user-name').textContent = name;
}

async function prepareLogin() {
  try {
    const info = await api('/api/login/prepare');
    if (info.status === 'logged-in') {
      await loadSession();
      return;
    }
    // 平时不显示验证码框，只有平台真的要求（needCaptcha=true）才插进来
    if (info.needCaptcha) ensureCaptchaField();
  } catch (error) {
    console.warn('登录准备失败', error);
  }
}

/** 平台要求验证码时才插入图片验证码字段，返回 false 表示这次登录没法带验证码 */
function ensureCaptchaField() {
  if ($('#captcha-field')) {
    refreshCaptcha();
    return true;
  }
  const template = $('#captcha-template');
  const form = $('#login-form');
  if (!template || !form) return false;
  form.insertBefore(template.content.cloneNode(true), $('#login-msg'));
  $('#captcha-img')?.addEventListener('click', refreshCaptcha);
  refreshCaptcha();
  return true;
}

function refreshCaptcha() {
  const img = $('#captcha-img');
  if (img) img.src = `/api/captcha?ts=${Date.now()}`;
}

$('#login-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const btn = $('#btn-login');
  const msg = $('#login-msg');
  btn.disabled = true;
  msg.className = 'msg';
  msg.textContent = '正在登录，需要走完统一身份认证…';
  try {
    const result = await api('/api/login', {
      method: 'POST',
      body: {
        username: $('#login-user').value.trim(),
        password: $('#login-pass').value,
        captcha: $('#login-captcha')?.value.trim() ?? '',
      },
    });
    if (result.ok) {
      msg.className = 'msg ok';
      msg.textContent = '登录成功';
      state.session = result.session;
      $('#login-pass').value = '';
      showApp();
      await bootstrap();
    } else {
      msg.className = 'msg error';
      msg.textContent = result.message ?? '登录失败';
      if (result.needCaptcha) ensureCaptchaField();
    }
  } catch (error) {
    msg.className = 'msg error';
    msg.textContent = error.message;
  } finally {
    btn.disabled = false;
  }
});

$('#btn-logout')?.addEventListener('click', async () => {
  try {await api('/api/logout',{method:'POST',body:{}});location.reload()} catch(e){toast(e.message,true)}
});

/* ------------------------------------------------------------ 会话 */

async function loadSession() {
  state.session = await api('/api/session');
  if (state.session.loggedIn) {
    showApp();
    await bootstrap();
  } else {
    showLogin();
    prepareLogin();
  }
}

async function bootstrap() {
  showHome();
  await Promise.allSettled([loadSettings(),loadMonitor(),loadCoursesForFilter(),loadActive(),loadHome()]);
  showHome();
  if (state.view === 'history') loadHistory();
  if (state.view === 'timetable') loadTimetable();
  if (state.view === 'homework') loadHomework();
}

/* ------------------------------------------------------------ 签到页 */

function renderMonitor() {
  const pill = $('#monitor-pill');
  if (!state.monitor) return;
  const on = state.monitor.running;
  pill.className = `pill ${on ? 'on' : ''}`;
  pill.textContent = on
    ? `巡检中 · 每 ${Math.round((state.settings?.pollIntervalMs ?? 20000) / 1000)} 秒`
    : '巡检未启动';
  if(state.monitor.lastError) {pill.textContent='巡检异常 · '+state.monitor.lastError;pill.className='pill warn'}
  $('#side-monitor').textContent=state.monitor.lastError?'巡检异常':on?'签到巡检中':'巡检已暂停';
  $('#side-monitor').className=on&&!state.monitor.lastError?'on':'';
  if(state.view==='home')showHome();
}

function rollcallTypeBadge(item) {
  const map = { number: '数字', qr: '二维码', radar: '雷达', unknown: '未知' };
  return `<span class="badge">${map[item.type] ?? '未知'}</span>`;
}

function renderActive() {
  const list = $('#active-list');
  const empty = $('#active-empty');
  const items = state.active ?? [];

  $('#active-meta').textContent = items.length
    ? `${items.length} 个进行中 · 更新于 ${fmtTime(new Date().toISOString())}`
    : `无进行中签到 · 更新于 ${fmtTime(new Date().toISOString())}`;

  const problem=state.activeWarning||state.monitor?.lastError;
  if(problem) $('#active-meta').textContent=problem+(items.length?' · 仅显示最近结果':'');
  if (!items.length) {
    list.innerHTML = '';
    empty.hidden = !!problem;
    return;
  }
  empty.hidden = true;

  const draft=document.activeElement;
  if(list.contains(draft)&&draft.tagName==='INPUT'&&items.some(i=>String(i.id)===draft.form?.dataset.id&&!i.settled))return;
  list.innerHTML = items
    .map((item) => {
      const settled = item.settled || item.attendance === 'signed' || item.attendance === 'leave';
      const signed = item.attendance === 'signed';
      const countInfo =
        item.attendanceCount !== undefined && item.totalStudents
          ? `<span class="card-sub">已到 ${item.attendanceCount}/${item.totalStudents} 人</span>`
          : '';
      const code = item.numberCode ? `<div class="code-box">${esc(item.numberCode)}</div>` : '';

      let form = '';
      if (!settled && item.type === 'number') {
        form = `<form class="answer-form" data-answer="number" data-id="${item.id}">
          <input name="numberCode" type="text" inputmode="numeric" value="${esc(item.numberCode ?? '')}" placeholder="签到码" required />
          <button class="btn primary" type="submit">提交数字签到</button>
        </form>`;
      } else if (!settled && item.type === 'qr') {
        form = `<form class="answer-form" data-answer="qr" data-id="${item.id}">
          <input name="qrData" type="text" placeholder="粘贴二维码链接或内容" required />
          <button class="btn primary" type="submit">立刻提交</button>
        </form>
        <p class="card-sub">二维码里的数据接口不下发，扫一下或把链接粘进来就能一键交上去。</p>`;
      } else if (!settled && item.type === 'radar') {
        form = `<div class="answer-form">
          <button class="btn primary" data-answer-radar="${item.id}" type="button">用已保存的位置签到</button>
        </div>`;
      }

      return `<article class="card live">
        <div class="card-top">
          <span class="card-title">${esc(item.courseName || item.title || '未命名课程')}</span>
          <div class="badges">
            ${rollcallTypeBadge(item)}
            ${signed ? '<span class="badge ok">已签到</span>' : '<span class="badge warn">待签到</span>'}
            ${item.source ? `<span class="badge">${esc(item.source)}</span>` : ''}
          </div>
        </div>
        <div class="card-sub">
          ${esc(item.title ?? '')} · ${fmtTime(item.time)} ${item.endTime ? `· 截止 ${fmtTime(item.endTime)}` : ''}
        </div>
        ${code}
        ${countInfo}
        ${form}
      </article>`;
    })
    .join('');

  list.querySelectorAll('form[data-answer]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const type = form.dataset.answer;
      const id = form.dataset.id;
      const fd = new FormData(form);
      const btn = form.querySelector('button');
      btn.disabled = true;
      try {
        const payload = { type, rollcallId: Number(id) };
        if (type === 'number') payload.numberCode = fd.get('numberCode');
        if (type === 'qr') payload.qrData = fd.get('qrData');
        const result = await api('/api/answer', { method: 'POST', body: payload });
        toast(result.ok ? '签到提交成功' : result.message, !result.ok);
        if (result.ok) await loadActive();
      } catch (error) {
        toast(error.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  });

  list.querySelectorAll('[data-answer-radar]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const result = await api('/api/answer', {
          method: 'POST',
          body: { type: 'radar', rollcallId: Number(btn.dataset.answerRadar) },
        });
        toast(result.ok ? '雷达签到成功' : result.message, !result.ok);
        if (result.ok) await loadActive();
      } catch (error) {
        toast(error.message, true);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

async function loadActive() {
  if (!state.session?.loggedIn) return;
  try {
    const data = await api('/api/active');
    state.activeWarning=data.warning||'';
    state.active = data.items ?? [];
    if(state.view==='home')showHome();
    renderActive();
    if(state.settings)alertActive(state.active);
  } catch (error) {
    state.activeWarning='签到查询失败，请重试';renderActive();showHome();
    if (error.message !== '请先登录') toast(`拉取签到失败：${error.message}`, true);
  }
}

async function loadMonitor() {
  try {
    state.monitor = await api('/api/monitor');
    renderMonitor();
  } catch {
    /* 未登录时忽略 */
  }
}

$('#btn-poll')?.addEventListener('click', async () => {
  const btn = $('#btn-poll');
  btn.disabled = true;
  btn.textContent = '检查中…';
  try {
    await api('/api/monitor', { method: 'POST', body: { action: 'poll' } });
    await Promise.all([loadActive(), loadMonitor()]);
    toast('已重新检查');
  } catch (error) {
    toast(error.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '立即检查';
  }
});

// 手机扫码后整条链接粘进来时，自动拆出签到 ID 与 data
$('#qr-data')?.addEventListener('input', () => {
  const raw = $('#qr-data').value.trim();
  const idMatch = /\/rollcall\/(\d+)/.exec(raw);
  const dataMatch = /[?&]data=([^&\s]+)/.exec(raw);
  if (idMatch && !$('#qr-rollcall').value) $('#qr-rollcall').value = idMatch[1];
  if (dataMatch) $('#qr-data').value = decodeURIComponent(dataMatch[1]);
});

$('#qr-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/answer', {
      method: 'POST',
      body: {
        type: 'qr',
        rollcallId: Number($('#qr-rollcall').value.trim()),
        qrData: $('#qr-data').value.trim(),
      },
    });
    toast(result.ok ? '二维码签到成功' : result.message, !result.ok);
    if (result.ok) {
      $('#qr-form').reset();
      await loadActive();
    }
  } catch (error) {
    toast(error.message, true);
  }
});

/* ------------------------------------------------------------ 记录页 */

function fillCourseFilter() {
  const select = $('#filter-course');
  const current = select.value;
  select.innerHTML =
    '<option value="">全部课程</option>' +
    state.courses
      .map((c) => `<option value="${c.id}">${esc(c.shortName || c.name)}</option>`)
      .join('');
  select.value = current;
}

async function loadCoursesForFilter() {
  try {
    const data = await api('/api/courses');
    state.courses = data.courses ?? [];
    fillCourseFilter();
  } catch {
    /* 忽略 */
  }
}

function historyQuery() {
  const params = new URLSearchParams();
  const course = $('#filter-course').value;
  const status = $('#filter-status').value;
  const type = $('#filter-type').value;
  const days = $('#filter-days').value;
  if (course) params.set('course', course);
  if (status) params.set('status', status);
  if (type) params.set('type', type);
  if (days && days !== '0') params.set('days', days);
  return params.toString();
}

function renderHistory() {
  const items = state.history.items ?? [];
  const summary = state.history.summary ?? { total: 0, signed: 0, absent: 0, byType: {} };

  $('#history-summary').innerHTML = `
    <span class="pill">共 ${summary.total} 条</span>
    <span class="pill on">已签到 ${summary.signed}</span>
    <span class="pill warn">出勤率 ${summary.rate == null?'—':summary.rate+'%'}</span>
    ${summary.unknown ? `<span class="pill">未知 ${summary.unknown}</span>` : ""}
    ${summary.leave ? `<span class="pill">请假 ${summary.leave}</span>` : ''}
    <span class="pill bad">缺勤 ${summary.absent}</span>
    ${Object.entries(summary.byType ?? {})
      .map(([k, v]) => `<span class="pill">${esc(k)} ${v}</span>`)
      .join('')}
  `;

  if (!items.length) {
    $('#history-list').innerHTML = '<div class="empty"><p>没有符合条件的记录。</p></div>';
    return;
  }

  $('#history-list').innerHTML = `<table>
    <thead><tr>
      <th>时间</th><th>课程</th><th>类型</th><th>状态</th><th>标题</th>
    </tr></thead>
    <tbody>
      ${items
        .map(
          (item) => `<tr>
        <td class="num">${fmtTime(item.time)}</td>
        <td>${esc(item.courseName || '—')}</td>
        <td>${rollcallTypeBadge(item)}</td>
        <td>${
          item.attendance === 'signed'
            ? '<span class="badge ok">已签到</span>'
            : item.attendance === 'leave'
              ? `<span class="badge">请假${item.detail ? `· ${esc(item.detail)}` : ''}</span>`
              : item.attendance === 'absent'
                ? '<span class="badge bad">缺勤</span>'
                : '<span class="badge">未知</span>'
        }</td>
        <td>${esc(item.title ?? '')}</td>
      </tr>`,
        )
        .join('')}
    </tbody>
  </table>`;
}

async function loadHistory(force = false) {
  const list = $('#history-list');
  if (force) list.innerHTML = '<div class="empty"><p>正在重新抓取全部课程签到记录，约需十几秒…</p></div>';
  try {
    const query = historyQuery();
    const data = await api(`/api/rollcalls?${query}${force ? '&force=1' : ''}`);
    if (query!==historyQuery()) return;
    state.history = { items: data.items ?? [], summary: data.summary };
    $('#history-meta').textContent = `更新于 ${fmtTime(data.fetchedAt)}${data.failed?.length? " · 部分课程加载失败":""}`;
    renderHistory();
  } catch (error) {
    list.innerHTML = `<div class="empty"><p>加载失败：${esc(error.message)}</p></div>`;
  }
}

['#filter-course', '#filter-status', '#filter-type', '#filter-days'].forEach((sel) => {
  $(sel)?.addEventListener('change', () => loadHistory());
});

$('#btn-history-refresh')?.addEventListener('click', () => loadHistory(true));

/* ------------------------------------------------------------ 课表页 */

let week=monday(dateKey()),whole=false,editing;
async function loadTimetable(force = false) {
  const grid = $('#timetable-grid');
  if (force) grid.innerHTML = '<div class="empty"><p>正在逐门课程抓取课表，约需十几秒…</p></div>';
  try {
    const data = await api(`/api/timetable${force ? '?force=1' : ''}`);
    state.timetable = data;
    state.plan=await api('/api/plan');state.tableError='';
    $('#timetable-meta').textContent = `${data.cells?.length ?? 0} 个课时格 · 抓取于 ${fmtTime(data.fetchedAt)}`;
    renderTimetable();showHome();
  } catch (error) {
    state.tableError=error.message;showHome();
    grid.innerHTML = `<div class="empty"><p>加载失败：${esc(error.message)}</p></div>`;
  }
}

$('#btn-timetable-refresh')?.addEventListener('click', () => loadTimetable(true));

/* ------------------------------------------------------------ 作业页 */

function homeworkCard(item) {
  // 顺序很重要：已截止的作业剩余小时数是负数，先判 overdue 才不会显示成「即将截止」
  const badge = item.overdue
    ? '<span class="badge bad">已截止</span>'
    : item.dueInHours !== null && item.dueInHours !== undefined && item.dueInHours <= 24
      ? '<span class="badge bad">即将截止</span>'
      : '<span class="badge">进行中</span>';
  const remain =
    item.dueInHours === null || item.dueInHours === undefined
      ? ''
      : item.overdue
        ? ` · 已过期 ${Math.abs(item.dueInHours)} 小时`
        : ` · 还有 ${item.dueInHours} 小时`;
  return `<article class="card">
    <div class="card-top">
      <span class="card-title">${esc(item.title)}</span>
      <div class="badges">${badge}${item.type ? `<span class="badge">${esc(item.type)}</span>` : ''}</div>
    </div>
    <div class="card-sub">${esc(item.courseName || '')} · 截止 ${fmtTime(item.dueAt)}${remain}</div>
    <div class="card-actions">
      <button class="btn ghost tiny" data-hw="${item.id}">查看详情</button>
    </div>
    <div class="hw-detail" data-hw-detail="${item.id}" hidden></div>
  </article>`;
}

function safeDescription(root){
  return [...root.childNodes].map(node=>{
    if(node.nodeType===3)return esc(node.textContent);
    if(node.nodeType!==1)return '';
    const tag=node.localName;
    const content=safeDescription(node);
    if(tag==='br')return '<br>';
    if(['b','strong','p','ol','ul','li','i','em','pre','u','code','sub','sup','tr','table','td','th','thead','tbody','h3','h4'].includes(tag))return '<'+tag+'>'+content+'</'+tag+'>';
    if(tag==='a'&&/^https?:\/\//i.test(node.getAttribute('href')||''))return '<a target="_blank" rel="noreferrer noopener" href="'+esc(node.href)+'">'+content+'</a>';
    if(tag==='img'){
      const src=node.getAttribute('src')||'';
      if(/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src)||/^https:\/\/[\w.-]+\.usst\.edu\.cn\//i.test(src))
        return '<img loading="lazy" src="'+esc(src)+'" alt="'+esc(node.alt||'题图')+'">';
      return '<span>'+esc(node.alt||'图片请在课程原页查看')+'</span>';
    }
    return content;
  }).join('');
}

async function loadHomework() {
  try {
    const data = await api('/api/todos');
    state.todos=data;state.todoError='';showHome();
    $('#homework-meta').textContent = `更新于 ${fmtTime(new Date().toISOString())} · 进行中 ${data.ongoing.length} · 已截止 ${data.overdue.length}`;
    $('#homework-ongoing').innerHTML =
      data.ongoing.map(homeworkCard).join('') || '<div class="empty"><p>没有进行中的作业 🎉</p></div>';
    $('#homework-overdue').innerHTML =
      data.overdue.map(homeworkCard).join('') || '<div class="empty"><p>没有已截止的作业。</p></div>';

    $$('[data-hw]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const box = $(`[data-hw-detail="${btn.dataset.hw}"]`);
        if (!box.hidden) {
          box.hidden = true;
          return;
        }
        box.hidden = false;
        box.innerHTML = '<p class="muted small">加载中…</p>';
        try {
          const detail = await api(`/api/homework?id=${btn.dataset.hw}`);
          const doc=new DOMParser().parseFromString(detail.description||'','text/html');
          doc.querySelectorAll('script,style,iframe').forEach(n=>n.remove());
          const html=safeDescription(doc.body)||'无描述';
          const status=detail.submissions===null?'提交状态未知':detail.submissions?.length?'已提交 '+detail.submissions.length+' 次':'暂无提交记录';
          box.innerHTML='<div class="hw-body">'+html+'</div><p class="muted small">'+status+' · '+esc(detail.criterion||'')+'</p>';
        } catch (error) {
          box.innerHTML = `<p class="msg error">${esc(error.message)}</p>`;
        }
      });
    });
  } catch (error) {
    state.todoError=error.message;showHome();
    $('#homework-meta').textContent = `加载失败：${error.message}`;
  }
}

/* ------------------------------------------------------------ 设置页 */

function windowsToText(windows) {
  if (!Array.isArray(windows)) return '';
  return windows
    .map((w) => {
      const days = Array.isArray(w.days) && w.days.length ? `@${w.days.join(',')}` : '';
      return `${w.start}-${w.end}${days}`;
    })
    .join('\n');
}

function textToWindows(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [range, daysPart] = trimmed.split('@');
    const m = /^(\d{1,2}:\d{2})\s*[-~]\s*(\d{1,2}:\d{2})$/.exec(range.trim());
    if (!m) continue;
    const days = daysPart
      ? daysPart.split(',').map((d) => Number(d.trim())).filter((d) => d >= 1 && d <= 7)
      : [];
    out.push({ start: m[1], end: m[2], days });
  }
  return out;
}

async function loadSettings() {
  try {
    const { settings } = await api('/api/settings');
    state.settings = settings;
    for(const [el,k] of flags)$(el).checked=settings[k]!==false;
    $('#set-auto').checked = Boolean(settings.autoAnswer);
    $('#set-type-number').checked = Boolean(settings.autoTypes?.number);
    $('#set-type-qr').checked = Boolean(settings.autoTypes?.qr);
    $('#set-type-radar').checked = Boolean(settings.autoTypes?.radar);
    $('#set-interval').value = Math.round(settings.pollIntervalMs / 1000);
    $('#set-qr-placeholder').checked = Boolean(settings.qrTryPlaceholder);
    $('#set-wait-enabled').checked = Boolean(settings.numberWait?.enabled);
    $('#set-wait-ratio').value = Math.round((settings.numberWait?.minRatio ?? 0.6) * 100);
    $('#set-wait-people').value = settings.numberWait?.minPeople ?? 8;
    $('#set-wait-max').value = Math.round((settings.numberWait?.maxWaitMs ?? 90000) / 1000);
    $('#set-lat').value = settings.radarLocation?.latitude ?? '';
    $('#set-lng').value = settings.radarLocation?.longitude ?? '';
    $('#set-windows').value = windowsToText(settings.detectionWindows);
    renderMonitor();
    const device = await api('/api/device').catch(() => null);
    if (device) $('#device-id').textContent = device.deviceId;
  } catch {
    /* 忽略 */
  }
}

$('#settings-form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const msg = $('#settings-msg');
  msg.className = 'msg';
  msg.textContent = '保存中…';

  const lat = $('#set-lat').value.trim();
  const lng = $('#set-lng').value.trim();
  const payload = {
    ...Object.fromEntries(flags.map(([el,k])=>[k,$(el).checked])),
    autoAnswer: $('#set-auto').checked,
    autoTypes: {
      number: $('#set-type-number').checked,
      qr: $('#set-type-qr').checked,
      radar: $('#set-type-radar').checked,
    },
    pollIntervalMs: Number($('#set-interval').value) * 1000,
    qrTryPlaceholder: $('#set-qr-placeholder').checked,
    numberWait: {
      enabled: $('#set-wait-enabled').checked,
      minRatio: Number($('#set-wait-ratio').value) / 100,
      minPeople: Number($('#set-wait-people').value),
      maxWaitMs: Number($('#set-wait-max').value) * 1000,
    },
    radarLocation: lat && lng ? { latitude: Number(lat), longitude: Number(lng), accuracy: 35 } : null,
    detectionWindows: textToWindows($('#set-windows').value),
  };

  try {
    const result = await api('/api/settings', { method: 'POST', body: payload });
    state.settings = result.settings;
    msg.className = 'msg ok';
    msg.textContent = '已保存';
    toast('设置已保存');
    renderMonitor();
    await loadMonitor();
    renderMonitor();
  } catch (error) {
    msg.className = 'msg error';
    msg.textContent = error.message;
  }
});

$('#btn-locate')?.addEventListener('click', () => {
  if (!navigator.geolocation) {
    toast('浏览器不支持定位', true);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $('#set-lat').value = pos.coords.latitude.toFixed(6);
      $('#set-lng').value = pos.coords.longitude.toFixed(6);
      toast('已填入当前坐标，请保存设置');
    },
    (error) => toast(`定位失败：${error.message}`, true),
    { enableHighAccuracy: true, timeout: 10000 },
  );
});

$('#btn-clear-cache')?.addEventListener('click', async () => {
  await api('/api/cache/clear', { method: 'POST', body: {} });
  toast('缓存已清空');
});

$('#btn-scroll-logs')?.addEventListener('click', () => switchTab('logs'));

$('#btn-notify')?.addEventListener('click', async () => {
  if(native){native.postMessage('test');return;}
  if (typeof Notification === 'undefined') {
    toast('这个浏览器不支持桌面通知', true);
    return;
  }
  const permission = await Notification.requestPermission();
  toast(permission === 'granted' ? '桌面通知已开启，新签到会弹系统提醒' : `没有拿到通知权限（${permission}）`, permission !== 'granted');
});

/* ------------------------------------------------------------ 日志页 */

async function loadLogs() {
  try {
    const data = await api('/api/logs?limit=300');
    const lines = (data.items ?? [])
      .map((l) => {
        const ts = String(l.ts ?? l.time ?? '');
        const d = new Date(ts);
        // 日志落盘用的是 UTC ISO 时间，这里按本地时区显示
        const time = Number.isNaN(d.getTime())
          ? ts.slice(11, 19) || '--:--:--'
          : `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        return `${time} [${String(l.level ?? 'info').toUpperCase()}] ${l.scope ?? 'app'}: ${l.message ?? ''}`;
      })
      .reverse()
      .join('\n');
    $('#log-output').textContent = lines || '暂无日志';
  } catch (error) {
    $('#log-output').textContent = `加载失败：${error.message}`;
  }
}

$('#btn-logs-refresh')?.addEventListener('click', loadLogs);
$('#btn-logs-clear')?.addEventListener('click', async () => {
  await api('/api/logs/clear', { method: 'POST', body: {} });
  await loadLogs();
});

/* ------------------------------------------------------------ 标签页 */

function switchTab(name) {
  if(!$('.tab[data-tab="'+name+'"]'))return;
  state.view = name;
  if(name==='active'&&$('#lesson').open)$('#lesson').close();
  window.scrollTo(0,0);
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  $$('.panel').forEach((p) => {
    p.hidden = p.dataset.panel !== name;
  });
  if(name==='home')loadHome();
  if(name==='active'){renderActive();if(!state.monitor?.running||!state.active.length)loadActive();loadMonitor()}
  if(name==='library')loadLibrary(true);
  if(name==='timetable'&&state.timetable)renderTimetable();
  if (name === 'history') loadHistory();
  if (name === 'timetable' && !state.timetable) loadTimetable();
  if (name === 'homework') loadHomework();
  if (name === 'settings') loadSettings();
  if (name === 'logs') loadLogs();
}

$('#tabs')?.addEventListener('click', (event) => {
  const tab = event.target.closest('.tab');
  if (tab) switchTab(tab.dataset.tab);
});

$('#btn-refresh')?.addEventListener('click', async () => {
  if(!state.session?.loggedIn){await loadSession();return}
  if(state.view==='home')await loadHome(true);
  if(state.view==='library')await loadLibrary(true);
  if(state.view==='settings')await loadSettings();
  if (state.view === 'active') await Promise.all([loadActive(), loadMonitor()]);
  if (state.view === 'history') await loadHistory(true);
  if (state.view === 'timetable') await loadTimetable(true);
  if (state.view === 'homework') await loadHomework();
  if (state.view === 'logs') await loadLogs();
  if(state.view==='active'&&state.activeWarning||state.view==='home'&&(state.todoError||state.tableError||state.activeWarning)||state.view==='timetable'&&state.tableError||state.view==='homework'&&state.todoError)return toast('部分数据未能刷新，请检查网络',true);
  toast('已刷新');
});

/* ------------------------------------------------------------ 实时推送 */

/** 已经在界面上提醒过的签到 id，避免每轮巡检重复弹 */
const alerted = new Set();

function desktopNotify(title, body) {
  if (native || !state.settings?.notify) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    new Notification(title, { body, tag: `usst-rollcall-${body}`, renotify: true });
  } catch {
    /* 某些浏览器在非安全上下文里会抛，忽略 */
  }
}

/** 二维码只有几分钟窗口，数字签到也常常一分钟就结束：新签到一出现就要立刻吵醒人 */
function alertActive(items) {
  const fresh = (items ?? []).filter((item) => {
    const settled = item.settled || item.attendance === 'signed' || item.attendance === 'leave';
    return !settled && !alerted.has(item.id);
  });
  if (!fresh.length || state.settings?.notify===false || state.settings?.pollEnabled===false) return;

  for (const item of fresh) {
    alerted.add(item.id);
    const kind = item.type === 'qr' ? '二维码签到' : item.type === 'radar' ? '雷达签到' : '数字签到';
    const code = item.type === 'number' && item.numberCode ? `，签到码 ${item.numberCode}` : '';
    const tail = item.type === 'qr' ? '，需要你扫码/粘链接' : '';
    const title = `新签到：${item.courseName ?? item.title ?? ''}`;
    const body = `${kind}${code}${tail}${item.endTime ? `，截止 ${fmtTime(item.endTime)}` : ''}`;
    toast(`${title} · ${body}`, item.type === 'qr');
    desktopNotify(title, body);
  }

  if (state.view !== 'active') switchTab('active');
  if (fresh.some((item) => item.type === 'qr')) {
    document.querySelector('#active-list input[name="qrData"]')?.focus();
  }
}

function connectEvents() {
  const dot = $('#conn-dot');
  const source = new EventSource('/events');
  source.addEventListener('open', () => {
    dot.className = 'dot on';$('#conn-status').textContent='本机已连接';
    if(state.session?.loggedIn){loadSession().catch(()=>{});}
  });
  source.addEventListener('error', () => {
    dot.className = 'dot off';$('#conn-status').textContent='本机重连中';
  });
  source.addEventListener('active', (event) => {
    try {
      const items = JSON.parse(event.data);
      state.active = items;state.activeWarning='';
      if(state.view==='home')showHome();
      // 不管当前在哪个 tab 都要判断「是不是来了新签到」，否则错过了就只剩手动刷新
      if (state.view === 'active') renderActive();
      alertActive(items);
    } catch {
      /* 忽略格式错误 */
    }
  });
  source.addEventListener('monitor', (event) => {
    try {
      state.monitor = JSON.parse(event.data);
      renderMonitor();if(state.view==='active')renderActive();
    } catch {
      /* 忽略 */
    }
  });
  source.addEventListener('answered', (event) => {
    try {
      const { item, result } = JSON.parse(event.data);
      const name = item.courseName ?? '签到';
      if (result.needsCode) {
        toast(`${name}：二维码签到需要你扫码，把链接粘到卡片里就能立刻提交`, true);
        if (state.view !== 'active') switchTab('active');
        document.querySelector('#active-list input[name="qrData"]')?.focus();
        return;
      }
      toast(`${name}：${result.ok ? '自动签到成功' : result.message}`, !result.ok);
    } catch {
      /* 忽略 */
    }
  });
  source.addEventListener('library',()=>{if(state.view==='library')loadLibrary();else if(state.view==='home')loadRecent()});
  source.addEventListener('reminder',e=>{
    const r=JSON.parse(e.data);toast(r.title+' · '+r.body);
    if(!native&&window.Notification?.permission==='granted')new Notification(r.title,{body:r.body});
  });
  source.addEventListener('session', (event) => {
    try {
      const data = JSON.parse(event.data);
      if (!data.loggedIn) showLogin();
      else if(state.session?.loggedIn&&state.session.username!==data.username)location.reload();
      else if(!state.session?.loggedIn&&!$('#btn-login').disabled)loadSession();
    } catch {
      /* 忽略 */
    }
  });
}

/* ------------------------------------------------------------ 启动 */

// Startup below
const flags=[['#poll-on','pollEnabled'],['#notify-on','notify'],['#hw-on','homeworkNotify'],['#class-on','classNotify']];
const post=(path,body)=>api(path,{method:'POST',body});
const emptyLine=text=>'<p class="blank">'+esc(text)+'</p>';
const color=id=>[214,166,28,262,346,192][Number(id)%6]||218;
const slots=r=>r.slot===r.last?'第 '+r.slot+' 节':'第 '+r.slot+'–'+r.last+' 节';
const monthDay=day=>day.slice(5).replace('-','/');
const dayName=['一','二','三','四','五','六','日'];
function weekDays(){return dayName.map((_,i)=>shift(week,i))}
function renderTimetable(){
  const t=state.timetable;
  if(!t)return;
  const days=weekDays();
  const first=t.semester?.startDate?.slice(0,10)||t.cells.flatMap(c=>c.dates||[]).sort()[0];
  const nth=first?Math.round((Date.parse(week)-Date.parse(monday(first)))/604800000)+1:0;
  $('#period').textContent=whole?'全学期总览':(nth>0&&nth<30?'第 '+nth+' 周  ·  ':'')+monthDay(week)+' – '+monthDay(days[6]);
  $('#whole').textContent=whole?'按周查看':'全学期';
  $('#timetable-meta').textContent=[t.semester?.name,fmtTime(t.fetchedAt)+' 更新',!t.semester?.startDate&&first?'周次按首课估算':'',t.failed?.length?'部分课程加载失败':''].filter(Boolean).join(' · ');
  const rows=days.map((day,i)=>whole?sessions({cells:t.cells.map(c=>({...c,dates:[]}))},{rooms:state.plan.rooms},day).map(r=>({...r,undated:false})):sessions(t,state.plan,day));
  const grid=$('#timetable-grid');
  const times=[...new Set(rows.flat().map(r=>r.start||String(r.slot).padStart(2,'0')))].sort();
  grid.innerHTML=rows.map((list,i)=>{
    const title='<div class="day-title">周'+dayName[i]+(whole?'':'<small>'+monthDay(days[i])+'</small>')+'</div>';
    const groups=times.map(time=>{
      const hits=list.map((r,j)=>({r,j})).filter(({r})=>(r.start||String(r.slot).padStart(2,'0'))===time);
      return '<div class="period">'+hits.map(({r,j})=>'<button class="lesson" style="--h:'+color(r.courseId)+'" data-day="'+i+'" data-row="'+j+'"><b>'+esc(r.courseName)+(r.undated?' *':'')+'</b><span>'+slots(r)+'</span><small>'+r.start+'–'+r.end+'</small><small>'+esc(r.room||'')+'</small>'+(r.changed?'<small>已调整</small>':'')+'</button>').join('')+'</div>';
    }).join('');
    return '<div style="grid-row:span '+(times.length+1)+'" class="day '+(!whole&&days[i]===dateKey()?'current':'')+'">'+title+groups+'</div>';
  }).join('');
  if(!times.length)grid.innerHTML+='<div class="week-empty">本周暂无排课</div>';
  grid.querySelectorAll('.lesson').forEach(btn=>btn.onclick=()=>{
    const r=rows[btn.dataset.day][btn.dataset.row];
    if(whole){whole=false;week=monday(r.dates?.[0]||dateKey());renderTimetable();toast('已切换到按周查看，请选择具体课次');return}
    editing=r;
    $('#lesson-title').textContent=r.courseName;
    $('#lesson-day').value=r.day;$('#lesson-start').value=r.start;$('#lesson-end').value=r.end;
    $('#room').value=r.room;$('#all-rooms').checked=false;$('#skip').checked=false;
    $('#lesson').showModal();
  });
  $('#overrides').innerHTML=Object.entries(state.plan.changes||{}).map(([id,r])=>'<p>'+esc(id.slice(0,10)+'  '+r.courseName+' · '+(r.skip?'已停课':r.day+' '+r.start+' '+r.room))+' <button class="btn tiny" data-undo="'+esc(id)+'">恢复原课次</button></p>').join('');
}
$('#lesson-form').onsubmit=async e=>{
  e.preventDefault();
  const {id,courseId,courseName,slot,last}=editing;
  const room=$('#room').value.trim(),day=$('#lesson-day').value,start=$('#lesson-start').value,end=$('#lesson-end').value;
  const all=$('#all-rooms').checked,skip=$('#skip').checked;
  const onlyRoom=all&&!editing.changed&&!skip&&editing.day===day&&editing.start===start&&editing.end===end;
  try{
    state.plan=await post('/api/plan',{id,courseId,room:all?room:undefined,change:onlyRoom?null:{courseId,courseName,slot,last,day,start,end,room:all?'':room,skip}});
    $('#lesson').close();renderTimetable();showHome();
  }catch(e){$('#lesson-title').textContent=e.message}
};
$('#close-lesson').onclick=()=>$('#lesson').close();
$('#overrides').onclick=async e=>{
  const id=e.target.dataset.undo;if(!id)return;
  state.plan=await post('/api/plan',{id});renderTimetable();showHome();
};
for(const [sel,n] of [['#prev',-7],['#next',7],['#now-week',0]]){
  $(sel).onclick=()=>{week=n?shift(week,n):monday(dateKey());whole=false;renderTimetable()};
}
$('#whole').onclick=()=>{whole=!whole;renderTimetable()};
$('#ics').onclick=()=>{
  if(!state.timetable)return;
  const t=state.timetable;
  const dates=whole?[...new Set([...t.cells.flatMap(c=>c.dates||[]),...Object.values(state.plan.changes||{}).map(c=>c.day)])].filter(Boolean):weekDays();
  const rows=dates.flatMap(d=>sessions(t,state.plan,d)).filter(r=>(!whole||!r.undated)&&r.start&&r.end);
  if(!rows.length)return toast('本次没有可导出的课时',true);
  const a=document.createElement('a');a.download='上理课表-'+(whole?'全学期':week)+'.ics';
  a.href=URL.createObjectURL(new Blob([calendar(rows)],{type:'text/calendar;charset=utf-8'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  toast('已生成 '+rows.length+' 个课次'+(whole?'，仅包含有日期的课程':''));
};
function fileRow(row){
  const ext=row.name.split('.').at(-1).toUpperCase();
  const size=row.size>1048576?(row.size/1048576).toFixed(1)+' MB':Math.ceil(row.size/1024)+' KB';
  return '<div class="file-row"><span class="file-type" style="--h:'+({PDF:355,PPTX:24,XLSX:165}[ext]||215)+'">'+esc(ext.slice(0,4))+'</span><div><b>'+esc(row.name)+'</b><small>'+esc([row.course,row.category,size,fmtTime(row.saved),row.indexed?'已索引':''].filter(Boolean).join(' · '))+'</small>'+(row.snippet?'<small>'+esc(row.snippet)+'</small>':'')+'</div><button class="btn tiny" data-file="'+esc(row.id)+'">打开</button><button class="btn tiny ghost" data-dir="'+esc(row.id)+'">目录</button></div>';
}
function showHome(){
  if(!state.session?.loggedIn)return;
  const now=new Date(),today=dateKey(now),time=pad(now.getHours())+':'+pad(now.getMinutes());
  const lessons=sessions(state.timetable,state.plan,today);
  const next=lessons.find(r=>r.end>time);
  const todos=(state.todos?.items||[]).filter(t=>!t.dueAt||Date.parse(t.dueAt)>now);
  const live=state.active.filter(i=>!i.settled);
  const issue=state.activeWarning||state.monitor?.lastError;
  $('#home-date').textContent=now.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'});
  $('#greeting').textContent=(now.getHours()<6?'夜深了':now.getHours()<12?'上午好':now.getHours()<18?'下午好':'晚上好')+'，'+(state.session.profile?.name||'同学');
  const line=state.tableError?'课表同步失败，请刷新重试':!state.timetable?'正在同步课表…':next?((next.start<=time?'正在上课  ·  ':'下一节  ·  ')+[next.courseName,next.start,next.room].filter(Boolean).join('  ')):state.timetable.failed?.length?'部分课程尚未同步':lessons.length?'今天的课程已结束':'今天没有排课';
  $('#home-next').textContent=line;
  $('#go-active').textContent=issue?'签到同步异常，查看详情　→':live.length?'有 '+live.length+' 项签到待处理　→':'查看课堂签到　→';
  const metrics=[['今日课程',state.tableError?'—':state.timetable?lessons.length:'…','节','timetable'],['待办事项',state.todoError?'—':state.todos?todos.length:'…','项','homework'],['24 小时内截止',state.todoError?'—':state.todos?todos.filter(t=>Date.parse(t.dueAt)-now<=86400000).length:'…','项','homework'],['归档资料',state.library?.total??'…','份','library']];
  $('#meters').innerHTML=metrics.map(([name,count,unit,go],i)=>'<button data-go="'+go+'" style="--h:'+color(i)+'">'+$('.tab[data-tab="'+go+'"] svg').outerHTML+'<span>'+name+'</span><b>'+count+'<small> '+unit+'</small></b></button>').join('');
  $('#today-list').innerHTML=lessons.map(r=>'<div class="agenda" style="--h:'+color(r.courseId)+'"><time>'+r.start+'<small>'+r.end+'</small></time><div><b>'+esc(r.courseName)+'</b><small>'+esc(slots(r)+'  '+r.room)+'</small></div><em>'+(r.end<=time?'已结束':r.start<=time?'上课中':'未开始')+'</em></div>').join('')||emptyLine(line);
  $('#due-list').innerHTML=todos.slice(0,5).map(t=>'<div class="agenda todo"><div><b>'+esc(t.title)+'</b><small>'+esc(t.courseName)+'</small></div><em class="'+(t.dueAt&&Date.parse(t.dueAt)-now<86400000?'urgent':'')+'">'+(t.dueAt?fmtTime(t.dueAt):'无截止时间')+'</em></div>').join('')||emptyLine(state.todoError?'待办加载失败':state.todos?'暂无进行中的待办':'正在获取待办…');
  $('#recent').innerHTML=state.library?.rows.slice(0,3).map(fileRow).join('')||emptyLine(state.library?'还没有归档文件，前往课程资料选择同步范围。':'正在读取本地资料…');
}
async function loadRecent(){
  state.library=await api('/api/library');showHome();
}
async function loadHome(force=false){
  await Promise.allSettled([loadRecent(),loadHomework(),loadTimetable(force),force?loadActive():null,loadMonitor()]);
}
function renderFiles(){
  if(!state.files)return;
  const rows=state.files.rows.filter(r=>!$('#lib-filter').value||String(r.courseId)===$('#lib-filter').value);
  $('#lib-rows').innerHTML=rows.map(fileRow).join('')||emptyLine(state.files.total?'未找到匹配的文件':'还没有本地资料。点击「立即归档」开始同步。');
}
let request=0;
async function loadLibrary(init=false){
  const n=++request;
  const data=await api('/api/library?q='+encodeURIComponent($('#search').value));
  if(n!==request)return;
  state.files=data;
  if(init){
    $('#lib-auto').checked=data.auto;$('#lib-root').value=data.root;
    if(!state.courses.length)await loadCoursesForFilter();
    $('#lib-choices').innerHTML=state.courses.map(c=>'<label><input type="checkbox" value="'+esc(c.id)+'" '+(data.courses.includes(String(c.id))?'checked':'')+'> '+esc(c.name)+'</label>').join('')||'正在读取课程，请稍后重新进入';
  }
  const filter=$('#lib-filter'),selected=filter.value;
  filter.innerHTML='<option value="">全部课程</option>'+[...new Map([...state.courses.map(c=>[String(c.id),c.shortName]),...data.rows.map(r=>[String(r.courseId),r.course])])].map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'</option>').join('');
  filter.value=selected;if(filter.selectedIndex<0)filter.selectedIndex=0;
  const last=data.last;
  $('#lib-status').textContent='本地 '+data.total+' 份  ·  '+(data.running?data.progress||'正在同步…':last?fmtTime(last.at)+'  新增 '+last.added+'  跳过 '+last.skipped+'  异常 '+last.errors.length:'尚未同步');
  $('#lib-summary').textContent='归档设置   ·   '+(data.auto?'每小时自动同步':'手动同步')+'   ·   '+(data.courses.length?data.courses.length+' 门指定课程':'当前学期');
  $('#lib-errors').innerHTML=last?.errors.length?'<details><summary>查看同步异常</summary>'+last.errors.map(e=>'<p>'+esc(e)+'</p>').join('')+'</details>':'';
  $('#sync').textContent=data.running?'停止同步':'立即归档';
  renderFiles();
}
$('#lib-filter').onchange=renderFiles;
let searchTimer;
$('#search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>loadLibrary(),300)};
$('#lib-form').onsubmit=async e=>{
  e.preventDefault();
  const courses=$('#lib-choices input').length?$('#lib-choices input:checked').map(n=>n.value):state.files.courses;
  await post('/api/library',{action:'settings',courses,root:$('#lib-root').value,auto:$('#lib-auto').checked});
  $('#lib-preferences').open=false;await loadLibrary();toast('已保存归档设置');
};
$('#sync').onclick=async()=>{
  if($('#lib-preferences').open&&!state.files?.running)return toast('请先保存归档设置或收起设置面板',true);
  await post('/api/library',{action:state.files?.running?'cancel':'sync'});await loadLibrary();
};
$('#open-folder').onclick=()=>post('/api/library',{action:'open'});
document.addEventListener('click',e=>{
  const btn=e.target.closest('button');if(!btn)return;
  const {file,dir,go}=btn.dataset;
  if(go)switchTab(go);
  if(file||dir)post('/api/library',{action:'open',id:file||dir,folder:!!dir});
});
window.addEventListener('unhandledrejection',e=>toast(e.reason?.message||'操作失败，请重试',true));
if(native){
  $('#choose-root').hidden=$('#startup-row').hidden=false;
  $('#choose-root').onclick=()=>native.postMessage('folder');
  $('#startup').onchange=()=>native.postMessage($('#startup').checked?'enable':'disable');
  $('#btn-notify').textContent='测试桌面通知';
  native.addEventListener('message',e=>{
    if(e.data.startsWith('folder:'))$('#lib-root').value=e.data.slice(7);
    if(e.data.startsWith('startup:'))$('#startup').checked=e.data==='startup:1';
    if(e.data.startsWith('go:')&&state.session?.loggedIn)switchTab(e.data.slice(3));
  });
  native.postMessage('ready');
}
connectEvents();
loadSession();
let minute=0;
setInterval(()=>{
  if(!state.session?.loggedIn)return;
  if(state.view==='home'){
    showHome();if(++minute%10===0)loadHome();
  }
  if(state.view==='active'&&$('#conn-dot').classList.contains('off'))loadMonitor();
  if(state.view==='home'&&state.monitor?.running&&state.monitor.lastError)loadMonitor();
  if(state.view==='homework')document.querySelectorAll('[data-hw-detail]').length&&!document.querySelector('[data-hw-detail]:not([hidden])')&&loadHomework();
},30000);
setInterval(()=>{if(state.view==='library'&&state.files?.running)loadLibrary()},1800);
