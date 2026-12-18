@tool
class_name SpriteStack2D
extends Node2D
## Drop-in Godot 4 renderer for ply2d horizontal slice strips.
## Assign a `*_slices.png` texture (imported nearest-neighbor) or call `load_manifest("res://car.stack.json")`.

@export_group("Source")
## Horizontal strip containing `slices` equal-width frames, ground layer first.
@export var sheet: Texture2D:
	set(v):
		sheet = v
		queue_redraw()

## Number of horizontal frames in `sheet`.
@export_range(1, 256, 1) var slices: int = 16:
	set(v):
		slices = maxi(1, v)
		queue_redraw()

@export_group("Transform")
## Yaw rotation around the vertical axis, in radians.
@export var yaw: float = 0.0:
	set(v):
		if not is_equal_approx(yaw, v):
			yaw = v
			queue_redraw()

## Vertical orthographic pitch squash in `(0.1..1.0]`.
@export_range(0.1, 1.0, 0.01) var squash: float = 0.68:
	set(v):
		squash = clampf(v, 0.1, 1.0)
		queue_redraw()

## Vertical pixel spacing per slice.
@export_range(0.1, 4.0, 0.05) var spacing: float = 1.0:
	set(v):
		spacing = maxf(0.1, v)
		queue_redraw()

## Multiplicative slice separation for exploded views.
@export_range(0.1, 8.0, 0.05) var spread: float = 1.0:
	set(v):
		spread = maxf(0.1, v)
		queue_redraw()

@export_group("Motion")
## Continuous yaw spin in radians/sec (disabled in the editor; idle nodes cost zero CPU).
@export var auto_spin: float = 0.0:
	set(v):
		auto_spin = v
		_sync_process()

@export_group("Appearance")
## Subtle darkening applied toward the bottom slice for vertical readability.
@export_range(0.0, 0.5, 0.01) var height_shade: float = 0.12:
	set(v):
		height_shade = clampf(v, 0.0, 0.5)
		queue_redraw()

@export_group("Shadow")
## Draw a projected ground shadow behind the stack.
@export var shadow: bool = true:
	set(v):
		shadow = v
		queue_redraw()

## Multiplicative tint and opacity of the projected ground shadow.
@export var shadow_color: Color = Color(0.08, 0.1, 0.14, 0.28):
	set(v):
		shadow_color = v
		queue_redraw()

## Horizontal/vertical shadow offset per unit of slice height.
@export var shadow_offset: Vector2 = Vector2(0.4, 0.22):
	set(v):
		shadow_offset = v
		queue_redraw()

@export_group("Animation")
## Play manifest frames loaded by `load_manifest` (ply2d `convert --frames`).
@export var playing: bool = true:
	set(v):
		playing = v
		if is_inside_tree():
			_sync_process()

## One slice strip per animation frame (filled by `load_manifest`, or assign your own).
var frame_sheets: Array[Texture2D] = []
## Per-frame durations in milliseconds.
var frame_durations: PackedFloat32Array = PackedFloat32Array()
## Named clips: name -> { "from", "to", "direction", "repeat" }.
var clips: Dictionary = {}
## Clip currently playing ("" = all frames).
var clip: String = ""

var _seq: PackedInt32Array = PackedInt32Array()
var _seq_pos: int = 0
var _loops: int = 0
var _repeat: int = 0
var _rest_first := false
var _frame_acc: float = 0.0

var _initial_yaw: float = 0.0
var _spread_offset: float = 0.0
var _spread_vel: float = 0.0


func _ready() -> void:
	texture_filter = CanvasItem.TEXTURE_FILTER_NEAREST
	_initial_yaw = yaw
	_sync_process()


func _sync_process() -> void:
	var spinning := not Engine.is_editor_hint() and not is_zero_approx(auto_spin)
	var springing := absf(_spread_offset) > 0.001 or absf(_spread_vel) > 0.001
	var animating := (
		not Engine.is_editor_hint() and playing and frame_sheets.size() > 1 and _seq.size() > 0
	)
	set_process(spinning or springing or animating)


