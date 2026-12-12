import { initHand3d, playThrow, parkHandOpen } from "./hand3d.js";

const socket = io({
  transports: ["polling", "websocket"],
  upgrade: true,
  reconnection: true,
  reconnectionAttempts: 20,
});

let myId = null;
let state = null;
let rolling = false;
let online = { tables: [], idle: [] };
let handReady = false;
let scrambleTimer = null;
let throwTimers = [];

/** Phone shake → throw (when you're the shooter and bets are locked). */
let shakeMotionOk = false;
let shakeListening = false;
let lastShakeAt = 0;
let lastAccel = null;
const SHAKE_DELTA = 22;
const SHAKE_COOLDOWN_MS = 1400;

function clearThrowTimers() {
  if (scrambleTimer != null) {
    clearInterval(scrambleTimer);
    scrambleTimer = null;
  }
  for (const id of throwTimers) clearTimeout(id);
  throwTimers = [];
}

function shooterCanRollNow() {
  if (!state || rolling) return false;
  const me = state.players?.find((p) => p.id === myId);
  if (!me?.isShooter || state.phase !== "betting") return false;
  return state.players
    .filter((p) => p.bankroll >= state.minBet && p.connected)
    .every((p) => p.bet);
}

function tryRollDice() {
  if (!shooterCanRollNow()) return false;
  socket.emit("roll", (res) => {
    if (res?.error) toast(res.error);
  });
  return true;
}

function needsShakePermission() {
  return (
    typeof DeviceMotionEvent !== "undefined" &&
    typeof DeviceMotionEvent.requestPermission === "function" &&
    !shakeMotionOk
  );
}

function onDeviceMotion(e) {
  if (!shakeMotionOk || !shooterCanRollNow()) return;
  const a = e.accelerationIncludingGravity || e.acceleration;
  if (!a || a.x == null || a.y == null || a.z == null) return;

  const now = Date.now();
  if (lastAccel) {
    const delta =
      Math.abs(a.x - lastAccel.x) +
      Math.abs(a.y - lastAccel.y) +
      Math.abs(a.z - lastAccel.z);
    if (delta > SHAKE_DELTA && now - lastShakeAt > SHAKE_COOLDOWN_MS) {
      lastShakeAt = now;
      if (navigator.vibrate) navigator.vibrate(40);
      tryRollDice();
    }
  }
  lastAccel = { x: a.x, y: a.y, z: a.z };
}

function startShakeListening() {
  if (shakeListening) return;
  window.addEventListener("devicemotion", onDeviceMotion, { passive: true });
  shakeListening = true;
  shakeMotionOk = true;
}

async function enableShakeThrow() {
  try {
    if (
      typeof DeviceMotionEvent !== "undefined" &&
      typeof DeviceMotionEvent.requestPermission === "function"
    ) {
      const result = await DeviceMotionEvent.requestPermission();
      if (result !== "granted") {
        toast("Shake blocked — allow motion in Safari settings.");
        return false;
      }
    } else if (typeof DeviceMotionEvent === "undefined") {
      toast("This phone browser doesn't expose shake.");
      return false;
    }
    startShakeListening();
    toast("Shake on — whip the phone to throw.");
    return true;
  } catch {
    toast("Couldn't enable shake on this device.");
    return false;
  }
}

// Android / desktop with sensors: listen immediately (no permission prompt)
if (
  typeof DeviceMotionEvent !== "undefined" &&
  typeof DeviceMotionEvent.requestPermission !== "function"
) {
  startShakeListening();
}

const $ = (sel) => document.querySelector(sel);
const landing = $("#screen-landing");
const gameScreen = $("#screen-game");
const formCreate = $("#form-create");
const formJoin = $("#form-join");
const toastEl = $("#toast");
const winnerOverlay = $("#winner-overlay");
const landingName = $("#landing-name");
const createName = $("#create-name");
const joinName = $("#join-name");

function streetName() {
  return (
    landingName?.value.trim() ||
    createName?.value.trim() ||
    joinName?.value.trim() ||
    ""
  );
}

function syncNameFields(value) {
  const v = String(value || "").slice(0, 16);
  if (landingName && landingName.value !== v) landingName.value = v;
  if (createName && !createName.value) createName.value = v;
  if (joinName && !joinName.value) joinName.value = v;
}

function publishPresence() {
  const name = streetName();
  syncNameFields(name);
  socket.emit("presence", { name });
}

