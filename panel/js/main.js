// Animation Master - panel side. Draws the timeline and sends commands to
// jsx/engine.jsx, which owns all the state. Must run on Chromium 61 (Photoshop 2020).
(function () {
  "use strict";

  const cep = window.__adobe_cep__;
  const $ = (id) => document.getElementById(id);
  const num = (id) => Number($(id).value) || 0;

  let state = null;       // last state received from Photoshop
  let cell = 18;          // timeline pixels per frame
  let running = 0;        // commands in flight
  let onionTimer = 0;

  // ------------------------------------------------------------- Photoshop

  function evalScript(code) {
    return new Promise((resolve) => cep.evalScript(code, resolve));
  }

  // Runs one engine command, shows errors, refreshes the panel. Resolves to the
  // command's result, or null if it failed.
  async function call(name, args, quiet) {
    running++;
    if (!quiet) document.body.classList.add("busy");
    let reply = null;
    try {
      reply = JSON.parse(await evalScript(`AM.call(${JSON.stringify(name)}, ${JSON.stringify(args || {})})`));
    } catch (e) {
      // Photoshop refuses scripts while a dialog or transform is open.
      if (!quiet) say("Photoshop is busy. Finish the current dialog or transform, then try again.", true);
    }
    running--;
    if (!running) document.body.classList.remove("busy");
    if (!reply) return null;
    if (reply.state) { state = reply.state; render(); }
    if (!reply.ok) {
      if (!quiet) say(reply.error, true);
      return null;
    }
    if (!quiet) say("");
    return reply.result || {};
  }

  function say(text, isError) {
    $("status").textContent = text;
    $("status").className = isError ? "error" : "";
  }

  // ------------------------------------------------------ time and playback

  const track = () => state && state.tracks.find((t) => t.id === state.activeTrack);

  function drawingAt(tr, t) {
    if (!tr || !tr.drawings.length) return null;
    if (tr.loop) t %= tr.length;
    return tr.drawings.find((d) => t < d.start + d.hold) || tr.drawings[tr.drawings.length - 1];
  }

  // Flipping skips the onion skin, then adds it once the user pauses.
  function onionSoon() {
    clearTimeout(onionTimer);
    if (state && state.onion.on) onionTimer = setTimeout(() => call("onion", {}, true), 350);
  }

  let wanted = null, moving = false;
  // Latest request wins, so dragging the playhead never builds up a queue.
  async function goTo(t, trackId) {
    wanted = { t: t, track: trackId || (state && state.activeTrack), quick: true };
    clearTimeout(onionTimer);
    showPreview(t);
    if (moving) return;
    moving = true;
    while (wanted) {
      const next = wanted;
      wanted = null;
      await call("goTo", next, true);
    }
    moving = false;
    onionSoon();
  }

  async function step(by) {
    stop();
    clearTimeout(onionTimer);
    await call("step", { by: by, quick: true }, true);
    onionSoon();
  }

  const movie = { stamp: "", images: [], timer: 0, t: 0 };

  function loadImage(path) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = "file:///" + encodeURI(path.replace(/\\/g, "/")).replace(/#/g, "%23").replace(/\?/g, "%3F");
    });
  }

  function showPreview(t) {
    const img = movie.images[t], canvas = $("canvas");
    if (!img || $("stage").hidden) return;
    if (canvas.width !== img.naturalWidth || canvas.height !== img.naturalHeight) {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
    }
    const g = canvas.getContext("2d");
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0);
  }

  function setPlaying(on) {
    $("playIcon").setAttribute("d", on ? "M3 3h4v10H3zM9 3h4v10H9z" : "M4 2.5v11L13 8z");
    $("play").classList.toggle("on", on);
  }

  async function play() {
    if (movie.timer) { stop(true); return; }
    if (running) return;
    clearTimeout(onionTimer);
    showStage(true);
    $("stageHint").hidden = false;
    $("stageHint").textContent = "Rendering preview…";
    const result = await call("preview", { stamp: movie.stamp, size: 480 });
    $("stageHint").hidden = !!result;
    if (!result) { $("stageHint").textContent = "No preview yet."; return; }
    if (!result.cached) {
      const unique = Array.from(new Set(result.frames)), byPath = {};
      const loaded = await Promise.all(unique.map(loadImage));
      unique.forEach((path, i) => { byPath[path] = loaded[i]; });
      movie.images = result.frames.map((path) => byPath[path]);
      movie.stamp = result.stamp;
    }
    const began = performance.now(), from = state.t;
    setPlaying(true);
    const tick = () => {
      movie.timer = requestAnimationFrame(tick);
      const t = (from + Math.floor((performance.now() - began) * state.fps / 1000)) % movie.images.length;
      if (t === movie.t && movie.shown) return;
      movie.t = t;
      movie.shown = true;
      showPreview(t);
      placePlayhead(t);
    };
    movie.shown = false;
    tick();
  }

  // `settle` moves the document to the frame where playback was stopped.
  function stop(settle) {
    if (!movie.timer) return;
    cancelAnimationFrame(movie.timer);
    movie.timer = 0;
    setPlaying(false);
    if (settle) goTo(movie.t);
    else placePlayhead(state.t);
  }

  function showStage(on) {
    $("stage").hidden = !on;
    $("previewToggle").classList.toggle("on", on);
    if (on && state) showPreview(state.t);
  }

  // ------------------------------------------------------------- rendering

  const ICON = {
    eye: '<svg viewBox="0 0 16 16"><path d="M8 3C4 3 1.5 8 1.5 8S4 13 8 13s6.5-5 6.5-5S12 3 8 3zm0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6z"/></svg>',
    loop: '<svg viewBox="0 0 16 16"><path d="M4 4h7V1.5L15 5l-4 3.500V6H4v3H2V6a2 2 0 0 1 2-2zm8 8H5v2.500L1 11l4-3.500V10h7V7h2v3a2 2 0 0 1-2 2z"/></svg>'
  };

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function setField(id, value) {
    if (document.activeElement !== $(id)) $(id).value = value;
  }

  function placePlayhead(t) {
    $("playhead").style.left = `calc(var(--head) + ${t * cell}px)`;
    $("counter").textContent = state.length ? `${t + 1} / ${state.length}` : "0 / 0";
  }

  function render() {
    if (drag) return;
    const has = state.tracks.length > 0, current = drawingAt(track(), state.t);
    $("empty").hidden = has;
    $("grid").hidden = !has;
    $("emptyText").textContent = state.doc
      ? "Add a track to start drawing frame by frame, or turn an existing layer group into one."
      : "Open or create a document to start animating.";
    $("emptyNew").hidden = $("emptyAdopt").hidden = !state.doc;

    setField("fps", state.fps || 12);
    setField("hold", current ? current.hold : 1);
    setField("onionBefore", state.onion.before);
    setField("onionAfter", state.onion.after);
    setField("onionOpacity", state.onion.opacity);
    $("onion").classList.toggle("on", state.onion.on);
    if (!movie.timer) placePlayhead(state.t);
    if (!has) return;

    const width = Math.max(state.length + 8, 24) * cell;
    document.documentElement.style.setProperty("--cell", cell + "px");
    $("ruler").textContent = "";
    $("ruler").style.width = width + "px";
    const every = cell >= 24 ? 1 : cell >= 14 ? 5 : 10;
    for (let t = 0; t * cell < width; t++) {
      if (t && (t + 1) % every) continue;
      const mark = el("span", "", String(t + 1));
      mark.style.left = t * cell + "px";
      $("ruler").appendChild(mark);
    }

    const rows = $("rows"), editing = rows.querySelector("input");
    if (editing) return; // a track is being renamed
    rows.textContent = "";
    state.tracks.forEach((tr) => {
      const row = el("div", "track" + (tr.id === state.activeTrack ? " active" : "") + (tr.visible ? "" : " off"));
      row.dataset.track = tr.id;
      const head = el("div", "head");
      const name = el("span", "name", tr.name);
      name.title = tr.name + " (double-click to rename)";
      const loop = el("button", tr.loop ? "lit" : "");
      loop.innerHTML = ICON.loop;
      loop.title = tr.loop ? "Repeats. Click to hold the last drawing instead." : "Holds its last drawing. Click to repeat.";
      loop.dataset.act = "toggleLoop";
      const eye = el("button", tr.visible ? "lit" : "");
      eye.innerHTML = ICON.eye;
      eye.title = "Show or hide this track";
      eye.dataset.act = "toggleTrack";
      head.appendChild(name); head.appendChild(loop); head.appendChild(eye);

      const cells = el("div", "cells"), shown = drawingAt(tr, state.t);
      cells.style.width = width + "px";
      const laps = tr.loop && tr.length ? Math.ceil(state.length / tr.length) : 1;
      for (let lap = 0; lap < laps; lap++) {
        tr.drawings.forEach((d) => {
          const start = lap * tr.length + d.start;
          if (start >= state.length) return;
          const box = el("div", "drawing" + (lap ? " ghost" : d === shown ? " shown" : ""), d.name);
          box.style.left = start * cell + 1 + "px";
          box.style.width = Math.min(d.hold, state.length - start) * cell - 2 + "px";
          if (!lap) {
            box.dataset.drawing = d.id;
            box.title = `${d.name}: ${d.hold} frame${d.hold === 1 ? "" : "s"}. Drag the right edge to change.`;
            box.appendChild(el("i"));
          }
          cells.appendChild(box);
        });
      }
      row.appendChild(head); row.appendChild(cells);
      rows.appendChild(row);
    });
  }

  // ------------------------------------------------------- timeline mouse

  let drag = null;

  function frameAtX(x) {
    const t = Math.floor((x - $("ruler").getBoundingClientRect().left) / cell);
    return Math.max(0, Math.min(state.length - 1, t));
  }

  $("timeline").addEventListener("mousedown", (e) => {
    if (e.button || !state || !state.tracks.length || e.target.closest("button, input")) return;
    const row = e.target.closest(".track"), trackId = row && Number(row.dataset.track);
    stop();
    if (e.target.tagName === "I") {
      const box = e.target.parentNode, id = Number(box.dataset.drawing);
      const d = state.tracks.find((t) => t.id === trackId).drawings.find((x) => x.id === id);
      drag = { kind: "hold", box: box, id: id, x: e.clientX, from: d.hold, hold: d.hold };
    } else if (e.target.id === "ruler") {
      drag = { kind: "scrub", t: -1 };
      scrub(e);
    } else if (e.target.closest(".cells")) {
      goTo(frameAtX(e.clientX), trackId);
    } else if (row) {
      goTo(state.t, trackId);
    }
  });

  function scrub(e) {
    const t = frameAtX(e.clientX);
    if (t === drag.t) return;
    drag.t = t;
    placePlayhead(t);
    goTo(t);
  }

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    if (drag.kind === "scrub") { scrub(e); return; }
    drag.hold = Math.max(1, drag.from + Math.round((e.clientX - drag.x) / cell));
    drag.box.style.width = drag.hold * cell - 2 + "px";
    drag.box.style.zIndex = 1;
    say(`Hold: ${drag.hold}`);
  });

  window.addEventListener("mouseup", () => {
    const done = drag;
    drag = null;
    if (!done) return;
    if (done.kind === "hold" && done.hold !== done.from) call("setHold", { drawing: done.id, hold: done.hold });
    else render();
  });

  $("timeline").addEventListener("dblclick", (e) => {
    const name = e.target.closest(".name");
    if (!name) return;
    const id = Number(name.closest(".track").dataset.track), input = el("input"), old = name.textContent;
    let finished = false;
    input.value = old;
    name.replaceWith(input);
    input.focus();
    input.select();
    const finish = (save) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      input.replaceWith(name);
      if (save && value && value !== old) call("renameTrack", { track: id, name: value });
      else render();
    };
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("keydown", (k) => {
      k.stopPropagation();
      if (k.key === "Enter") finish(true);
      if (k.key === "Escape") finish(false);
    });
  });

  // --------------------------------------------------------------- actions

  const PRESETS = {
    "Custom": null,
    "Slide right": { ease: "easeInOut", frames: 8, x: 200 },
    "Drop and bounce": { ease: "bounce", frames: 14, y: 200, anchor: "bottom" },
    "Hop": { ease: "thereAndBack", frames: 8, y: -80, anchor: "bottom" },
    "Spin": { ease: "linear", frames: 8, rotate: 360 },
    "Squash": { ease: "thereAndBack", frames: 6, scaleX: 125, scaleY: 75, anchor: "bottom" },
    "Pulse": { ease: "thereAndBack", frames: 6, scaleX: 115, scaleY: 115 },
    "Fade out": { ease: "linear", frames: 8, opacity: 0 },
    "Pop out": { ease: "easeIn", frames: 6, scaleX: 180, scaleY: 180, opacity: 0 }
  };
  Object.keys(PRESETS).forEach((name) => $("preset").appendChild(el("option", "", name)));
  $("preset").addEventListener("change", () => {
    const p = PRESETS[$("preset").value];
    if (!p) return;
    const v = Object.assign({ x: 0, y: 0, rotate: 0, opacity: 100, scaleX: 100, scaleY: 100, anchor: "center" }, p);
    $("ease").value = v.ease;
    $("mFrames").value = v.frames;
    $("mX").value = v.x;
    $("mY").value = v.y;
    $("mRotate").value = v.rotate;
    $("mOpacity").value = v.opacity;
    $("mScaleX").value = v.scaleX;
    $("mScaleY").value = v.scaleY;
    $("mAnchor").value = v.anchor;
  });

  async function exportAs(command, what) {
    // Let "Exporting" paint before Photoshop blocks.
    say("Exporting… Photoshop is busy until this finishes.");
    document.body.classList.add("busy");
    await new Promise((r) => setTimeout(r, 60));
    const r = await call(command, {
      scale: num("xScale") || 100, columns: num("xColumns"),
      backdrop: $("xBackdrop").checked, unique: $("xUnique").checked
    });
    if (!r) return;
    if (r.cancelled) say("Export cancelled.");
    else say(`Saved ${what}${r.columns ? ` (${r.columns} × ${r.rows})` : ""}: ${r.path}`);
  }

  const ACT = {
    first: () => { stop(); if (state) goTo(0); },
    last: () => { stop(); if (state) goTo(state.length - 1); },
    prev: () => step(-1),
    next: () => step(1),
    play: play,
    togglePreview: () => showStage($("stage").hidden),
    newTrack: () => call("newTrack", {}),
    adoptGroup: () => call("adoptGroup", {}),
    newDrawing: () => call("newDrawing", { hold: num("hold") || 1 }),
    duplicate: () => call("duplicateDrawing", {}),
    delete: () => call("deleteDrawing", {}),
    moveLeft: () => call("moveDrawing", { by: -1 }),
    moveRight: () => call("moveDrawing", { by: 1 }),
    holdLess: () => call("setHold", { by: -1 }),
    holdMore: () => call("setHold", { by: 1 }),
    holdAll: () => call("holdAll", { hold: num("hold") || 1 }),
    pingPong: () => call("pingPong", {}),
    onion: () => call("setOnion", { toggle: true }),
    toggleLoop: (b) => call("toggleLoop", { track: Number(b.closest(".track").dataset.track) }),
    toggleTrack: (b) => call("toggleTrack", { track: Number(b.closest(".track").dataset.track) }),
    motion: () => call("motion", {
      ease: $("ease").value, frames: num("mFrames"), hold: num("mHold"), x: num("mX"), y: num("mY"),
      rotate: num("mRotate"), opacity: num("mOpacity"), scaleX: num("mScaleX"), scaleY: num("mScaleY"),
      anchor: $("mAnchor").value
    }),
    exportSheet: () => exportAs("exportSheet", "sprite sheet"),
    exportPNG: () => exportAs("exportPNG", "PNG sequence"),
    exportGIF: () => exportAs("exportGIF", "GIF"),
    exportMP4: () => exportAs("exportMP4", "video")
  };

  function act(name, button) {
    if (name !== "play" && name !== "togglePreview") stop();
    ACT[name](button);
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    b.blur(); // so Space plays instead of pressing the button again
    act(b.dataset.act, b);
  });

  const onChange = (id, fn) => $(id).addEventListener("change", fn);
  onChange("fps", () => call("setFps", { fps: num("fps") || 12 }));
  onChange("hold", () => call("setHold", { hold: num("hold") || 1 }));
  onChange("onionBefore", () => call("setOnion", { before: num("onionBefore") }));
  onChange("onionAfter", () => call("setOnion", { after: num("onionAfter") }));
  onChange("onionOpacity", () => call("setOnion", { opacity: num("onionOpacity") }));
  $("zoom").addEventListener("input", () => { cell = num("zoom"); if (state) render(); });

  const KEYS = {
    ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last", " ": "play",
    n: "newDrawing", d: "duplicate", o: "onion", "-": "holdLess", "+": "holdMore", "=": "holdMore"
  };
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
    const name = KEYS[e.key.length === 1 ? e.key.toLowerCase() : e.key];
    if (!name) return;
    e.preventDefault();
    if (!document.body.classList.contains("busy")) act(name);
  });

  // ---------------------------------------------------- following Photoshop

  // Refresh after edits made in Photoshop itself (undo, layer panel, switching
  // documents, the shortcut scripts).
  let refreshTimer = 0;
  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      if (running || moving || drag) return;
      await call("state", {}, true);
      // Selecting a drawing in the Layers panel moves the playhead to it.
      const tr = track(), now = drawingAt(tr, state ? state.t : 0);
      if (state && state.activeDrawing && now && now.id !== state.activeDrawing && !movie.timer) {
        const d = tr.drawings.find((x) => x.id === state.activeDrawing);
        if (d) goTo(d.start, tr.id);
      }
    }, 150);
  }

  function applyTheme() {
    const c = JSON.parse(cep.getHostEnvironment()).appSkinInfo.panelBackgroundColor.color;
    const root = document.documentElement;
    root.style.setProperty("--bg", `rgb(${Math.round(c.red)}, ${Math.round(c.green)}, ${Math.round(c.blue)})`);
    root.classList.toggle("light", c.green > 140);
    const shade = c.green > 140 ? -18 : c.green > 60 ? -16 : -10;
    const sunken = [c.red, c.green, c.blue].map((v) => Math.max(0, Math.round(v + shade)));
    root.style.setProperty("--sunken", `rgb(${sunken.join(", ")})`);
  }

  async function start() {
    applyTheme();
    cep.addEventListener("com.adobe.csxs.events.ThemeColorChanged", applyTheme);
    cep.registerKeyEventsInterest(JSON.stringify([37, 39, 36, 35, 32, 78, 68, 79, 187, 189, 107, 109].map((k) => ({ keyCode: k }))));

    const dir = decodeURI(cep.getSystemPath("extension")).replace(/^file:\/\/\/?/, "");
    await evalScript(`$.evalFile(new File(${JSON.stringify(dir + "/jsx/engine.jsx")}))`);
    if (await call("state", {}) === null) return;

    const events = ["select", "make", "delete", "set", "move", "show", "hide", "open", "close", "duplicate", "undo", "redo", "historyStateChanged"];
    const ids = await evalScript(`[${events.map((n) => `stringIDToTypeID("${n}")`).join(",")}].join(",")`);
    const extension = cep.getExtensionId();
    cep.addEventListener("com.adobe.PhotoshopJSONCallback" + extension, refreshSoon);
    cep.dispatchEvent({ type: "com.adobe.PhotoshopRegisterEvent", scope: "APPLICATION", appId: "PHXS", extensionId: extension, data: ids });
    ["documentAfterActivate", "documentAfterDeactivate"].forEach((name) => cep.addEventListener(name, refreshSoon));
  }

  start();
})();
