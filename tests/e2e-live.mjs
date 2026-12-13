// E2E 테스트 (실시간 플레이): 진짜 Godot으로 라이브 빌드 → 플레이 페이지 → 저장소 변경 → "적용"으로 반영
// 가짜 GitHub의 Actions 실행을 받아 이 컴퓨터에서 godot-runner.yml(live)과 같은 스크립트로 빌드하고 로컬 Worker에 올린다.
// 필요: scripts/build-worker.sh, (cd worker && npm ci), npm ci,
//       GODOT_BIN=Godot 4.7.2 리눅스 실행 파일, GODOT_TEMPLATES=웹 템플릿 폴더(4.7.2.stable/web_nothreads_release.zip 가 있는 export_templates 폴더)
// 사용법: GODOT_BIN=... GODOT_TEMPLATES=... node tests/e2e-live.mjs [결과 폴더]

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ROOT, sleep, startCloud, waitFor } from './cloud-harness.mjs';

const GODOT = process.env.GODOT_BIN;
const TEMPLATES = process.env.GODOT_TEMPLATES;
if (!GODOT || !TEMPLATES) {
  console.log('GODOT_BIN, GODOT_TEMPLATES가 없어 건너뜁니다');
  process.exit(0);
}

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const mainGd = (msg, extra = '""') => `extends Node2D
const MSG := "${msg}"

func _ready() -> void:
\tprint("STATE msg=", MSG, " color=", Config.COLOR, " extra=", ${extra})
\tqueue_redraw()

func _draw() -> void:
\tdraw_rect(Rect2(40, 40, 200, 120), Color(Config.COLOR))
`;
const configGd = (color) => `extends Node\nconst COLOR := "${color}"\n`;

const t = await startCloud({
  name: 'live',
  ports: { web: 8096, gh: 8097, mirror: 8098, play: 8099 },
  app: true,
  files: {
    '.gitignore': '.godot/\n',
    'project.godot':
      'config_version=5\n\n[application]\n\nconfig/name="live-demo"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.7", "GL Compatibility")\n\n[autoload]\n\nConfig="*res://config.gd"\n\n[display]\n\nwindow/size/viewport_width=640\nwindow/size/viewport_height=360\n\n[rendering]\n\nrenderer/rendering_method="gl_compatibility"\nrenderer/rendering_method.mobile="gl_compatibility"\n',
    'main.tscn': '[gd_scene format=3]\n\n[ext_resource type="Script" path="res://main.gd" id="1"]\n\n[node name="Main" type="Node2D"]\nscript = ExtResource("1")\n',
    'main.gd': mainGd('v1'),
    'config.gd': configGd('red'),
  },
});
const { OUT, gh, app, browser, log, check } = t;