const PASS_YELLS = [
  "LET'S GOOO!",
  "NATURAL!",
  "HIT IT!",
  "MONEY!",
  "COME ON!",
  "POINT!",
  "SHOOTER!",
  "YEAH!",
];
const DONT_YELLS = [
  "SEVEN OUT!",
  "CRAPS!",
  "FADE HIM!",
  "NOOO!",
  "DIE!",
  "BOXCARS!",
  "SNAKE EYES!",
  "TAKE IT!",
];

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.add("hidden"), 3200);
}

const chatToggle = $("#chat-toggle");
const chatPanel = $("#chat-panel");
const chatLog = $("#chat-log");
const chatForm = $("#chat-form");
const chatInput = $("#chat-input");
const chatBadge = $("#chat-badge");
const chatScopeLabel = $("#chat-scope-label");
const chatScopeSub = $("#chat-scope-sub");
let chatMessages = [];
let chatUnread = 0;
let chatOpen = false;

function chatIsTable() {
  return Boolean(gameScreen.classList.contains("active") && state?.code);
}

function updateChatScopeUi() {
  if (chatIsTable()) {
    chatScopeLabel.textContent = `Table ${state.code}`;
    chatScopeSub.textContent = "Players at this table";
  } else {
    chatScopeLabel.textContent = "Street talk";
    chatScopeSub.textContent = "Everyone online";
  }
}

function renderChatLog() {
  if (!chatLog) return;
  if (!chatMessages.length) {
    chatLog.innerHTML = `<p class="chat-empty">No messages yet. Talk trash.</p>`;
    return;
  }
  chatLog.innerHTML = chatMessages
    .map((m) => {
      const mine = m.fromId === myId ? "mine" : "";
      return `<div class="chat-bubble ${mine}">
        <span class="who">${escapeHtml(m.from || "Hustler")}</span>
        <span class="body">${escapeHtml(m.text)}</span>
      </div>`;
    })
    .join("");
  chatLog.scrollTop = chatLog.scrollHeight;
}

function setChatOpen(open) {
  chatOpen = open;
  chatPanel?.classList.toggle("hidden", !open);
  chatToggle?.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    chatUnread = 0;
    chatBadge?.classList.add("hidden");
    if (chatBadge) chatBadge.textContent = "0";
    updateChatScopeUi();
    renderChatLog();
    chatInput?.focus();
  }
}

function bumpChatUnread() {
  if (chatOpen) return;
  chatUnread += 1;
  if (chatBadge) {
    chatBadge.textContent = chatUnread > 9 ? "9+" : String(chatUnread);
    chatBadge.classList.remove("hidden");
  }
}

function applyChatHistory(payload) {
  const wantTable = chatIsTable();
  if (wantTable && payload?.scope !== "table") return;
  if (!wantTable && payload?.scope !== "street") return;
  if (wantTable && payload?.code && state?.code && payload.code !== state.code) return;
  chatMessages = Array.isArray(payload?.messages) ? [...payload.messages] : [];
  renderChatLog();
  updateChatScopeUi();
}

function requestChatHistory() {
  socket.emit("chat-history", (res) => {
    if (res?.ok) applyChatHistory(res);
  });
}

chatToggle?.addEventListener("click", () => setChatOpen(!chatOpen));
$("#chat-close")?.addEventListener("click", () => setChatOpen(false));

chatForm?.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = chatInput?.value.trim() || "";
  if (!text) return;
  if (!streetName() && !chatIsTable()) {
    toast("Put your street name in first.");
    landingName?.focus();
    return;
  }
  publishPresence();
  chatInput.value = "";
  socket.emit("chat", { text }, (res) => {
    if (res?.error) toast(res.error);
  });
});

socket.on("chat-history", (payload) => applyChatHistory(payload));

socket.on("chat", (msg) => {
  if (!msg?.text) return;
  const wantTable = chatIsTable();
  if (wantTable) {
    if (msg.scope !== "table" || (state?.code && msg.code && msg.code !== state.code)) return;
  } else if (msg.scope !== "street") {
    return;
  }
  chatMessages.push(msg);
  while (chatMessages.length > 50) chatMessages.shift();
  if (chatOpen) renderChatLog();
  else bumpChatUnread();
});