func _process(delta: float) -> void:
	_advance_frames(minf(delta, 1.0) * 1000.0)
	var dt := clampf(delta, 0.0, 0.05)
	if not Engine.is_editor_hint() and not is_zero_approx(auto_spin):
		yaw = wrapf(yaw + auto_spin * dt, -PI, PI)

	if absf(_spread_offset) > 0.001 or absf(_spread_vel) > 0.001:
		var omega := TAU * 3.2
		var accel := -omega * omega * _spread_offset - 2.0 * 0.42 * omega * _spread_vel
		_spread_vel += accel * dt
		_spread_offset += _spread_vel * dt
		if _spread_offset < 0.0:
			_spread_offset = 0.0
			_spread_vel = absf(_spread_vel) * 0.2
		queue_redraw()
	else:
		_spread_offset = 0.0
		_spread_vel = 0.0

	_sync_process()


## Load a `ply2d-stack/1` JSON manifest written by `ply2d convert` and assign `sheet` and `slices`.
func load_manifest(path: String) -> Error:
	var text := FileAccess.get_file_as_string(path)
	if text.is_empty():
		var open_err := FileAccess.get_open_error()
		return ERR_PARSE_ERROR if open_err == OK else open_err

	var parsed: Variant = JSON.parse_string(text)
	if typeof(parsed) != TYPE_DICTIONARY:
		return ERR_PARSE_ERROR

	var data := parsed as Dictionary
	var files_v: Variant = data.get("files")
	if typeof(files_v) != TYPE_DICTIONARY or not (files_v as Dictionary).has("slices"):
		return ERR_INVALID_DATA

	var count := int(data.get("slices", 0))
	if count < 1 and typeof(data.get("size")) == TYPE_ARRAY and (data["size"] as Array).size() >= 3:
		count = int((data["size"] as Array)[2])
	if count < 1:
		return ERR_INVALID_DATA

	var tex_path := path.get_base_dir().path_join(String((files_v as Dictionary)["slices"]))
	var tex := ResourceLoader.load(tex_path) as Texture2D
	if tex == null:
		return ERR_FILE_NOT_FOUND

	sheet = tex
	slices = count

	# Optional animation frames (ply2d `convert --frames`).
	var frames_err := _load_frames(path, data.get("frames"))
	_sync_process()
	return frames_err


func _load_frames(manifest_path: String, frames_v: Variant) -> Error:
	frame_sheets.clear()
	frame_durations = PackedFloat32Array()
	clips = {}
	_seq = PackedInt32Array()
	if typeof(frames_v) != TYPE_DICTIONARY:
		return OK
	var fd := frames_v as Dictionary
	if typeof(fd.get("files")) != TYPE_ARRAY:
		return OK
	var base := manifest_path.get_base_dir()
	for entry: Variant in (fd["files"] as Array):
		if typeof(entry) != TYPE_DICTIONARY or not (entry as Dictionary).has("slices"):
			return ERR_INVALID_DATA
		var rel := String((entry as Dictionary)["slices"])
		var ft := ResourceLoader.load(base.path_join(rel)) as Texture2D
		if ft == null:
			return ERR_FILE_NOT_FOUND
		frame_sheets.append(ft)
	var durs: Variant = fd.get("durations")
	for i in frame_sheets.size():
		var d := 100.0
		if typeof(durs) == TYPE_ARRAY and i < (durs as Array).size():
			d = float((durs as Array)[i])
		frame_durations.append(d)
	var clips_v: Variant = fd.get("clips")
	if typeof(clips_v) == TYPE_ARRAY:
		for c: Variant in (clips_v as Array):
			if typeof(c) == TYPE_DICTIONARY and (c as Dictionary).has("name"):
				clips[String((c as Dictionary)["name"])] = c
	play("")
	return OK


## Index of the animation frame currently shown (0 without frames).
func current_frame() -> int:
	return _seq[_seq_pos] if _seq.size() > 0 else 0


