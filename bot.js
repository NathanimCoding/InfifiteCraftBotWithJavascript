(() => {
  // --- Lightweight Infinite Craft Auto-Crafter ---
  // Works directly in the browser console on the Infinite Craft page.

  // ====== CONFIG ======
  const START_SEEDS = ["Water", "Fire", "Earth", "Wind"];
  const REQUEST_INTERVAL_MS = 900;         // throttle between API calls
  const SAVE_KEY = "icraft_autobot_save";  // localStorage key for persistence
  const DUPE_PAIRS_OK = false;             // set true to occasionally re-try known pairs

  // ====== UI ======
  const ui = (() => {
    const wrap = document.createElement("div");
    wrap.style.position = "fixed";
    wrap.style.zIndex = 999999;
    wrap.style.top = "16px";
    wrap.style.right = "16px";
    wrap.style.background = "rgba(20,20,24,.9)";
    wrap.style.color = "#fff";
    wrap.style.font = "12px/1.4 system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
    wrap.style.border = "1px solid rgba(255,255,255,.15)";
    wrap.style.borderRadius = "12px";
    wrap.style.padding = "12px";
    wrap.style.width = "280px";
    wrap.style.boxShadow = "0 6px 24px rgba(0,0,0,.35)";
    wrap.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <div style="font-weight:700;font-size:13px;">Infinite Craft • Auto-Crafter</div>
        <span id="ic-badge" style="margin-left:auto;opacity:.8">idle</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
        <button id="ic-start" style="padding:6px 8px;border-radius:8px;border:0;background:#4f46e5;color:#fff;cursor:pointer">Start</button>
        <button id="ic-pause" style="padding:6px 8px;border-radius:8px;border:0;background:#6b7280;color:#fff;cursor:pointer">Pause</button>
        <button id="ic-export" style="padding:6px 8px;border-radius:8px;border:0;background:#059669;color:#fff;cursor:pointer">Export JSON</button>
        <button id="ic-clear" style="padding:6px 8px;border-radius:8px;border:0;background:#b91c1c;color:#fff;cursor:pointer">Reset</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
        <div><div style="opacity:.7">Known</div><div id="ic-known" style="font-weight:600">0</div></div>
        <div><div style="opacity:.7">Queue</div><div id="ic-queue" style="font-weight:600">0</div></div>
      </div>
      <div id="ic-log" style="max-height:180px;overflow:auto;background:rgba(255,255,255,.06);border-radius:8px;padding:8px;font-family:ui-monospace, SFMono-Regular, Menlo, monospace;"></div>
      <div style="margin-top:8px;opacity:.65;font-size:11px">Tip: leave this tab focused and let it run.</div>
    `;
    document.body.appendChild(wrap);
    const $ = sel => wrap.querySelector(sel);
    return {
      setBadge: t => $("#ic-badge").textContent = t,
      setKnown: n => $("#ic-known").textContent = n,
      setQueue: n => $("#ic-queue").textContent = n,
      log: (html) => { const el=$("#ic-log"); const e=document.createElement("div"); e.innerHTML=html; el.prepend(e); },
      on: (id, fn) => $("#"+id).addEventListener("click", fn),
      destroy: () => wrap.remove()
    };
  })();

  // ====== STORAGE ======
  function save(state) {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch {}
  }
  function load() {
    try {
      const s = localStorage.getItem(SAVE_KEY);
      return s ? JSON.parse(s) : null;
    } catch { return null; }
  }

  // ====== API ADAPTER ======
  // The game’s client calls a public endpoint. Implement a flexible fetch that
  // tries a couple common shapes so it keeps working even if params shift a bit.
  async function combineAPI(a, b) {
    // Strategy 1: POST JSON body
    try {
      const r = await fetch("https://neal.fun/api/infinite-craft/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ first: a, second: b })
      });
      if (r.ok) return r.json();
    } catch {}
    // Strategy 2: GET with query params
    try {
      const u = new URL("https://neal.fun/api/infinite-craft/pair");
      u.searchParams.set("first", a);
      u.searchParams.set("second", b);
      const r = await fetch(u);
      if (r.ok) return r.json();
    } catch {}
    // Strategy 3: fallback alternate key names
    try {
      const r = await fetch("https://neal.fun/api/infinite-craft/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ a, b })
      });
      if (r.ok) return r.json();
    } catch {}
    throw new Error("API request failed for pair: "+a+" + "+b);
  }

  // Normalize API response into {result, emoji?, isNew?} form
  function normalize(resp) {
    // Common fields seen from the game backend:
    // { result: "Steam", emoji: "💨", isNew: boolean, ... }
    // If field names differ, try to adapt.
    if (!resp) return { result: null, emoji: "", isNew: false };
    const result = resp.result || resp.word || resp.output || null;
    const emoji  = resp.emoji || resp.icon || "";
    const isNew  = !!(resp.isNew ?? resp.new ?? false);
    return { result, emoji, isNew, raw: resp };
    // (We keep resp.raw in case you want to inspect later in devtools.)
  }

  // ====== ENGINE ======
  let running = false;
  let state = load() || {
    known: new Set(START_SEEDS),
    triedPairs: new Set(),   // stores "A|B" (ordered) to avoid repeats
    queue: [],               // pairs to try: [{a,b}]
    discoveries: []          // log of {a,b,result,emoji,isNew}
  };
  // revive Sets if loaded
  if (!(state.known instanceof Set)) state.known = new Set(state.known);
  if (!(state.triedPairs instanceof Set)) state.triedPairs = new Set(state.triedPairs);

  // Seed initial queue with all unordered pairs of current known
  function fillInitialQueue() {
    const arr = [...state.known];
    for (let i=0;i<arr.length;i++){
      for (let j=i;j<arr.length;j++){ // allow same+same pairs
        state.queue.push({ a: arr[i], b: arr[j] });
      }
    }
  }
  if (state.queue.length === 0) fillInitialQueue();

  function pairKey(a, b){ return `${a}|${b}`; }

  function enqueueNewPairs(newWord) {
    for (const k of state.known) {
      state.queue.push({ a: newWord, b: k });
      state.queue.push({ a: k, b: newWord });
    }
  }

  function snapshot() {
    save({
      known: [...state.known],
      triedPairs: [...state.triedPairs],
      queue: state.queue,
      discoveries: state.discoveries
    });
    ui.setKnown(state.known.size);
    ui.setQueue(state.queue.length);
  }

  async function step() {
    if (!running) return;
    // Get next pair
    let job;
    while (state.queue.length) {
      const candidate = state.queue.shift();
      const key = pairKey(candidate.a, candidate.b);
      if (DUPE_PAIRS_OK || !state.triedPairs.has(key)) { job = candidate; break; }
    }
    if (!job) {
      ui.log(`<span style="opacity:.8">Queue empty. Generating new pairings…</span>`);
      // Refill queue from current known
      const arr = [...state.known];
      for (let i=0;i<arr.length;i++){
        for (let j=i;j<arr.length;j++){
          state.queue.push({ a: arr[i], b: arr[j] });
        }
      }
      snapshot();
      setTimeout(step, REQUEST_INTERVAL_MS);
      return;
    }

    const { a, b } = job;
    const key = pairKey(a, b);
    state.triedPairs.add(key);
    ui.setQueue(state.queue.length);

    try {
      const raw = await combineAPI(a, b);
      const { result, emoji, isNew } = normalize(raw);

      if (result && !state.known.has(result)) {
        state.known.add(result);
        enqueueNewPairs(result);
        ui.log(`<b>${a}</b> + <b>${b}</b> → <b>${result}</b> ${emoji ? emoji : ""} ${isNew ? " <span style='color:#22c55e'>(new)</span>" : ""}`);
      } else {
        ui.log(`<span style="opacity:.8">${a} + ${b} → ${result || "∅"}</span>`);
      }

      state.discoveries.push({ a, b, result, emoji, isNew, t: Date.now() });
      snapshot();
    } catch (e) {
      ui.log(`<span style="color:#f87171">Error: ${e.message}</span>`);
    } finally {
      if (running) setTimeout(step, REQUEST_INTERVAL_MS);
    }
  }

  function start() {
    if (running) return;
    running = true;
    ui.setBadge("running");
    step();
  }
  function pause() {
    running = false;
    ui.setBadge("paused");
    snapshot();
  }
  function reset() {
    pause();
    state = {
      known: new Set(START_SEEDS),
      triedPairs: new Set(),
      queue: [],
      discoveries: []
    };
    fillInitialQueue();
    snapshot();
    ui.log("<span style='color:#fbbf24'>State reset.</span>");
  }
  function exportJSON() {
    const data = {
      known: [...state.known].sort(),
      triedPairs: [...state.triedPairs],
      queue: state.queue,
      discoveries: state.discoveries
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `infinite-craft-autobot-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // wire up UI
  ui.on("ic-start", start);
  ui.on("ic-pause", pause);
  ui.on("ic-clear", reset);
  ui.on("ic-export", exportJSON);

  // initial snapshot
  snapshot();
  ui.log("<span style='opacity:.8'>Auto-Crafter loaded. Click <b>Start</b> to begin.</span>");
})();
