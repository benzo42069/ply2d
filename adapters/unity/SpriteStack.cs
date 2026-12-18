using System;
using UnityEngine;

namespace Ply2D
{
    /// <summary>
    /// Drop-in Unity renderer for ply2d horizontal slice strips.
    /// Import <c>*_slices.png</c> with Filter Mode = Point (no filter) and Compression = None.
    /// Each slice rotates inside a Y-squashed parent pivot so turning never shears orthogonally.
    /// Shadows use multiplicative tinting on the default SpriteRenderer material (no custom shader required).
    /// </summary>
    [DisallowMultipleComponent]
    [ExecuteAlways]
    public class SpriteStack : MonoBehaviour
    {
        private const float SpringOmega = Mathf.PI * 2f * 3.2f;
        private const float SpringZeta = 0.42f;
        private const string SlicePivotPrefix = "SlicePivot_";
        private const string ShadowPivotPrefix = "ShadowPivot_";

        [Serializable]
        private struct StackManifest
        {
            public int slices;
            public int[] size;
            public FramesInfo frames;
        }

        [Serializable]
        private struct FramesInfo
        {
            public float[] durations;
            public ClipInfo[] clips;
        }

        /// <summary>A named frame range from a ply2d manifest (<c>frames.clips</c>).</summary>
        [Serializable]
        public struct ClipInfo
        {
            public string name;
            public int from;
            public int to;
            /// <summary>"forward", "reverse", "pingpong" or "pingpong_reverse".</summary>
            public string direction;
            /// <summary>0 = loop forever.</summary>
            public int repeat;
        }

        [Header("Source")]
        [Tooltip("Horizontal slice strip with equal-width frames, ground layer first.")]
        public Texture2D sliceStrip;

        [Tooltip("Optional ply2d-stack/1 JSON manifest written by `ply2d convert`; overrides `slices` when valid.")]
        public TextAsset manifest;

        [Min(1)]
        public int slices = 16;

        [Min(1f)]
        public float pixelsPerUnit = 16f;

        [Header("Transform")]
        [Tooltip("Yaw rotation around the vertical axis, in degrees.")]
        public float yawDegrees;

        [Range(0.1f, 1f)]
        public float squash = 0.68f;

        [Min(0.1f)]
        public float spacing = 1f;

        [Min(0.1f)]
        public float spread = 1f;

        [Header("Motion")]
        [Tooltip("Continuous yaw spin in degrees/sec while playing.")]
        public float autoSpinDegrees;

        [Header("Appearance")]
        [Range(0f, 0.5f)]
        public float heightShade = 0.12f;

        public int baseSortingOrder;
        public string sortingLayerName = "Default";

        [Header("Animation")]
        [Tooltip("One slice strip per frame, in the order of the manifest's frames.files (ply2d convert --frames). Same size as sliceStrip.")]
        public Texture2D[] frameStrips;

        [Tooltip("Per-frame durations in ms; read from the manifest when empty.")]
        public float[] frameDurations;

        [Tooltip("Clip to play (from the manifest's frames.clips); empty plays every frame.")]
        public string clip = "";

        public bool playFrames = true;

        [Header("Shadow")]
        public bool shadow = true;
        public Color shadowColor = new Color(0.08f, 0.1f, 0.14f, 0.28f);
        public Vector2 shadowOffset = new Vector2(0.4f, 0.22f);

        private GameObject[] _spawnedRoots;
        private Sprite[] _createdSprites;
        private Transform[] _slicePivots;
        private Transform[] _sliceLayers;
        private SpriteRenderer[] _sliceRenderers;
        private Transform[] _shadowPivots;
        private Transform[] _shadowLayers;
        private SpriteRenderer[] _shadowRenderers;

        private Texture2D _builtTex;
        private int _builtCount;
        private float _builtPpu;
        private bool _builtShadow;
        private bool _dirty = true;
        private bool _capturedInitial;
        private float _initialYawDegrees;
        private float _spreadOffset;
        private float _spreadVel;

