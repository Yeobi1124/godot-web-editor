// 실시간 플레이 변경분 판정 (순수 함수)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, formatClassCache, parseClassCache, scriptClass } from '../src/live.js';

test('파일 분류', () => {
  for (const p of ['player.gd', 'scenes/main.tscn', 'res/theme.tres', 'fx/glow.gdshader', 'data/items.json', 'levels/1.txt']) assert.equal(classify(p), 'hot', p);
  for (const p of ['art/hero.png', 'sfx/hit.wav', 'music.ogg', 'fonts/a.ttf', 'project.godot', 'export_presets.cfg', 'art/hero.png.import', 'addons/foo/plugin.cfg', 'bin/x.gdextension']) assert.equal(classify(p), 'rebuild', p);
  for (const p of ['player.gd.uid', 'README.md', '.gitignore', '.github/workflows/x.yml', 'addons/web_editor_bridge/plugin.gd', 'tests/test_x.gd', 'docs/a.md']) assert.equal(classify(p), 'ignore', p);
});

test('class_name 읽기', () => {
  assert.equal(scriptClass('extends Node\n', 'a.gd', []), null);
  assert.deepEqual(scriptClass('@tool\n@icon("res://i.svg")\nclass_name Foo\nextends Sprite2D\n', 'x/foo.gd', []), {
    base: 'Sprite2D', class: 'Foo', icon: 'res://i.svg', is_abstract: false, is_tool: true, language: 'GDScript', path: 'res://x/foo.gd',
  });
  const known = [{ class: 'Base', path: 'res://base.gd' }];
  assert.equal(scriptClass('extends "res://base.gd"\nclass_name Child\n', 'c.gd', known).base, 'Base');
  assert.equal(scriptClass('# class_name Nope\nextends Node\n', 'n.gd', []), null, '주석은 무시');
});

test('전역 클래스 목록 왕복', () => {
  const text = 'list=[{\n"base": &"RefCounted",\n"class": &"DrawUtil",\n"icon": "",\n"is_abstract": false,\n"is_tool": false,\n"language": &"GDScript",\n"path": "res://common/draw_util.gd"\n}, {\n"base": &"Node2D",\n"class": &"Enemy",\n"icon": "",\n"is_abstract": true,\n"is_tool": false,\n"language": &"GDScript",\n"path": "res://enemies/enemy.gd"\n}]\n';
  const e = parseClassCache(text);
  assert.equal(e.length, 2);
  assert.equal(e[1].is_abstract, true);
  assert.equal(formatClassCache(e), text);
  assert.equal(formatClassCache([]), 'list=[]\n');
});
