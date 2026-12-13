// 실시간 플레이 (라이브 빌드 + 변경분 바로 적용)
//
//   기본 빌드: 실행기(GitHub Actions)가 live 모드로 내보낸 뒤 결과를 아래 업로드 주소로 올린다 → R2(LIVE)
//     R2 runtime/<런타임 키>/index.{js,wasm,...}   엔진 (Godot 버전마다 하나, 모든 빌드가 같이 씀)
//     R2 builds/<빌드 id>/index.pck, manifest.json, class_cache.cfg, meta.json
//   플레이 페이지(별도 Worker, play.js)가 R2에서 엔진과 게임을 받아 실행하고,
//   이 Worker의 /api/live/patch 로 "기본 빌드 이후 바뀐 텍스트 파일"을 받아 게임 안에서 덮어쓴다.
//
//   PUT|HEAD /internal/live/<빌드 id>/<이름>   실행기 업로드 (X-Upload-Token = 빌드 id 서명)
//   GET  /api/live/patch?t=<플레이 토큰>[&since=<커밋>]
//   POST /api/live/rebuild?t=                  같은 저장소·브랜치로 새 기본 빌드 시작
//   GET  /api/live/status?t=&id=<request_id>   새 빌드 진행 상황 (끝나면 play_url)
import { GitHubClient } from '../../web/js/github.js';
import { installationToken } from './github-app.js';
import { error, hmac, json } from './http.js';

