#!/usr/bin/env python3
"""Web 내보내기 준비와 결과 정리 (godot-runner.yml의 export 모드에서 사용)

  web_export.py prepare <프로젝트 폴더>          → 쓸 Web 프리셋 이름을 출력. 없으면 싱글스레드 기본 프리셋을 추가
  web_export.py result <출력 폴더> <프리셋> <로그> → GWE_RESULT {json} 한 줄 출력 (성공이면 종료 코드 0)
"""
import json
import os
import re
import sys

DEFAULT_PRESET = '''
[preset.{n}]

name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="build/web/index.html"

[preset.{n}.options]

variant/extensions_support=false
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=true
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
progressive_web_app/enabled=false
'''


def parse_presets(text):
    """[preset.N] 섹션마다 name, platform, thread_support"""
    presets = {}
    section = None
    for line in text.splitlines():
        m = re.match(r'^\[preset\.(\d+)(\.options)?\]$', line.strip())
        if m:
            section = (int(m.group(1)), bool(m.group(2)))
            presets.setdefault(section[0], {})
            continue
        if section is None or '=' not in line:
            continue
        key, value = line.split('=', 1)
        value = value.strip().strip('"')
        p = presets[section[0]]
        if not section[1] and key.strip() in ('name', 'platform'):
            p[key.strip()] = value
        if section[1] and key.strip() == 'variant/thread_support':
            p['threads'] = value == 'true'
    return presets


def prepare(project):
    path = os.path.join(project, 'export_presets.cfg')
    text = open(path, encoding='utf-8').read() if os.path.exists(path) else ''
    presets = parse_presets(text)
    for _, p in sorted(presets.items()):
        if p.get('platform') == 'Web' and p.get('name'):
            print(p['name'])
            return
    n = max(presets.keys(), default=-1) + 1
    with open(path, 'a', encoding='utf-8') as f:
        f.write(DEFAULT_PRESET.format(n=n).lstrip('\n') if not text.strip() else DEFAULT_PRESET.format(n=n))
    print('Web')


def result(out_dir, preset, log_path):
    files, total = [], 0
    for root, _, names in os.walk(out_dir):
        for name in names:
            full = os.path.join(root, name)
            files.append(os.path.relpath(full, out_dir))
            total += os.path.getsize(full)
    ok = 'index.html' in files and any(f.endswith('.wasm') for f in files) and any(f.endswith('.pck') for f in files)
    threads = None
    cfg = os.path.join(os.environ.get('GWE_PROJECT', 'game'), 'export_presets.cfg')
    if os.path.exists(cfg):
        for p in parse_presets(open(cfg, encoding='utf-8').read()).values():
            if p.get('name') == preset:
                threads = p.get('threads', False)
    out = {'ok': ok, 'mode': 'export', 'preset': preset, 'threads': bool(threads), 'files': sorted(files), 'bytes': total}
    if threads:
        out['note'] = '멀티스레드 빌드입니다. 올릴 곳에서 COOP/COEP 헤더(SharedArrayBuffer)를 켜야 실행됩니다 (itch.io: SharedArrayBuffer support 체크).'
    if not ok:
        log = open(log_path, encoding='utf-8', errors='replace').read().splitlines() if os.path.exists(log_path) else []
        errors = [l for l in log if 'ERROR' in l or 'error' in l.lower()][-15:]
        out['error'] = '웹 내보내기에 실패했습니다. ' + (' | '.join(errors)[:1500] if errors else '로그를 확인하세요.')
    print('GWE_RESULT ' + json.dumps(out, ensure_ascii=False))
    return 0 if ok else 1


if __name__ == '__main__':
    if sys.argv[1:2] == ['prepare']:
        prepare(sys.argv[2])
    elif sys.argv[1:2] == ['result']:
        sys.exit(result(sys.argv[2], sys.argv[3], sys.argv[4]))
    else:
        sys.exit(__doc__)