// 가짜 Actions: 실행이 들어오면 저장소 사본을 만들어 godot-runner.yml(live)과 같은 순서로 빌드하고 올린다
const builds = [];
app.onDispatch = (run, inputs) => {
  const job = (async () => {
    const t0 = Date.now();
    const work = mkdtempSync(join(tmpdir(), 'gwe-live-'));
    const game = join(work, 'game');
    const tree = gh.trees.get(gh.commits.get(inputs.sha).tree);
    for (const [p, sha] of Object.entries(tree)) {
      mkdirSync(dirname(join(game, p)), { recursive: true });
      writeFileSync(join(game, p), gh.blobs.get(sha));
    }
    const git = (...a) => execFileSync('git', ['-C', game, ...a], { stdio: 'ignore' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'snapshot');
    const env = { ...process.env, XDG_DATA_HOME: TEMPLATES, GODOT_BIN: GODOT, GODOT_VERSION: '4.7.2', IN_SHA: inputs.sha, UPLOAD_URL: inputs.upload_url, UPLOAD_TOKEN: inputs.upload_token };
    execFileSync('python3', [join(ROOT, 'scripts/runner/live/live_build.py'), 'prepare', game, join(ROOT, 'scripts/runner/live/gwe_live.gd')], { env, stdio: 'ignore' });
    try {
      execFileSync(GODOT, ['--headless', '--path', game, '--import'], { env, stdio: 'ignore', timeout: 300000 });
    } catch {
      /* 처음 import는 종료 코드가 0이 아닐 수 있다 (워크플로도 무시) */
    }
    const outText = await new Promise((resolve) => {
      let o = '';
      const p = spawn('bash', [join(ROOT, 'scripts/runner/live/build.sh'), game, join(work, 'out')], { env });
      p.stdout.on('data', (d) => (o += d));
      p.stderr.on('data', (d) => (o += d));
      p.on('exit', () => resolve(o));
    });
    const line = outText.split('\n').reverse().find((l) => l.startsWith('GWE_RESULT '));
    const result = line ? JSON.parse(line.slice(11)) : { ok: false, mode: 'live', error: outText.slice(-500) };
    builds.push({ sha: inputs.sha, ms: Date.now() - t0, result });
    log(`가짜 Actions 라이브 빌드 ${Date.now() - t0}ms: ${JSON.stringify(result)}`);
    rmSync(work, { recursive: true, force: true });
    run.complete(result);
  })();
  job.catch((e) => {
    log(`빌드 실패: ${e.stack}`);
    run.complete({ ok: false, mode: 'live', error: String(e) });
  });
};

await t.run(async () => {
  // 1. Claude(MCP)로 플레이 링크 만들기
  const token = await t.mcpToken();
  let r = await t.mcpCall(token, 'play_link', { project: 'tester/game@main' });
  for (let i = 0; i < 40 && r.data?.status === 'running'; i++) r = await t.mcpCall(token, 'play_link', { request_id: r.data.request_id });
  check('play_link → 플레이 주소', !!r.data?.play_url, r.content?.[0]?.text?.slice(0, 300));
  check('플레이 페이지는 에디터와 다른 주소', r.data.play_url.startsWith(`${t.PLAY}/p/`));

  // 2. 플레이 페이지 열기 (에디터 없이 게임만)
  const page = await browser.newPage({ viewport: { width: 900, height: 560 } });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const logText = () => page.locator('#log').innerText();
  const stateText = () => page.locator('#state').innerText();
  let t0 = Date.now();
  await page.goto(r.data.play_url);
  const loaded = await waitFor(async () => (await logText()).includes('STATE msg=v1 color=red'), 60000);
  check('게임이 실행됨', !!loaded, `${Date.now() - t0}ms`);
  check('상태: 최신', /최신/.test(await stateText()), await stateText());
  check('로딩 화면이 사라짐', !(await page.isVisible('#loading')));
  await page.screenshot({ path: join(OUT, 'live-1-start.png') });

  const applyAndWait = async (expect) => {
    t0 = Date.now();
    await page.click('#apply');
    const ok = await waitFor(async () => (await logText()).includes(expect), 20000, 100);
    return { ok: !!ok, ms: Date.now() - t0 };
  };

  // 3. 스크립트 수정 → 적용
  gh.commit({ 'main.gd': mainGd('v2') }, '문구 변경');
  let a = await applyAndWait('STATE msg=v2 color=red');
  check('스크립트 수정이 바로 반영 (씬 다시 시작)', a.ok, `${a.ms}ms (변경 확인 + 적용)`);
  check('상태: 적용됨', /적용됨/.test(await stateText()), await stateText());

  // 4. autoload 상수 수정 → 다른 스크립트에 박힌 값까지 반영
  gh.commit({ 'config.gd': configGd('blue') }, '색 변경');
  a = await applyAndWait('STATE msg=v2 color=blue');
  check('autoload 상수 수정도 바로 반영', a.ok, `${a.ms}ms`);
  await page.screenshot({ path: join(OUT, 'live-2-applied.png') });

  // 5. 문법 오류 → 적용하지 않고 오류 표시, 게임은 그대로
  const before = (await logText()).split('STATE').length;
  gh.commit({ 'main.gd': `${mainGd('v3')}\nfunc broken(:\n` }, '오류');
  await page.click('#apply');
  const errShown = await waitFor(async () => /적용하지 않았습니다/.test(await stateText()), 20000, 100);
  check('문법 오류는 적용하지 않고 알림', !!errShown, await stateText());
  check('오류 위치 표시', /main\.gd:\d+/.test(await page.locator('#notice').innerText()), (await page.locator('#notice').innerText()).slice(0, 200));
  check('게임은 이전 상태로 계속', (await logText()).split('STATE').length === before);

  // 6. 새 class_name 파일 → 새로고침 단계 (페이지가 다시 열리면서 시작할 때 적용)
  gh.commit({ 'main.gd': mainGd('v4', 'Helper.hi()'), 'helper.gd': 'class_name Helper\nextends RefCounted\n\nstatic func hi() -> String:\n\treturn "hi"\n' }, '새 클래스');
  t0 = Date.now();
  await page.click('#apply');
  const refreshed = await waitFor(async () => {
    try {
      return (await logText()).includes('STATE msg=v4 color=blue extra=hi');
    } catch {
      return false;
    }
  }, 60000, 200);
  check('새 class_name은 새로고침으로 반영', !!refreshed, `${Date.now() - t0}ms`);
  check('시작할 때 변경 적용 기록', /시작할 때 변경 \d+개 적용/.test(await logText()));

  // 7. 이미지 추가 → 새 빌드 필요 → "새 빌드" → 새 플레이 주소로 넘어감
  gh.commit({ 'icon.png': PNG_1PX }, '이미지');
  await page.click('#apply');
  const needRebuild = await waitFor(async () => /새 빌드 필요/.test(await stateText()) && /새 기본 빌드가 필요/.test(await page.locator('#notice').innerText()), 20000, 200);
  check('이미지 추가 → 새 빌드 필요 안내', !!needRebuild, await stateText());
  const oldUrl = page.url();
  t0 = Date.now();
  await page.click('#rebuild');
  const moved = await waitFor(async () => page.url() !== oldUrl && (await logText().catch(() => '')).includes('STATE msg=v4'), 180000, 500);
  check('새 빌드 후 새 주소로 이동, 게임 실행', !!moved, `${Date.now() - t0}ms`);
  const fresh = await waitFor(async () => /최신/.test(await stateText()), 20000);
  check('새 빌드 기준으로 최신', !!fresh, await stateText());
  await page.screenshot({ path: join(OUT, 'live-3-rebuilt.png') });

  // 8. Claude 연동 (P2): 플레이 화면이 Hub에 붙고, play_* 도구와 커밋 알림이 동작
  const connected = await waitFor(() => page.evaluate(() => document.getElementById('claude').dataset.on === '1'), 20000);
  check('플레이 화면이 Claude(Hub)에 연결됨', !!connected);
  const shot = await t.mcpCall(token, 'play_screenshot', { project: 'tester/game@main', max_width: 640 });
  const img = shot.content?.[0];
  check('play_screenshot: 실행 중인 게임 화면', img?.type === 'image' && img.data.length > 1000, `${img?.data?.length ?? 0}자`);
  if (img?.data) writeFileSync(join(OUT, 'live-4-play-screenshot.png'), Buffer.from(img.data, 'base64'));
  t0 = Date.now();
  const w = await t.mcpCall(token, 'write_files', { project: 'tester/game@main', files: [{ path: 'main.gd', content: mainGd('v5', 'Helper.hi()') }] });
  check('Claude가 GitHub에 바로 씀 (에디터 없음)', !!w.data?.commit, w.content?.[0]?.text?.slice(0, 120));
  const pushed = await waitFor(async () => (await logText()).includes('STATE msg=v5'), 20000, 100);
  check('커밋 알림 → 플레이 화면이 자동으로 적용 (버튼 없이)', !!pushed, `${Date.now() - t0}ms`);
  gh.commit({ 'main.gd': mainGd('v6', 'Helper.hi()') }, '다른 곳에서 커밋');
  t0 = Date.now();
  const rl = await t.mcpCall(token, 'play_reload', { project: 'tester/game@main' });
  check('play_reload: 변경 적용 결과', rl.data?.applied === true && rl.data?.ok === true && rl.data?.tier === 'hot', `${Date.now() - t0}ms ${rl.content?.[0]?.text?.slice(0, 160)}`);
  const lg = await t.mcpCall(token, 'play_logs', { project: 'tester/game@main' });
  check('play_logs: 게임 출력', lg.data?.lines?.some((l) => l.includes('STATE msg=v6')), (lg.data?.lines ?? []).slice(-2).join(' | '));
  const bad = await t.mcpCall(token, 'write_files', { project: 'tester/game@main', files: [{ path: 'main.gd', content: `${mainGd('v7')}\nfunc oops(:\n` }] });
  const rlBad = await t.mcpCall(token, 'play_reload', { project: 'tester/game@main' });
  check('play_reload: 문법 오류를 파일·줄로 알려 줌', !!bad.data?.commit && rlBad.data?.applied === false && /main\.gd/.test(JSON.stringify(rlBad.data?.errors ?? [])), rlBad.content?.[0]?.text?.slice(0, 200));

  check('빌드 2번 (처음 + 새 빌드)', builds.length === 2, builds.map((b) => `${b.ms}ms`).join(', '));
  check('플레이 페이지 JS 오류 없음', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  await sleep(200);
  log('끝');
});
