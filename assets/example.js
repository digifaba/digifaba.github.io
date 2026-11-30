// Example analysis: pick a plant, compare its first, selected and last 3D reconstructions.
// Plants are listed in assets/plants/plants.json (written by tools/prepare_plant.py).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const viewerEl = document.getElementById('viewer');
const listEl = document.getElementById('plant-list');
const capEl = document.getElementById('viewer-cap');
const base = viewerEl.dataset.base;
const CAMS = ['Low', 'Medium', 'High'];
const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dayNo = (d, d0) => Math.round((new Date(d) - new Date(d0)) / 864e5);

// ---------------------------------------------------------------- meshes
const loader = new GLTFLoader();
const geoms = new Map();
const material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1, metalness: 0 });

function loadGeometry(url) {
  if (!geoms.has(url)) {
    geoms.set(url, loader.loadAsync(base + url).then((gltf) => {
      let g;
      gltf.scene.traverse((o) => { if (o.isMesh && !g) g = o.geometry; });
      // vertex colours are stored as sRGB bytes; three.js expects linear values
      const c = g.getAttribute('color');
      const lin = new Float32Array(c.count * 3);
      for (let i = 0; i < c.count; i++) {
        for (let k = 0; k < 3; k++) {
          const v = c.getComponent(i, k);
          lin[i * 3 + k] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        }
      }
      g.setAttribute('color', new THREE.BufferAttribute(lin, 3));
      g.computeVertexNormals();
      g.computeBoundingBox();
      return g;
    }));
  }
  return geoms.get(url);
}

// ---------------------------------------------------------------- 3D views
const views = [];
let syncing = false;

class View {
  constructor(panel) {
    this.panel = panel;
    this.stage = panel.querySelector('.stage');
    this.msg = panel.querySelector('.msg');
    const canvas = panel.querySelector('canvas');
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x0f1f15);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x5a6a5a, 3.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 3);
    this.camera.add(sun);
    this.scene.add(this.camera);
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.scene.add(this.mesh);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener('change', () => this.onChange());
    canvas.style.touchAction = 'pan-y'; // vertical swipes scroll the page, horizontal ones turn the plant
    new ResizeObserver(() => this.resize()).observe(this.stage);
  }
  resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }
  onChange() {
    this.render();
    if (syncing) return;
    syncing = true;
    for (const v of views) {
      if (v === this) continue;
      v.camera.position.copy(this.camera.position);
      v.controls.target.copy(this.controls.target);
      v.controls.update();
    }
    syncing = false;
  }
  render() { this.renderer.render(this.scene, this.camera); }
  async show(url) {
    this.url = url;
    this.msg.hidden = geoms.has(url);
    this.msg.textContent = 'Loading…';
    try {
      const g = await loadGeometry(url);
      if (this.url !== url) return;
      this.mesh.geometry = g;
      this.msg.hidden = true;
      this.render();
    } catch (e) {
      this.msg.hidden = false;
      this.msg.textContent = 'Could not load this model.';
    }
  }
}

function frame(box) {
  // one camera for all views, framed on the largest (last) plant
  const c = box.getCenter(new THREE.Vector3());
  const r = box.getSize(new THREE.Vector3()).length() / 2;
  const d = r / Math.sin(THREE.MathUtils.degToRad(15)) * 1.05;
  const dir = new THREE.Vector3(1, 0.35, 1.2).normalize();
  const v = views[0];
  v.controls.target.copy(c);
  v.camera.position.copy(c).addScaledVector(dir, d);
  v.controls.update();
}

// ---------------------------------------------------------------- side panels: 3D or video
function setupSide(panel, day) {
  const box = panel.querySelector('.views');
  const video = panel.querySelector('video');
  const canvas = panel.querySelector('canvas');
  const vids = day.videos || {};
  const opts = ['3D', ...CAMS.filter((c) => vids[c])];
  box.innerHTML = '';
  box.hidden = opts.length < 2;
  const pick = (name) => {
    box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === name));
    const is3d = name === '3D';
    canvas.hidden = !is3d;
    video.hidden = is3d;
    if (is3d) { video.pause(); return; }
    const src = base + vids[name];
    if (!video.src.endsWith(vids[name])) {
      video.poster = src.replace(/\.mp4$/, '.jpg');
      video.src = src;
    }
    video.play().catch(() => {});
  };
  for (const o of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = o;
    b.textContent = o;
    b.addEventListener('click', () => pick(o));
    box.append(b);
  }
  pick('3D');
}

