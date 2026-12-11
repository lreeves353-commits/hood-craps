/**
 * Quality 3D shooter hand — cinematic clip composited with black keyed out
 * so the hand reads solid (not a ghosted screen-blend overlay).
 */
const VIDEO_SRC = "/assets/hand-toss-3d.mp4?v=4";
/** Seconds into the clip when dice leave the palm */
const RELEASE_AT = 1.45;
/** Idle hold frame — hand cupped with dice */
const IDLE_AT = 0.35;
/** After toss, rest on an open-hand beat so wall dice don't fight palm dice */
const REST_AT = 2.2;

let mode = "none";
let video;
let canvas;
let ctx;
let onRelease = null;
let released = false;
let releaseWatch = 0;
let drawRaf = 0;
let started = false;
let throwing = false;

function ensureOffscreenVideo() {
  if (video) return video;
  video = document.querySelector("#hand3d-video");
  if (!video) {
    video = document.createElement("video");
    video.id = "hand3d-video";
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.preload = "auto";
    video.style.display = "none";
    document.body.appendChild(video);
  }
  video.muted = true;
  video.playsInline = true;
  video.loop = false;
  video.preload = "auto";
  video.src = VIDEO_SRC;
  video.load();
  return video;
}

function sizeCanvas() {
  if (!canvas) return;
  const w = Math.max(2, Math.floor(canvas.clientWidth * (window.devicePixelRatio || 1)));
  const h = Math.max(2, Math.floor(canvas.clientHeight * (window.devicePixelRatio || 1)));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}

/** Draw video → canvas, knock out near-black plate, soft edge. */
function compositeFrame() {
  if (!ctx || !video || video.readyState < 2) return;
  sizeCanvas();
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Source crop: favor lower/center of the vertical clip (hand stays framed)
  const vw = video.videoWidth || 720;
  const vh = video.videoHeight || 1280;
  const srcW = vw;
  const srcH = vh * 0.72;
  const srcX = 0;
  const srcY = vh * 0.22;

  // Slight letterbox inset so the hand sits lower in the HUD pocket
  const padX = w * 0.08;
  const padTop = h * 0.18;
  const padBot = h * 0.02;
  const dw = w - padX * 2;
  const dh = h - padTop - padBot;

  ctx.drawImage(video, srcX, srcY, srcW, srcH, padX, padTop, dw, dh);

  let frame;
  try {
    frame = ctx.getImageData(0, 0, w, h);
  } catch {
    return;
  }
  const d = frame.data;
  const fadeStart = padTop;
  const fadeEnd = padTop + dh * 0.22;
  for (let y = 0; y < h; y++) {
    const rowFade =
      y < fadeStart
        ? 0
        : y < fadeEnd
          ? (y - fadeStart) / Math.max(1, fadeEnd - fadeStart)
          : 1;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const lum = (r + g + b) / 3;
      // Keep warm skin even in crease shadows; key cool/neutral blacks
      const warmSkin = r > 38 && r >= g - 4 && r > b + 2;
      let a = d[i + 3];
      if (!warmSkin && lum < 26) a = 0;
      else if (!warmSkin && lum < 52) a = Math.round(((lum - 26) / 26) * 255);
      a = Math.round(a * rowFade);
      d[i + 3] = a;
    }
  }
  ctx.putImageData(frame, 0, 0);
}

function drawLoop() {
  drawRaf = requestAnimationFrame(drawLoop);
  if (mode !== "video") return;
  if (throwing && video && !video.paused) {
    if (!released && video.currentTime >= RELEASE_AT) {
      released = true;
      const cb = onRelease;
      onRelease = null; // one-shot — never re-fire mid/post throw
      cb?.();
    }
    if (video.ended || video.currentTime >= Math.min(video.duration - 0.05, REST_AT + 0.35)) {
      throwing = false;
      video.pause();
      try {
        video.currentTime = REST_AT;
      } catch {
        /* ignore */
      }
      released = false;
      onRelease = null;
    }
  }
  compositeFrame();
}

function seekIdle(at = IDLE_AT) {
  if (!video) return;
  const go = () => {
    try {
      video.currentTime = at;
    } catch {
      /* ignore */
    }
    video.pause();
    compositeFrame();
  };
  if (video.readyState >= 2) go();
  else video.addEventListener("loadeddata", go, { once: true });
}

export function initHand3d(el) {
  if (started) return;
  started = true;
  canvas = el || document.querySelector("#hand3d-canvas");
  if (!canvas) return;
  canvas.hidden = false;
  ctx = canvas.getContext("2d", { willReadFrequently: true });
  ensureOffscreenVideo();
  // Hide the raw <video> — we only show the keyed canvas
  const raw = document.querySelector("#hand3d-video");
  if (raw) {
    raw.classList.add("hand3d-video-hidden");
    raw.setAttribute("aria-hidden", "true");
  }
  mode = "video";
  sizeCanvas();
  seekIdle(IDLE_AT);
  window.addEventListener("resize", () => {
    sizeCanvas();
    compositeFrame();
  });
  drawRaf = requestAnimationFrame(drawLoop);
}

export function playThrow({ onDiceRelease } = {}) {
  if (!started || mode !== "video" || !video) return;
  onRelease = onDiceRelease || null;
  released = false;
  throwing = true;
  const start = () => {
    try {
      video.currentTime = 0.08;
    } catch {
      /* ignore */
    }
    const p = video.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  };
  if (video.readyState >= 2) start();
  else video.addEventListener("loadeddata", start, { once: true });
}

export function destroyHand3d() {
  cancelAnimationFrame(drawRaf);
  cancelAnimationFrame(releaseWatch);
  video?.pause();
  started = false;
  mode = "none";
  throwing = false;
}

/** Cupped idle — ready to throw. */
export function resetHandIdle() {
  throwing = false;
  released = false;
  seekIdle(IDLE_AT);
}

/** Open palm after a roll so wall dice aren't doubled in the hand. */
export function parkHandOpen() {
  throwing = false;
  released = false;
  seekIdle(REST_AT);
}
