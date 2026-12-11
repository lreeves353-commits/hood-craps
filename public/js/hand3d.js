/**
 * Quality 3D shooter hand — plays a cinematic hand-toss clip.
 * Same API as before: initHand3d / playThrow / destroyHand3d.
 * Falls back to a lightweight Three.js procedural hand if video fails.
 */
import * as THREE from "https://esm.sh/three@0.170.0";

const VIDEO_SRC = "/assets/hand-toss-3d.mp4?v=2";
/** Seconds into the clip when dice leave the palm */
const RELEASE_AT = 1.85;
/** Idle hold frame — hand cupped with dice */
const IDLE_AT = 0.55;

let mode = "none"; // "video" | "webgl"
let video;
let onRelease = null;
let released = false;
let releaseWatch = 0;
let started = false;

/* —— Video path —— */
function bindVideo(el) {
  video = el;
  if (!video) return false;
  video.src = VIDEO_SRC;
  video.muted = true;
  video.playsInline = true;
  video.loop = false;
  video.preload = "auto";

  const ready = () => {
    try {
      video.currentTime = IDLE_AT;
    } catch {
      /* seek may fail until data */
    }
    video.pause();
  };

  video.addEventListener("loadeddata", ready, { once: true });
  video.load();
  mode = "video";
  return true;
}

function watchRelease() {
  cancelAnimationFrame(releaseWatch);
  const tick = () => {
    if (!video || video.paused) return;
    if (!released && video.currentTime >= RELEASE_AT) {
      released = true;
      onRelease?.();
    }
    if (video.ended || video.currentTime >= video.duration - 0.05) {
      // Settle back to idle pose
      video.pause();
      video.currentTime = IDLE_AT;
      released = false;
      return;
    }
    releaseWatch = requestAnimationFrame(tick);
  };
  releaseWatch = requestAnimationFrame(tick);
}

function playVideoThrow({ onDiceRelease } = {}) {
  if (!video) return;
  onRelease = onDiceRelease || null;
  released = false;
  const start = () => {
    video.currentTime = 0.05;
    const p = video.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
    watchRelease();
  };
  if (video.readyState >= 2) start();
  else video.addEventListener("loadeddata", start, { once: true });
}

/* —— WebGL fallback (soft articulated hand) —— */
const SKIN = 0x9a6544;
const SKIN_MID = 0x7a4a32;
const SKIN_DEEP = 0x5a3422;
const SLEEVE = 0x152238;

let renderer;
let scene;
let camera;
let handRoot;
let wrist;
let palm;
let thumb;
let fingers = [];
let diceGroup;
let dieA;
let dieB;
let raf = 0;
let throwing = false;
let throwT0 = 0;
let canvas;

function skinMat(color = SKIN, rough = 0.55) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 });
}

function makeBone(len, rad, mat) {
  const mesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(rad, Math.max(0.01, len - rad * 2), 8, 16),
    mat
  );
  mesh.castShadow = true;
  return mesh;
}

function makeFinger(lengths, radii) {
  const root = new THREE.Group();
  let parent = root;
  const joints = [];
  lengths.forEach((len, i) => {
    const joint = new THREE.Group();
    const bone = makeBone(len, radii[i], skinMat());
    bone.position.y = len / 2;
    joint.add(bone);
    parent.add(joint);
    if (i > 0) joint.position.y = lengths[i - 1];
    joints.push(joint);
    parent = joint;
  });
  root.userData.joints = joints;
  return root;
}

function makeDie() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.22, 0.22, 0.22),
    new THREE.MeshStandardMaterial({ color: 0xf7f0e8, roughness: 0.35 })
  );
  body.castShadow = true;
  g.add(body);
  return g;
}

function buildHand() {
  handRoot = new THREE.Group();
  handRoot.position.set(0.05, -0.55, 0.15);
  handRoot.rotation.set(-0.35, 0.15, 0.08);

  const forearm = new THREE.Group();
  const sleeve = new THREE.Mesh(
    new THREE.CylinderGeometry(0.26, 0.3, 0.9, 24),
    new THREE.MeshStandardMaterial({ color: SLEEVE, roughness: 0.85 })
  );
  sleeve.position.y = -0.58;
  forearm.add(sleeve);

  wrist = new THREE.Group();
  wrist.position.y = 0.02;
  wrist.add(makeBone(0.2, 0.14, skinMat(SKIN_DEEP, 0.65)));

  palm = new THREE.Group();
  palm.position.y = 0.22;
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.34, 24, 18), skinMat());
  core.scale.set(1.05, 1.15, 0.48);
  palm.add(core);

  const specs = [
    { x: -0.22, z: 0.08, len: [0.27, 0.21, 0.17], rad: [0.058, 0.052, 0.045], curl: [0.62, 0.78, 0.58] },
    { x: -0.07, z: 0.1, len: [0.3, 0.23, 0.18], rad: [0.06, 0.054, 0.046], curl: [0.68, 0.82, 0.6] },
    { x: 0.08, z: 0.09, len: [0.28, 0.22, 0.17], rad: [0.058, 0.052, 0.045], curl: [0.65, 0.8, 0.58] },
    { x: 0.22, z: 0.05, len: [0.23, 0.17, 0.14], rad: [0.05, 0.045, 0.04], curl: [0.55, 0.7, 0.52] },
  ];
  fingers = specs.map((s) => {
    const f = makeFinger(s.len, s.rad);
    f.position.set(s.x, 0.36, s.z);
    f.userData.baseCurl = s.curl.slice();
    palm.add(f);
    return f;
  });

  thumb = makeFinger([0.24, 0.19], [0.062, 0.052]);
  thumb.position.set(-0.32, 0.02, 0.14);
  thumb.rotation.set(0.35, 0.25, 1.05);
  thumb.userData.base = { rot: thumb.rotation.clone(), j0: -0.4, j1: -0.5 };
  palm.add(thumb);

  diceGroup = new THREE.Group();
  diceGroup.position.set(0.02, 0.06, 0.18);
  dieA = makeDie();
  dieA.position.set(-0.095, 0.02, 0.02);
  dieB = makeDie();
  dieB.position.set(0.095, 0.04, 0.04);
  diceGroup.add(dieA, dieB);
  palm.add(diceGroup);

  wrist.add(palm);
  forearm.add(wrist);
  handRoot.add(forearm);
  scene.add(handRoot);
}

