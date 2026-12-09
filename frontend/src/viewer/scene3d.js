// The 3D view: a ray-cast volume and any number of surface meshes together,
// in patient space (millimetres).
//
// Drawing order, only when something changed:
//   1. depth of the opaque meshes, off screen
//   2. the opaque meshes on screen
//   3. the volume, stopping at the mesh depth
//   4. see-through meshes and markers
//   5. meshes that show through the scan (teeth found inside it)
import * as THREE from 'three';
import { TrackballControls } from 'three/examples/jsm/controls/TrackballControls.js';
import { smoothNormals } from '../core/mesh';
import { PART } from '../core/jaws';
import { dragBy, pinchOf, wheelFactor, zoomAbout } from '../core/navigate';
import { fragmentShader, vertexShader } from './volumeShader';
import { buildTextures, shrinkFactor, voxelBudget } from './volumeTexture';

THREE.ColorManagement.enabled = false;

const BACKGROUND = new THREE.Color('#05080f');

const VIEWS = {
  front: { from: [0, -1, 0], up: [0, 0, 1] },
  back: { from: [0, 1, 0], up: [0, 0, 1] },
  left: { from: [1, 0, 0], up: [0, 0, 1] },
  right: { from: [-1, 0, 0], up: [0, 0, 1] },
  top: { from: [0, 0, 1], up: [0, -1, 0] },
  bottom: { from: [0, 0, -1], up: [0, -1, 0] },
};
// A lone surface scan has its own axes: z up, y away from the front.
const MESH_VIEWS = { ...VIEWS, top: { from: [0, 0, 1], up: [0, 1, 0] }, bottom: { from: [0, 0, -1], up: [0, -1, 0] } };

const OPAQUE = 1;
const CLEAR = 2;
const ON_TOP = 3;
// A surface drawn on the edge of the scan it came from wins over the scan's own surface
// within this many millimetres (the teeth found in a CT lie on its edges to about this).
export const MESH_BIAS = 0.4;

