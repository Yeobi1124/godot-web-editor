// 웹 에디터(로그인 쿠키)에서 쓰는 웹 빌드 API. MCP의 export_web과 같은 실행기(GitHub Actions)를 쓴다.
//   POST /api/export            { project: "소유자/저장소@브랜치", mode?: 'export'|'live' } → 빌드 시작, { status: 'running', request_id }
//   GET  /api/export?request_id= → 진행 상황 (최대 약 20초 기다림). 끝나면 download_url
import { GitHubClient } from '../../web/js/github.js';
import { NOT_CONFIGURED, runnerConfigured, startRun, waitRun } from './actions-runner.js';
import { requireToken } from './auth.js';
import { error, getCookie, isSameSiteWrite, json, SESSION_COOKIE } from './http.js';
import { sessionFor } from './session.js';

const POLL_WAIT_MS = 20000;

export async function exportApi(req, env) {
  if (!runnerConfigured(env)) return error(503, NOT_CONFIGURED);
  const r = await requireToken(req, env);
  if (r.response) return r.response;
  const user = await sessionFor(env, getCookie(req, SESSION_COOKIE)).user();
  if (!user) return error(401, '로그인이 필요합니다');
  const origin = new URL(req.url).origin;
  try {
    if (req.method === 'GET') {
      const id = new URL(req.url).searchParams.get('request_id') ?? '';
      return json(await waitRun(env, id, { userId: user.id, origin, deadline: Date.now() + POLL_WAIT_MS }));
    }
    if (req.method !== 'POST') return error(405, 'GET 또는 POST만 허용됩니다');
    if (!isSameSiteWrite(req)) return error(403, '허용되지 않은 요청입니다');
    const body = await req.json().catch(() => ({}));
    const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([^\s]+)$/.exec(String(body.project ?? ''));
    if (!m) return error(400, 'project는 "소유자/저장소@브랜치" 형식이어야 합니다');
    const [, owner, repo, branch] = m;
    // 사용자 토큰으로 브랜치를 읽어 접근 권한을 확인한다 (못 읽으면 빌드하지 않음)
    const gh = new GitHubClient({ token: r.token, owner, repo, apiBase: env.GITHUB_API_BASE, headers: { 'User-Agent': 'godot-web-editor-worker' } });
    const sha = await gh.getBranchHead(branch).catch(() => null);
    if (!sha) return error(404, `저장소나 브랜치를 읽을 수 없습니다: ${owner}/${repo}@${branch}`);
    const mode = body.mode === 'live' ? 'live' : 'export';
    const result = await startRun(env, { repo: `${owner}/${repo}`, branch, sha, mode, userId: user.id, origin, waitMs: 0 });
    return json({ project: `${owner}/${repo}@${branch}`, commit: sha, ...result });
  } catch (e) {
    return error(400, e.message);
  }
}
