const socket = io();

let myId = null;
let state = null;
let rolling = false;

const $ = (sel) => document.querySelector(sel);
const landing = $("#screen-landing");
const gameScreen = $("#screen-game");
const formCreate = $("#form-create");
const formJoin = $("#form-join");
const toastEl = $("#toast");
const winnerOverlay = $("#winner-overlay");

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.add("hidden"), 3200);
}

function showLanding() {
  landing.classList.add("active");
  gameScreen.classList.remove("active");
  formCreate.classList.add("hidden");
  formJoin.classList.add("hidden");
  $(".hero").classList.remove("hidden");
}

function showForms(which) {
  $(".hero").classList.add("hidden");
  formCreate.classList.toggle("hidden", which !== "create");
  formJoin.classList.toggle("hidden", which !== "join");
}

$("#btn-show-create").addEventListener("click", () => showForms("create"));
$("#btn-show-join").addEventListener("click", () => showForms("join"));
document.querySelectorAll("[data-back]").forEach((btn) => {
  btn.addEventListener("click", showLanding);
});

formCreate.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#create-name").value.trim();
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
  socket.emit("join", { name, code }, (res) => {
    if (res?.error) return toast(res.error);
    myId = res.playerId;
    enterGame();
  });
});

function enterGame() {
  landing.classList.remove("active");
  gameScreen.classList.add("active");
}

socket.on("state", (s) => {
  state = s;
  render();
});

socket.on("dice", (roll) => {
  rolling = true;
  animateDice(roll.d1, roll.d2);
  setTimeout(() => {
    rolling = false;
  }, 1000);
});

socket.on("finished", ({ winner }) => {
  $("#winner-name").textContent = winner || "Nobody";
  winnerOverlay.classList.remove("hidden");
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

function animateDice(d1, d2) {
  const die1 = $("#die1");
  const die2 = $("#die2");
  die1.classList.remove("rolling");
  die2.classList.remove("rolling");
  void die1.offsetWidth;
  die1.classList.add("rolling");
  die2.classList.add("rolling");

  const scramble = setInterval(() => {
    renderDie(die1, 1 + Math.floor(Math.random() * 6));
    renderDie(die2, 1 + Math.floor(Math.random() * 6));
  }, 80);

  setTimeout(() => {
    clearInterval(scramble);
    renderDie(die1, d1);
    renderDie(die2, d2);
  }, 900);
}

function money(n) {
  return "$" + Number(n).toLocaleString("en-US");
}

function render() {
  if (!state) return;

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

  if (state.phase === "lobby") {
    box.innerHTML = `
      <p class="status-line">${state.players.length} hustler${state.players.length === 1 ? "" : "s"} at the table · share code <strong style="color:var(--neon-cyan)">${state.code}</strong></p>
      ${
        isHost
          ? `<button type="button" class="btn btn-neon" id="btn-start" ${state.players.length < 2 ? "disabled" : ""}>Start Game</button>
             <p class="status-line">Need 2+ players</p>`
          : `<p class="status-line">Waiting on host to start…</p>`
      }`;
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

  // betting / rolling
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
        <button type="button" class="btn btn-pass" id="btn-pass">Pass Line</button>
        <button type="button" class="btn btn-dont" id="btn-dont">Don't Pass</button>
      </div>
      <p class="status-line">Pass = with shooter · Don't = fade the shooter</p>`;
  } else if (me?.bet) {
    const side = me.bet.side === "pass" ? "Pass Line" : "Don't Pass";
    html += `<p class="status-line">You're on ${side} for ${money(me.bet.amount)}</p>`;
  } else if (me && me.bankroll < state.minBet) {
    html += `<p class="status-line">You're broke — watch the table</p>`;
  }

  if (isShooter) {
    html += `
      <button type="button" class="btn btn-roll" id="btn-roll" ${canRoll ? "" : "disabled"}>
        Roll the Dice
      </button>
      ${canRoll ? "" : `<p class="status-line">Waiting for all bets…</p>`}`;
  } else if (state.phase === "betting") {
    html += `<p class="status-line">${escapeHtml(state.players.find((p) => p.isShooter)?.name || "Shooter")} has the dice</p>`;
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
    socket.emit("roll", (res) => {
      if (res?.error) toast(res.error);
    });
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

// Initial dice faces
renderDie($("#die1"), 5);
renderDie($("#die2"), 2);
