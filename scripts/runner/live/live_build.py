#!/usr/bin/env python3
"""라이브 빌드(실시간 플레이) 준비와 결과 정리. godot-runner.yml의 live 모드에서 사용. 사용자 저장소는 바꾸지 않는다(작업 사본만).

  live_build.py prepare <게임 폴더> <gwe_live.gd>
      GweLive를 첫 번째 autoload로 넣고, 스크립트·씬을 텍스트 그대로 내보내는 프리셋 "GweLive"를 추가한다
  live_build.py manifest <게임 폴더> <출력 폴더> <커밋> <런타임 키>
      출력 폴더에 manifest.json(저장소 파일 → blob SHA, 엔진 설정)과 class_cache.cfg(전역 클래스 목록)를 만든다
"""
import json
import os
import re
import shutil
import subprocess
import sys

PRESET = '''
[preset.{n}]

name="GweLive"
platform="Web"
runnable=false
export_filter="all_resources"
include_filter="*.json,*.txt,*.cfg,*.csv,*.md"
exclude_filter=""
export_path=""
script_export_mode=0

[preset.{n}.options]

variant/extensions_support=false
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
progressive_web_app/enabled=false
'''


def set_key(text, section, key, value):
    """project.godot(INI 비슷한 형식)의 [section]에 key=value를 넣거나 바꾼다"""
    lines = text.split('\n')
    start = next((i for i, l in enumerate(lines) if l.strip() == f'[{section}]'), None)
    if start is None:
        return text.rstrip('\n') + f'\n\n[{section}]\n\n{key}={value}\n'
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith('[')), len(lines))
    for i in range(start + 1, end):
        if lines[i].split('=', 1)[0].strip() == key:
            lines[i] = f'{key}={value}'
            return '\n'.join(lines)
    lines.insert(start + 1, f'{key}={value}' if lines[start + 1:start + 2] != [''] else '')
    if lines[start + 1] == '':
        lines.insert(start + 2, f'{key}={value}')
    return '\n'.join(lines)


def prepare(game, live_script):
    os.makedirs(os.path.join(game, '__gwe_live'), exist_ok=True)
    shutil.copy(live_script, os.path.join(game, '__gwe_live', 'gwe_live.gd'))
    path = os.path.join(game, 'project.godot')
    text = open(path, encoding='utf-8').read()
    # 첫 번째 autoload로: 다른 autoload보다 먼저 시작 패치를 적용해야 한다
    entry = 'GweLive="*res://__gwe_live/gwe_live.gd"'
    if re.search(r'^\[autoload\]\s*$', text, re.M):
        text = re.sub(r'^\[autoload\]\s*\n', '[autoload]\n\n' + entry + '\n', text, count=1, flags=re.M)
    else:
        text = text.rstrip('\n') + '\n\n[autoload]\n\n' + entry + '\n'
    text = set_key(text, 'editor', 'export/convert_text_resources_to_binary', 'false')
    open(path, 'w', encoding='utf-8').write(text)
    presets = os.path.join(game, 'export_presets.cfg')
    old = open(presets, encoding='utf-8').read() if os.path.exists(presets) else ''
    n = max([int(x) for x in re.findall(r'^\[preset\.(\d+)\]', old, re.M)], default=-1) + 1
    open(presets, 'w', encoding='utf-8').write(old + PRESET.format(n=n))
    print('GweLive')


def manifest(game, out, commit, runtime):
    files = {}
    ls = subprocess.run(['git', '-C', game, 'ls-tree', '-r', '-z', 'HEAD'], capture_output=True, check=True).stdout.decode('utf-8')
    for entry in filter(None, ls.split('\0')):
        meta, path = entry.split('\t', 1)
        mode, kind, sha = meta.split()
        if kind == 'blob':
            files[path] = sha
    html = open(os.path.join(out, 'index.html'), encoding='utf-8').read()
    m = re.search(r'GODOT_CONFIG = (\{.*?\});', html)
    config = json.loads(m.group(1)) if m else {}
    cache_src = os.path.join(game, '.godot', 'global_script_class_cache.cfg')
    shutil.copy(cache_src, os.path.join(out, 'class_cache.cfg')) if os.path.exists(cache_src) else open(os.path.join(out, 'class_cache.cfg'), 'w').write('list=[]\n')
    data = {
        'commit': commit,
        'runtime': runtime,
        'godot': os.environ.get('GODOT_VERSION', ''),
        'config': {k: config[k] for k in ('canvasResizePolicy', 'focusCanvas', 'fileSizes') if k in config},
        'files': files,
    }
    json.dump(data, open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    print(f'manifest: 파일 {len(files)}개')


if __name__ == '__main__':
    cmd = sys.argv[1:2]
    if cmd == ['prepare']:
        prepare(sys.argv[2], sys.argv[3])
    elif cmd == ['manifest']:
        manifest(*sys.argv[2:6])
    else:
        sys.exit(__doc__)
