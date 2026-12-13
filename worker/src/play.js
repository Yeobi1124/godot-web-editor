// 실시간 플레이 페이지 (별도 Worker, 에디터와 다른 주소)
// 게임 코드는 자바스크립트를 실행할 수 있으므로, 로그인 쿠키가 있는 에디터 주소와 분리한다.
//   GET /p/<빌드 id>/              플레이 페이지 (토큰과 API 주소는 # 뒤에: #t=...&api=...)
//   GET /p/<빌드 id>/config.json   엔진 설정 (런타임 키, 파일 크기)
//   GET /p/<빌드 id>/index.pck     게임 데이터
//   GET /runtime/<키>/<파일>       엔진 (Godot 버전마다 하나, 오래 캐시)
// R2(LIVE)는 에디터 Worker와 같은 버킷을 읽는다.

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function respond(body, status, headers = {}) {
  return new Response(body, { status, headers: { ...SECURITY, ...headers } });
}
const notFound = (msg = '없는 빌드입니다') => respond(msg, 404, { 'Content-Type': 'text/plain; charset=utf-8' });

async function fromR2(env, key, headers) {
  const obj = await env.LIVE.get(key);
  if (!obj) return null;
  return respond(obj.body, 200, { 'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream', 'Content-Length': String(obj.size), ...headers });
}