export function createScene(container, { touch = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, touch ? 1.5 : 2));
  renderer.setClearColor(BACKGROUND);
  renderer.autoClear = false;
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.style.display = 'block';
  container.appendChild(renderer.domElement);

  const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 10000);
  camera.layers.enableAll();
  const scene = new THREE.Scene();
  const volumeScene = new THREE.Scene();

  const lights = new THREE.Group();
  const ambient = new THREE.AmbientLight(0xffffff, 1.1);
  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.position.set(-0.4, 0.5, 1);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.7);
  fill.position.set(0.7, -0.3, 0.4);
  for (const light of [ambient, key, fill]) light.layers.enableAll();
  lights.add(key, key.target, fill, fill.target);
  camera.add(lights);
  scene.add(camera, ambient);

  const controls = new TrackballControls(camera, renderer.domElement);
  controls.rotateSpeed = 3;
  controls.staticMoving = true;
  controls.keys = ['', '', '']; // the viewer has its own shortcuts
  // These controls only turn the view. Their pan and zoom scale with the size of the
  // scene and of the window and were far too slow; `navigation` below does both.
  controls.noPan = true;
  controls.noZoom = true;

  const meshes = new Map(); // path -> { object, positions }
  const markers = new THREE.Group();
  scene.add(markers);

  let volumeView = null; // { mesh, material, textures, source, low, high, volume }
  let depthTarget = null;
  let dirty = true;
  let interacting = false;
  let frame = 0;
  let disposed = false;
  let radius = 100;
  const center = new THREE.Vector3();
  let width = 1;
  let height = 1;
  let hasFramed = false;
  let framedVolume = false;

  const invalidate = () => {
    dirty = true;
  };

  controls.addEventListener('change', invalidate);
  controls.addEventListener('start', () => {
    interacting = true;
    invalidate();
  });
  controls.addEventListener('end', () => {
    interacting = false;
    invalidate();
  });

  function applyFrustum() {
    const aspect = width / height;
    const half = radius * 1.08;
    camera.left = -half * Math.max(1, aspect);
    camera.right = half * Math.max(1, aspect);
    camera.top = half * Math.max(1, 1 / aspect);
    camera.bottom = -half * Math.max(1, 1 / aspect);
    camera.updateProjectionMatrix();
    invalidate();
  }

  function resize() {
    const rect = container.getBoundingClientRect();
    width = Math.max(1, Math.round(rect.width));
    height = Math.max(1, Math.round(rect.height));
    renderer.setSize(width, height);
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    depthTarget?.dispose();
    depthTarget = new THREE.WebGLRenderTarget(size.x, size.y, { depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType) });
    controls.handleResize();
    applyFrustum();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();

  // ---- moving about: pan and zoom ---------------------------------------------------
  // Right or middle button, or Shift with the left, drags the picture exactly as far as
  // the pointer goes. The wheel zooms about the pointer, two fingers do both. Turning is
  // left to `controls`, which never sees these gestures.

  const el = renderer.domElement;
  const viewSize = () => [camera.right - camera.left, camera.top - camera.bottom];
  let drag = null; // { id, x, y }: a mouse button panning
  const fingers = new Map(); // pointer id -> [x, y] on the page
  let wheelTimer = 0;

  /** Moves the camera and the point it turns about together, along the screen's axes. */
  function shift(right, up) {
    camera.updateMatrixWorld();
    const move = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar(right);
    move.addScaledVector(new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1), up);
    camera.position.add(move);
    controls.target.add(move);
    invalidate();
  }

  /** Zooms by a factor about a point of the page (the middle of the view without one). */
  function zoomBy(factor, clientX, clientY) {
    const rect = el.getBoundingClientRect();
    const at = clientX === undefined ? [0, 0] : [((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2];
    const next = zoomAbout({ zoom: camera.zoom, factor, view: viewSize(), at });
    camera.zoom = next.zoom;
    camera.updateProjectionMatrix();
    shift(next.right, next.up);
  }

  const dragged = (dx, dy) => {
    const rect = el.getBoundingClientRect();
    const { right, up } = dragBy({ dx, dy, zoom: camera.zoom, view: viewSize(), size: [rect.width, rect.height] });
    shift(right, up);
  };

  const navigation = {
    down(e) {
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        return;
      }
      if (!(e.button === 1 || e.button === 2 || (e.button === 0 && e.shiftKey))) return;
      e.stopImmediatePropagation(); // not a tap to pick a point, and not a turn
      e.preventDefault();
      el.setPointerCapture?.(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      el.style.cursor = 'grabbing';
      interacting = true;
      invalidate();
    },
    move(e) {
      if (e.pointerType === 'touch') {
        const before = fingers.get(e.pointerId);
        if (!before) return;
        const was = [...fingers.values()];
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        if (fingers.size !== 2) return;
        const { factor, dx, dy, middle } = pinchOf(was, [...fingers.values()]);
        dragged(dx, dy);
        zoomBy(factor, ...middle);
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      dragged(e.clientX - drag.x, e.clientY - drag.y);
      drag.x = e.clientX;
      drag.y = e.clientY;
    },
    up(e) {
      fingers.delete(e.pointerId);
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      el.style.cursor = '';
      interacting = false;
      invalidate();
    },
    wheel(e) {
      e.preventDefault();
      zoomBy(wheelFactor(e), e.clientX, e.clientY);
      // Drawn coarser while it goes on, as for turning.
      interacting = true;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        interacting = false;
        invalidate();
      }, 150);
    },
  };
  // Before `controls` (which listens later, in the bubbling phase of the same element).
  el.addEventListener('pointerdown', navigation.down, true);
  el.addEventListener('pointermove', navigation.move);
  el.addEventListener('pointerup', navigation.up);
  el.addEventListener('pointercancel', navigation.up);
  el.addEventListener('wheel', navigation.wheel, { passive: false });

  // ---- what to show ---------------------------------------------------------------

  function bounds() {
    const box = new THREE.Box3();
    if (volumeView && volumeView.mesh.visible) {
      volumeView.mesh.updateMatrixWorld(true);
      box.union(volumeView.box.clone().applyMatrix4(volumeView.mesh.matrixWorld));
    }
    for (const { object } of meshes.values()) {
      if (!object.visible) continue;
      object.updateMatrixWorld(true);
      object.geometry.computeBoundingBox();
      box.union(object.geometry.boundingBox.clone().applyMatrix4(object.matrixWorld));
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50));
    return box;
  }

  function setView(name) {
    const table = volumeView ? VIEWS : MESH_VIEWS;
    const view = table[name] || table.front;
    lookFrom(view.from, view.up);
  }

  /**
   * Frames everything as seen from a direction, with `up` towards the top of the screen.
   * With `focus`, closes in on a point: `half` mm from it to the nearer edge.
   */
  function lookFrom(from, up, focus) {
    const box = bounds();
    box.getCenter(center);
    radius = Math.max(1, box.getSize(new THREE.Vector3()).length() / 2) * 0.85;
    if (focus) center.set(...focus.point);
    camera.up.set(...up);
    camera.position.set(...from).multiplyScalar(radius * 4).add(center);
    camera.near = 0.1;
    camera.far = radius * 12;
    camera.zoom = focus ? Math.max(1, (radius * 1.08) / focus.half) : 1;
    camera.lookAt(center);
    controls.target.copy(center);
    applyFrustum();
    controls.update();
    hasFramed = true;
  }

  /** Back to how the view first appeared: direction, zoom and position. */
  const reset = () => setView(volumeView ? 'front' : 'top');

  /** Frames everything again without changing the direction of view. */
  function refit() {
    const direction = camera.position.clone().sub(controls.target).normalize();
    const box = bounds();
    box.getCenter(center);
    radius = Math.max(1, box.getSize(new THREE.Vector3()).length() / 2) * 0.85;
    camera.position.copy(direction).multiplyScalar(radius * 4).add(center);
    camera.far = radius * 12;
    camera.zoom = 1;
    controls.target.copy(center);
    camera.lookAt(center);
    applyFrustum();
  }

  function setVolume(volume, { low, high, quality }) {
    if (volumeView?.source === volume && volumeView.quality === quality) return volumeView.factor;
    clearVolume();
    const maxSize = renderer.getContext().getParameter(renderer.getContext().MAX_3D_TEXTURE_SIZE);
    const factor = shrinkFactor(volume.dims, { budget: voxelBudget(quality, touch), maxSize });
    const small = volume.downsample(factor);
    const textures = buildTextures(small, low, high);

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    geometry.translate(0.5, 0.5, 0.5);
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader,
      fragmentShader,
      side: THREE.BackSide,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        voxels: { value: textures.voxels },
        occupancy: { value: textures.occupancy },
        meshDepth: { value: null },
        useMeshDepth: { value: false },
        resolution: { value: new THREE.Vector2() },
        rayDirection: { value: new THREE.Vector3() },
        textureToClip: { value: new THREE.Matrix4() },
        clipToTexture: { value: new THREE.Matrix4() },
        gradientToWorld: { value: new THREE.Matrix3() },
        viewDirection: { value: new THREE.Vector3() },
        voxelSize: { value: new THREE.Vector3(...small.dims.map((n) => 1 / n)) },
        blockSize: { value: new THREE.Vector3(...textures.block) },
        gridSize: { value: new THREE.Vector3(...textures.grid) },
        clipMin: { value: new THREE.Vector3(0, 0, 0) },
        clipMax: { value: new THREE.Vector3(1, 1, 1) },
        stepLength: { value: 1 },
        meshBias: { value: MESH_BIAS },
        referenceStep: { value: Math.min(...small.spacing) },
        mode: { value: 0 },
        threshold: { value: 0.3 },
        rampLow: { value: 0.2 },
        rampHigh: { value: 0.8 },
        density: { value: 0.5 },
        lowColor: { value: new THREE.Color() },
        highColor: { value: new THREE.Color('#e8dcc0') },
        partMap: { value: null },
        useParts: { value: false },
        tint: { value: false },
        partScale: { value: new THREE.Vector3(1, 1, 1) },
        partShown: { value: [1, 1, 1, 1, 1] },
        partColor: { value: Array.from({ length: 5 }, () => new THREE.Color()) },
      },
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.layers.set(0);
    mesh.frustumCulled = false;
    // texture coordinate (0..1) -> millimetres
    const columns = small.axes.map((axis, n) => axis.map((c) => c * small.spacing[n] * small.dims[n]));
    const corner = small.voxelToWorld([-0.5, -0.5, -0.5]);
    mesh.matrix.set(columns[0][0], columns[1][0], columns[2][0], corner[0], columns[0][1], columns[1][1], columns[2][1], corner[1], columns[0][2], columns[1][2], columns[2][2], corner[2], 0, 0, 0, 1);
    mesh.matrixAutoUpdate = false;
    volumeScene.add(mesh);
    mesh.updateMatrixWorld(true);

    volumeView = { mesh, material, textures, source: volume, quality, factor, small, low, high, box: new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)), settings: null };
    if (!framedVolume) setView('front');
    framedVolume = true;
    invalidate();
    return factor;
  }

  function clearVolume() {
    if (!volumeView) return;
    volumeScene.remove(volumeView.mesh);
    volumeView.mesh.geometry.dispose();
    volumeView.material.dispose();
    volumeView.textures.voxels.dispose();
    volumeView.textures.occupancy.dispose();
    volumeView.parts?.texture.dispose();
    volumeView = null;
    invalidate();
  }

  /**
   * settings: { mode: 'surface'|'volume'|'mip', iso, low, high, density, color, lowColor, clip, visible }
   * Values are in the volume's own units.
   */
  function setRendering(settings) {
    if (!volumeView) return;
    volumeView.settings = settings;
    const u = volumeView.material.uniforms;
    const scale = (value) => (value - volumeView.low) / (volumeView.high - volumeView.low);
    u.mode.value = settings.mode === 'volume' ? 1 : settings.mode === 'mip' ? 2 : 0;
    u.threshold.value = Math.min(0.999, Math.max(0.002, scale(settings.iso ?? 0)));
    u.rampLow.value = scale(settings.low ?? 0);
    u.rampHigh.value = scale(settings.high ?? 1);
    u.density.value = settings.density ?? 0.35;
    u.highColor.value.set(settings.color || '#e8dcc0');
    u.lowColor.value.set(settings.lowColor || '#a4574a');
    const clip = settings.clip || [[0, 1], [0, 1], [0, 1]];
    u.clipMin.value.set(clip[0][0], clip[1][0], clip[2][0]);
    u.clipMax.value.set(clip[0][1], clip[1][1], clip[2][1]);
    volumeView.mesh.visible = settings.visible !== false;
    invalidate();
  }

  /**
   * A separated scan. separation: { labels, dims, spacing } or null;
   * shown: one boolean per label; colors: one colour per label, or null for none.
   */
  function setParts(separation, { shown, colors } = {}) {
    if (!volumeView) return;
    const u = volumeView.material.uniforms;
    if (volumeView.parts && volumeView.parts.separation !== separation) {
      volumeView.parts.texture.dispose();
      volumeView.parts = null;
      u.partMap.value = null;
    }
    u.useParts.value = !!separation;
    invalidate();
    if (!separation) return;
    if (!volumeView.parts) {
      const texture = new THREE.Data3DTexture(separation.labels, ...separation.dims);
      texture.format = THREE.RedFormat;
      texture.type = THREE.UnsignedByteType;
      texture.minFilter = texture.magFilter = THREE.NearestFilter;
      texture.unpackAlignment = 1;
      texture.needsUpdate = true;
      volumeView.parts = { separation, texture };
      u.partMap.value = texture;
    }
    volumeView.parts.shown = shown;
    const { small } = volumeView;
    // Both grids start at the same corner of the scan; they may differ in length by a voxel.
    u.partScale.value.set(...[0, 1, 2].map((a) => (small.dims[a] * small.spacing[a]) / (separation.dims[a] * separation.spacing[a])));
    u.partShown.value = shown.map(Number);
    u.tint.value = !!colors;
    colors?.forEach((color, i) => color && u.partColor.value[i].set(color));
  }

  /** Whether a position (voxel of the drawn scan) belongs to a part that is hidden. */
  function hidden(voxel) {
    const parts = volumeView.parts;
    if (!parts || !volumeView.material.uniforms.useParts.value) return false;
    const { dims, spacing, labels } = parts.separation;
    const [i, j, k] = voxel.map((c, a) => Math.min(dims[a] - 1, Math.max(0, Math.floor(((c + 0.5) * volumeView.small.spacing[a]) / spacing[a]))));
    return !parts.shown[labels[i + dims[0] * (j + dims[1] * k)] & PART];
  }

  /** list: [{ path, positions, color, colors?, opacity, visible, matrix?, onTop? }]; colors = RGB bytes per corner */
  function setMeshes(list) {
    const wanted = new Set(list.map((m) => m.path));
    const before = new Set(meshes.keys()); // a new shape for one of these keeps the view as it is
    for (const [path, entry] of meshes) {
      if (!wanted.has(path) || list.find((m) => m.path === path).positions !== entry.positions) {
        scene.remove(entry.object);
        entry.object.geometry.dispose();
        entry.object.material.dispose();
        meshes.delete(path);
      }
    }
    let added = false;
    for (const item of list) {
      if (!item.positions) continue;
      let entry = meshes.get(item.path);
      if (!entry) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(item.positions, 3));
        geometry.setAttribute('normal', new THREE.BufferAttribute(smoothNormals(item.positions), 3));
        const material = new THREE.MeshPhongMaterial({ side: THREE.DoubleSide, shininess: 28, specular: 0x333333 });
        const object = new THREE.Mesh(geometry, material);
        object.matrixAutoUpdate = false;
        scene.add(object);
        entry = { object, positions: item.positions };
        meshes.set(item.path, entry);
        added ||= !before.has(item.path);
      }
      const { object } = entry;
      const clear = (item.opacity ?? 1) < 0.999;
      // Colours of its own (one per tooth) replace the single colour.
      const colors = item.colors || null;
      if (entry.colors !== colors) {
        if (colors) object.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
        else object.geometry.deleteAttribute('color');
        entry.colors = colors;
      }
      object.material.vertexColors = !!colors;
      object.material.color.set(colors ? '#ffffff' : item.color);
      object.material.opacity = item.opacity ?? 1;
      object.material.transparent = clear;
      object.material.depthWrite = !clear;
      object.material.needsUpdate = true;
      object.layers.set(item.onTop ? ON_TOP : clear ? CLEAR : OPAQUE);
      object.visible = item.visible !== false;
      if (item.matrix) object.matrix.fromArray(item.matrix);
      else object.matrix.identity();
      object.matrixWorldNeedsUpdate = true;
    }
    if (added && !volumeView) {
      if (hasFramed) refit();
      else setView('top');
    }
    invalidate();
  }

  /** list: [{ point: [x,y,z], color, label }] drawn on top of everything. */
  function setMarkers(list) {
    for (const child of [...markers.children]) {
      markers.remove(child);
      child.material.map?.dispose();
      child.material.dispose();
    }
    for (const item of list) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.beginPath();
      ctx.arc(32, 32, 24, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.fillStyle = '#000';
      ctx.font = 'bold 30px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.label ?? '', 32, 34);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, depthWrite: false, sizeAttenuation: false, transparent: true }));
      sprite.position.set(...item.point);
      sprite.renderOrder = 10;
      sprite.layers.set(CLEAR);
      markers.add(sprite);
    }
    invalidate();
  }

  // ---- drawing ---------------------------------------------------------------------

  function render() {
    camera.updateMatrixWorld();
    // Markers keep the same size on screen at any zoom.
    for (const sprite of markers.children) sprite.scale.setScalar(((camera.top - camera.bottom) / camera.zoom) * (22 / height));

    const opaque = [...meshes.values()].some((m) => m.object.visible && m.object.layers.isEnabled(OPAQUE));
    const showVolume = !!volumeView && volumeView.mesh.visible;

    if (showVolume && opaque) {
      camera.layers.set(OPAQUE);
      renderer.setRenderTarget(depthTarget);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
    }

    renderer.clear();
    camera.layers.set(OPAQUE);
    renderer.render(scene, camera);

    if (showVolume) {
      const u = volumeView.material.uniforms;
      const model = volumeView.mesh.matrixWorld;
      const inverseModel = model.clone().invert();
      const forward = camera.getWorldDirection(new THREE.Vector3());
      u.viewDirection.value.copy(forward);
      // The direction of one millimetre of travel, in texture units.
      u.rayDirection.value.copy(forward).applyMatrix3(new THREE.Matrix3().setFromMatrix4(inverseModel));
      u.gradientToWorld.value.setFromMatrix4(inverseModel).transpose();
      u.textureToClip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(model);
      u.clipToTexture.value.copy(u.textureToClip.value).invert();
      u.useMeshDepth.value = opaque;
      u.meshDepth.value = opaque ? depthTarget.depthTexture : null;
      renderer.getDrawingBufferSize(u.resolution.value);
      const fine = Math.min(...volumeView.small.spacing);
      u.stepLength.value = fine * (interacting ? 2 : 0.7);

      camera.layers.set(0);
      renderer.render(volumeScene, camera);
    }

    camera.layers.set(CLEAR);
    renderer.render(scene, camera);
    // Over the scan, but still hiding each other properly.
    if ([...meshes.values()].some((m) => m.object.visible && m.object.layers.isEnabled(ON_TOP))) {
      renderer.clearDepth();
      camera.layers.set(ON_TOP);
      renderer.render(scene, camera);
    }
    camera.layers.enableAll();
  }

  function loop() {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    controls.update();
    if (dirty) {
      dirty = false;
      render();
      api.onRender?.();
    }
  }

  // ---- reading back ----------------------------------------------------------------

  /** The line of sight through a screen position. */
  function rayAt(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    raycaster.layers.enableAll();
    return raycaster;
  }

  /**
   * For dragging a point over one mesh. Only the triangles within `reach` mm of where it
   * starts are tried: all of them, on every movement of a finger, would be too slow.
   * Returns (clientX, clientY) => the point on the surface there, or null.
   */
  function pickerNear(path, start, reach) {
    const entry = meshes.get(path);
    if (!entry) return () => null;
    const { object, positions } = entry;
    object.updateMatrixWorld(true);
    const [x, y, z] = new THREE.Vector3(...start).applyMatrix4(object.matrixWorld.clone().invert()).toArray();
    const near = [];
    for (let t = 0; t < positions.length; t += 9) {
      if (Math.hypot(positions[t] - x, positions[t + 1] - y, positions[t + 2] - z) < reach) {
        for (let n = 0; n < 9; n++) near.push(positions[t + n]);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(near), 3));
    const part = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    part.matrixWorld.copy(object.matrixWorld);
    return (clientX, clientY) => rayAt(clientX, clientY).intersectObject(part, false)[0]?.point.toArray() || null;
  }

  /** The scan's value at a world point, or null where it is cut away or hidden. */
  function scanValue(world, clip) {
    const volume = volumeView.small;
    const [i, j, k] = volume.worldToVoxel(world);
    const inClip = [i, j, k].every((c, a) => (c + 0.5) / volume.dims[a] >= clip[a][0] && (c + 0.5) / volume.dims[a] <= clip[a][1]);
    return inClip && !hidden([i, j, k]) ? volume.sample(i, j, k) : null;
  }

  /**
   * Which of these surfaces are out of sight because the scan's own surface is in front of
   * them, as the picture draws it. `items`: [{ key, path, point }], `point` anywhere inside
   * the surface (a tooth's number is written inside its crown). Only when the scan is drawn
   * as a surface: a see-through scan hides nothing.
   */
  function hiddenBehindScan(items) {
    const out = new Set();
    const settings = volumeView?.settings;
    if (!volumeView || !volumeView.mesh.visible || !settings || settings.mode !== 'surface') return out;
    const clip = settings.clip || [[0, 1], [0, 1], [0, 1]];
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const step = Math.max(0.5, Math.min(...volumeView.small.spacing));
    for (const { key, path, point } of items) {
      const entry = meshes.get(path);
      if (!entry?.object.visible) continue;
      entry.object.updateMatrixWorld(true);
      // Where the surface first shows along the line of sight through that point.
      const behind = new THREE.Vector3(...point);
      const ray = new THREE.Raycaster(behind.clone().addScaledVector(direction, -radius * 4), direction);
      ray.layers.enableAll();
      const hit = ray.intersectObject(entry.object, false)[0];
      if (!hit) continue;
      const end = hit.distance - MESH_BIAS - 0.1;
      const origin = ray.ray.origin;
      for (let t = Math.max(0, hit.distance - radius * 2.6); t < end; t += step) {
        const v = scanValue([origin.x + direction.x * t, origin.y + direction.y * t, origin.z + direction.z * t], clip);
        if (v !== null && v >= settings.iso) {
          out.add(key);
          break;
        }
      }
    }
    return out;
  }

  /** The first surface under a screen position, as a world point, or null. */
  function pick(clientX, clientY, { only } = {}) {
    const raycaster = rayAt(clientX, clientY);

    let best = null;
    if (only !== 'volume') {
      const targets = [...meshes.entries()].filter(([, m]) => m.object.visible);
      const hit = raycaster.intersectObjects(targets.map(([, m]) => m.object), false)[0];
      if (hit) best = { point: hit.point.toArray(), distance: hit.distance, path: targets.find(([, m]) => m.object === hit.object)?.[0] };
    }

    const settings = volumeView?.settings;
    if (only !== 'mesh' && volumeView && volumeView.mesh.visible && settings) {
      const volume = volumeView.small;
      const iso = settings.mode === 'surface' ? settings.iso : settings.mode === 'volume' ? (settings.low + settings.high) / 2 : null;
      const origin = raycaster.ray.origin.toArray();
      const direction = raycaster.ray.direction.toArray();
      const step = Math.min(...volume.spacing) * 0.5;
      const reach = radius * 12;
      const clip = settings.clip || [[0, 1], [0, 1], [0, 1]];
      let strongest = -Infinity;
      let strongestAt = null;
      let previous = 0;
      for (let t = 0; t < reach; t += step) {
        const world = [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t];
        const v = scanValue(world, clip);
        if (v === null) {
          previous = t;
          continue;
        }
        if (iso === null) {
          if (v > strongest) {
            strongest = v;
            strongestAt = { point: world, distance: t };
          }
        } else if (v >= iso) {
          let low = previous;
          let high = t;
          for (let n = 0; n < 8; n++) {
            const mid = (low + high) / 2;
            const p = volume.worldToVoxel([origin[0] + direction[0] * mid, origin[1] + direction[1] * mid, origin[2] + direction[2] * mid]);
            if ((volume.sample(...p) ?? -Infinity) >= iso) high = mid;
            else low = mid;
          }
          if (!best || high < best.distance) best = { point: [origin[0] + direction[0] * high, origin[1] + direction[1] * high, origin[2] + direction[2] * high], distance: high };
          break;
        }
        previous = t;
      }
      if (iso === null && strongestAt && (!best || strongestAt.distance < best.distance)) best = strongestAt;
    }
    return best;
  }

  /** Where a world point appears, in pixels relative to the canvas. */
  function project(point) {
    const v = new THREE.Vector3(...point).project(camera);
    return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
  }

  /** How much a direction points at the viewer: 1 straight at, -1 straight away. */
  function facing(direction) {
    return camera.position.clone().sub(controls.target).normalize().dot(new THREE.Vector3(...direction));
  }

  /** Screen directions of the world axes, for the orientation marker. */
  function axesOnScreen() {
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const back = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2);
    return [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)].map((axis) => [axis.dot(right), -axis.dot(up), axis.dot(back)]);
  }

  function snapshot() {
    render();
    return new Promise((resolve) => renderer.domElement.toBlob(resolve, 'image/png'));
  }

  function dispose() {
    disposed = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    clearTimeout(wheelTimer);
    el.removeEventListener('pointerdown', navigation.down, true);
    el.removeEventListener('pointermove', navigation.move);
    el.removeEventListener('pointerup', navigation.up);
    el.removeEventListener('pointercancel', navigation.up);
    el.removeEventListener('wheel', navigation.wheel);
    controls.dispose();
    clearVolume();
    setMeshes([]);
    setMarkers([]);
    depthTarget?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }

  const api = {
    element: renderer.domElement,
    setVolume,
    clearVolume,
    setRendering,
    setParts,
    setMeshes,
    /** How many triangles of surfaces are drawn (the end-to-end test asks). */
    triangles: () => [...meshes.values()].reduce((n, { object }) => n + (object.visible ? object.geometry.attributes.position.count / 3 : 0), 0),
    setMarkers,
    setView,
    lookFrom,
    reset,
    refit,
    zoomBy,
    /** Whether the view is being turned, moved or zoomed right now. */
    isMoving: () => interacting,
    pick,
    hiddenBehindScan,
    pickerNear,
    project,
    facing,
    axesOnScreen,
    snapshot,
    invalidate,
    dispose,
    onRender: null,
  };
  loop();
  return api;
}