function showLanding() {
  landing.classList.add("active");
  gameScreen.classList.remove("active");
  formCreate.classList.add("hidden");
  formJoin.classList.add("hidden");
  $(".hero").classList.remove("hidden");
  $("#online-board")?.classList.remove("hidden");
  publishPresence();
  chatMessages = [];
  renderChatLog();
  updateChatScopeUi();
  requestChatHistory();
  socket.emit("online-list", (res) => {
    if (res?.ok) renderOnline(res);
  });
}

function showForms(which) {
  $(".hero").classList.add("hidden");
  // Keep the online board visible so people can still click-to-join
  $("#online-board")?.classList.remove("hidden");
  formCreate.classList.toggle("hidden", which !== "create");
  formJoin.classList.toggle("hidden", which !== "join");
  const name = streetName();
  if (which === "create" && createName) createName.value = name;
  if (which === "join" && joinName) joinName.value = name;
}

$("#btn-show-create").addEventListener("click", () => showForms("create"));
$("#btn-show-join").addEventListener("click", () => showForms("join"));
document.querySelectorAll("[data-back]").forEach((btn) => {
  btn.addEventListener("click", showLanding);
});

landingName?.addEventListener("input", () => {
  syncNameFields(landingName.value);
  clearTimeout(publishPresence._t);
  publishPresence._t = setTimeout(publishPresence, 250);
});

formCreate.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#create-name").value.trim();
  syncNameFields(name);
  socket.emit("create", { name }, (res) => {
    if (res?.error) return toast(res.error);
    myId = res.playerId;
    enterGame();
  });
});

formJoin.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#join-name").value.trim();
  const code = $("#join-code").value.trim().toUpperCase();
  syncNameFields(name);
  socket.emit("join", { name, code }, (res) => {
    if (res?.error) return toast(res.error);
    myId = res.playerId;
    enterGame();
  });
});

function requireName() {
  const name = streetName();
  if (!name) {
    landingName?.focus();
    toast("Enter your street name first.");
    return null;
  }
  return name;
}

function joinByPlayer(playerId) {
  const name = requireName();
  if (!name) return;
  socket.emit("join-player", { playerId, name }, (res) => {
    if (res?.error) return toast(res.error);
    myId = res.playerId;
    enterGame();
  });
}

function joinByTable(code) {
  const name = requireName();
  if (!name) return;
  socket.emit("join-table", { code, name }, (res) => {
    if (res?.error) return toast(res.error);
    myId = res.playerId;
    enterGame();
  });
}

function refreshOnlineFromApi() {
  if (!landing?.classList.contains("active")) return;
  fetch(`/api/online?t=${Date.now()}`, { cache: "no-store" })
    .then((r) => {
      if (!r.ok) throw new Error(`online ${r.status}`);
      return r.json();
    })
    .then((data) => renderOnline(data))
    .catch(() => {
      const list = $("#online-list");
      if (list && list.textContent.includes("Connecting")) {
        list.innerHTML = `<p class="online-empty">Can't reach the lobby yet — retrying…</p>`;
      }
    });
}