export default {
  async fetch(req, env) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return respond('GET만 허용됩니다', 405);
    const { pathname } = new URL(req.url);
    let m;
    if ((m = /^\/runtime\/([0-9A-Za-z.-]{3,64})\/(index\.(?:js|wasm|audio\.worklet\.js|audio\.position\.worklet\.js))$/.exec(pathname))) {
      return (await fromR2(env, `runtime/${m[1]}/${m[2]}`, { 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' })) ?? notFound('없는 엔진 파일');
    }
    if ((m = /^\/p\/([A-Za-z0-9]{24})(\/.*)?$/.exec(pathname))) {
      const [, id, rest = ''] = m;
      if (rest === '') return respond(null, 301, { Location: `/p/${id}/` });
      if (rest === '/index.pck') return (await fromR2(env, `builds/${id}/index.pck`, { 'Cache-Control': 'public, max-age=31536000, immutable' })) ?? notFound();
      if (rest === '/config.json') {
        const man = await env.LIVE.get(`builds/${id}/manifest.json`);
        if (!man) return notFound();
        const { runtime, config, godot, commit } = await man.json();
        return respond(JSON.stringify({ runtime, config, godot, commit }), 200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' });
      }
      if (rest === '/') return respond(PAGE, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return notFound();
    }
    if (pathname === '/') return respond('Godot 실시간 플레이. 에디터나 Claude에서 만든 플레이 링크로 들어오세요.', 200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return notFound('없는 경로');
  },
};

const PAGE = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>실시간 플레이</title>
<style>
  :root { --bg:#14171c; --bar:#1e232b; --ink:#e3e6ea; --muted:#8c96a3; --ok:#5fc38a; --warn:#e8b54d; --err:#ef6b5f; --accent:#478cbf; }
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--ink); font:13px/1.4 system-ui, sans-serif; overflow:hidden; }
  #bar { position:fixed; inset:0 0 auto 0; height:36px; display:flex; align-items:center; gap:6px; padding:0 8px; background:var(--bar); border-bottom:1px solid #2c333d; z-index:3; white-space:nowrap; overflow-x:auto; }
  #bar b { font-weight:600; }
  #state { color:var(--muted); overflow:hidden; text-overflow:ellipsis; }
  #state.ok { color:var(--ok); } #state.warn { color:var(--warn); } #state.err { color:var(--err); }
  .sp { flex:1; }
  button { font:inherit; color:var(--ink); background:#2b323c; border:1px solid #3a434f; border-radius:4px; padding:4px 9px; cursor:pointer; }
  button:hover { background:#343c47; } button:disabled { opacity:.45; cursor:default; }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  label { color:var(--muted); display:flex; align-items:center; gap:3px; }
  #stage { position:fixed; inset:36px 0 0 0; }
  #canvas { width:100%; height:100%; display:block; outline:none; }
  #panel { position:fixed; right:0; top:36px; bottom:0; width:min(460px, 100%); background:rgba(20,23,28,.96); border-left:1px solid #2c333d; z-index:2; display:none; flex-direction:column; }
  #panel.open { display:flex; }
  #notice { padding:8px 10px; border-bottom:1px solid #2c333d; display:none; }
  #notice.show { display:block; }
  #log { flex:1; margin:0; padding:8px 10px; overflow:auto; font:12px/1.45 ui-monospace, monospace; white-space:pre-wrap; word-break:break-all; }
  #log .e { color:var(--err); } #log .w { color:var(--warn); } #log .g { color:var(--ok); }
  #loading { position:fixed; inset:36px 0 0 0; display:flex; align-items:center; justify-content:center; flex-direction:column; gap:10px; color:var(--muted); z-index:1; }
  #loading[hidden] { display:none; }
  progress { width:min(320px, 80vw); }
</style>
</head>
<body>
<div id="bar">
  <b id="title">실시간 플레이</b>
  <span id="state">준비 중…</span>
  <span class="sp"></span>
  <button id="apply" class="primary" title="저장소의 바뀐 코드·씬을 확인해 적용 (씬을 다시 시작)">적용</button>
  <label title="5초마다 변경을 확인해 자동으로 적용"><input id="auto" type="checkbox"> 자동</label>
  <button id="restart" title="처음부터 다시 실행">처음부터</button>
  <button id="rebuild" title="이미지·사운드·project.godot이 바뀌었을 때: 새 기본 빌드 (1~4분)">새 빌드</button>
  <button id="toggle" title="로그와 알림">로그</button>
</div>
<div id="stage"><canvas id="canvas" tabindex="0"></canvas></div>
<div id="loading"><div id="loadtext">게임 불러오는 중…</div><progress id="prog" max="1"></progress></div>
<div id="panel"><div id="notice"></div><pre id="log"></pre></div>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const hash = new URLSearchParams(location.hash.slice(1));
  const T = hash.get('t'), API = hash.get('api');
  const ID = location.pathname.split('/')[2];
  const tok = (() => { try { return JSON.parse(atob(T.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return null; } })();
  let head = null, applying = null, busyCheck = false, engineReady = false, needRebuild = false;

  const state = (text, kind = '') => { $('state').textContent = text; $('state').className = kind; };
  const log = (text, kind = '') => {
    const line = document.createElement('div');
    if (kind) line.className = kind;
    line.textContent = text;
    $('log').append(line);
    while ($('log').childElementCount > 400) $('log').firstChild.remove();
    $('log').scrollTop = $('log').scrollHeight;
  };
  const notice = (html) => { $('notice').innerHTML = html; $('notice').classList.toggle('show', !!html); if (html) $('panel').classList.add('open'); };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const focusGame = () => $('canvas').focus();
  const api = async (path, init) => {
    const res = await fetch(API + path + (path.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(T), init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('요청 실패 ' + res.status));
    return data;
  };

  if (!T || !API || !tok) { state('잘못된 플레이 링크입니다. 에디터나 Claude에서 다시 만드세요.', 'err'); $('loading').hidden = true; return; }
  $('title').textContent = tok.r.split('/')[1] + '@' + tok.br;
  document.title = tok.r.split('/')[1] + ' · 실시간 플레이';

  function describe(p) {
    const n = Object.keys(p.files || {}).length;
    if (p.tier === 'rebuild') return '새 빌드 필요 (' + p.rebuild.slice(0, 3).join(', ') + (p.rebuild.length > 3 ? ' 외' : '') + ')';
    if (p.tier === 'refresh') return '새로고침 필요 (클래스 이름 변경) · 파일 ' + n + '개';
    if (p.tier === 'hot') return '적용할 변경 ' + n + '개';
    return '최신';
  }

  function showRebuild(p) {
    notice('<b>새 기본 빌드가 필요합니다.</b> 이미지·사운드·project.godot 같은 파일은 게임 안에서 바로 바꿀 수 없습니다.<br>' +
      p.rebuild.slice(0, 8).map(esc).join('<br>') + '<br><button id="rb2" class="primary" style="margin-top:6px">새 빌드 (1~4분)</button>');
    $('rb2').onclick = rebuild;
  }

  async function check(autoApply) {
    if (busyCheck || applying) return;
    busyCheck = true;
    try {
      const p = await api('/api/live/patch' + (autoApply && head ? '?since=' + head : ''));
      if (p.tier === 'unchanged') return;
      head = p.head;
      const n = Object.keys(p.files || {}).length;
      if (p.tier === 'none') { state('최신 · ' + p.head.slice(0, 7), 'ok'); return; }
      state(describe(p) + ' · ' + p.head.slice(0, 7), p.tier === 'rebuild' ? 'warn' : '');
      // 새 빌드가 필요해도 텍스트 변경분은 먼저 적용해 둔다
      needRebuild = p.tier === 'rebuild';
      if (needRebuild) showRebuild(p);
      await apply(p);
    } catch (e) {
      state(e.message, 'err');
      log('변경 확인 실패: ' + e.message, 'e');
    } finally {
      busyCheck = false;
    }
  }

  function apply(p) {
    if (p.tier === 'refresh') { log('클래스 이름이 바뀌어 새로고침합니다…', 'w'); location.reload(); return Promise.resolve(); }
    const files = p.files || {};
    if (!Object.keys(files).length || !engineReady) return Promise.resolve();
    state('적용 중…');
    return new Promise((resolve) => {
      applying = { resolve, started: performance.now() };
      window.gweApply(JSON.stringify({ files, mode: 'hot' }));
      setTimeout(() => { if (applying) { applying = null; state('적용 응답이 없습니다', 'err'); resolve(); } }, 20000);
    });
  }

  function onApplied(r) {
    const done = applying;
    applying = null;
    if (r.applied && r.ok) {
      log('적용: 파일 ' + r.files + '개, ' + Math.round(r.ms) + 'ms', 'g');
      if (needRebuild) { state('코드는 적용됨 · 새 빌드 필요 (이미지·사운드 등)', 'warn'); }
      else { state('적용됨 · ' + (head || '').slice(0, 7) + ' · ' + Math.round(r.ms) + 'ms', 'ok'); notice(''); }
    } else {
      const errs = (r.errors || []).flatMap((e) => (e.messages || [e]).map((m) => (e.path ? e.path.replace('res://', '') + ':' + (m.line || '') + ' ' : '') + m.message));
      const rt = (r.runtime_errors || []).map((e) => (e.file || '') + ':' + (e.line || '') + ' ' + e.message);
      state(r.applied ? '적용했지만 실행 중 오류' : '오류가 있어 적용하지 않았습니다 (게임은 이전 상태)', 'err');
      for (const m of errs.concat(rt)) log(m, 'e');
      notice('<b>' + (r.applied ? '실행 중 오류' : '스크립트 오류 — 적용하지 않음') + '</b><br>' + errs.concat(rt).slice(0, 8).map(esc).join('<br>'));
    }
    done?.resolve();
  }

  async function rebuild() {
    $('rebuild').disabled = true;
    notice('<b>새 기본 빌드 중…</b> GitHub Actions에서 1~4분 걸립니다. 끝나면 자동으로 새 빌드로 넘어갑니다.');
    try {
      let r = await api('/api/live/rebuild', { method: 'POST' });
      while (r.status === 'running') {
        state('새 빌드 중… (' + (r.run_url ? 'Actions 실행 중' : '대기열') + ')', 'warn');
        r = await api('/api/live/status?id=' + encodeURIComponent(r.request_id));
      }
      if (!r.ok || !r.play_url) throw new Error(r.error || '빌드 실패');
      location.href = r.play_url;
    } catch (e) {
      notice('<b>새 빌드 실패</b><br>' + esc(e.message));
      state('새 빌드 실패', 'err');
      $('rebuild').disabled = false;
    }
  }

  $('apply').onclick = () => { check(false); focusGame(); };
  $('restart').onclick = () => location.reload();
  $('rebuild').onclick = () => { rebuild(); focusGame(); };
  $('toggle').onclick = () => { $('panel').classList.toggle('open'); focusGame(); };
  let timer = null;
  $('auto').onchange = (e) => {
    try { localStorage.setItem('gwe-auto', e.target.checked ? '1' : ''); } catch {}
    clearInterval(timer);
    if (e.target.checked) { timer = setInterval(() => check(true), 5000); check(true); }
    focusGame();
  };

  async function start() {
    const [cfg, p] = await Promise.all([
      fetch('config.json').then((r) => { if (!r.ok) throw new Error('빌드를 찾을 수 없습니다 (보관 기간이 지났을 수 있음). 새 링크를 만드세요.'); return r.json(); }),
      api('/api/live/patch').catch((e) => ({ tier: 'error', error: e.message })),
    ]);
    if (p.tier === 'error') log('변경 확인 실패: ' + p.error, 'e');
    else {
      head = p.head;
      if (Object.keys(p.files || {}).length) window.gwePatchBoot = { files: p.files };
      state(p.tier === 'none' ? '최신 · ' + p.head.slice(0, 7) : describe(p) + ' (시작할 때 적용)', p.tier === 'rebuild' ? 'warn' : 'ok');
      if (p.tier === 'rebuild') showRebuild(p);
    }
    await new Promise((ok, fail) => { const s = document.createElement('script'); s.src = '/runtime/' + cfg.runtime + '/index.js'; s.onload = ok; s.onerror = () => fail(new Error('엔진을 불러오지 못했습니다')); document.head.append(s); });
    const engine = new Engine({
      args: [], executable: '/runtime/' + cfg.runtime + '/index', mainPack: 'index.pck',
      canvasResizePolicy: cfg.config?.canvasResizePolicy ?? 2, focusCanvas: true, fileSizes: cfg.config?.fileSizes ?? {},
      onProgress: (cur, total) => { if (total > 0) { $('prog').value = cur / total; $('loadtext').textContent = '게임 불러오는 중… ' + Math.round(cur / total * 100) + '%'; } },
      onPrint: (...a) => {
        const text = a.join(' ');
        const m = /^(GWE_[A-Z]+) (\\{.*\\})$/.exec(text);
        if (!m) return log(text);
        const data = JSON.parse(m[2]);
        if (m[1] === 'GWE_READY') { engineReady = true; $('loading').hidden = true; focusGame(); }
        else if (m[1] === 'GWE_BOOT') log('시작할 때 변경 ' + data.files + '개 적용 (' + data.ms + 'ms)', data.ok ? 'g' : 'e');
        else if (m[1] === 'GWE_APPLY') onApplied(data);
      },
      onPrintError: (...a) => log(a.join(' '), /WARNING/.test(a[0]) ? 'w' : 'e'),
    });
    await engine.startGame();
    try { if (localStorage.getItem('gwe-auto')) { $('auto').checked = true; $('auto').onchange({ target: $('auto') }); } } catch {}
  }
  start().catch((e) => { $('loadtext').textContent = e.message; state(e.message, 'err'); log(e.message, 'e'); });
})();
</script>
</body>
</html>`;