const UA = { 'User-Agent': 'godot-web-editor-worker' };
const PLAY_TOKEN_DAYS = 7;
const MAX_PATCH_FILES = 40;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
// 게임 안에서 바로 덮어쓸 수 있는 텍스트 파일 (변환(import)이 필요 없는 것)
const HOT_EXT = /\.(gd|tscn|tres|gdshader|gdshaderinc|json|txt|cfg|csv|md)$/i;
// 바뀌어도 게임에 영향이 없는 파일
const IGNORE = [/\.uid$/i, /^\.git/, /^\.github\//, /^docs?\//i, /^README/i, /^LICENSE/i, /^addons\/web_editor_bridge\//, /^tests\//, /\.md$/i];
// 다시 빌드가 필요한 텍스트 파일
const REBUILD_TEXT = [/^project\.godot$/, /^export_presets\.cfg$/, /\.import$/, /\.gdextension$/, /^addons\/[^/]+\/plugin\.cfg$/];
const RUNTIME_FILES = new Set(['index.js', 'index.wasm', 'index.audio.worklet.js', 'index.audio.position.worklet.js']);
// 보관: 저장소마다 최근 빌드 몇 개만 남긴다. 나머지는 R2 수명 규칙이 builds/ 를 8일 뒤 지운다 (worker.yml)
export const KEEP_BUILDS = 3;
const MAX_TS = 9999999999999;

export const liveConfigured = (env) => !!env.LIVE;
export const playOrigin = (env, origin) => env.PLAY_ORIGIN || origin.replace('://godotweb.', '://godotplay.');

/* ───────── 실행기 업로드 ───────── */

export const uploadToken = (env, buildId) => hmac(env, 'live-upload', buildId);

/** 실행 전에 빌드 정보(저장소·브랜치·사용자)를 기록해 둔다. 업로드 주소와 서명을 돌려준다 */
export async function prepareLiveBuild(env, origin, buildId, { repo, branch, userId }) {
  if (!liveConfigured(env)) throw new Error('실시간 플레이 저장소(R2 LIVE)가 설정되지 않았습니다. docs/CLOUD-SETUP.md를 확인하세요.');
  const now = Date.now();
  await env.LIVE.put(`builds/${buildId}/meta.json`, JSON.stringify({ repo, branch, userId, created: now }));
  // 저장소별 목록 (최신이 먼저 나오도록 시간을 뒤집은 이름)
  await env.LIVE.put(`${indexPrefix(repo)}${String(MAX_TS - now).padStart(13, '0')}_${buildId}`, '');
  await pruneBuilds(env, repo);
  return { upload_url: `${origin}/internal/live/${buildId}`, upload_token: await uploadToken(env, buildId) };
}

const indexPrefix = (repo) => `builds/_index/${repo.toLowerCase().replace('/', '__')}/`;

/** 저장소의 빌드 중 최근 KEEP_BUILDS개만 남기고 지운다. 지운 빌드 id 목록 */
export async function pruneBuilds(env, repo, keep = KEEP_BUILDS) {
  const listed = await env.LIVE.list({ prefix: indexPrefix(repo), limit: 100 });
  const old = listed.objects.slice(keep);
  const removed = [];
  for (const marker of old) {
    const id = marker.key.split('_').pop();
    if (!/^[A-Za-z0-9]{24}$/.test(id)) continue;
    const files = await env.LIVE.list({ prefix: `builds/${id}/` });
    await env.LIVE.delete([...files.objects.map((o) => o.key), marker.key]);
    manifestCache.delete(id);
    removed.push(id);
  }
  return removed;
}

export async function liveUpload(req, env) {
  if (!liveConfigured(env)) return error(503, 'R2 LIVE가 설정되지 않았습니다');
  const parts = new URL(req.url).pathname.split('/').slice(3); // ['<id>', ...이름]
  const [id, ...rest] = parts;
  const name = rest.join('/');
  if (!/^[A-Za-z0-9]{24}$/.test(id ?? '') || req.headers.get('X-Upload-Token') !== (await uploadToken(env, id))) return error(403, '허용되지 않은 업로드');
  if (!(await env.LIVE.head(`builds/${id}/meta.json`))) return error(404, '알 수 없는 빌드');
  let key;
  const rt = /^runtime\/([0-9A-Za-z.-]{3,64})\/([a-z.]+)$/.exec(name);
  if (rt && RUNTIME_FILES.has(rt[2])) key = `runtime/${rt[1]}/${rt[2]}`;
  else if (['index.pck', 'manifest.json', 'class_cache.cfg'].includes(name)) key = `builds/${id}/${name}`;
  else return error(400, `올릴 수 없는 파일: ${name}`);
  if (req.method === 'HEAD') return new Response(null, { status: (await env.LIVE.head(key)) ? 200 : 404 });
  if (req.method !== 'PUT') return error(405, 'PUT만 허용됩니다');
  // 엔진 파일은 한 번 올라가면 바꾸지 않는다 (같은 키 = 같은 바이너리)
  if (key.startsWith('runtime/') && (await env.LIVE.head(key))) return new Response(null, { status: 204 });
  await env.LIVE.put(key, req.body, { httpMetadata: { contentType: contentType(key) } });
  return new Response(null, { status: 201 });
}

export function contentType(key) {
  if (key.endsWith('.wasm')) return 'application/wasm';
  if (key.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (key.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

/* ───────── 플레이 토큰 ───────── */

const b64u = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

export async function playToken(env, payload) {
  const body = b64u(JSON.stringify({ ...payload, exp: Date.now() + PLAY_TOKEN_DAYS * 86400e3 }));
  return `${body}.${await hmac(env, 'live-play', body)}`;
}

export async function verifyPlayToken(env, token) {
  const [body, sig] = String(token ?? '').split('.');
  if (!body || !sig || sig !== (await hmac(env, 'live-play', body))) return null;
  try {
    const p = JSON.parse(unb64u(body));
    return p.exp > Date.now() ? p : null;
  } catch {
    return null;
  }
}

/** 빌드가 끝났을 때: 플레이 주소 (토큰은 # 뒤에 둬서 서버 로그에 남지 않게) */
export async function livePlayUrl(env, origin, buildId) {
  const meta = await (await env.LIVE.get(`builds/${buildId}/meta.json`))?.json();
  if (!meta || !(await env.LIVE.head(`builds/${buildId}/manifest.json`))) return null;
  const t = await playToken(env, { b: buildId, u: meta.userId, r: meta.repo, br: meta.branch });
  return `${playOrigin(env, origin)}/p/${buildId}/#t=${t}&api=${encodeURIComponent(origin)}`;
}

/* ───────── 변경분 계산 ───────── */

const tokenCache = new Map(); // repo → { token, until }
async function repoToken(env, repo) {
  const hit = tokenCache.get(repo);
  if (hit && hit.until > Date.now()) return hit.token;
  const token = await installationToken(env, repo, { contents: 'read' });
  tokenCache.set(repo, { token, until: Date.now() + 45 * 60e3 });
  return token;
}

const manifestCache = new Map();
async function readManifest(env, buildId) {
  if (manifestCache.has(buildId)) return manifestCache.get(buildId);
  const [m, c] = await Promise.all([env.LIVE.get(`builds/${buildId}/manifest.json`), env.LIVE.get(`builds/${buildId}/class_cache.cfg`)]);
  if (!m) return null;
  const out = { ...(await m.json()), classCache: c ? await c.text() : 'list=[]\n' };
  manifestCache.set(buildId, out);
  if (manifestCache.size > 50) manifestCache.delete(manifestCache.keys().next().value);
  return out;
}

/** 파일 하나가 어느 단계인지: ignore | hot | rebuild */
export function classify(path) {
  if (IGNORE.some((r) => r.test(path))) return 'ignore';
  if (REBUILD_TEXT.some((r) => r.test(path))) return 'rebuild';
  return HOT_EXT.test(path) ? 'hot' : 'rebuild';
}

/** global_script_class_cache.cfg 의 항목들 */
export function parseClassCache(text) {
  const entries = [];
  for (const block of text.split(/\},\s*\{|\[\{|\}\]/)) {
    const get = (k) => new RegExp(`"${k}":\\s*&?"([^"]*)"`).exec(block)?.[1];
    const bool = (k) => new RegExp(`"${k}":\\s*true`).test(block);
    if (get('class') && get('path')) entries.push({ base: get('base') ?? 'RefCounted', class: get('class'), icon: get('icon') ?? '', is_abstract: bool('is_abstract'), is_tool: bool('is_tool'), language: get('language') ?? 'GDScript', path: get('path') });
  }
  return entries;
}

export function formatClassCache(entries) {
  if (!entries.length) return 'list=[]\n';
  const one = (e) => `{\n"base": &"${e.base}",\n"class": &"${e.class}",\n"icon": "${e.icon}",\n"is_abstract": ${e.is_abstract},\n"is_tool": ${e.is_tool},\n"language": &"${e.language}",\n"path": "${e.path}"\n}`;
  return `list=[${[...entries].sort((a, b) => a.class.localeCompare(b.class)).map(one).join(', ')}]\n`;
}

/** 스크립트 소스에서 class_name / extends / @tool / @abstract / @icon */
export function scriptClass(src, path, known) {
  const head = src.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const name = /^\s*class_name\s+([A-Za-z_]\w*)/m.exec(head)?.[1];
  if (!name) return null;
  const ext = /^\s*extends\s+("?)([^"\s#]+)\1/m.exec(head);
  let base = 'RefCounted';
  if (ext) base = ext[1] ? (known.find((k) => k.path === ext[2])?.class ?? 'RefCounted') : ext[2].split('.')[0];
  return { base, class: name, icon: /@icon\("([^"]*)"\)/.exec(head)?.[1] ?? '', is_abstract: /^\s*@abstract\b/m.test(head), is_tool: /^\s*@tool\b/m.test(head), language: 'GDScript', path: `res://${path}` };
}

/**
 * 기본 빌드 이후 바뀐 내용 → { head, tier, files, rebuild, ignored, deleted }
 *  tier: none(변경 없음) | hot(바로 적용) | refresh(새로고침: class_name 변경) | rebuild(새 기본 빌드 필요)
 */
export async function computePatch(env, tok, since) {
  const manifest = await readManifest(env, tok.b);
  if (!manifest) throw Object.assign(new Error('빌드를 찾을 수 없습니다 (보관 기간이 지났을 수 있습니다). 새 빌드를 만드세요.'), { status: 404 });
  const [owner, repo] = tok.r.split('/');
  const gh = new GitHubClient({ token: await repoToken(env, tok.r), owner, repo, apiBase: env.GITHUB_API_BASE, headers: UA });
  const head = await gh.getBranchHead(tok.br);
  if (!head) throw Object.assign(new Error(`브랜치가 없습니다: ${tok.br}`), { status: 404 });
  const base = { base: manifest.commit, head, godot: manifest.godot };
  if (head === manifest.commit) return { ...base, tier: 'none', files: {}, rebuild: [], ignored: [], deleted: [] };
  if (since && since === head) return { ...base, tier: 'unchanged' };
  const commit = await gh.getCommit(head);
  const now = await gh.getTreeFiles(commit.tree.sha);
  const was = manifest.files ?? {};
  const changed = Object.keys(now).filter((p) => was[p] !== now[p]);
  const deleted = Object.keys(was).filter((p) => !(p in now));
  const rebuild = [];
  const ignored = [];
  const hot = [];
  for (const p of changed) {
    const c = classify(p);
    (c === 'hot' ? hot : c === 'rebuild' ? rebuild : ignored).push(p);
  }
  for (const p of deleted) if (classify(p) === 'rebuild') rebuild.push(p);
  if (hot.length > MAX_PATCH_FILES) rebuild.push(`(바뀐 텍스트 파일이 ${hot.length}개로 너무 많음)`);
  const files = {};
  let bytes = 0;
  if (hot.length <= MAX_PATCH_FILES) {
    const blobs = await Promise.all(hot.map((p) => gh.getBlob(now[p])));
    hot.forEach((p, i) => {
      bytes += blobs[i].length;
      files[`res://${p}`] = new TextDecoder().decode(blobs[i]);
    });
  }
  if (bytes > MAX_PATCH_BYTES) {
    rebuild.push('(바뀐 텍스트 파일이 너무 큼)');
    for (const k of Object.keys(files)) delete files[k];
  }
  // class_name이 생기거나 바뀌면 전역 클래스 목록을 다시 만들어 넣고, 새로고침 단계로
  let refresh = false;
  const known = parseClassCache(manifest.classCache);
  let entries = known;
  for (const [resPath, src] of Object.entries(files)) {
    if (!resPath.endsWith('.gd')) continue;
    const before = known.find((e) => e.path === resPath);
    const after = scriptClass(src, resPath.slice(6), known);
    if (before?.class !== after?.class || (after && before?.base !== after.base)) {
      refresh = true;
      entries = entries.filter((e) => e.path !== resPath);
      if (after) entries.push(after);
    }
  }
  for (const p of deleted) {
    if (known.some((e) => e.path === `res://${p}`)) {
      refresh = true;
      entries = entries.filter((e) => e.path !== `res://${p}`);
    }
  }
  if (refresh) files['res://.godot/global_script_class_cache.cfg'] = formatClassCache(entries);
  const tier = rebuild.length ? 'rebuild' : refresh ? 'refresh' : Object.keys(files).length ? 'hot' : 'none';
  return { ...base, tier, files, rebuild, ignored, deleted };
}

/** 플레이 토큰의 저장소·브랜치 최신 커밋 (새 빌드용) */
export async function repoHead(env, tok) {
  const [owner, repo] = tok.r.split('/');
  const gh = new GitHubClient({ token: await repoToken(env, tok.r), owner, repo, apiBase: env.GITHUB_API_BASE, headers: UA });
  const head = await gh.getBranchHead(tok.br);
  if (!head) throw Object.assign(new Error(`브랜치가 없습니다: ${tok.br}`), { status: 404 });
  return head;
}

/* ───────── 플레이 페이지용 API (다른 주소에서 부름: CORS) ───────── */

function cors(env, req, res) {
  const origin = req.headers.get('Origin');
  const allowed = playOrigin(env, new URL(req.url).origin);
  if (origin && origin === allowed) {
    res.headers.set('Access-Control-Allow-Origin', origin);
    res.headers.set('Vary', 'Origin');
  }
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export async function liveApi(req, env, { startLive, waitLive }) {
  if (req.method === 'OPTIONS') {
    const res = new Response(null, { status: 204, headers: { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '600' } });
    return cors(env, req, res);
  }
  const url = new URL(req.url);
  const tok = await verifyPlayToken(env, url.searchParams.get('t'));
  if (!tok) return cors(env, req, error(401, '플레이 링크가 만료되었거나 잘못되었습니다. 새 링크를 만드세요.'));
  try {
    if (url.pathname === '/api/live/patch' && req.method === 'GET') return cors(env, req, json(await computePatch(env, tok, url.searchParams.get('since'))));
    if (url.pathname === '/api/live/rebuild' && req.method === 'POST') return cors(env, req, json(await startLive(tok)));
    if (url.pathname === '/api/live/status' && req.method === 'GET') return cors(env, req, json(await waitLive(tok, url.searchParams.get('id') ?? '')));
    return cors(env, req, error(404, '없는 경로'));
  } catch (e) {
    return cors(env, req, error(e.status ?? 400, e.message));
  }
}

/** GET /live/player?t=  플레이 화면의 WebSocket → 그 사용자의 Hub (player 역할) */
export async function livePlayer(req, env, hubFor) {
  if (req.headers.get('Upgrade') !== 'websocket') return error(426, 'WebSocket이 필요합니다');
  const url = new URL(req.url);
  const origin = req.headers.get('Origin');
  if (origin !== playOrigin(env, url.origin)) return error(403, '허용되지 않은 Origin');
  const tok = await verifyPlayToken(env, url.searchParams.get('t'));
  if (!tok) return error(401, '플레이 링크가 만료되었거나 잘못되었습니다');
  const headers = new Headers(req.headers);
  headers.set('X-Gwe-Player', `${tok.r}@${tok.br}`);
  return hubFor(env, { id: tok.u }).fetch(new Request(req, { headers }));
}