function renderOnline(payload) {
  online = payload || online;
  const list = $("#online-list");
  const countEl = $("#online-count");
  if (!list) return;

  const tables = online.tables || [];
  const idle = online.idle || [];
  const openTables = tables.filter((t) => t.joinable);
  const people =
    typeof online.connected === "number"
      ? online.connected
      : tables.reduce((n, t) => n + (t.players?.length || 0), 0) + idle.length;
  if (countEl) countEl.textContent = String(people);

  if (!tables.length && !idle.length) {
    list.innerHTML = `<p class="online-empty">Nobody online yet. Type your name → Create Table so others can click Join.</p>`;
    return;
  }

  let html = "";

  if (openTables.length) {
    html += `<div class="online-idle-label">Open tables — click Join</div>`;
  } else if (tables.length) {
    html += `<div class="online-idle-label">Tables in progress</div>`;
  } else {
    html += `<p class="online-empty">People are here, but no open table yet. Create one so they can join you.</p>`;
  }

  for (const table of tables) {
    const spotLabel = table.spot === "court" ? "Handball court" : "7‑Eleven";
    const names = table.players.map((p) => p.name).join(", ");
    const status = table.joinable
      ? `<span class="joinable">Open</span>`
      : `<span class="locked">In game</span>`;
    html += `<div class="online-table ${table.joinable ? "can-join" : "in-game"}" ${table.joinable ? `data-join-table="${table.code}"` : ""}>
      <div class="online-table-meta">
        <span>${escapeHtml(spotLabel)} · ${table.players.length} up</span>
        ${status}
      </div>
      <div class="online-players">`;
    for (const p of table.players) {
      const isMe = p.id === socket.id || p.id === myId;
      const disabled = !table.joinable || isMe ? "disabled" : "";
      const host = p.isHost ? `<span class="tag">Host</span>` : "";
      const you = isMe ? `<span class="tag">You</span>` : "";
      html += `<button type="button" class="online-player" style="--pc:${p.color || "var(--neon-orange)"}" data-join-player="${p.id}" ${disabled}>
        <span class="dot" aria-hidden="true"></span>
        ${escapeHtml(p.name)}
        ${host}${you}
      </button>`;
    }
    html += `</div>`;
    if (table.joinable) {
      html += `<button type="button" class="btn btn-neon btn-join-table" data-join-table="${table.code}">Join ${escapeHtml(names)}</button>`;
    }
    html += `</div>`;
  }

  if (idle.length) {
    html += `<div class="online-idle">
      <div class="online-idle-label">Online · not at a table yet</div>
      <div class="online-players">`;
    for (const p of idle) {
      const isMe = p.id === socket.id;
      const label = isMe ? `${p.name} (you)` : p.name;
      html += `<button type="button" class="online-player" disabled title="${isMe ? "That's you" : "Waiting — they need to create or join a table"}">
        <span class="dot" aria-hidden="true"></span>
        ${escapeHtml(label)}
      </button>`;
    }
    html += `</div></div>`;
  }

  list.innerHTML = html;
  list.querySelectorAll("[data-join-player]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      joinByPlayer(btn.dataset.joinPlayer);
    });
  });
  list.querySelectorAll("[data-join-table]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      joinByTable(el.dataset.joinTable);
    });
  });
}

function enterGame() {
  landing.classList.remove("active");
  gameScreen.classList.add("active");
  chatMessages = [];
  renderChatLog();
  updateChatScopeUi();
  requestChatHistory();
  // Boot the 3D hand once the game view is visible so the canvas has size
  requestAnimationFrame(() => ensureHand3d());
}

function onlineBoardVisible() {
  const board = $("#online-board");
  return Boolean(board && !board.classList.contains("hidden"));
}

socket.on("online", (payload) => {
  if (onlineBoardVisible()) renderOnline(payload);
});

socket.on("connect", () => {
  publishPresence();
  socket.emit("online-list", (res) => {
    if (res?.ok && onlineBoardVisible()) renderOnline(res);
  });
  refreshOnlineFromApi();
  requestChatHistory();
  updateChatScopeUi();
});

socket.on("reconnect", () => {
  publishPresence();
  refreshOnlineFromApi();
  requestChatHistory();
});

publishPresence();
socket.emit("online-list", (res) => {
  if (res?.ok) renderOnline(res);
});
refreshOnlineFromApi();
// Backup poll — live updates come from the "online" socket push
setInterval(refreshOnlineFromApi, 1500);

socket.on("state", (s) => {
  state = s;
  render();
});

socket.on("dice", (roll) => {
  rolling = true;
  // Keep the result readable — don't let the status chip sit on the wall dice
  const msg = $("#game-message");
  if (msg) msg.textContent = "";
  animateThrow(roll.d1, roll.d2, () => {
    rolling = false;
    yellForRoll(roll);
    // Lock final faces in case a late state render raced the settle
    if (state?.lastRoll) {
      renderDie($("#die1"), state.lastRoll.d1);
      renderDie($("#die2"), state.lastRoll.d2);
    } else {
      renderDie($("#die1"), roll.d1);
      renderDie($("#die2"), roll.d2);
    }
  });
});

socket.on("finished", ({ winner }) => {
  $("#winner-name").textContent = winner || "Nobody";
  winnerOverlay.classList.remove("hidden");
  burstYells("pass", 4);
  burstYells("dont", 4);
});

$("#btn-rematch").addEventListener("click", () => {
  socket.emit("play-again", (res) => {
    if (res?.error) return toast(res.error);
    winnerOverlay.classList.add("hidden");
  });
});