function setFingerCurl(amount) {
  fingers.forEach((f) => {
    const base = f.userData.baseCurl;
    const open = [0.05, 0.08, 0.05];
    f.rotation.x = -THREE.MathUtils.lerp(open[0], base[0], amount);
    f.userData.joints[1].rotation.x = -THREE.MathUtils.lerp(open[1], base[1], amount);
    f.userData.joints[2].rotation.x = -THREE.MathUtils.lerp(open[2], base[2], amount);
  });
  const tb = thumb.userData.base;
  thumb.rotation.z = THREE.MathUtils.lerp(0.35, tb.rot.z, amount);
  thumb.userData.joints[0].rotation.x = THREE.MathUtils.lerp(-0.05, tb.j0, amount);
  thumb.userData.joints[1].rotation.x = THREE.MathUtils.lerp(-0.05, tb.j1, amount);
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}
function easeOutBack(t) {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
}

function updateThrow(now) {
  const dur = 1550;
  const t = Math.min(1, (now - throwT0) / dur);
  if (t < 0.26) {
    const u = easeInOut(t / 0.26);
    handRoot.position.y = THREE.MathUtils.lerp(-0.55, -0.85, u);
    handRoot.rotation.x = THREE.MathUtils.lerp(-0.35, 0.15, u);
    setFingerCurl(THREE.MathUtils.lerp(0.85, 1, u));
  } else if (t < 0.42) {
    const u = easeOutBack((t - 0.26) / 0.16);
    handRoot.position.y = THREE.MathUtils.lerp(-0.85, -0.05, u);
    handRoot.rotation.x = THREE.MathUtils.lerp(0.15, -0.85, u);
    setFingerCurl(t < 0.36 ? 1 : THREE.MathUtils.lerp(1, 0.05, (t - 0.36) / 0.06));
    if (!released && t >= 0.27) {
      released = true;
      diceGroup.visible = false;
      onRelease?.();
    }
  } else {
    const u = easeInOut((t - 0.42) / 0.58);
    handRoot.position.y = THREE.MathUtils.lerp(-0.05, -0.55, u);
    handRoot.rotation.x = THREE.MathUtils.lerp(-0.85, -0.35, u);
    setFingerCurl(THREE.MathUtils.lerp(0.05, 0.85, Math.max(0, (u - 0.35) / 0.65)));
  }
  if (t >= 1) {
    throwing = false;
    released = false;
    diceGroup.visible = true;
    setFingerCurl(0.85);
    handRoot.position.set(0.05, -0.55, 0.15);
    handRoot.rotation.set(-0.35, 0.15, 0.08);
  }
}

function idle(now) {
  const t = now * 0.001;
  handRoot.position.y = -0.55 + Math.sin(t * 2.2) * 0.02;
  handRoot.rotation.z = 0.08 + Math.sin(t * 1.6) * 0.03;
  setFingerCurl(0.82 + Math.sin(t * 2.4) * 0.06);
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  if (throwing) updateThrow(now);
  else idle(now);
  renderer.render(scene, camera);
}

function resize() {
  if (!canvas || !renderer) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w < 2 || h < 2) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

function initWebgl(el) {
  canvas = el;
  canvas.hidden = false;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, 1, 0.05, 20);
  camera.position.set(0.02, 0.42, 1.48);
  camera.lookAt(0.05, -0.12, 0.08);
  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  scene.add(new THREE.HemisphereLight(0xffe8d4, 0x2a1810, 1));
  const key = new THREE.DirectionalLight(0xfff2e0, 1.4);
  key.position.set(1.4, 2.4, 2);
  scene.add(key);
  buildHand();
  setFingerCurl(0.85);
  resize();
  window.addEventListener("resize", resize);
  raf = requestAnimationFrame(frame);
  mode = "webgl";
}

export function initHand3d(_canvasMaybe) {
  if (started) return;
  started = true;
  const vid = document.querySelector("#hand3d-video");
  if (vid && bindVideo(vid)) {
    // Probe: if video errors, fall back
    vid.addEventListener(
      "error",
      () => {
        if (mode === "webgl") return;
        mode = "none";
        const canvasEl = document.querySelector("#hand3d-canvas");
        if (canvasEl) initWebgl(canvasEl);
      },
      { once: true }
    );
    return;
  }
  const canvasEl = _canvasMaybe || document.querySelector("#hand3d-canvas");
  if (canvasEl) initWebgl(canvasEl);
}

export function playThrow({ onDiceRelease } = {}) {
  if (!started) return;
  if (mode === "video") {
    playVideoThrow({ onDiceRelease });
    return;
  }
  if (mode !== "webgl") return;
  throwing = true;
  released = false;
  throwT0 = performance.now();
  onRelease = onDiceRelease || null;
  diceGroup.visible = true;
}

export function destroyHand3d() {
  cancelAnimationFrame(raf);
  cancelAnimationFrame(releaseWatch);
  window.removeEventListener("resize", resize);
  renderer?.dispose();
  video?.pause();
  started = false;
  mode = "none";
}