## Play a clip by name, or every frame with "". Clips come from the manifest's `frames.clips`.
func play(clip_name: String = "") -> void:
	if frame_sheets.is_empty():
		return
	var n := frame_sheets.size()
	var from := 0
	var to := n - 1
	var direction := "forward"
	_repeat = 0
	if clip_name != "":
		if not clips.has(clip_name):
			push_warning("SpriteStack2D: unknown clip '%s'" % clip_name)
			return
		var c: Dictionary = clips[clip_name]
		from = clampi(int(c.get("from", 0)), 0, n - 1)
		to = clampi(int(c.get("to", n - 1)), 0, n - 1)
		direction = String(c.get("direction", "forward"))
		_repeat = int(c.get("repeat", 0))
	var fwd := PackedInt32Array()
	for i in range(mini(from, to), maxi(from, to) + 1):
		fwd.append(i)
	var rev := fwd.duplicate()
	rev.reverse()
	_seq = fwd
	if direction == "reverse":
		_seq = rev
	elif direction == "pingpong" and fwd.size() > 1:
		_seq = fwd + rev.slice(1, rev.size() - 1)
	elif direction == "pingpong_reverse" and rev.size() > 1:
		_seq = rev + fwd.slice(1, fwd.size() - 1)
	# Finite ping-pong clips come to rest on their first frame, like createFlipbook.
	_rest_first = direction == "pingpong" or direction == "pingpong_reverse"
	clip = clip_name
	_seq_pos = 0
	_loops = 0
	_frame_acc = 0.0
	playing = true
	sheet = frame_sheets[_seq[0]]
	_sync_process()


func _advance_frames(dt_ms: float) -> void:
	if not playing or _seq.is_empty() or frame_sheets.size() < 2:
		return
	_frame_acc += dt_ms
	var guard := 0
	while guard < 1000:
		var f := _seq[_seq_pos]
		var dur := 100.0
		if f < frame_durations.size() and frame_durations[f] > 0.0:
			dur = frame_durations[f]
		if _frame_acc < dur:
			break
		_frame_acc -= dur
		guard += 1
		if _seq_pos + 1 < _seq.size():
			_seq_pos += 1
		else:
			_loops += 1
			if _repeat > 0 and _loops >= _repeat:
				playing = false
				_frame_acc = 0.0
				if _rest_first:
					_seq_pos = 0
				break
			_seq_pos = 0
	var tex := frame_sheets[_seq[_seq_pos]]
	if tex != sheet:
		sheet = tex


## Trigger a damped spring burst separating slices vertically.
func explode(strength: float = 14.0) -> void:
	_spread_vel = strength
	_sync_process()


## Restore initial yaw and settle any active explode burst.
func reset_pose() -> void:
	yaw = _initial_yaw
	_spread_offset = 0.0
	_spread_vel = 0.0
	_sync_process()
	queue_redraw()


func _draw() -> void:
	if sheet == null:
		return
	var tex_w := sheet.get_width()
	if tex_w % slices != 0:
		push_warning("SpriteStack2D: texture width %d is not divisible by slices=%d" % [tex_w, slices])
		return

	var w := float(tex_w) / float(slices)
	var h := float(sheet.get_height())
	var rect := Rect2(-(w - 1.0) * 0.5, -(h - 1.0) * 0.5, w, h)
	var total_spread := maxf(0.1, spread + _spread_offset)
	var spin := Transform2D(yaw, Vector2.ZERO)

	if shadow:
		for z in slices:
			var lift := float(z) * spacing * total_spread
			var off := Vector2(roundf(lift * shadow_offset.x), roundf(lift * shadow_offset.y * squash))
			var xform := Transform2D(Vector2(1.0, 0.0), Vector2(0.0, squash), off) * spin
			draw_set_transform_matrix(xform)
			draw_texture_rect_region(sheet, rect, Rect2(float(z) * w, 0.0, w, h), shadow_color)

	for z in slices:
		var t := float(z) / float(maxi(1, slices - 1))
		var shade := 1.0 - height_shade * (1.0 - t)
		var tint := Color(shade, shade, shade, 1.0)
		var lift := roundf(float(z) * spacing * total_spread)
		var xform := Transform2D(Vector2(1.0, 0.0), Vector2(0.0, squash), Vector2(0.0, -lift)) * spin
		draw_set_transform_matrix(xform)
		draw_texture_rect_region(sheet, rect, Rect2(float(z) * w, 0.0, w, h), tint)

	draw_set_transform_matrix(Transform2D.IDENTITY)