function renderDie(el, n) {
  const face = document.createElement("div");
  face.className = "face";
  face.dataset.n = String(n);
  for (let i = 0; i < n; i++) {
    const pip = document.createElement("span");
    pip.className = "pip";
    face.appendChild(pip);
  }
  el.replaceChildren(face);
  el.dataset.face = String(n);
}

function ensureHand3d() {
  if (handReady) return;
  const canvas = $("#hand3d-canvas");
  if (!canvas) return;
  initHand3d(canvas);
  // Don't show wall dice while the palm is holding the rock
  $("#die1")?.classList.add("hidden-die");
  $("#die2")?.classList.add("hidden-die");
  handReady = true;
}

function animateThrow(d1, d2, onDone) {
  clearThrowTimers();
  ensureHand3d();
  const hands = $("#fp-hands");
  const stage = $("#dice-stage");
  const street = $("#street");
  const hit = $("#wall-hit");
  const die1 = $("#die1");
  const die2 = $("#die2");

  hands?.classList.remove("throwing", "released", "follow");
  stage?.classList.remove("throwing", "impact", "settle");
  street?.classList.remove("wall-shake");
  hit?.classList.remove("flash");
  die1.classList.remove("rolling", "flying", "hidden-die");
  die2.classList.remove("rolling", "flying", "hidden-die");
  void hands?.offsetWidth;
  void stage?.offsetWidth;

  // Hide 2D dice until the 3D hand opens and releases both together
  die1.classList.add("hidden-die");
  die2.classList.add("hidden-die");
  hands?.classList.add("throwing");

  const track = (id) => {
    throwTimers.push(id);
    return id;
  };

  // Flight timeline starts when the 3D hand actually opens (not a fixed clock)
  let launched = false;
  const stopScramble = () => {
    if (scrambleTimer != null) {
      clearInterval(scrambleTimer);
      scrambleTimer = null;
    }
  };
  const lockFaces = () => {
    stopScramble();
    renderDie(die1, d1);
    renderDie(die2, d2);
  };

  const launchDice = () => {
    // One release per throw — a double-fire used to orphan scramble intervals
    if (launched) return;
    launched = true;

    hands?.classList.add("released");
    stage?.classList.add("throwing");
    die1.classList.remove("hidden-die");
    die2.classList.remove("hidden-die");
    die1.classList.add("flying", "rolling");
    die2.classList.add("flying", "rolling");

    // Scramble only while dice are in flight — never after settle
    stopScramble();
    scrambleTimer = setInterval(() => {
      renderDie(die1, 1 + Math.floor(Math.random() * 6));
      renderDie(die2, 1 + Math.floor(Math.random() * 6));
    }, 50);

    track(setTimeout(() => hands?.classList.add("follow"), 40));

    track(
      setTimeout(() => {
        stage?.classList.add("impact");
        street?.classList.add("wall-shake");
        hit?.classList.add("flash");
      }, 320)
    );

    // Lock faces as soon as they settle — don't keep scrambling through cleanup
    track(
      setTimeout(() => {
        stage?.classList.add("settle");
        lockFaces();
        die1.classList.remove("rolling");
        die2.classList.remove("rolling");
      }, 480)
    );

    track(
      setTimeout(() => {
        lockFaces();
        hands?.classList.remove("throwing", "released", "follow");
        stage?.classList.remove("throwing", "impact", "settle");
        street?.classList.remove("wall-shake");
        hit?.classList.remove("flash");
        die1.classList.remove("flying", "rolling", "hidden-die");
        die2.classList.remove("flying", "rolling", "hidden-die");
        parkHandOpen();
        onDone?.();
      }, 980)
    );
  };

  playThrow({ onDiceRelease: launchDice });
}

function spawnYell(side, text) {
  const stack = side === "pass" ? $("#yells-pass") : $("#yells-dont");
  const crowd = side === "pass" ? $("#crowd-pass") : $("#crowd-dont");
  if (!stack || !crowd) return;

  crowd.classList.add("yelling");
  clearTimeout(crowd._yellT);
  crowd._yellT = setTimeout(() => crowd.classList.remove("yelling"), 900);

  const el = document.createElement("div");
  el.className = "yell";
  el.textContent = text;
  el.style.left = `${20 + Math.random() * 60}%`;
  el.style.bottom = `${Math.random() * 20}px`;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 1700);
}

