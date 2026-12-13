extends Node
## 실시간 플레이(라이브 빌드)에만 들어가는 autoload. 사용자 저장소에는 넣지 않는다 (빌드할 때 실행기가 복사).
## 플레이 페이지가 바뀐 텍스트 파일(.gd, .tscn ...)을 넘기면 패치 팩(.pck)으로 묶어 덮어쓰고 씬을 다시 시작한다.
##
## 페이지 → 게임
##   window.gwePatchBoot = { files: { "res://a.gd": "내용" } }   엔진 시작 전에 넣어 두면 시작할 때 적용 (다른 autoload보다 먼저)
##   window.gweApply(JSON 문자열 {files, mode})                  실행 중 적용. mode: "hot"(기본) | "check"(검사만)
##   window.gweScreenshot(최대 너비)                             게임 화면 PNG → window.gweShotDone(base64, 너비, 높이)
## 게임 → 페이지 (print 한 줄, 페이지가 onPrint로 받는다)
##   GWE_READY {...}  GWE_BOOT {...}  GWE_APPLY {...}

class ErrorCatcher extends Logger:
	var errors: Array = []
	var _m := Mutex.new()
	func _log_error(_function: String, file: String, line: int, code: String, rationale: String, _editor_notify: bool, error_type: int, _bt: Array[ScriptBacktrace]) -> void:
		if error_type == ERROR_TYPE_WARNING:
			return
		_m.lock()
		errors.append({"file": file, "line": line, "message": rationale if rationale != "" else code})
		_m.unlock()
	func _log_message(_message: String, _error: bool) -> void:
		pass
	func take() -> Array:
		_m.lock()
		var e := errors.duplicate()
		errors.clear()
		_m.unlock()
		return e

var _cb  # JS 콜백 참조 (GC 방지)
var _shot_cb
var _n := 0
var _busy := false
var _catcher := ErrorCatcher.new()
var _class_name_re := RegEx.create_from_string("(?m)^(\\s*class_name\\s+\\w+)")
const _RESOURCE_EXT := ["tscn", "tres", "gdshader", "gdshaderinc", "res", "scn"]


func _init() -> void:
	OS.add_logger(_catcher)
	if not OS.has_feature("web"):
		return
	var boot = JavaScriptBridge.eval("window.gwePatchBoot ? JSON.stringify(window.gwePatchBoot) : ''", true)
	if boot is String and boot != "":
		var t0 := Time.get_ticks_usec()
		var files: Dictionary = (JSON.parse_string(boot) as Dictionary).get("files", {})
		var r := _load_pack(files) if not files.is_empty() else {"ok": true, "files": 0}
		_say("GWE_BOOT", {"ok": r.ok, "files": r.files, "ms": _ms(t0)})


func _ready() -> void:
	if not OS.has_feature("web"):
		return
	_cb = JavaScriptBridge.create_callback(_on_js)
	_shot_cb = JavaScriptBridge.create_callback(_on_shot)
	var window = JavaScriptBridge.get_interface("window")
	window.gweApply = _cb
	window.gweScreenshot = _shot_cb
	_say("GWE_READY", {"godot": Engine.get_version_info().string})


func _say(tag: String, data: Dictionary) -> void:
	print(tag, " ", JSON.stringify(data))


func _ms(t0: int) -> float:
	return snappedf((Time.get_ticks_usec() - t0) / 1000.0, 0.1)


func _on_js(args: Array) -> void:
	var req = JSON.parse_string(String(args[0]))
	if not req is Dictionary:
		_say("GWE_APPLY", {"ok": false, "applied": false, "errors": [{"message": "잘못된 요청"}]})
		return
	if _busy:
		_say("GWE_APPLY", {"ok": false, "applied": false, "errors": [{"message": "이전 적용이 아직 진행 중입니다"}]})
		return
	_busy = true
	await _apply(req.get("files", {}), req.get("mode", "hot"))
	_busy = false


func _on_shot(args: Array) -> void:
	var max_w := int(args[0]) if args.size() > 0 and args[0] != null else 960
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	if img.get_width() > max_w:
		img.resize(max_w, maxi(1, img.get_height() * max_w / img.get_width()), Image.INTERPOLATE_BILINEAR)
	var b64 := Marshalls.raw_to_base64(img.save_png_to_buffer())
	JavaScriptBridge.get_interface("window").gweShotDone(b64, img.get_width(), img.get_height())