        private Sprite[][] _frameSprites;
        private ClipInfo[] _clips = Array.Empty<ClipInfo>();
        private int[] _seq = Array.Empty<int>();
        private int _seqPos;
        private int _loops;
        private int _repeat;
        private bool _restFirst;
        private float _frameAcc;
        private int _shownFrame = -1;
        private string _builtClip;
        private Texture2D[] _builtFrameStrips;
        private int _builtFrameCount;

        /// <summary>Index of the animation frame currently shown (0 without frames).</summary>
        public int CurrentFrame => _seq.Length > 0 ? _seq[_seqPos] : 0;

        /// <summary>Play a clip by name, or every frame with an empty name.</summary>
        public void Play(string clipName = "")
        {
            clip = clipName ?? "";
            playFrames = true;
            BuildSequence();
        }

        public void Pause() => playFrames = false;

        /// <summary>Yaw rotation in radians (mirrors <see cref="yawDegrees"/>).</summary>
        public float YawRadians
        {
            get => yawDegrees * Mathf.Deg2Rad;
            set => yawDegrees = value * Mathf.Rad2Deg;
        }

        private void OnEnable()
        {
            if (!_capturedInitial || Application.isPlaying)
            {
                _initialYawDegrees = yawDegrees;
                _capturedInitial = true;
            }
            _dirty = true;
            RebuildIfNeeded();
        }

        private void OnValidate()
        {
            slices = Mathf.Max(1, slices);
            pixelsPerUnit = Mathf.Max(1f, pixelsPerUnit);
            squash = Mathf.Clamp(squash, 0.1f, 1f);
            spacing = Mathf.Max(0.1f, spacing);
            spread = Mathf.Max(0.1f, spread);
            heightShade = Mathf.Clamp(heightShade, 0f, 0.5f);
            _dirty = true;
        }

        private void OnDisable() => ClearLayers();
        private void OnDestroy() => ClearLayers();

        /// <summary>Trigger a damped spring burst separating slices vertically.</summary>
        public void Explode(float strength = 14f) => _spreadVel = strength;

        /// <summary>Restore initial yaw and settle any active explode burst.</summary>
        public void ResetPose()
        {
            yawDegrees = _initialYawDegrees;
            _spreadOffset = 0f;
            _spreadVel = 0f;
            ApplyTransform();
        }

        private int ResolveSliceCount()
        {
            if (manifest != null && !string.IsNullOrEmpty(manifest.text))
            {
                var parsed = JsonUtility.FromJson<StackManifest>(manifest.text);
                if (parsed.frames.clips != null) _clips = parsed.frames.clips;
                if ((frameDurations == null || frameDurations.Length == 0) && parsed.frames.durations != null)
                    frameDurations = parsed.frames.durations;
                if (parsed.slices > 0) return parsed.slices;
                if (parsed.size != null && parsed.size.Length >= 3 && parsed.size[2] > 0) return parsed.size[2];
            }
            return Mathf.Max(1, slices);
        }