// ---------------------------------------------------------------- timeline
const mid = viewerEl.querySelector('[data-role=mid]');
const range = mid.querySelector('input[type=range]');
const ticks = mid.querySelector('.ticks');
const playBtn = mid.querySelector('.play');
let plant = null, timer = null;

function setMid(i) {
  const d = plant.days[i];
  range.value = i;
  mid.querySelector('.date').textContent = `${fmt(d.date)} · day ${dayNo(d.date, plant.days[0].date)}`;
  range.setAttribute('aria-valuetext', fmt(d.date));
  views[1].show(d.mesh);
}

function stop() { clearInterval(timer); timer = null; playBtn.textContent = '▶'; playBtn.setAttribute('aria-label', 'Play growth'); }
playBtn.addEventListener('click', async () => {
  if (timer) return stop();
  playBtn.textContent = '❚❚';
  playBtn.setAttribute('aria-label', 'Pause');
  await Promise.all(plant.days.map((d) => loadGeometry(d.mesh)));
  let i = +range.value >= plant.days.length - 1 ? 0 : +range.value;
  setMid(i);
  timer = setInterval(() => {
    i += 1;
    if (i >= plant.days.length) return stop();
    setMid(i);
  }, 600);
});
range.addEventListener('input', () => { stop(); setMid(+range.value); });

// ---------------------------------------------------------------- plants
async function openPlant(p) {
  stop();
  plant = p;
  history.replaceState(null, '', '#' + p.id);
  listEl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.id === p.id));
  viewerEl.hidden = false;
  capEl.hidden = false;
  if (!views.length) viewerEl.querySelectorAll('.panel').forEach((el) => views.push(new View(el)));
  views.forEach((v) => v.resize());
  const first = p.days[0], last = p.days[p.days.length - 1];
  views[0].panel.querySelector('.date').textContent = fmt(first.date);
  views[2].panel.querySelector('.date').textContent = `${fmt(last.date)} · day ${dayNo(last.date, first.date)}`;
  setupSide(views[0].panel, first);
  setupSide(views[2].panel, last);
  range.max = p.days.length - 1;
  ticks.innerHTML = p.days.map(() => '<span></span>').join('');
  views[0].show(first.mesh);
  views[2].show(last.mesh);
  setMid(Math.floor((p.days.length - 1) / 2));
  frame((await loadGeometry(last.mesh)).boundingBox);
  // fetch the other dates in the background so the slider and play are smooth
  for (const d of p.days) await loadGeometry(d.mesh).catch(() => {});
}

function renderList(plants, acq) {
  document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.acq === acq));
  const sel = plants.filter((p) => p.acquisition === acq);
  viewerEl.hidden = capEl.hidden = !sel.includes(plant);
  if (viewerEl.hidden) stop();
  listEl.innerHTML = sel.length ? '' : `<p class="empty">No ${acq} plants yet.</p>`;
  for (const p of sel) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'plant';
    b.dataset.id = p.id;
    b.setAttribute('aria-pressed', plant && plant.id === p.id);
    b.innerHTML = `<b>${p.id}</b><span class="code">${p.code || ''}</span><span>${p.days.length} dates · ${fmt(p.days[0].date)} – ${fmt(p.days[p.days.length - 1].date)}</span>`;
    b.addEventListener('click', () => openPlant(p));
    listEl.append(b);
  }
}

(async () => {
  let plants = [];
  try {
    plants = (await (await fetch(base + 'plants.json')).json()).plants;
  } catch (e) {
    listEl.innerHTML = '<p class="empty">The example plants could not be loaded.</p>';
    return;
  }
  const fromHash = plants.find((p) => '#' + p.id === location.hash);
  let acq = fromHash ? fromHash.acquisition : (plants.some((p) => p.acquisition === 'daily') ? 'daily' : 'weekly');
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => renderList(plants, b.dataset.acq)));
  renderList(plants, acq);
  const start = fromHash || plants.find((p) => p.acquisition === acq);
  if (start) openPlant(start);
  addEventListener('hashchange', () => {
    const p = plants.find((x) => '#' + x.id === location.hash);
    if (p && p !== plant) { renderList(plants, p.acquisition); openPlant(p); }
  });
})();
