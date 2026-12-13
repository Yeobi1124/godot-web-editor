#!/usr/bin/env bash
# 라이브 빌드: 내보내기 → 파일 목록 → Worker에 올리기. 끝에 GWE_RESULT {json} 한 줄.
# godot-runner.yml(live 모드)과 tests/e2e-live.mjs가 같이 쓴다.
# 필요: 게임 폴더(live_build.py prepare와 import를 마친 상태), 환경변수
#   GODOT_BIN, GODOT_VERSION, IN_SHA, UPLOAD_URL, UPLOAD_TOKEN
# 사용: build.sh <게임 폴더> <출력 폴더>
set -uo pipefail
GAME=$1
OUT=$2
HERE=$(cd "$(dirname "$0")" && pwd)
fail() { echo "GWE_RESULT {\"ok\":false,\"mode\":\"live\",\"error\":\"$1\"}"; exit 1; }

rm -rf "$GAME/.gwe_runner" "$OUT"
mkdir -p "$OUT"
timeout 900 "$GODOT_BIN" --headless --path "$GAME" --export-release GweLive "$(cd "$OUT" && pwd)/index.html" > "$OUT/../export.log" 2>&1
tail -40 "$OUT/../export.log"
[ -f "$OUT/index.pck" ] && [ -f "$OUT/index.wasm" ] || fail "웹 내보내기에 실패했습니다. 로그를 확인하세요."
runtime="${GODOT_VERSION}-nothreads-$(sha256sum "$OUT/index.wasm" | cut -c1-16)"
python3 "$HERE/live_build.py" manifest "$GAME" "$OUT" "$IN_SHA" "$runtime" || fail "파일 목록을 만들지 못했습니다"
put() { curl -fsS --retry 3 -X PUT -H "X-Upload-Token: $UPLOAD_TOKEN" -H "Content-Type: application/octet-stream" --data-binary "@$2" "$UPLOAD_URL/$1" > /dev/null || fail "업로드 실패: $1"; }
# 엔진 파일은 Godot 버전마다 한 번만 (이미 있으면 건너뜀)
code=$(curl -s -o /dev/null -w '%{http_code}' -I -H "X-Upload-Token: $UPLOAD_TOKEN" "$UPLOAD_URL/runtime/$runtime/index.wasm")
if [ "$code" != "200" ]; then
  for f in index.js index.wasm index.audio.worklet.js index.audio.position.worklet.js; do
    if [ -f "$OUT/$f" ]; then put "runtime/$runtime/$f" "$OUT/$f"; fi
  done
fi
put index.pck "$OUT/index.pck"
put class_cache.cfg "$OUT/class_cache.cfg"
put manifest.json "$OUT/manifest.json"
echo "GWE_RESULT {\"ok\":true,\"mode\":\"live\",\"runtime\":\"$runtime\",\"pck_bytes\":$(stat -c %s "$OUT/index.pck")}"