        /// <summary>Rebuild generated slice and shadow child pivots when source settings change.</summary>
        public void RebuildIfNeeded()
        {
            int count = ResolveSliceCount();
            slices = count;
            if (sliceStrip == null || count < 1)
            {
                ClearLayers();
                return;
            }

            if (_sliceLayers != null &&
                _builtCount == count &&
                _builtTex == sliceStrip &&
                Mathf.Approximately(_builtPpu, pixelsPerUnit) &&
                _builtShadow == shadow &&
                _builtFrameStrips == frameStrips &&
                (frameStrips?.Length ?? 0) == _builtFrameCount)
            {
                ApplyTransform();
                return;
            }

            ClearLayers();

            int w = sliceStrip.width / count;
            int h = sliceStrip.height;
            if (w <= 0 || sliceStrip.width % count != 0)
            {
                Debug.LogWarning($"SpriteStack: texture width {sliceStrip.width} is not divisible by slices={count}.", this);
                return;
            }

            _createdSprites = new Sprite[count];
            _slicePivots = new Transform[count];
            _sliceLayers = new Transform[count];
            _sliceRenderers = new SpriteRenderer[count];
            _shadowPivots = shadow ? new Transform[count] : null;
            _shadowLayers = shadow ? new Transform[count] : null;
            _shadowRenderers = shadow ? new SpriteRenderer[count] : null;
            _spawnedRoots = new GameObject[shadow ? count * 2 : count];

            int rootIdx = 0;
            for (int z = 0; z < count; z++)
            {
                var sprite = Sprite.Create(
                    sliceStrip,
                    new Rect(z * w, 0, w, h),
                    new Vector2(0.5f, 0.5f),
                    pixelsPerUnit,
                    0,
                    SpriteMeshType.FullRect);
                sprite.hideFlags = HideFlags.DontSave;
                _createdSprites[z] = sprite;

                if (shadow)
                {
                    var sPivot = CreateLayer(ShadowPivotPrefix + z, $"Shadow_{z}", sprite, out var sLayer, out var sSr);
                    _shadowPivots[z] = sPivot;
                    _shadowLayers[z] = sLayer;
                    _shadowRenderers[z] = sSr;
                    _spawnedRoots[rootIdx++] = sPivot.gameObject;
                }

                var pivot = CreateLayer(SlicePivotPrefix + z, $"Slice_{z}", sprite, out var layer, out var sr);
                _slicePivots[z] = pivot;
                _sliceLayers[z] = layer;
                _sliceRenderers[z] = sr;
                _spawnedRoots[rootIdx++] = pivot.gameObject;
            }

            _builtCount = count;
            _builtTex = sliceStrip;
            _builtPpu = pixelsPerUnit;
            _builtShadow = shadow;
            _builtFrameStrips = frameStrips;
            _builtFrameCount = frameStrips?.Length ?? 0;
            BuildFrameSprites(count, w, h);
            ApplyTransform();
        }

        // Slice sprites for every animation frame, created once; frames switch by swapping sprites.
        private void BuildFrameSprites(int count, int w, int h)
        {
            _frameSprites = null;
            _shownFrame = -1;
            if (frameStrips == null || frameStrips.Length < 2) return;
            var all = new Sprite[frameStrips.Length][];
            for (int f = 0; f < frameStrips.Length; f++)
            {
                var strip = frameStrips[f];
                if (strip == null || strip.width != w * count || strip.height != h)
                {
                    Debug.LogWarning($"SpriteStack: frame strip {f} must match sliceStrip ({w * count}x{h}).", this);
                    DestroyFrameSprites(all);
                    return;
                }
                all[f] = new Sprite[count];
                for (int z = 0; z < count; z++)
                {
                    var sp = Sprite.Create(strip, new Rect(z * w, 0, w, h), new Vector2(0.5f, 0.5f), pixelsPerUnit, 0, SpriteMeshType.FullRect);
                    sp.hideFlags = HideFlags.DontSave;
                    all[f][z] = sp;
                }
            }
            _frameSprites = all;
            BuildSequence();
        }

        private static void DestroyFrameSprites(Sprite[][] sets)
        {
            if (sets == null) return;
            foreach (var set in sets)
            {
                if (set == null) continue;
                foreach (var sp in set) DestroySafe(sp);
            }
        }