function burstYells(side, count = 3) {
  const list = side === "pass" ? PASS_YELLS : DONT_YELLS;
  for (let i = 0; i < count; i++) {
    setTimeout(() => {
      spawnYell(side, list[Math.floor(Math.random() * list.length)]);
    }, i * 180);
  }
}

function yellForRoll(roll) {
  const total = roll.total;
  const point = state?.point;

  if (total === 7 || total === 11) {
    burstYells("pass", 4);
    burstYells("dont", 2);
  } else if (total === 2 || total === 3 || total === 12) {
    burstYells("dont", 4);
    burstYells("pass", 2);
  } else if (point && total === point) {
    burstYells("pass", 4);
  } else if (point && total === 7) {
    burstYells("dont", 4);
  } else {
    burstYells("pass", 2);
    burstYells("dont", 2);
  }
}

function money(n) {
  return "$" + Number(n).toLocaleString("en-US");
}

function applySpot() {
  const spot = state?.spot || "brick";
  $("#street")?.setAttribute("data-spot", spot);
}

function render() {
  if (!state) return;

  applySpot();
  $("#room-code").textContent = state.code;
  $("#game-message").textContent = state.message;
  $("#round-label").textContent =
    state.phase === "lobby"
      ? "Lobby"
      : state.phase === "finished"
        ? "Finished"
        : `Round ${state.round}`;

  const banner = $("#point-banner");
  if (state.point) {
    banner.innerHTML = `<span>POINT ${state.point}</span>`;
    banner.classList.add("hot");
  } else {
    banner.innerHTML = `<span>COME OUT</span>`;
    banner.classList.remove("hot");
  }

  if (state.lastRoll && !rolling) {
    renderDie($("#die1"), state.lastRoll.d1);
    renderDie($("#die2"), state.lastRoll.d2);
  }

  renderPlayers();
  renderHistory();
  renderControls();
}