func _load_pack(files: Dictionary) -> Dictionary:
	_n += 1
	var base := "user://gwe_live/%d" % _n
	var pck := "user://gwe_live/patch_%d.pck" % _n
	DirAccess.make_dir_recursive_absolute(base)
	var pk := PCKPacker.new()
	var e := pk.pck_start(pck)
	for res_path in files:
		var dst := base.path_join(String(res_path).trim_prefix("res://"))
		DirAccess.make_dir_recursive_absolute(dst.get_base_dir())
		var f := FileAccess.open(dst, FileAccess.WRITE)
		if f == null:
			e = FileAccess.get_open_error()
			break
		f.store_string(files[res_path])
		f.close()
		e = e if e != OK else pk.add_file(res_path, dst)
	e = e if e != OK else pk.flush()
	var ok := e == OK and ProjectSettings.load_resource_pack(pck, true)
	return {"ok": ok, "error": e, "files": files.size()}


## 바뀐 스크립트를 따로 컴파일해 본다 (res:// 는 건드리지 않음). 오류가 있으면 적용하지 않는다
func _check(files: Dictionary) -> Array:
	_catcher.take()
	var errors := []
	for res_path in files:
		if not String(res_path).ends_with(".gd"):
			continue
		var s := GDScript.new()
		# 검사용 사본에서는 class_name 줄을 지운다 (이미 등록된 이름과 겹친다는 오류를 피하려고). 줄 번호는 그대로
		s.source_code = _class_name_re.sub(String(files[res_path]), "#$1", true)
		var err := s.reload()
		var found := _catcher.take()
		if err != OK or not found.is_empty():
			var msgs := found.map(func(x): return {"line": x.line, "message": x.message})
			errors.append({"path": res_path, "messages": msgs if not msgs.is_empty() else [{"line": 0, "message": error_string(err)}]})
	return errors


func _apply(files: Dictionary, mode: String) -> void:
	var t0 := Time.get_ticks_usec()
	var errors := _check(files)
	if not errors.is_empty() or mode == "check":
		_say("GWE_APPLY", {"ok": errors.is_empty(), "applied": false, "errors": errors, "ms": _ms(t0)})
		return
	var r := _load_pack(files)
	if not r.ok:
		_say("GWE_APPLY", {"ok": false, "applied": false, "errors": [{"message": "패치 팩을 불러오지 못했습니다 (%s)" % error_string(r.error)}]})
		return
	# 바뀐 스크립트는 새 소스로 다시 컴파일. 다른 스크립트에 값으로 박힌 상수까지 바꾸려고
	# 불러와 있는 나머지 스크립트도 다시 컴파일한다. 지금 실행 중인 이 스크립트는 제외 (다시 컴파일하면 엔진이 멈춘다)
	var own: String = get_script().resource_path
	var recompiled := 0
	for res_path in files:
		if String(res_path).ends_with(".gd") and res_path != own and ResourceLoader.has_cached(res_path):
			var s: GDScript = load(res_path)
			s.source_code = files[res_path]
			s.reload(true)
			recompiled += 1
		elif String(res_path).get_extension() in _RESOURCE_EXT:
			ResourceLoader.load(res_path, "", ResourceLoader.CACHE_MODE_REPLACE_DEEP)
	for p in _all_scripts("res://"):
		if not files.has(p) and p != own and ResourceLoader.has_cached(p):
			(load(p) as GDScript).reload(true)
			recompiled += 1
	_catcher.take()
	get_tree().reload_current_scene()
	await get_tree().process_frame
	await get_tree().process_frame
	var runtime_errors := _catcher.take()
	_say("GWE_APPLY", {"ok": runtime_errors.is_empty(), "applied": true, "files": files.size(), "recompiled": recompiled, "runtime_errors": runtime_errors.slice(0, 10), "ms": _ms(t0)})


func _all_scripts(dir: String) -> Array:
	var out := []
	for f in ResourceLoader.list_directory(dir):
		if f.ends_with("/"):
			if not f.begins_with("."):
				out.append_array(_all_scripts(dir.path_join(f.trim_suffix("/"))))
		elif f.ends_with(".gd"):
			out.append(dir.path_join(f))
	return out