        private void BuildSequence()
        {
            _builtClip = clip;
            if (_frameSprites == null) { _seq = Array.Empty<int>(); return; }
            int n = _frameSprites.Length, from = 0, to = n - 1;
            string dir = "forward";
            _repeat = 0;
            if (!string.IsNullOrEmpty(clip))
            {
                bool found = false;
                foreach (var c in _clips)
                {
                    if (c.name != clip) continue;
                    from = Mathf.Clamp(Mathf.Min(c.from, c.to), 0, n - 1);
                    to = Mathf.Clamp(Mathf.Max(c.from, c.to), 0, n - 1);
                    dir = string.IsNullOrEmpty(c.direction) ? "forward" : c.direction;
                    _repeat = c.repeat;
                    found = true;
                    break;
                }
                if (!found) Debug.LogWarning($"SpriteStack: unknown clip '{clip}'.", this);
            }
            var seq = new System.Collections.Generic.List<int>();
            for (int i = from; i <= to; i++) seq.Add(i);
            if (dir == "reverse") seq.Reverse();
            else if ((dir == "pingpong" || dir == "pingpong_reverse") && seq.Count > 1)
            {
                if (dir == "pingpong_reverse") seq.Reverse();
                for (int i = seq.Count - 2; i >= 1; i--) seq.Add(seq[i]);
            }
            // Finite ping-pong clips come to rest on their first frame, like createFlipbook.
            _restFirst = dir == "pingpong" || dir == "pingpong_reverse";
            _seq = seq.ToArray();
            _seqPos = 0;
            _loops = 0;
            _frameAcc = 0f;
            ShowFrame(_seq[0]);
        }

        private void ShowFrame(int f)
        {
            if (_frameSprites == null || f == _shownFrame || _sliceRenderers == null) return;
            var set = _frameSprites[f];
            for (int z = 0; z < _sliceRenderers.Length && z < set.Length; z++)
            {
                _sliceRenderers[z].sprite = set[z];
                if (_shadowRenderers != null && _shadowRenderers[z] != null) _shadowRenderers[z].sprite = set[z];
            }
            _shownFrame = f;
        }

        private void AdvanceFrames(float dtMs)
        {
            if (_seq.Length == 0 || !playFrames) return;
            _frameAcc += dtMs;
            for (int guard = 0; guard < 1000; guard++)
            {
                int f = _seq[_seqPos];
                float dur = frameDurations != null && f < frameDurations.Length && frameDurations[f] > 0f ? frameDurations[f] : 100f;
                if (_frameAcc < dur) break;
                _frameAcc -= dur;
                if (_seqPos + 1 < _seq.Length) _seqPos++;
                else
                {
                    _loops++;
                    if (_repeat > 0 && _loops >= _repeat) { playFrames = false; _frameAcc = 0f; if (_restFirst) _seqPos = 0; break; }
                    _seqPos = 0;
                }
            }
            ShowFrame(_seq[_seqPos]);
        }

        private Transform CreateLayer(string pivotName, string layerName, Sprite sprite, out Transform layer, out SpriteRenderer sr)
        {
            // Rotate child first, then squash Y on parent so turning preserves orthographic shape.
            var pivotGo = new GameObject(pivotName) { hideFlags = HideFlags.DontSave };
            pivotGo.transform.SetParent(transform, false);

            var go = new GameObject(layerName) { hideFlags = HideFlags.DontSave };
            go.transform.SetParent(pivotGo.transform, false);

            sr = go.AddComponent<SpriteRenderer>();
            sr.sprite = sprite;
            layer = go.transform;
            return pivotGo.transform;
        }

        private void ClearLayers()
        {
            if (_spawnedRoots != null)
            {
                for (int i = 0; i < _spawnedRoots.Length; i++) DestroySafe(_spawnedRoots[i]);
                _spawnedRoots = null;
            }

            // Sweep DontSave pivots left behind across an edit-mode domain reload without touching user children.
            for (int i = transform.childCount - 1; i >= 0; i--)
            {
                var child = transform.GetChild(i).gameObject;
                if (child.hideFlags == HideFlags.DontSave &&
                    (child.name.StartsWith(SlicePivotPrefix, StringComparison.Ordinal) ||
                     child.name.StartsWith(ShadowPivotPrefix, StringComparison.Ordinal)))
                {
                    var orphanSr = child.GetComponentInChildren<SpriteRenderer>();
                    if (orphanSr != null && orphanSr.sprite != null && orphanSr.sprite.hideFlags == HideFlags.DontSave)
                    {
                        DestroySafe(orphanSr.sprite);
                    }
                    DestroySafe(child);
                }
            }

            if (_createdSprites != null)
            {
                for (int i = 0; i < _createdSprites.Length; i++) DestroySafe(_createdSprites[i]);
                _createdSprites = null;
            }
            DestroyFrameSprites(_frameSprites);
            _frameSprites = null;
            _seq = Array.Empty<int>();
            _shownFrame = -1;

            _slicePivots = null;
            _sliceLayers = null;
            _sliceRenderers = null;
            _shadowPivots = null;
            _shadowLayers = null;
            _shadowRenderers = null;
            _builtTex = null;
            _builtCount = 0;
        }