function renderPlayers() {
  const rail = $("#players-rail");
  rail.innerHTML = state.players
    .map((p) => {
      const badges = [];
      if (p.isHost) badges.push(`<span class="badge badge-host">Host</span>`);
      if (p.isShooter && state.phase !== "lobby")
        badges.push(`<span class="badge badge-shooter">Dice</span>`);
      if (p.bet) {
        const cls = p.bet.side === "pass" ? "badge-bet-pass" : "badge-bet-dont";
        const label = p.bet.side === "pass" ? "Pass" : "Don't";
        badges.push(
          `<span class="badge ${cls}">${label} ${money(p.bet.amount)}</span>`
        );
      }
      const classes = [
        "player-card",
        p.isShooter && state.phase !== "lobby" ? "shooter" : "",
        p.id === myId ? "me" : "",
        p.bankroll < state.minBet ? "broke" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
        <div class="${classes}" style="--pc:${p.color}">
          <div class="pc-name">${escapeHtml(p.name)}${p.id === myId ? " (you)" : ""}</div>
          <div class="pc-badges">${badges.join("")}</div>
          <div class="pc-cash">${money(p.bankroll)}</div>
        </div>`;
    })
    .join("");
}

function renderHistory() {
  const el = $("#roll-history");
  el.innerHTML = (state.history || [])
    .map((h) => {
      let cls = "";
      if (h.result === "natural" || h.result === "made") cls = "win";
      else if (h.result === "craps" || h.result === "seven-out") cls = "lose";
      else if (h.result === "point") cls = "point";
      const label =
        h.result === "point"
          ? `${h.total}→P`
          : h.result === "seven-out"
            ? `${h.total} 7out`
            : String(h.total);
      return `<span class="hist-chip ${cls}">${label}</span>`;
    })
    .join("");
}

function renderControls() {
  const box = $("#controls");
  const me = state.players.find((p) => p.id === myId);
  const isHost = me?.isHost;
  const isShooter = me?.isShooter;
  const spot = state.spot || "brick";

  if (state.phase === "lobby") {
    box.innerHTML = `
      <p class="status-line">${state.players.length} hustler${state.players.length === 1 ? "" : "s"} · code <strong style="color:var(--neon-yellow)">${state.code}</strong></p>
      ${
        isHost
          ? `<div class="spot-row">
              <button type="button" class="btn-spot ${spot === "brick" ? "active" : ""}" data-spot="brick">
                Back of 7‑Eleven
                <small>Brick wall · dumpster</small>
              </button>
              <button type="button" class="btn-spot ${spot === "court" ? "active" : ""}" data-spot="court">
                Handball Court
                <small>Blue wall · fence</small>
              </button>
            </div>
            <button type="button" class="btn btn-neon" id="btn-start" ${state.players.length < 2 ? "disabled" : ""}>Start Game</button>`
          : `<p class="status-line">Waiting on host…</p>`
      }`;

    box.querySelectorAll("[data-spot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        socket.emit("spot", { spot: btn.dataset.spot }, (res) => {
          if (res?.error) toast(res.error);
        });
      });
    });

    $("#btn-start")?.addEventListener("click", () => {
      socket.emit("start", (res) => {
        if (res?.error) toast(res.error);
      });
    });
    return;
  }

  if (state.phase === "finished") {
    box.innerHTML = `
      <p class="status-line">Game over</p>
      ${isHost ? `<button type="button" class="btn btn-neon" id="btn-rematch-inline">Rematch</button>` : ""}`;
    $("#btn-rematch-inline")?.addEventListener("click", () => {
      socket.emit("play-again", (res) => {
        if (res?.error) toast(res.error);
        winnerOverlay.classList.add("hidden");
      });
    });
    return;
  }

  const canBet =
    state.phase === "betting" && me && me.bankroll >= state.minBet && !me.bet;
  const canRoll =
    isShooter &&
    state.phase === "betting" &&
    state.players
      .filter((p) => p.bankroll >= state.minBet && p.connected)
      .every((p) => p.bet);

  let html = "";

  if (canBet) {
    html += `
      <div class="amount-row">
        <button type="button" class="chip" data-amt="50">$50</button>
        <button type="button" class="chip" data-amt="100">$100</button>
        <button type="button" class="chip" data-amt="250">$250</button>
        <button type="button" class="chip" data-amt="500">$500</button>
        <input type="number" id="bet-amt" min="${state.minBet}" max="${me.bankroll}" value="${Math.min(100, me.bankroll)}" />
      </div>
      <div class="bet-row">
        <button type="button" class="btn btn-pass" id="btn-pass">Pass</button>
        <button type="button" class="btn btn-dont" id="btn-dont">Don't</button>
      </div>`;
  } else if (me?.bet) {
    const side = me.bet.side === "pass" ? "Pass" : "Don't";
    html += `<p class="status-line on-bet">On ${side} · ${money(me.bet.amount)}</p>`;
  } else if (me && me.bankroll < state.minBet) {
    html += `<p class="status-line">Broke — watching</p>`;
  }

  if (isShooter) {
    const shakeHint =
      canRoll && shakeMotionOk
        ? "Throw the Dice · or shake"
        : canRoll
          ? "Throw the Dice"
          : "Waiting on bets…";
    html += `
      <button type="button" class="btn btn-roll" id="btn-roll" ${canRoll ? "" : "disabled"}>
        ${shakeHint}
      </button>`;
    if (canRoll && needsShakePermission()) {
      html += `<button type="button" class="btn btn-ghost" id="btn-enable-shake">Enable shake throw</button>`;
    } else if (canRoll && shakeMotionOk) {
      html += `<p class="status-line shake-hint">Shake your phone to throw</p>`;
    }
  }

  box.innerHTML = html;

  box.querySelectorAll("[data-amt]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const input = $("#bet-amt");
      if (input) input.value = chip.dataset.amt;
    });
  });

  $("#btn-pass")?.addEventListener("click", () => placeBet("pass"));
  $("#btn-dont")?.addEventListener("click", () => placeBet("dont"));
  $("#btn-roll")?.addEventListener("click", () => {
    tryRollDice();
  });
  $("#btn-enable-shake")?.addEventListener("click", async () => {
    const ok = await enableShakeThrow();
    if (ok) renderControls();
  });
}

function placeBet(side) {
  const amt = Number($("#bet-amt")?.value || 0);
  socket.emit("bet", { side, amount: amt }, (res) => {
    if (res?.error) toast(res.error);
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

renderDie($("#die1"), 5);
renderDie($("#die2"), 2);

// ambient crowd chatter
setInterval(() => {
  if (!gameScreen.classList.contains("active") || rolling) return;
  if (Math.random() > 0.45) return;
  const side = Math.random() > 0.5 ? "pass" : "dont";
  const list = side === "pass" ? PASS_YELLS : DONT_YELLS;
  spawnYell(side, list[Math.floor(Math.random() * list.length)]);
}, 4200);