        private static void DestroySafe(UnityEngine.Object obj)
        {
            if (obj == null) return;
            if (Application.isPlaying) Destroy(obj);
            else DestroyImmediate(obj);
        }

        private void LateUpdate()
        {
            if (_dirty)
            {
                _dirty = false;
                RebuildIfNeeded();
            }

            if (Application.isPlaying)
            {
                if (_builtClip != clip) BuildSequence(); // clip changed in the inspector or from code
                AdvanceFrames(Mathf.Min(Time.deltaTime, 1f) * 1000f);
            }

            float dt = Mathf.Clamp(Time.deltaTime, 0f, 0.05f);
            if (Application.isPlaying && Mathf.Abs(autoSpinDegrees) > 1e-4f)
            {
                yawDegrees = Mathf.Repeat(yawDegrees + autoSpinDegrees * dt, 360f);
            }

            if (Mathf.Abs(_spreadOffset) > 1e-3f || Mathf.Abs(_spreadVel) > 1e-3f)
            {
                float accel = -SpringOmega * SpringOmega * _spreadOffset - 2f * SpringZeta * SpringOmega * _spreadVel;
                _spreadVel += accel * dt;
                _spreadOffset += _spreadVel * dt;
                if (_spreadOffset < 0f)
                {
                    _spreadOffset = 0f;
                    _spreadVel = Mathf.Abs(_spreadVel) * 0.2f;
                }
            }
            else
            {
                _spreadOffset = 0f;
                _spreadVel = 0f;
            }

            ApplyTransform();
        }

        private void ApplyTransform()
        {
            if (_sliceLayers == null || _slicePivots == null) return;
            int count = _sliceLayers.Length;
            float totalSpread = Mathf.Max(0.1f, spread + _spreadOffset);
            float liftUnit = (spacing * totalSpread) / Mathf.Max(1f, pixelsPerUnit);
            var rot = Quaternion.Euler(0f, 0f, yawDegrees);
            var scale = new Vector3(1f, squash, 1f);
            int sliceOrderBase = _shadowRenderers != null ? baseSortingOrder + count : baseSortingOrder;
            float denom = Mathf.Max(1, count - 1);

            for (int z = 0; z < count; z++)
            {
                float lift = z * liftUnit;
                if (_shadowPivots != null && _shadowPivots[z] != null)
                {
                    _shadowPivots[z].localPosition = new Vector3(lift * shadowOffset.x, -lift * shadowOffset.y * squash, 0f);
                    _shadowPivots[z].localScale = scale;
                    _shadowLayers[z].localRotation = rot;
                    var sSr = _shadowRenderers[z];
                    sSr.color = shadowColor;
                    sSr.sortingLayerName = sortingLayerName;
                    sSr.sortingOrder = baseSortingOrder + z;
                }

                var pivot = _slicePivots[z];
                var layer = _sliceLayers[z];
                if (pivot == null || layer == null) continue;
                pivot.localPosition = new Vector3(0f, lift, 0f);
                pivot.localScale = scale;
                layer.localRotation = rot;

                var sr = _sliceRenderers[z];
                float shade = 1f - heightShade * (1f - z / denom);
                sr.color = new Color(shade, shade, shade, 1f);
                sr.sortingLayerName = sortingLayerName;
                sr.sortingOrder = sliceOrderBase + z;
            }
        }
    }
}
